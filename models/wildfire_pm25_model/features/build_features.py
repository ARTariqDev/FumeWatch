"""
Model features for every fire-sensor pair. Every feature uses only information available at prediction time t
(the fire's latest detection in that pass):

  fire       snapshot state at t (tracker fields as of that pass), fire class, hour of day, day of year
  geometry   distance, east/north offset of the target point from the fire
  wind       downwind / crosswind offset of the target point using (a) the past-24 h mean wind and (b) the
             day-ahead forecast mean wind for t+1..t+24 (forecast issued about a day earlier, i.e. before t)
  pm25 past  target's own PM2.5 at t (3 h), at t-24 h, 24 h mean, and the median of OTHER sensors within 50 km
  context    all VIIRS detections (incl. India) in (t-24 h, t] within 25/50/100 km of the target point, and
             those within 100 km lying upwind (within 45 deg of the past-24 h wind) of it
  weather    at the target's 0.25 deg cell: now (hour t), past 24 h, and day-ahead forecast for t+1..t+24
             (no boundary-layer forecast exists in the archive, so BLH is only "now" and "past 24 h")
  static     land cover and elevation at the target (existing data/v2/static grids, read-only), urban share
             within ~5 km, fire elevation, sensor network

Missing inputs stay NaN (no filling); windowed weather needs >= 18 of 24 hours, PM2.5 3 h means >= 2 of 3.
The missing share of every feature is printed and saved.

Inputs : data/processed/pairs.csv.gz, data/interim/{fire_snapshots.csv.gz, pm25_hourly_qc.csv.gz, pm25_sensors.csv,
         tracking_2025_2026/detections.csv}, data/raw/weather/*, ../data/v2/static/*.npz
Output : data/processed/features.csv.gz, data/processed/feature_missing.csv
Run    : python wildfire_pm25_model/features/build_features.py
"""
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.ndimage import uniform_filter
from sklearn.neighbors import BallTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from config.settings import (CONTEXT_RADII_KM, CONTEXT_WINDOW_H, DATA, PROJECT_ROOT, TRAIN_RADIUS_KM,  # noqa: E402
                             UPWIND_COS)

sys.path.insert(0, str(PROJECT_ROOT))
import tracking  # noqa: E402  (read-only: LandCover, EPOCH)
from static_layers import OUT as STATIC_DIR, cell_index  # noqa: E402

R_KM = 6371.0
W_STEP = 0.25


def uv(ws, wd):
    """meteorological direction (blowing FROM) -> components of the vector the air moves TOWARD (east, north)"""
    rad = np.radians(wd)
    return -ws * np.sin(rad), -ws * np.cos(rad)


def wind_relative(dx, dy, u, v):
    """downwind (+ = target lies downwind of the fire) and absolute crosswind distance, km"""
    sp = np.hypot(u, v)
    ux, uy = np.where(sp > 0, u / sp, np.nan), np.where(sp > 0, v / sp, np.nan)
    return dx * ux + dy * uy, np.abs(dx * uy - dy * ux)


def weather_table(n, f):
    """
    Weather features for every hour t of an hourly series (shared by training and inference).
    n: "now"/analysis series (used for hours <= t); f: forecast series (used for t+1..t+24). Both indexed by
    hour, columns temperature_2m, relative_humidity_2m, precipitation, wind_speed_10m, wind_direction_10m
    (+ boundary_layer_height in n). Windows need >= 18 of 24 hours, otherwise NaN.
    """
    n, f = n.copy(), f.reindex(n.index).copy()
    n["u"], n["v"] = uv(n.wind_speed_10m, n.wind_direction_10m)
    f["u"], f["v"] = uv(f.wind_speed_10m, f.wind_direction_10m)
    past, nxt = n.rolling(24, min_periods=18), f.rolling(24, min_periods=18)
    d = pd.DataFrame(index=n.index)
    d["t2m_now"], d["rh_now"], d["ws_now"] = n.temperature_2m, n.relative_humidity_2m, n.wind_speed_10m
    d["u_now"], d["v_now"], d["blh_now"] = n.u, n.v, n.boundary_layer_height
    d["precip_past24"], d["blh_mean_past24"] = past["precipitation"].sum(), past["boundary_layer_height"].mean()
    d["blh_min_past24"], d["rh_mean_past24"] = past["boundary_layer_height"].min(), past["relative_humidity_2m"].mean()
    d["u_past24"], d["v_past24"] = past["u"].mean(), past["v"].mean()
    # forecast window t+1..t+24 = rolling window ending at t+24, shifted back by 24 h
    d["t2m_fc24"] = nxt["temperature_2m"].mean().shift(-24)
    d["rh_fc24"] = nxt["relative_humidity_2m"].mean().shift(-24)
    d["rh_max_fc24"] = nxt["relative_humidity_2m"].max().shift(-24)
    d["ws_fc24"] = nxt["wind_speed_10m"].mean().shift(-24)
    d["u_fc24"], d["v_fc24"] = nxt["u"].mean().shift(-24), nxt["v"].mean().shift(-24)
    d["precip_fc24"] = nxt["precipitation"].sum().shift(-24)
    return d


