"""
fire_hazard.py - hazard rating of a tracked fire, independent of the prediction models.

    from fire_hazard import calculate_hazard
    result = calculate_hazard({"fire": fire_row, "detections": detection_rows})

INPUT (the tracker's own output, no new format):
  fire_event["fire"]       : one row of the tracker's fire table (tracking.summarise() / fires.csv) as a dict,
                             including "fire_final" (its index). Used fields: fire_final, lat, lon, last_pass,
                             n_passes, frp_sum, area_km2, duration_h, lc_forest, lc_shrub_grass, lc_crop,
                             lc_urban, lc_bare_other, lc_water, fire_type
  fire_event["detections"] : optional - that fire's rows of the tracker's detection table (dicts with at least
                             "pass_id" and "frp"); used for the FRP of the latest pass
  environment              : optional dict {t2m_max, ws10m_kmh, rh2m, soil_wet_top, slope_deg}; anything not
                             given is looked up in the LOCAL cache (POWER daily, previous day; terrain grid).
                             No network calls.
METHODOLOGY: config/hazard_methodology.json (anchors, fuel values, weights, cutoffs). Editing it changes the
hazard rating without touching or retraining any prediction model. The persistence, expansion and
additional-area models are NOT used, and no population/infrastructure data is used: the score describes the
hazard posed by the fire itself. It is a relative index, not a probability.
"""
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).parent
METHOD_FILE = ROOT / "config" / "hazard_methodology.json"
POWER_DAILY_DIR = ROOT / "data" / "raw_v2" / "power_daily"
POWER_LIVE_DIR = ROOT / "data" / "raw_v2" / "power_live"     # recent weather from data_client_v2.refresh_live_weather
MAX_WEATHER_LAG_DAYS = 3
TERRAIN_FILE = ROOT / "data" / "v2" / "static" / "terrain_grid.npz"
EPOCH = pd.Timestamp("2000-01-01")
RATINGS = ["Low", "Moderate", "High", "Very High", "Extreme"]
LC = ["forest", "shrub_grass", "crop", "urban", "bare_other", "water"]
PILLARS = {
    "fire_behaviour": ["frp_mw", "area_km2", "duration_h"],
    "weather": ["temperature_c", "wind_kmh", "humidity_pct", "soil_moisture"],
    "terrain_fuel": ["slope_deg", "fuel_type", "vegetation_pct"],
}
FACTORS = [f for cols in PILLARS.values() for f in cols]
ENV_KEYS = ["t2m_max", "ws10m_kmh", "rh2m", "soil_wet_top", "slope_deg"]

# ---- input contract (validated before any calculation)
STRUCTURAL_FIELDS = ["fire_final", "lat", "lon", "last_pass"]            # required, None not allowed
FACTOR_FIELDS = ["area_km2", "duration_h"] + [f"lc_{g}" for g in LC]     # required keys; None -> missing factor
FRP_FALLBACK_FIELDS = ["frp_sum", "n_passes"]                            # required only without detections
DETECTION_FIELDS = ["pass_id", "frp"]                                    # required in each detection row
# Optional / ignored: fire_type, province, satellites and any other tracker fields.
NUMERIC_FIRE_FIELDS = ["lat", "lon", "last_pass"] + FACTOR_FIELDS + FRP_FALLBACK_FIELDS


def validate_fires(fires, detections=None, fire_final_from_index=False):
    """
    Check the tracker fire rows (+ detections) before scoring. Raises ValueError naming every problem:
      - required fields that are missing (STRUCTURAL + FACTOR fields; frp_sum/n_passes when no detections)
      - None/NaN in a structural field (fire_final, lat, lon, last_pass)
      - detection rows missing pass_id/frp, or a None pass_id
    None in a factor field is allowed: that factor is reported as missing (existing missing-value handling).
    """
    problems = []
    required = STRUCTURAL_FIELDS + FACTOR_FIELDS + ([] if detections is not None else FRP_FALLBACK_FIELDS)
    if fire_final_from_index:
        required = [c for c in required if c != "fire_final"]
    missing = [c for c in required if c not in fires.columns]
    if missing:
        problems.append(f"missing required fire fields: {missing}")
    nulls = [c for c in STRUCTURAL_FIELDS if c in fires.columns and fires[c].isna().any()]
    if nulls:
        problems.append(f"None/NaN not allowed in fire fields: {nulls}")
    if detections is not None:
        dmiss = [c for c in DETECTION_FIELDS if c not in detections.columns]
        if dmiss:
            problems.append(f"missing required detection fields: {dmiss}")
        elif detections["pass_id"].isna().any():
            problems.append("None/NaN not allowed in detection field: ['pass_id']")
    if problems:
        raise ValueError("; ".join(problems))


