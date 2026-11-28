"""
PM2.5 24 h change prediction on a 1 km grid around one tracked fire (GeoJSON FeatureCollection).

Uses the trained model of wildfire_pm25_model unchanged (artifacts/models/rf.joblib = the Random Forest selected
by rolling-origin CV) and the training feature functions (weather_table, fire_context, static_at), so every
feature has the training definition. PM2.5 inputs are selected per cell automatically (no user values):

  ground_sensor_local : >= LOCAL_MIN valid sensors within LOCAL_KM  -> inverse-distance weighting (IDW) of them
  ground_sensor_50km  : else >= WIDE_MIN valid sensors within WIDE_KM -> IDW of those
  cams                : else CAMS (Open-Meteo air-quality API) -> EXPERIMENTAL / UNVALIDATED: CAMS reads ~0.6x the
                        ground sensors and its 24 h changes are ~1/3 as large (README), the model never saw it
  unavailable         : none of the above (or no weather) -> no prediction for the cell
"""
import logging
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import pandas as pd

from . import config as C
from .grid import make_grid
from .sources import cams_values, ground_sensors, haversine_km
from .weather import cell_key, weather_at

APP_DIR = Path(__file__).resolve().parents[1]
PM_DIR = APP_DIR / "wildfire_pm25_model"
for p in (str(APP_DIR), str(PM_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)
from features.build_features import fire_context, static_at, weather_table, wind_relative  # noqa: E402
from training.common import FEATURES  # noqa: E402

log = logging.getLogger("pm25.predict")
EPOCH = pd.Timestamp("2000-01-01", tz="UTC")
MODEL_PATH = PM_DIR / "artifacts/models/rf.joblib"
LC = ["forest", "shrub_grass", "crop", "urban", "bare_other", "water"]
REQUIRED_FIRE = ["lat", "lon", "last_pass", "n_det", "n_passes", "frp_sum", "area_km2", "duration_h", "fire_type"] + \
                [f"lc_{g}" for g in LC]
OPTIONAL_FIRE_DEFAULTS = {"max_gap_passes": 0, "merges_in": 0}
CLASS = {"crop": "crop", "forest": "wildland", "shrub_grass": "wildland"}
_model, _model_lock = None, threading.Lock()


def model():
    global _model
    with _model_lock:
        if _model is None:
            _model = joblib.load(MODEL_PATH)
    return _model


def _det_times(d):
    if "t_hours" in d:
        return EPOCH + pd.to_timedelta(pd.to_numeric(d.t_hours), unit="h")
    if {"acq_date", "acq_time"} <= set(d.columns):
        at = pd.to_numeric(d.acq_time).astype(int)
        return (pd.to_datetime(d.acq_date).dt.tz_localize("UTC") + pd.to_timedelta(at // 100, "h")
                + pd.to_timedelta(at % 100, "m"))
    if "pass_id" in d:
        return EPOCH + pd.to_timedelta(12 * pd.to_numeric(d.pass_id), unit="h")
    raise ValueError("detections need t_hours, acq_date+acq_time, or pass_id")


def _idw(dist, vals, mask):
    w = np.where(mask, 1.0 / np.maximum(dist, 0.5) ** C.IDW_POWER, 0.0)
    return (w @ vals) / w.sum(axis=1, keepdims=True)


def _fail(code, detail, **extra):
    return {"type": "FeatureCollection", "features": [],
            "metadata": {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                         "status": "failed", "reason_code": code, "detail": detail, **extra}}


def predict_pm25(fire_event, context_detections=None, time_utc=None, return_features=False):
    """GeoJSON FeatureCollection; with return_features=True also the model input table (tests)"""
    if not isinstance(fire_event, dict) or not isinstance(fire_event.get("fire"), dict):
        return _fail("BAD_INPUT", "fire_event must be {'fire': {...}, 'detections': [...]}")
    fire = {**OPTIONAL_FIRE_DEFAULTS, **fire_event["fire"]}
    missing = [k for k in REQUIRED_FIRE if fire.get(k) is None or (isinstance(fire.get(k), float) and np.isnan(fire[k]))]
    if missing:
        return _fail("BAD_INPUT", "missing or null fire fields", missing_fields=missing)
    dets = pd.DataFrame(list(fire_event.get("detections") or []))
    if dets.empty or not {"lat", "lon", "pass_id", "frp"} <= set(dets.columns):
        return _fail("BAD_INPUT", "detections need lat, lon, pass_id, frp")
    last = dets[dets.pass_id == fire["last_pass"]]
    try:
        t_exact = pd.Timestamp(time_utc).tz_convert("UTC") if time_utc else (
            _det_times(last).max() if len(last) else EPOCH + pd.Timedelta(hours=12 * int(fire["last_pass"])))
        if t_exact.tzinfo is None:
            t_exact = t_exact.tz_localize("UTC")
    except (ValueError, TypeError) as e:
        return _fail("BAD_INPUT", f"cannot determine prediction time: {e}")
    t = t_exact.floor("h")
    flat, flon = float(fire["lat"]), float(fire["lon"])

    g = make_grid(flat, flon)
    n = len(g["lat"])
    X = pd.DataFrame(index=range(n))
    # fire state at t (tracker fields)
    for k in ["n_det", "n_passes", "frp_sum", "area_km2", "duration_h", "max_gap_passes", "merges_in"]:
        X[k] = float(fire[k])
    X["frp_pass"] = float(last.frp.sum()) if len(last) else float(fire["frp_sum"]) / max(float(fire["n_passes"]), 1)
    X["n_det_pass"] = max(len(last), 1)
    for gname in LC[:5]:
        X[f"lc_{gname}"] = float(fire[f"lc_{gname}"])
    cls = CLASS.get(fire["fire_type"], "other")
    for c in ("crop", "wildland", "other"):
        X[f"fire_{c}"] = int(cls == c)
    X["hour_utc"] = t.hour
    doy = t.dayofyear
    X["doy_sin"], X["doy_cos"] = np.sin(2 * np.pi * doy / 365.25), np.cos(2 * np.pi * doy / 365.25)
    # geometry (target = cell centre)
    X["dx_km"] = np.radians(g["lon"] - flon) * np.cos(np.radians(flat)) * 6371.0
    X["dy_km"] = np.radians(g["lat"] - flat) * 6371.0
    X["distance_km"] = haversine_km(flat, flon, g["lat"], g["lon"])

    # weather (training function) at each cell's 0.25 deg cell
    keys = [cell_key(a, b) for a, b in zip(g["lat"], g["lon"])]
    wx, weather_mode = weather_at(sorted(set(keys)), t, weather_table)
    wcols = ["t2m_now", "rh_now", "ws_now", "u_now", "v_now", "blh_now", "precip_past24", "blh_mean_past24",
             "blh_min_past24", "rh_mean_past24", "u_past24", "v_past24", "t2m_fc24", "rh_fc24", "rh_max_fc24",
             "ws_fc24", "u_fc24", "v_fc24", "precip_fc24"]
    W = pd.DataFrame([wx[k][wcols].to_dict() if wx.get(k) is not None else {c: np.nan for c in wcols} for k in keys])
    X[wcols] = W[wcols].to_numpy()
    X["t2m_change_fc"], X["rh_change_fc"], X["ws_change_fc"] = X.t2m_fc24 - X.t2m_now, X.rh_fc24 - X.rh_now, X.ws_fc24 - X.ws_now
    X["downwind_km_past24"], X["crosswind_km_past24"] = wind_relative(X.dx_km, X.dy_km, X.u_past24, X.v_past24)
    X["downwind_km_fc24"], X["crosswind_km_fc24"] = wind_relative(X.dx_km, X.dy_km, X.u_fc24, X.v_fc24)
    weather_ok = X[wcols].notna().all(axis=1).to_numpy()

    # other fires in the past 24 h (context detections, else the fire's own detections)
    ctx = pd.DataFrame(context_detections) if context_detections else dets
    ctx_note = "context_detections" if context_detections else "own detections only (other fires not counted)"
    th = _det_times(ctx)
    win = ctx[(th > t_exact - pd.Timedelta(hours=24)) & (th <= t_exact)]
    frp = pd.to_numeric(win["frp"]).to_numpy() if "frp" in win else np.zeros(len(win))
    cx = fire_context(g["lat"], g["lon"], X.u_past24.to_numpy(), X.v_past24.to_numpy(),
                      win.lat.to_numpy(float), win.lon.to_numpy(float), frp)
    names = ["fires_n_25km", "fires_n_50km", "fires_n_100km", "fires_frp_25km", "fires_frp_50km", "fires_frp_100km",
             "fires_n_upwind_100km", "fires_frp_upwind_100km"]
    X[names] = cx

    # static layers at the cell (training function; "sensor_*" = target point)
    st = static_at(g["lat"], g["lon"], flat, flon)
    X[st.columns] = st.to_numpy()

    # ---------------- PM2.5 inputs per cell
    sens, sstats = ground_sensors(flat, flon, t, C.GRID_RADIUS_KM + C.WIDE_KM)
    src = np.array(["unavailable"] * n, dtype=object)
    pm = np.full((n, 3), np.nan)
    n_used = np.zeros(n, int)
    nearest = np.full(n, np.nan)
    net = np.array([None] * n, dtype=object)
    X["nbr_pm25_t"], X["nbr_pm25_change_prev24"], X["nbr_n_sensors"] = np.nan, np.nan, 0
    if len(sens):
        D = haversine_km(g["lat"][:, None], g["lon"][:, None], sens.lat.to_numpy()[None], sens.lon.to_numpy()[None])
        vals = sens[["pm25_t", "pm25_tm24", "pm25_mean24"]].to_numpy()
        loc_m, wide_m = D <= C.LOCAL_KM, D <= C.WIDE_KM
        is_loc = loc_m.sum(1) >= C.LOCAL_MIN
        is_wide = ~is_loc & (wide_m.sum(1) >= C.WIDE_MIN)
        for sel, m, label in ((is_loc, loc_m, "ground_sensor_local"), (is_wide, wide_m, "ground_sensor_50km")):
            if sel.any():
                pm[sel] = _idw(D[sel], vals, m[sel])
                src[sel] = label
                n_used[sel] = m[sel].sum(1)
        nearest = D.min(1)
        prov = sens.provider.to_numpy()
        net = np.where(src != "unavailable", prov[np.argmin(np.where(wide_m, D, np.inf), axis=1)], None)
        cur, chg = vals[:, 0], vals[:, 0] - vals[:, 1]
        cnt = wide_m.sum(1)
        X["nbr_n_sensors"] = cnt
        X["nbr_pm25_t"] = [np.median(cur[m]) if m.any() else np.nan for m in wide_m]
        X["nbr_pm25_change_prev24"] = [np.median(chg[m]) if m.any() else np.nan for m in wide_m]
    need_cams = src == "unavailable"
    cams_info = None
    if need_cams.any():
        cv = cams_values(g["lat"][need_cams], g["lon"][need_cams], t)
        idx = np.flatnonzero(need_cams)
        for i in idx:
            v = cv.get(keys[i])
            if v and not any(np.isnan(v[k]) for k in ("pm25_t", "pm25_tm24", "pm25_mean24")):
                pm[i] = [v["pm25_t"], v["pm25_tm24"], v["pm25_mean24"]]
                src[i] = "cams"
        cams_info = dict(cells=int((src == "cams").sum()), compatibility=C.CAMS_COMPAT,
                         note="CAMS-based cells are experimental and unvalidated: the model was trained on ground-"
                              "sensor inputs only; CAMS reads lower and varies less than the sensors.")
    X["pm25_t"], X["pm25_tm24"], X["pm25_mean24"] = pm[:, 0], pm[:, 1], pm[:, 2]
    X["pm25_change_prev24"] = X.pm25_t - X.pm25_tm24
    X["net_airgradient"] = (net == "AirGradient").astype(int)
    X["net_hawanama"] = (net == "Hawanama").astype(int)
    X["net_other"] = ((src == "cams") | ((src != "unavailable") & ~np.isin(net, ["AirGradient", "Hawanama"]))).astype(int)

    ok = (src != "unavailable") & weather_ok
    src = np.where(weather_ok, src, "unavailable")
    pred = np.full(n, np.nan)
    if ok.any():
        pred[ok] = model().predict(X.loc[ok, FEATURES], X.loc[ok])

    feats = []
    for i in range(n):
        has = bool(ok[i])
        cur = float(X.pm25_t[i]) if has else None
        props = {"cell_id": i, "predicted_pm25_change": float(pred[i]) if has else None, "current_pm25": cur,
                 "predicted_pm25": float(cur + pred[i]) if has else None, "forecast_horizon_hours": C.HORIZON_H,
                 "current_pm25_source": src[i], "experimental": bool(src[i] == "cams"),
                 "n_sensors_used": int(n_used[i]) if src[i].startswith("ground") else 0,
                 "nearest_sensor_km": None if np.isnan(nearest[i]) else round(float(nearest[i]), 2),
                 "sensor_network": net[i] if src[i].startswith("ground") else None,
                 "distance_to_fire_km": round(float(X.distance_km[i]), 3)}
        feats.append({"type": "Feature", "properties": props,
                      "geometry": {"type": "Polygon", "coordinates": [g["polygons"][i].round(6).tolist()]}})
    counts = pd.Series(src).value_counts().to_dict()
    meta = {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "status": "ok",
            "model": "wildfire_pm25_model rf (Random Forest, rolling-origin CV selection)",
            "target": "PM2.5(t+24h) - PM2.5(t), ug/m3 (total change, not fire-attributable)",
            "valid_from_utc": t.isoformat(), "valid_to_utc": (t + pd.Timedelta(hours=C.HORIZON_H)).isoformat(),
            "fire": {"lat": flat, "lon": flon, "fire_type": fire["fire_type"], "fire_final": fire.get("fire_final")},
            "n_cells": n, "cells_by_source": {k: int(v) for k, v in counts.items()},
            "weather_mode": weather_mode, "fire_context": ctx_note, "ground_sensors": sstats, "cams": cams_info,
            "test_performance_25km": {"mae": 28.26, "baseline_no_change_mae": 31.04, "r2": 0.128,
                                      "note": "Sep-Nov 2026, ground-sensor inputs at sensor locations"},
            "notes": ["predicted_pm25 = current_pm25 + predicted change, not clipped",
                      "ground inputs: up to %d h reporting delay allowed; cells use IDW of sensor values" % C.MAX_REPORT_LAG_H]}
    fc = {"type": "FeatureCollection", "features": feats, "metadata": meta}
    return (fc, X, src) if return_features else fc