def weather_features(cells):
    """per (cell, hour) weather features from the downloaded files"""
    out = []
    wdir = DATA / "raw/weather"
    for la, lo in cells:
        fn, ff = wdir / f"now_{la:.2f}_{lo:.2f}.csv", wdir / f"fcst_{la:.2f}_{lo:.2f}.csv"
        if not (fn.exists() and ff.exists()):
            continue
        n = pd.read_csv(fn, parse_dates=["time"]).set_index("time")
        f = pd.read_csv(ff, parse_dates=["time"]).set_index("time")
        d = weather_table(n, f)
        d["cell_lat"], d["cell_lon"] = la, lo
        out.append(d.rename_axis("time").reset_index())
    w = pd.concat(out, ignore_index=True)
    w["time"] = w.time.dt.tz_localize("UTC")
    return w


def pm_features(p, sens):
    pm = pd.read_csv(DATA / "interim/pm25_hourly_qc.csv.gz")
    pm["time_utc"] = pd.to_datetime(pm.time_utc, utc=True)
    hours = pd.date_range(pm.time_utc.min() - pd.Timedelta(hours=48), pm.time_utc.max() + pd.Timedelta(hours=24), freq="h")
    grid = pm.pivot(index="time_utc", columns="sensor_id", values="pm25").reindex(index=hours, columns=sens.sensor_id)
    pm3 = grid.rolling(3, min_periods=2).mean().to_numpy()
    pm24 = grid.rolling(24, min_periods=18).mean().to_numpy()
    col = {s: i for i, s in enumerate(sens.sensor_id)}
    ti = ((p.t - hours[0]) / pd.Timedelta(hours=1)).astype(int).to_numpy()
    sj = p.sensor_id.map(col).to_numpy()
    p["pm25_tm24"] = pm3[ti - 24, sj]
    p["pm25_mean24"] = pm24[ti, sj]
    p["pm25_change_prev24"] = p.pm25_t - p.pm25_tm24
    # median of OTHER sensors within 50 km at t, and their change over the previous 24 h
    tree = BallTree(np.radians(sens[["lat", "lon"]].to_numpy()), metric="haversine")
    nbrs = tree.query_radius(np.radians(sens[["lat", "lon"]].to_numpy()), r=50 / R_KM)
    nbrs = [np.array([j for j in nb if j != i]) for i, nb in enumerate(nbrs)]
    key = p[["sensor_id", "t"]].drop_duplicates()
    kti = ((key.t - hours[0]) / pd.Timedelta(hours=1)).astype(int).to_numpy()
    ksj = key.sensor_id.map(col).to_numpy()
    med, chg, cnt = np.full(len(key), np.nan), np.full(len(key), np.nan), np.zeros(len(key), int)
    for k, (a, j) in enumerate(zip(kti, ksj)):
        nb = nbrs[j]
        if len(nb) == 0:
            continue
        now, prev = pm3[a, nb], pm3[a - 24, nb]
        okn = ~np.isnan(now)
        cnt[k] = okn.sum()
        if okn.any():
            med[k] = np.median(now[okn])
            okc = okn & ~np.isnan(prev)
            if okc.any():
                chg[k] = np.median(now[okc] - prev[okc])
    key["nbr_pm25_t"], key["nbr_pm25_change_prev24"], key["nbr_n_sensors"] = med, chg, cnt
    return p.merge(key, on=["sensor_id", "t"], how="left")