def load_method(path=METHOD_FILE):
    return json.loads(Path(path).read_text())


_METHOD = None


def default_method():
    global _METHOD
    if _METHOD is None:
        _METHOD = load_method()
    return _METHOD


def pass_to_date(p):
    """Calendar date (UTC) of a tracker pass index."""
    return (EPOCH + pd.Timedelta(hours=12 * int(p))).normalize()


# ------------------------------------------------------------------ environment ----

class EnvironmentLookup:
    """Local-cache lookup of the environmental inputs (no network). Loads lazily, once."""

    def __init__(self, power_dir=POWER_DAILY_DIR, terrain_file=TERRAIN_FILE, live_dir=POWER_LIVE_DIR):
        self.power_dir = Path(power_dir)
        self.live_dir = Path(live_dir)
        self._cells = {}
        t = np.load(terrain_file)
        self.slope_x2 = t["slope_x2"]
        w, s, e, n, cpd = t["grid"]
        self.grid = (float(w), float(s), float(e), float(n), int(cpd))

    @staticmethod
    def cell(lat, lon):
        return (round(math.floor(lat / 0.5) * 0.5 + 0.25, 2), round(math.floor(lon / 0.5) * 0.5 + 0.25, 2))

    def _weather(self, key):
        if key not in self._cells:
            name = f"power_{key[0]:.2f}_{key[1]:.2f}.json"
            parts = []
            for folder in (self.power_dir, self.live_dir):          # historical first, then the live store
                f = folder / name
                if f.exists():
                    p = json.loads(f.read_text())["properties"]["parameter"]
                    df = pd.DataFrame({k: p[k] for k in ["T2M_MAX", "WS10M", "RH2M", "GWETTOP"]})
                    df.index = pd.to_datetime(df.index, format="%Y%m%d")
                    parts.append(df.replace(-999.0, np.nan).dropna(how="all"))
            if not parts:
                self._cells[key] = None
            else:
                df = pd.concat(parts)
                self._cells[key] = df[~df.index.duplicated(keep="last")].sort_index()
        return self._cells[key]

    def slope(self, lat, lon):
        w, s, e, n, cpd = self.grid
        r = int(np.clip(math.floor((n - lat) * cpd), 0, self.slope_x2.shape[0] - 1))
        c = int(np.clip(math.floor((lon - w) * cpd), 0, self.slope_x2.shape[1] - 1))
        win = self.slope_x2[max(r - 1, 0):r + 2, max(c - 1, 0):c + 2].astype(float)
        win = win[win != 255]
        return float(win.mean() / 2) if win.size else np.nan

    def get(self, lat, lon, date):
        """Previous calendar day's weather for the 0.5-degree cell; slope from the terrain grid."""
        out = dict.fromkeys(ENV_KEYS, np.nan)
        df = self._weather(self.cell(lat, lon))
        prev = pd.Timestamp(date).normalize() - pd.Timedelta(days=1)
        used, age = prev, np.nan
        if df is not None:
            for lag in range(MAX_WEATHER_LAG_DAYS + 1):            # previous day, else latest published day <= 3 days older
                day = prev - pd.Timedelta(days=lag)
                if day in df.index and not pd.isna(df.at[day, "T2M_MAX"]):
                    r = df.loc[day]
                    out.update({"t2m_max": r.T2M_MAX, "ws10m_kmh": r.WS10M * 3.6, "rh2m": r.RH2M, "soil_wet_top": r.GWETTOP})
                    used, age = day, lag
                    break
        out["slope_deg"] = self.slope(lat, lon)
        out["environment_date"] = str(used.date())
        out["weather_age_days"] = age
        return out


_LOOKUP = None


def default_lookup():
    global _LOOKUP
    if _LOOKUP is None:
        _LOOKUP = EnvironmentLookup()
    return _LOOKUP


# ------------------------------------------------------------------ scoring ----

def _log_scale(v, lo, hi):
    return np.clip((np.log10(np.maximum(v, 1e-9)) - math.log10(lo)) / (math.log10(hi) - math.log10(lo)), 0, 1)


def _lin(v, lo, hi):
    return np.clip((v - lo) / (hi - lo), 0, 1)


