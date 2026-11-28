"""
features_v2.py - Stage 5 (v2) Phase 5.4: features for every snapshot.

ONE function, build_features_v2(snaps, ctx), is used for training and for live prediction.
Every feature uses only information available at the snapshot's own pass (no look-ahead):
  * fire history: detections at or before the pass (any fire id, spatial), never the track's start
  * weather: the PREVIOUS calendar day (a daily value for the same day includes later hours)
  * FWI: the previous day's value, computed from noon local-time inputs (Van Wagner 1987)
  * terrain / land cover: static grids
Only lat, lon, frp and time of detections are used, so the live NRT feed (no "type") works too.

Run: python features_v2.py         -> data/v2/features/features.csv.gz + checks
"""
import bisect
import json
import time
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.neighbors import BallTree

from data_client import power_cell
from data_client_v2 import POWER_DAILY_DIR, POWER_HOURLY_DIR, POWER_LIVE_DIR
from labels_v2 import CELL_KM, DLAT, DLON, EPOCH, final_labels, pass_date
from static_layers import CELLS_PER_DEG, GROUPS, N, NCOL, NROW, OUT as STATIC_DIR, W, cell_index

ROOT = Path(__file__).parent
OUT = ROOT / "data" / "v2" / "features"
R_KM = 6371.0
HISTORY_PASSES = 28           # look back up to 14 days for "age of nearby activity"
NEAR_KM = 1.0

FEATURES = [
    # fire behaviour / history
    "area_km2", "n_det_pass", "frp_pass_mw", "frp_mean_mw", "n_det_cum", "growth_24h_km2",
    "age_nearby_h", "n_det_5km_24h", "n_det_5km_7d", "is_night",
    # weather (previous day)
    "t2m", "t2m_max", "rh2m", "vpd_kpa", "ws10m_kmh", "ws10m_max_kmh", "wd_sin", "wd_cos",
    "precip_mm", "days_since_rain", "soil_wet_top", "soil_wet_root", "cloud_amt",
    # FWI system (previous day, optional set)
    "ffmc", "dmc", "dc", "isi", "bui", "fwi",
    # terrain
    "elevation_m", "slope_deg", "aspect_sin", "aspect_cos", "tpi_m",
    # land cover / fuel (fire pixels so far, and ~2 km around the centre)
    *[f"lcfrac_{g}" for g in GROUPS], *[f"lc2km_{g}" for g in GROUPS],
    # season
    "month_sin", "month_cos",
]
FWI_FEATURES = ["ffmc", "dmc", "dc", "isi", "bui", "fwi"]


# ------------------------------------------------------------- FWI system ----
# Van Wagner (1987) equations as in the NRCan reference code (Wang et al. 2015, NOR-X-424).
# Day-length factors with the latitude adjustments used by the cffdrs package.
EL_N46 = [6.5, 7.5, 9.0, 12.8, 13.9, 13.9, 12.4, 10.9, 9.4, 8.0, 7.0, 6.0]      # lat > 33N
EL_N20 = [7.9, 8.4, 8.9, 9.5, 9.9, 10.2, 10.1, 9.7, 9.1, 8.6, 8.1, 7.8]         # 15N < lat <= 33N
FL_N = [-1.6, -1.6, -1.6, 0.9, 3.8, 5.8, 6.4, 5.0, 2.4, 0.4, -1.6, -1.6]        # lat > 20N