CONTEXT_NAMES = [f"fires_n_{r}km" for r in CONTEXT_RADII_KM] + [f"fires_frp_{r}km" for r in CONTEXT_RADII_KM] + \
    ["fires_n_upwind_100km", "fires_frp_upwind_100km"]


def fire_context(lat, lon, u, v, dlat, dlon, frp):
    """
    Fire activity around target points (shared by training and inference). dlat/dlon/frp = the VIIRS detections
    of the past CONTEXT_WINDOW_H hours. u, v = past-24 h wind (toward) at each target point. Returns (n, 8).
    """
    lat, lon, u, v = map(np.asarray, (lat, lon, u, v))
    res = np.zeros((len(lat), len(CONTEXT_NAMES)))
    if len(dlat) == 0:
        res[np.isnan(np.hypot(u, v)) | (np.hypot(u, v) == 0), -2:] = np.nan
        return res
    tree = BallTree(np.radians(np.c_[dlat, dlon]), metric="haversine")
    ind, dist = tree.query_radius(np.radians(np.c_[lat, lon]), r=max(CONTEXT_RADII_KM) / R_KM, return_distance=True)
    for row, (ii, dd) in enumerate(zip(ind, dist)):
        dd = dd * R_KM
        f = frp[ii]
        vals = [np.sum(dd <= r) for r in CONTEXT_RADII_KM] + [f[dd <= r].sum() for r in CONTEXT_RADII_KM]
        sp = np.hypot(u[row], v[row])
        if np.isnan(sp) or sp == 0:
            vals += [np.nan, np.nan]
        else:
            ex = np.radians(lon[row] - dlon[ii]) * np.cos(np.radians(lat[row])) * R_KM   # detection -> target
            ny = np.radians(lat[row] - dlat[ii]) * R_KM
            cos = (ex * u[row] + ny * v[row]) / (np.hypot(ex, ny).clip(1e-6) * sp)
            up = cos >= UPWIND_COS
            vals += [up.sum(), f[up].sum()]
        res[row] = vals
    return res


def context_features(p, sens):
    det = pd.read_csv(DATA / "interim/tracking_2025_2026/detections.csv", usecols=["lat", "lon", "frp", "t_hours"])
    det = det.sort_values("t_hours").reset_index(drop=True)
    th, frp = det.t_hours.to_numpy(), det.frp.to_numpy()
    dlat, dlon = det.lat.to_numpy(), det.lon.to_numpy()
    key = p[["sensor_id", "t_exact_h", "sensor_lat", "sensor_lon", "u_past24", "v_past24"]].drop_duplicates(
        ["sensor_id", "t_exact_h"]).reset_index(drop=True)
    res = np.zeros((len(key), len(CONTEXT_NAMES)))
    for t_ex, g in key.groupby("t_exact_h"):
        lo, hi = np.searchsorted(th, t_ex - CONTEXT_WINDOW_H, "right"), np.searchsorted(th, t_ex, "right")
        if hi <= lo:
            continue
        res[g.index] = fire_context(g.sensor_lat, g.sensor_lon, g.u_past24, g.v_past24, dlat[lo:hi], dlon[lo:hi],
                                    frp[lo:hi])
    key[CONTEXT_NAMES] = res
    return p.merge(key[["sensor_id", "t_exact_h"] + CONTEXT_NAMES], on=["sensor_id", "t_exact_h"], how="left")


_STATIC = {}