def factor_values(fires, detections=None):
    """Raw hazard factor values from tracker fire rows (+ optional detections). Environment added later."""
    f = fires.copy()
    out = pd.DataFrame(index=f.index)
    frp = f.frp_sum / f.n_passes.clip(lower=1)                       # fallback: mean FRP per pass
    if detections is not None and len(detections):
        # FRP summed over the fire's detections at its latest pass, matched on (fire, pass)
        latest = detections.groupby(["fire_final", "pass_id"]).frp.sum(min_count=1)   # all-None frp -> NaN
        key = pd.MultiIndex.from_arrays([f.fire_final.astype(int), f.last_pass.astype(int)])
        frp = pd.Series(latest.reindex(key).to_numpy(), index=f.index).fillna(frp)
    out["frp_mw"] = frp.to_numpy()
    out["area_km2"] = f.area_km2.to_numpy()
    out["duration_h"] = f.duration_h.to_numpy()
    out["vegetation_pct"] = (f.lc_forest + f.lc_shrub_grass).to_numpy()
    return out


def factor_scores(v, method):
    a = method["anchors"]
    s = pd.DataFrame(index=v.index)
    s["frp_mw"] = _log_scale(v.frp_mw, *a["frp_mw"])
    s["area_km2"] = _log_scale(v.area_km2, *a["area_km2"])
    s["duration_h"] = _lin(v.duration_h, *a["duration_h"])
    s["temperature_c"] = _lin(v.temperature_c, *a["temperature_c"])
    s["wind_kmh"] = _lin(v.wind_kmh, *a["wind_kmh"])
    s["humidity_pct"] = 1 - _lin(v.humidity_pct, *a["humidity_pct"])
    s["soil_moisture"] = 1 - np.clip(v.soil_moisture, 0, 1)
    cap = math.radians(a["slope_deg_cap"])
    s["slope_deg"] = np.tan(np.radians(np.minimum(v.slope_deg, a["slope_deg_cap"]))) ** 2 / math.tan(cap) ** 2
    s["fuel_type"] = v.fuel_type
    s["vegetation_pct"] = np.clip(v.vegetation_pct / 100, 0, 1)
    for c in FACTORS:
        s.loc[v[c].isna(), c] = np.nan
    return s[FACTORS]


def pillar_scores(s):
    return pd.DataFrame({p: s[cols].mean(axis=1, skipna=True) for p, cols in PILLARS.items()})


def aggregate(P, weights, how="arith"):
    w = np.array([weights[p] for p in PILLARS], float)
    X = P[list(PILLARS)].to_numpy()
    ok = ~np.isnan(X)
    if how == "arith":
        return 100 * np.nansum(X * w, axis=1) / np.maximum((w * ok).sum(axis=1), 1e-12)
    return 100 * np.exp(np.nansum(w * np.log(np.where(ok, X, 1) + 0.01) * ok, axis=1) / np.maximum((w * ok).sum(axis=1), 1e-12))