def ffmc_step(f0, t, rh, w, r):
    mo = 147.2 * (101 - f0) / (59.5 + f0)
    if r > 0.5:
        rf = r - 0.5
        add = 42.5 * rf * np.exp(-100 / (251 - mo)) * (1 - np.exp(-6.93 / rf))
        mo = mo + add + (0.0015 * (mo - 150) ** 2 * np.sqrt(rf) if mo > 150 else 0)
        mo = min(mo, 250.0)
    ed = 0.942 * rh ** 0.679 + 11 * np.exp((rh - 100) / 10) + 0.18 * (21.1 - t) * (1 - np.exp(-0.115 * rh))
    if mo > ed:
        ko = 0.424 * (1 - (rh / 100) ** 1.7) + 0.0694 * np.sqrt(w) * (1 - (rh / 100) ** 8)
        m = ed + (mo - ed) * 10 ** (-ko * 0.581 * np.exp(0.0365 * t))
    else:
        ew = 0.618 * rh ** 0.753 + 10 * np.exp((rh - 100) / 10) + 0.18 * (21.1 - t) * (1 - np.exp(-0.115 * rh))
        if mo < ew:
            k1 = 0.424 * (1 - ((100 - rh) / 100) ** 1.7) + 0.0694 * np.sqrt(w) * (1 - ((100 - rh) / 100) ** 8)
            m = ew - (ew - mo) * 10 ** (-k1 * 0.581 * np.exp(0.0365 * t))
        else:
            m = mo
    return float(np.clip(59.5 * (250 - m) / (147.2 + m), 0, 101))


def dmc_step(p0, t, rh, r, month, lat):
    el = (EL_N46 if lat > 33 else EL_N20)[month - 1]
    t = max(t, -1.1)
    rk = 1.894 * (t + 1.1) * (100 - rh) * el * 1e-4
    if r > 1.5:
        rw = 0.92 * r - 1.27
        wmi = 20 + 280 / np.exp(0.023 * p0)
        b = 100 / (0.5 + 0.3 * p0) if p0 <= 33 else (14 - 1.3 * np.log(p0) if p0 <= 65 else 6.2 * np.log(p0) - 17.2)
        wmr = wmi + 1000 * rw / (48.77 + b * rw)
        pr = max(43.43 * (5.6348 - np.log(wmr - 20)), 0.0)
    else:
        pr = p0
    return float(max(pr + rk, 0.0))


def dc_step(d0, t, r, month):
    t = max(t, -2.8)
    pe = max((0.36 * (t + 2.8) + FL_N[month - 1]) / 2, 0.0)
    if r > 2.8:
        rw = 0.83 * r - 1.27
        smi = 800 * np.exp(-d0 / 400)
        dr = max(d0 - 400 * np.log(1 + 3.937 * rw / smi), 0.0)
    else:
        dr = d0
    return float(max(dr + pe, 0.0))


def isi_bui_fwi(ffmc, dmc, dc, w):
    fm = 147.2 * (101 - ffmc) / (59.5 + ffmc)
    isi = 19.115 * np.exp(-0.1386 * fm) * (1 + fm ** 5.31 / 4.93e7) * np.exp(0.05039 * w)
    if dmc == 0 and dc == 0:
        bui = 0.0
    elif dmc <= 0.4 * dc:
        bui = 0.8 * dmc * dc / (dmc + 0.4 * dc)
    else:
        bui = dmc - (1 - 0.8 * dc / (dmc + 0.4 * dc)) * (0.92 + (0.0114 * dmc) ** 1.7)
    bui = max(bui, 0.0)
    bb = 0.1 * isi * (0.626 * bui ** 0.809 + 2) if bui <= 80 else 0.1 * isi * (1000 / (25 + 108.64 * np.exp(-0.023 * bui)))
    fwi = bb if bb <= 1 else np.exp(2.72 * (0.434 * np.log(bb)) ** 0.647)
    return float(isi), float(bui), float(fwi)


def fwi_series(noon, lat):
    """
    Daily FWI codes for one cell from noon inputs. Codes start at 85/6/15 and RESTART every 1 July
    (monsoon onset, Pakistan's wettest and quietest fire period) - the analogue of the Canadian spring
    start-up. Without a restart, DMC/DC drift without bound in desert cells that rarely see rain.
    """
    f, p, d = 85.0, 6.0, 15.0
    out = []
    for date, r in noon.iterrows():
        if date.month == 7 and date.day == 1:
            f, p, d = 85.0, 6.0, 15.0
        t, rh, w, rain = r.t12, min(max(r.rh12, 0), 100), max(r.ws12_kmh, 0), 0.0 if np.isnan(r.p24_noon) else r.p24_noon
        if np.isnan(t) or np.isnan(rh) or np.isnan(w):
            out.append((date, np.nan, np.nan, np.nan, np.nan, np.nan, np.nan))
            continue
        f = ffmc_step(f, t, rh, w, rain)
        p = dmc_step(p, t, rh, rain, date.month, lat)
        d = dc_step(d, t, rain, date.month)
        isi, bui, fwi = isi_bui_fwi(f, p, d, w)
        out.append((date, f, p, d, isi, bui, fwi))
    return pd.DataFrame(out, columns=["date", *FWI_FEATURES]).set_index("date")