def static_at(lat, lon, fire_lat, fire_lon):
    """static features of target points (shared by training and inference); grids loaded once"""
    if not _STATIC:
        lc = tracking.LandCover()
        urban = lc.frac[list(tracking.GROUPS).index("urban")].astype(np.float32)
        _STATIC.update(lc=lc, urban5=uniform_filter(urban, size=27),      # 27 cells ~ 9-10 km box ~ "within ~5 km"
                       terr=np.load(STATIC_DIR / "terrain_grid.npz"))
    lat, lon = np.asarray(lat, float), np.asarray(lon, float)
    out = pd.DataFrame(index=range(len(lat)))
    fr = _STATIC["lc"].fractions(lat, lon)
    for i, g in enumerate(tracking.GROUPS):
        out[f"sensor_lc_{g}"] = fr[i]
    r, c = cell_index(lat, lon)
    out["sensor_urban_5km"] = _STATIC["urban5"][r, c]
    out["sensor_elev_m"], out["sensor_tpi_m"] = _STATIC["terr"]["elevation"][r, c], _STATIC["terr"]["tpi"][r, c]
    r, c = cell_index(np.broadcast_to(fire_lat, lat.shape), np.broadcast_to(fire_lon, lon.shape))
    out["fire_elev_m"] = _STATIC["terr"]["elevation"][r, c]
    out["elev_diff_m"] = out.sensor_elev_m - out.fire_elev_m
    return out


def static_features(p):
    st = static_at(p.sensor_lat, p.sensor_lon, p.lat.to_numpy(), p.lon.to_numpy())
    for c in st.columns:
        p[c] = st[c].to_numpy()
    return p


def main():
    t0 = time.time()
    p = pd.read_csv(DATA / "processed/pairs.csv.gz")
    p = p[p.distance_km <= TRAIN_RADIUS_KM].copy()
    p["t"] = pd.to_datetime(p.t, utc=True)
    sn = pd.read_csv(DATA / "interim/fire_snapshots.csv.gz", usecols=["fire_id", "pass_id", "time_utc"])
    p = p.merge(sn, on=["fire_id", "pass_id"], how="left")
    t_exact = pd.to_datetime(p.time_utc, utc=True)
    p["t_exact_h"] = (t_exact.dt.tz_localize(None) - tracking.EPOCH) / pd.Timedelta(hours=1)
    sens = pd.read_csv(DATA / "interim/pm25_sensors.csv")
    sens = sens[sens.kept].reset_index(drop=True)
    print(f"pairs <= {TRAIN_RADIUS_KM:.0f} km: {len(p):,}", flush=True)

    p["hour_utc"] = p.t.dt.hour
    doy = p.t.dt.dayofyear
    p["doy_sin"], p["doy_cos"] = np.sin(2 * np.pi * doy / 365.25), np.cos(2 * np.pi * doy / 365.25)

    cells = pd.read_csv(DATA / "raw/weather/cells.csv")
    p = p.merge(cells, on="sensor_id", how="left")
    w = weather_features(cells[["cell_lat", "cell_lon"]].drop_duplicates().to_numpy())
    p = p.merge(w, left_on=["cell_lat", "cell_lon", "t"], right_on=["cell_lat", "cell_lon", "time"], how="left")
    p = p.drop(columns="time")
    print(f"weather joined ({time.time() - t0:.0f}s)", flush=True)

    p["downwind_km_past24"], p["crosswind_km_past24"] = wind_relative(p.dx_km, p.dy_km, p.u_past24, p.v_past24)
    p["downwind_km_fc24"], p["crosswind_km_fc24"] = wind_relative(p.dx_km, p.dy_km, p.u_fc24, p.v_fc24)
    p["t2m_change_fc"] = p.t2m_fc24 - p.t2m_now
    p["rh_change_fc"] = p.rh_fc24 - p.rh_now
    p["ws_change_fc"] = p.ws_fc24 - p.ws_now

    p = pm_features(p, sens)
    print(f"pm25 history joined ({time.time() - t0:.0f}s)", flush=True)
    p = context_features(p, sens)
    print(f"fire context joined ({time.time() - t0:.0f}s)", flush=True)
    p = static_features(p)

    p = p.drop(columns=["time_utc"]).assign(t=p.t.dt.strftime("%Y-%m-%dT%H:00Z"))
    p.to_csv(DATA / "processed/features.csv.gz", index=False)
    miss = p.isna().mean().rename("missing_share")
    miss[miss > 0].sort_values(ascending=False).to_csv(DATA / "processed/feature_missing.csv")
    print("features with missing values (share):")
    print(miss[miss > 0].sort_values(ascending=False).round(4).to_string())
    print(f"wrote data/processed/features.csv.gz: {len(p):,} rows, {p.shape[1]} columns ({time.time() - t0:.0f}s)")


if __name__ == "__main__":
    main()
