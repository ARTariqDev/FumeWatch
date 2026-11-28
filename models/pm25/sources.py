"""
PM2.5 inputs at time t: live OpenAQ ground sensors (training quality-control rules) and the CAMS fallback.

For every source the model needs, at time t (the fire's latest detection, floored to the hour):
  pm25_t       3 h mean ending at the latest valid hour (>= 2 of 3 hours)
  pm25_tm24    3 h mean ending 24 h earlier (>= 2 of 3)
  pm25_mean24  mean of the 24 h ending at the latest valid hour (>= 18 of 24)
In training these windows end exactly at t. Live sensors publish with a delay (Hawanama ~3 h), so the latest
valid hour may be up to MAX_REPORT_LAG_H before t; the lag used is returned per sensor.
"""
import json
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pandas as pd
import requests

from . import config as C

log = logging.getLogger("pm25.sources")
R_KM = 6371.0
_lock = threading.Lock()
_cache = {"locations": (0.0, None), "series": {}}


def haversine_km(lat1, lon1, lat2, lon2):
    p1, p2 = np.radians(lat1), np.radians(lat2)
    a = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(lon2 - lon1) / 2) ** 2
    return 2 * R_KM * np.arcsin(np.sqrt(a))


def qc_hourly(s):
    """training QC (pm25_qc.py R1-R3) on an hourly series indexed by hour start; removed values -> NaN"""
    s = s.astype(float).copy()
    s[(s < C.QC_MIN) | (s > C.QC_MAX)] = np.nan
    full = s.dropna()
    if full.empty:
        return s
    idx = pd.date_range(full.index.min(), full.index.max(), freq="h")
    v = full.reindex(idx)
    present = v.notna()
    run = (v.ne(v.shift()) | ~present).cumsum()
    stuck = present & (v.groupby(run).transform("size") >= C.QC_STUCK_H)
    prev, nxt = v.shift(), v.shift(-1)
    spike = (v > C.QC_SPIKE_X * prev) & (v > C.QC_SPIKE_X * nxt) & (v - prev > C.QC_SPIKE_ABS) & (v - nxt > C.QC_SPIKE_ABS)
    v[stuck | spike] = np.nan
    return v


def window_values(v, t, max_lag_h):
    """pm25_t / pm25_tm24 / pm25_mean24 from a QC'd hourly series, latest valid hour within max_lag_h of t"""
    out = dict(pm25_t=np.nan, pm25_tm24=np.nan, pm25_mean24=np.nan, lag_h=np.nan)
    if v.empty or not isinstance(v.index, pd.DatetimeIndex):     # sensor answered but has no hourly values
        return out
    v = v[v.index <= t].dropna()
    if v.empty:
        return out
    end = v.index.max()
    lag = (t - end) / pd.Timedelta(hours=1)
    if lag > max_lag_h:
        return out
    full = v.reindex(pd.date_range(end - pd.Timedelta(hours=27), end, freq="h"))

    def mean3(e):
        w = full.loc[e - pd.Timedelta(hours=2):e]
        return w.mean() if w.notna().sum() >= 2 else np.nan
    w24 = full.loc[end - pd.Timedelta(hours=23):end]
    out.update(pm25_t=mean3(end), pm25_tm24=mean3(end - pd.Timedelta(hours=24)),
               pm25_mean24=w24.mean() if w24.notna().sum() >= 18 else np.nan, lag_h=lag)
    return out


# ------------------------------------------------------------------ OpenAQ ground sensors
def _openaq_get(path, params, key, tries=4):
    for _ in range(tries):
        try:
            r = requests.get(f"{C.OPENAQ_URL}{path}", params=params, headers={"X-API-Key": key}, timeout=60)
        except requests.RequestException as e:
            log.warning("OpenAQ request failed: %s", e)
            time.sleep(3)
            continue
        if r.status_code == 429:
            time.sleep(int(r.headers.get("x-ratelimit-reset", 10)) + 1)
            continue
        return r
    return None


def openaq_locations(key):
    with _lock:
        ts, locs = _cache["locations"]
        if locs is not None and time.time() - ts < 3600:
            return locs
    r = _openaq_get("/locations", dict(countries_id=C.OPENAQ_COUNTRY_ID, parameters_id=2, limit=1000), key)
    if r is None or r.status_code != 200:
        raise RuntimeError(f"OpenAQ locations request failed: {None if r is None else r.status_code}")
    rows = []
    for l in r.json()["results"]:
        for s in l["sensors"]:
            if s["parameter"]["name"] == "pm25":
                rows.append(dict(sensor_id=s["id"], location_id=l["id"], name=l["name"], provider=l["provider"]["name"],
                                 lat=l["coordinates"]["latitude"], lon=l["coordinates"]["longitude"],
                                 last=(l.get("datetimeLast") or {}).get("utc")))
    locs = pd.DataFrame(rows)
    locs["last"] = pd.to_datetime(locs["last"], utc=True)
    with _lock:
        _cache["locations"] = (time.time(), locs)
    return locs