def calculate_hazard_batch(fires, detections=None, environment=None, method=None, lookup=None):
    """
    fires       : DataFrame of tracker fire rows (must include fire_final)
    detections  : optional DataFrame of tracker detection rows (fire_final, pass_id, frp)
    environment : optional DataFrame aligned with fires (columns from ENV_KEYS); missing values are
                  looked up in the local cache
    Returns a DataFrame with one result row per fire (same index as fires).
    """
    method = method or default_method()
    fires = fires.copy()
    validate_fires(fires, detections, fire_final_from_index="fire_final" not in fires)
    if "fire_final" not in fires:
        fires["fire_final"] = fires.index
    for c in FRP_FALLBACK_FIELDS:              # optional when detections are supplied
        if c not in fires:
            fires[c] = np.nan
    for c in NUMERIC_FIRE_FIELDS:              # None -> NaN (missing factor); numbers unchanged
        fires[c] = pd.to_numeric(fires[c], errors="coerce")
    if detections is not None:
        detections = detections.copy()
        if "fire_final" not in detections:
            raise ValueError("missing required detection fields: ['fire_final']")
        detections["frp"] = pd.to_numeric(detections["frp"], errors="coerce")
    v = factor_values(fires, detections)
    env = pd.DataFrame(index=fires.index, columns=ENV_KEYS, dtype=float)
    if environment is not None:
        env.update(environment.reindex(fires.index)[[c for c in ENV_KEYS if c in environment]])
    env_date = pd.Series([str((pass_to_date(p) - pd.Timedelta(days=1)).date()) for p in fires.last_pass], index=fires.index)
    w_age = pd.Series(0.0 if environment is not None else np.nan, index=fires.index)
    need = env.isna().any(axis=1)
    if need.any():
        lk = lookup or default_lookup()
        for i in fires.index[need]:
            got = lk.get(fires.at[i, "lat"], fires.at[i, "lon"], pass_to_date(fires.at[i, "last_pass"]))
            for k in ENV_KEYS:
                if pd.isna(env.at[i, k]):
                    env.at[i, k] = got[k]
            env_date.at[i] = got["environment_date"]
            w_age.at[i] = got["weather_age_days"]
    v["temperature_c"] = env.t2m_max.astype(float)
    v["wind_kmh"] = env.ws10m_kmh.astype(float)
    v["humidity_pct"] = env.rh2m.astype(float)
    v["soil_moisture"] = env.soil_wet_top.astype(float)
    v["slope_deg"] = env.slope_deg.astype(float)
    fuel = method["fuel_values"]
    v["fuel_type"] = sum(fires[f"lc_{g}"].astype(float) / 100 * fuel[g] for g in LC)

    s = factor_scores(v, method)
    P = pillar_scores(s)
    score = np.round(aggregate(P, method["pillar_weights"], method["aggregation"])).astype(int)
    rating = np.array(RATINGS)[np.searchsorted(method["cutoffs"], score, side="right")]
    # contribution of each factor (points of the 0-100 score), for hazard_top_factors
    w = np.array([method["pillar_weights"][p] for p in PILLARS])
    wsum = (w * P.notna().to_numpy()).sum(axis=1)
    contrib = pd.DataFrame(index=fires.index)
    for (pname, cols), wp in zip(PILLARS.items(), w):
        n_ok = s[cols].notna().sum(axis=1).clip(lower=1)
        for c in cols:
            contrib[c] = 100 * wp / np.maximum(wsum, 1e-12) * s[c].fillna(0) / n_ok

    res = pd.DataFrame(index=fires.index)
    res["fire_id"] = fires.fire_final.astype(int)
    res["hazard_score"] = score
    res["hazard_rating"] = rating
    res["hazard_score_kind"] = "relative_index_not_probability"
    res["hazard_weighting"] = method["hazard_weighting"]
    for p in PILLARS:
        res[f"hazard_pillar_{p}"] = P[p].round(4)
    for c in FACTORS:
        res[f"hf_{c}_value"] = v[c].round(4)
        res[f"hf_{c}_score"] = s[c].round(4)
    res["hazard_top_factors"] = contrib.apply(lambda r: ", ".join(r.sort_values(ascending=False).index[:3]), axis=1)
    miss = s.isna()
    res["hazard_missing_factors"] = miss.apply(lambda r: ", ".join(r.index[r]), axis=1)
    res["environment_date"] = env_date
    res["weather_age_days"] = w_age
    res["data_quality"] = np.where(miss.any(axis=1), "partial", np.where(w_age.fillna(0) > 0, "stale_weather", "ok"))
    return res


def _clean(x):
    if isinstance(x, (np.integer,)):
        return int(x)
    if isinstance(x, (np.floating, float)):
        return None if math.isnan(x) else float(x)
    return x


def calculate_hazard(fire_event, environment=None, method=None, lookup=None):
    """
    Hazard rating for ONE tracked fire. Returns a flat, JSON-safe dict (NaN -> None).
    Raises ValueError if required fields are missing (see validate_fires); frp_sum/n_passes are only required
    when no detections are supplied.
    """
    if not isinstance(fire_event, dict) or not isinstance(fire_event.get("fire"), dict):
        raise ValueError("fire_event must be a dict with a 'fire' dict (and optional 'detections' list)")
    fire = dict(fire_event["fire"])
    if "fire_final" not in fire:
        raise ValueError("missing required fire fields: ['fire_final']")
    fires = pd.DataFrame([fire])
    dets = fire_event.get("detections")
    dets = pd.DataFrame(list(dets)) if dets is not None and len(dets) else None
    if dets is not None and "fire_final" not in dets:
        dets["fire_final"] = fire["fire_final"]          # detections belong to this fire
    env = pd.DataFrame([environment]) if environment else None
    row = calculate_hazard_batch(fires, dets, env, method, lookup).iloc[0]
    return {k: _clean(v) for k, v in row.items()}