# ------------------------------------------------------------- context ----

class Context:
    """Everything build_features_v2 needs; loaded once (training) or from the live cache (predict)."""

    def __init__(self, det, weather_cells=None):
        det = det.sort_values("pass_id").reset_index(drop=True)
        self.det = det
        self.passes = det.pass_id.to_numpy()
        self.rad = np.radians(det[["lat", "lon"]].to_numpy())
        cy = np.floor(det.lat / DLAT).astype(np.int64)
        cx = np.floor(det.lon / DLON).astype(np.int64)
        self.cell_passes = {}
        for a, b, p in zip(cy.to_numpy(), cx.to_numpy(), self.passes):
            self.cell_passes.setdefault((a, b), []).append(int(p))
        lc = np.load(STATIC_DIR / "landcover_grid.npz")["frac"]
        self.lc = lc
        t = np.load(STATIC_DIR / "terrain_grid.npz")
        self.terrain = {k: t[k] for k in ["elevation", "slope_x2", "aspect_sin_x100", "aspect_cos_x100", "tpi"]}
        self.weather = self._load_weather(weather_cells)
        self.fwi = self._load_fwi()

    @staticmethod
    def _load_weather(cells):
        out = {}
        for f in POWER_DAILY_DIR.glob("power_*.json"):
            _, lat, lon = f.stem.split("_")
            key = (round(float(lat), 2), round(float(lon), 2))
            if cells is not None and key not in cells:
                continue
            df = pd.DataFrame(json.loads(f.read_text())["properties"]["parameter"])
            df.index = pd.to_datetime(df.index, format="%Y%m%d")
            live_f = POWER_LIVE_DIR / f.name                    # recent weather (live store), if downloaded
            if live_f.exists():
                live = pd.DataFrame(json.loads(live_f.read_text())["properties"]["parameter"])
                live.index = pd.to_datetime(live.index, format="%Y%m%d")
                live = live[live.T2M != -999.0]
                df = pd.concat([df[~df.index.isin(live.index)], live])
            df = df.replace(-999.0, np.nan).sort_index()
            rain = (df.PRECTOTCORR >= 1.0).to_numpy()
            dsr, c = [], 30
            for x in rain:
                c = 0 if x else min(c + 1, 30)
                dsr.append(c)
            df["days_since_rain"] = dsr
            out[key] = df
        return out

    def _load_fwi(self):
        f = OUT / "fwi_daily.pkl"
        return pd.read_pickle(f) if f.exists() else {}


def build_fwi_cache():
    """FWI codes per weather cell from POWER hourly noon values (computed once, cached)."""
    out = {}
    files = sorted(POWER_HOURLY_DIR.glob("noon_*.csv"))
    for i, fpath in enumerate(files, 1):
        _, lat, lon = fpath.stem.split("_")
        noon = pd.read_csv(fpath, parse_dates=["date"]).set_index("date")
        out[(round(float(lat), 2), round(float(lon), 2))] = fwi_series(noon, float(lat))
        if i % 100 == 0:
            print(f"  FWI: {i}/{len(files)} cells", flush=True)
    OUT.mkdir(parents=True, exist_ok=True)
    pd.to_pickle(out, OUT / "fwi_daily.pkl")
    print(f"FWI cache: {len(out)} cells")
    return out


# ------------------------------------------------------------- features ----