def _sensor_series(sid, t, key):
    ck = (int(sid), t.isoformat())
    with _lock:
        hit = _cache["series"].get(ck)
        if hit and time.time() - hit[0] < C.SENSOR_CACHE_S:
            return hit[1], hit[2]
    r = _openaq_get(f"/sensors/{int(sid)}/hours",
                    dict(datetime_from=(t - pd.Timedelta(hours=32)).isoformat(),
                         datetime_to=(t + pd.Timedelta(hours=1)).isoformat(), limit=100), key)
    if r is None or r.status_code != 200:
        status = f"api_error_{None if r is None else r.status_code}"
        s = pd.Series(dtype=float)
    else:
        res = r.json()["results"]
        s = pd.Series({pd.Timestamp(m["period"]["datetimeFrom"]["utc"]): m["value"] for m in res}, dtype=float)
        status = "ok"
    with _lock:
        _cache["series"][ck] = (time.time(), s, status)
    return s, status


def ground_sensors(fire_lat, fire_lon, t, reach_km):
    """valid sensors (with window values) that can influence any cell; plus a count of why others were dropped"""
    key = os.environ.get(C.OPENAQ_KEY_ENV)
    stats = dict(discovered=0, considered=0, fetched=0, usable=0, stale=0, never_reported=0, api_error=0,
                 insufficient_data=0, capped=0, error=None)
    if not key:
        stats["error"] = f"{C.OPENAQ_KEY_ENV} not set"
        return pd.DataFrame(), stats
    try:
        locs = openaq_locations(key)
    except RuntimeError as e:
        stats["error"] = str(e)
        return pd.DataFrame(), stats
    locs = locs.assign(dist_fire_km=haversine_km(fire_lat, fire_lon, locs.lat, locs.lon))
    near = locs[locs.dist_fire_km <= reach_km]
    stats["discovered"] = int(len(near))
    stats["never_reported"] = int(near["last"].isna().sum())
    fresh = near[near["last"].notna() & (near["last"] >= t - pd.Timedelta(hours=26))]
    stats["stale"] = int(len(near) - stats["never_reported"] - len(fresh))
    fresh = fresh.sort_values("dist_fire_km")
    stats["considered"] = int(len(fresh))
    if len(fresh) > C.MAX_SENSORS:
        stats["capped"] = int(len(fresh) - C.MAX_SENSORS)
        fresh = fresh.head(C.MAX_SENSORS)
    with ThreadPoolExecutor(4) as pool:
        got = list(pool.map(lambda s: _sensor_series(s, t, key), fresh.sensor_id))
    rows = []
    for (_, r), (series, status) in zip(fresh.iterrows(), got):
        stats["fetched"] += 1
        if status != "ok":
            stats["api_error"] += 1
            continue
        w = window_values(qc_hourly(series), t, C.MAX_REPORT_LAG_H)
        if any(np.isnan(w[k]) for k in ("pm25_t", "pm25_tm24", "pm25_mean24")):
            stats["insufficient_data"] += 1
            continue
        rows.append({**r.to_dict(), **w})
    out = pd.DataFrame(rows)
    stats["usable"] = int(len(out))
    return out, stats


# ------------------------------------------------------------------ CAMS (Open-Meteo air-quality API)
def cams_values(cells_lat, cells_lon, t):
    """CAMS window values per 0.25 deg cell (dict keyed by rounded cell)"""
    out = {}
    keys = sorted({(round(round(a / 0.25) * 0.25, 2), round(round(b / 0.25) * 0.25, 2))
                   for a, b in zip(cells_lat, cells_lon)})
    start, end = (t - pd.Timedelta(hours=30)).strftime("%Y-%m-%d"), t.strftime("%Y-%m-%d")
    def one(cell):
        la, lo = cell
        for k in range(2):
            try:
                r = requests.get(C.OPENMETEO_AQ, params=dict(latitude=la, longitude=lo, hourly="pm2_5", start_date=start,
                                                             end_date=end, timezone="GMT", domains="cams_global"),
                                 timeout=C.WEATHER_TIMEOUT_S)
                h = r.json()["hourly"]
                s = pd.Series(h["pm2_5"], index=pd.to_datetime(h["time"]).tz_localize("UTC"), dtype=float)
                return cell, window_values(qc_hourly(s), t, 1)
            except (requests.RequestException, KeyError, ValueError, json.JSONDecodeError) as e:
                log.warning("CAMS request failed for %s,%s (try %d): %s", la, lo, k + 1, e)
        return cell, None

    with ThreadPoolExecutor(8) as pool:
        out = {c: v for c, v in pool.map(one, keys) if v is not None}
    return out