def build_features_v2(snaps, ctx, pass_cells=None):
    """
    snaps: DataFrame with at least fire_id, pass_id, lat, lon, area_km2, n_det_pass, frp_pass_mw,
           n_det_cum and lcfrac_* (from the tracker/labeller, or from the live tracker state).
    pass_cells: {(fire_id, pass_id): [(lat, lon), ...]} detections of each snapshot at its pass
                (used for the age of nearby activity); if None, the snapshot centre is used.
    Returns a DataFrame of FEATURES in a fixed order (NaN where unavailable).
    """
    s = snaps.reset_index(drop=True)
    f = pd.DataFrame(index=s.index, columns=FEATURES, dtype=float)

    # --- fire behaviour
    f["area_km2"] = s.area_km2
    f["n_det_pass"] = s.n_det_pass
    f["frp_pass_mw"] = s.frp_pass_mw
    f["frp_mean_mw"] = s.frp_pass_mw / s.n_det_pass.clip(lower=1)
    f["n_det_cum"] = s.n_det_cum
    # pass_id = floor((UTC hours + 6) / 12): day overpass (~08 UTC, ~13:30 local) -> odd, night (~20 UTC) -> even
    f["is_night"] = ((s.pass_id % 2) == 0).astype(float)
    # growth over the previous 24 h of the same fire (snapshot 2 passes earlier or the latest before it)
    prev = s[["fire_id", "pass_id", "area_km2"]].sort_values("pass_id")
    look = prev[["fire_id", "pass_id"]].assign(pass_id=lambda x: x.pass_id - 2, row=prev.index)
    m = pd.merge_asof(look.sort_values("pass_id"), prev.sort_values("pass_id").rename(columns={"area_km2": "a_prev"}),
                      on="pass_id", by="fire_id", direction="backward").set_index("row")
    f["growth_24h_km2"] = (s.area_km2 - m.a_prev.reindex(s.index)).fillna(s.area_km2)

    # --- spatial history (any fire id), detections at or before the pass only
    age = np.full(len(s), np.nan)
    r = int(np.ceil(NEAR_KM / CELL_KM))
    for i, row in enumerate(s.itertuples()):
        pts = pass_cells.get((row.fire_id, row.pass_id), [(row.lat, row.lon)]) if pass_cells else [(row.lat, row.lon)]
        first = row.pass_id
        for la, lo in pts:
            cy, cx = int(np.floor(la / DLAT)), int(np.floor(lo / DLON))
            for dy in range(-r, r + 1):
                for dx in range(-r, r + 1):
                    lst = ctx.cell_passes.get((cy + dy, cx + dx))
                    if lst:

                        j = bisect.bisect_left(lst, row.pass_id - HISTORY_PASSES)
                        if j < len(lst) and lst[j] <= row.pass_id:
                            first = min(first, lst[j])
        age[i] = (row.pass_id - first) * 12
    f["age_nearby_h"] = age
    for col, back in [("n_det_5km_24h", 2), ("n_det_5km_7d", 14)]:
        cnt = np.zeros(len(s))
        for p, g in s.groupby("pass_id"):
            lo, hi = np.searchsorted(ctx.passes, [p - back, p + 1])
            if hi > lo:
                tree = BallTree(ctx.rad[lo:hi], metric="haversine")
                cnt[g.index] = tree.query_radius(np.radians(g[["lat", "lon"]].to_numpy()), r=5 / R_KM, count_only=True)
        f[col] = cnt

    # --- weather and FWI of the previous day
    dates = [pass_date(p) - pd.Timedelta(days=1) for p in s.pass_id]
    wcells = [power_cell(a, b) for a, b in zip(s.lat, s.lon)]
    wcols = {"t2m": "T2M", "t2m_max": "T2M_MAX", "rh2m": "RH2M", "ws10m_kmh": "WS10M", "ws10m_max_kmh": "WS10M_MAX",
             "precip_mm": "PRECTOTCORR", "days_since_rain": "days_since_rain", "soil_wet_top": "GWETTOP",
             "soil_wet_root": "GWETROOT", "cloud_amt": "CLOUD_AMT", "wd": "WD10M"}
    vals = {k: np.full(len(s), np.nan) for k in wcols}
    fw = {k: np.full(len(s), np.nan) for k in FWI_FEATURES}
    age = np.full(len(s), np.nan)
    for i, (c, d) in enumerate(zip(wcells, dates)):
        df = ctx.weather.get(c)
        row, a = weather_on_or_before(df, d)
        if row is not None:
            age[i] = a
            for k, col in wcols.items():
                vals[k][i] = row[col]
        fdf = ctx.fwi.get(c)
        if fdf is not None and d in fdf.index:
            for k in FWI_FEATURES:
                fw[k][i] = fdf.at[d, k]
    for k in ["t2m", "t2m_max", "rh2m", "precip_mm", "days_since_rain", "soil_wet_top", "soil_wet_root", "cloud_amt"]:
        f[k] = vals[k]
    f["ws10m_kmh"] = vals["ws10m_kmh"] * 3.6
    f["ws10m_max_kmh"] = vals["ws10m_max_kmh"] * 3.6
    f["wd_sin"], f["wd_cos"] = np.sin(np.radians(vals["wd"])), np.cos(np.radians(vals["wd"]))
    es = 0.6108 * np.exp(17.27 * f.t2m / (f.t2m + 237.3))
    f["vpd_kpa"] = es * (1 - f.rh2m / 100)
    for k in FWI_FEATURES:
        f[k] = fw[k]

    # --- terrain (3 x 3 cells around the centre) and land cover around the centre (~2 km: 5 x 5 cells)
    rr, cc = cell_index(s.lat, s.lon)

    def mean_window(arr, half, nodata=None, scale=1.0):
        acc, cnt = np.zeros(len(s)), np.zeros(len(s))
        for dy in range(-half, half + 1):
            for dx in range(-half, half + 1):
                v = arr[np.clip(rr + dy, 0, NROW - 1), np.clip(cc + dx, 0, NCOL - 1)].astype(float)
                ok = np.ones(len(s), bool) if nodata is None else v != nodata
                acc += np.where(ok, v, 0)
                cnt += ok
        return np.where(cnt > 0, acc / np.maximum(cnt, 1), np.nan) * scale

    t = ctx.terrain
    f["elevation_m"] = mean_window(t["elevation"], 1, nodata=-32768)
    f["slope_deg"] = mean_window(t["slope_x2"], 1, nodata=255, scale=0.5)
    f["aspect_sin"] = mean_window(t["aspect_sin_x100"], 1, nodata=-128, scale=0.01)
    f["aspect_cos"] = mean_window(t["aspect_cos_x100"], 1, nodata=-128, scale=0.01)
    f["tpi_m"] = mean_window(t["tpi"], 1, nodata=-32768)
    for gi, g in enumerate(GROUPS):
        f[f"lcfrac_{g}"] = s[f"lcfrac_{g}"]
        f[f"lc2km_{g}"] = mean_window(ctx.lc[gi], 2)
    mon = np.array([d.month for d in dates])
    f["month_sin"], f["month_cos"] = np.sin(2 * np.pi * mon / 12), np.cos(2 * np.pi * mon / 12)
    out = f[FEATURES]
    out.attrs["weather_age_days"] = age            # 0 = previous day (normal); 1-3 = older day (data delay)
    return out


MAX_WEATHER_LAG_DAYS = 3


def weather_on_or_before(df, d, max_lag=MAX_WEATHER_LAG_DAYS):
    """Weather row for day d (the previous day of the snapshot). If POWER has not published d yet, use the latest
    published day up to max_lag days earlier. Returns (row, age_days) or (None, nan). Never uses later days."""
    if df is None:
        return None, np.nan
    for lag in range(max_lag + 1):
        day = d - pd.Timedelta(days=lag)
        if day in df.index and not pd.isna(df.at[day, "T2M"]):
            return df.loc[day], lag
    return None, np.nan


# ------------------------------------------------------------- checks ----

def lookahead_check(snaps, det, ctx_full, pass_cells, n=200, seed=1):
    """Rebuild features for random snapshots using ONLY detections up to their pass and weather/FWI
    before their date; features must be identical."""
    rng = np.random.default_rng(seed)
    idx = rng.choice(len(snaps), size=min(n, len(snaps)), replace=False)
    full = build_features_v2(snaps.iloc[idx], ctx_full, pass_cells).reset_index(drop=True)
    bad = []
    for j, i in enumerate(idx):
        s = snaps.iloc[[i]]
        p = int(s.pass_id.iloc[0])
        cut = Context.__new__(Context)
        keep = det[det.pass_id <= p]
        cut.det, cut.passes = keep, keep.pass_id.to_numpy()
        cut.rad = np.radians(keep[["lat", "lon"]].to_numpy())
        cut.cell_passes = {k: [x for x in v if x <= p] for k, v in ctx_full.cell_passes.items()}
        cut.lc, cut.terrain = ctx_full.lc, ctx_full.terrain
        lim = pass_date(p)
        cut.weather = {k: v[v.index < lim] for k, v in ctx_full.weather.items()}
        cut.fwi = {k: v[v.index < lim] for k, v in ctx_full.fwi.items()}
        one = build_features_v2(s, cut, pass_cells).iloc[0]
        a, b = full.iloc[j], one
        same = all((np.isnan(a[c]) and np.isnan(b[c])) or np.isclose(a[c], b[c]) for c in FEATURES
                   if c != "growth_24h_km2")
        if not same:
            bad.append(i)
    return len(idx), bad


def main():
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    if not (OUT / "fwi_daily.pkl").exists():
        build_fwi_cache()
    snaps = pd.read_csv(ROOT / "data" / "v2" / "labels" / "snapshots.csv.gz", parse_dates=["date"])
    det = pd.read_csv(ROOT / "data" / "v2" / "tracking" / "detections.csv",
                      usecols=["lat", "lon", "pass_id", "frp", "fire_id_at_detection"])
    from labels_v2 import resolve_ids
    det["fire_id_resolved"] = resolve_ids(det, pd.read_csv(ROOT / "data" / "v2" / "tracking" / "merges.csv"))
    pass_cells = {k: list(zip(g.lat, g.lon)) for k, g in det.groupby(["fire_id_resolved", "pass_id"])}
    ctx = Context(det)
    print(f"context loaded ({time.time() - t0:.0f}s): {len(ctx.weather)} weather cells, {len(ctx.fwi)} FWI cells", flush=True)

    feats = build_features_v2(snaps, ctx, pass_cells)
    labels = final_labels(snaps)
    keep = ["fire_id", "pass_id", "date", "year", "month", "lat", "lon", "province", "fire_type",
            "new_area_km2", "shift_dx_km", "shift_dy_km", "new_sx_km", "new_sy_km", "new_rho"]
    out = pd.concat([snaps[keep].reset_index(drop=True), labels.reset_index(drop=True), feats], axis=1)
    out.to_csv(OUT / "features.csv.gz", index=False)
    print(f"Saved {OUT / 'features.csv.gz'}: {len(out):,} rows ({time.time() - t0:.0f}s)")

    pk = out[out.province != "outside_pakistan"]
    print("\nMissing share per feature (Pakistan snapshots):")
    print(pk[FEATURES].isna().mean().map("{:.2%}".format).to_string())
    print("\nFeature summary (Pakistan):")
    print(pk[FEATURES].describe().T[["mean", "min", "50%", "max"]].round(2).to_string())
    sample = snaps[snaps.province != "outside_pakistan"].reset_index(drop=True)
    n, bad = lookahead_check(sample, det, ctx, pass_cells)
    print(f"\nLook-ahead check: {n} random Pakistan snapshots rebuilt with all later data removed -> "
          f"{n - len(bad)} identical, {len(bad)} different")


if __name__ == "__main__":
    main()
