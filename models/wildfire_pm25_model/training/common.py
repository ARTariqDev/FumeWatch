"""Shared pieces for cross-validation, final training and evaluation: feature list, data loading, weights,
metrics and model definitions (baselines + Random Forest / XGBoost / LightGBM)."""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from config.settings import DATA, HORIZON_H, OPERATIONAL_RADIUS_KM, SEED, TEST_START  # noqa: E402

FIRE = ["n_det", "n_passes", "frp_sum", "area_km2", "duration_h", "max_gap_passes", "merges_in", "frp_pass",
        "n_det_pass", "lc_forest", "lc_shrub_grass", "lc_crop", "lc_urban", "lc_bare_other",
        "fire_crop", "fire_wildland", "fire_other"]
TIME = ["hour_utc", "doy_sin", "doy_cos"]
GEOMETRY = ["distance_km", "dx_km", "dy_km", "downwind_km_past24", "crosswind_km_past24", "downwind_km_fc24",
            "crosswind_km_fc24"]
PM_PAST = ["pm25_t", "pm25_tm24", "pm25_mean24", "pm25_change_prev24", "nbr_pm25_t", "nbr_pm25_change_prev24",
           "nbr_n_sensors"]
CONTEXT = ["fires_n_25km", "fires_n_50km", "fires_n_100km", "fires_frp_25km", "fires_frp_50km", "fires_frp_100km",
           "fires_n_upwind_100km", "fires_frp_upwind_100km"]
WEATHER = ["t2m_now", "rh_now", "ws_now", "u_now", "v_now", "blh_now", "precip_past24", "blh_mean_past24",
           "blh_min_past24", "rh_mean_past24", "u_past24", "v_past24", "t2m_fc24", "rh_fc24", "rh_max_fc24", "ws_fc24",
           "u_fc24", "v_fc24", "precip_fc24", "t2m_change_fc", "rh_change_fc", "ws_change_fc"]
STATIC = ["sensor_lc_forest", "sensor_lc_shrub_grass", "sensor_lc_crop", "sensor_lc_urban", "sensor_lc_bare_other",
          "sensor_lc_water", "sensor_urban_5km", "sensor_elev_m", "sensor_tpi_m", "fire_elev_m", "elev_diff_m"]
NETWORK = ["net_airgradient", "net_hawanama", "net_other"]
GROUPS = dict(fire=FIRE, time=TIME, geometry_wind=GEOMETRY, pm25_past=PM_PAST, fire_context=CONTEXT,
              weather=WEATHER, static=STATIC, network=NETWORK)
FEATURES = [f for g in GROUPS.values() for f in g]
TARGET = "delta_pm25"
MIN_EFFECTIVE = 300            # subsets with fewer independent sensor-hours are flagged "insufficient"


def load():
    d = pd.read_csv(DATA / "processed/features.csv.gz")
    d["t"] = pd.to_datetime(d.t, utc=True)
    for c in ("crop", "wildland", "other"):
        d[f"fire_{c}"] = (d.fire_class == c).astype(int)
    d["net_airgradient"] = (d.provider == "AirGradient").astype(int)
    d["net_hawanama"] = (d.provider == "Hawanama").astype(int)
    d["net_other"] = (~d.provider.isin(["AirGradient", "Hawanama"])).astype(int)
    d["network"] = np.where(d.provider.isin(["AirGradient", "Hawanama"]), d.provider, "Other (AirNow/Clarity)")
    d["in_25km"] = d.distance_km <= OPERATIONAL_RADIUS_KM
    end = d.t + pd.Timedelta(hours=HORIZON_H)
    d["period"] = np.where(d.t >= TEST_START, "test", np.where(end < TEST_START, "dev", "gap"))
    return d


def eval_weights(x):
    """1 / number of pairs sharing the same sensor reading (sensor, t) WITHIN the evaluated subset"""
    return 1.0 / x.groupby(["sensor_id", "t"]).sensor_id.transform("size")


def metrics(y, p, w):
    y, p, w = np.asarray(y, float), np.asarray(p, float), np.asarray(w, float)
    e = p - y
    ybar = np.average(y, weights=w)
    return dict(mae=np.average(np.abs(e), weights=w), rmse=np.sqrt(np.average(e ** 2, weights=w)),
                r2=1 - np.average(e ** 2, weights=w) / np.average((y - ybar) ** 2, weights=w),
                bias=np.average(e, weights=w))


def subset_report(d, pred_cols, by=None):
    """weighted metrics for each prediction column, optionally per group; weights recomputed per subset"""
    rows = []
    groups = [("all", d)] if by is None else list(d.groupby(by))
    for g, x in groups:
        w = eval_weights(x)
        eff = x.groupby(["sensor_id", "t"]).ngroups
        for c in pred_cols:
            m = metrics(x[TARGET], x[c], w)
            rows.append(dict(group=g, model=c, pairs=len(x), sensor_hours=eff,
                             flag="" if eff >= MIN_EFFECTIVE else "insufficient", **m))
    return pd.DataFrame(rows)


# ------------------------------------------------------------------ models
class ZeroBaseline:
    name = "baseline_zero"

    def fit(self, X, y, w, meta):
        return self

    def predict(self, X, meta):
        return np.zeros(len(X))


class ClimatologyBaseline:
    """weighted mean change by calendar month x day/night pass, learned on the training fold"""
    name = "baseline_month_hour"

    def _key(self, meta):
        return meta.t.dt.month.astype(str) + "_" + (meta.hour_utc.between(3, 14)).astype(str)

    def fit(self, X, y, w, meta):
        k = self._key(meta)
        df = pd.DataFrame(dict(k=k, yw=y * w, w=w))
        g = df.groupby("k").sum()
        self.table = (g.yw / g.w).to_dict()
        self.overall = float(np.average(y, weights=w))
        return self

    def predict(self, X, meta):
        return self._key(meta).map(self.table).fillna(self.overall).to_numpy()


class RidgeBaseline:
    """ridge on current/recent PM2.5 and weather; missing values -> training median + missing indicator"""
    name = "baseline_ridge"
    cols = PM_PAST + WEATHER

    def fit(self, X, y, w, meta):
        from sklearn.linear_model import Ridge
        x = X[self.cols]
        self.med = x.median()
        z = self._prep(x)
        self.mu, self.sd = z.mean(), z.std().replace(0, 1)
        self.m = Ridge(alpha=10.0).fit((z - self.mu) / self.sd, y, sample_weight=w)
        return self

    def _prep(self, x):
        ind = x.isna().astype(float).add_suffix("_missing")
        return pd.concat([x.fillna(self.med), ind], axis=1)

    def predict(self, X, meta):
        return self.m.predict((self._prep(X[self.cols]) - self.mu) / self.sd)


class TreeModel:
    def __init__(self, kind, params):
        self.kind, self.params = kind, params
        self.name = kind + "_" + "_".join(f"{k}{v}" for k, v in params.items())

    def fit(self, X, y, w, meta):
        p = dict(self.params)
        if self.kind == "rf":
            from sklearn.ensemble import RandomForestRegressor
            self.m = RandomForestRegressor(random_state=SEED, n_jobs=4, **p)
        elif self.kind == "xgb":
            from xgboost import XGBRegressor
            self.m = XGBRegressor(random_state=SEED, n_jobs=4, tree_method="hist", subsample=0.8,
                                  colsample_bytree=0.8, **p)
        elif self.kind == "lgbm":
            from lightgbm import LGBMRegressor
            self.m = LGBMRegressor(random_state=SEED, n_jobs=4, subsample=0.8, subsample_freq=1,
                                   colsample_bytree=0.8, verbose=-1, **p)
        self.m.fit(X[self.features], y, sample_weight=w)
        return self

    features = FEATURES

    def predict(self, X, meta):
        return self.m.predict(X[self.features])


def candidates():
    """small, fixed hyper-parameter grids; the winner is chosen by cross-validation only"""
    out = [ZeroBaseline(), ClimatologyBaseline(), RidgeBaseline()]
    for leaf in (20, 100):
        out.append(TreeModel("rf", dict(n_estimators=200, min_samples_leaf=leaf, max_features=0.33)))
    for depth, lr, n in ((4, 0.05, 400), (6, 0.03, 600), (8, 0.03, 600)):
        out.append(TreeModel("xgb", dict(max_depth=depth, learning_rate=lr, n_estimators=n, min_child_weight=5)))
    for leaves, lr, n, obj in ((15, 0.05, 400, "regression"), (63, 0.03, 600, "regression"),
                               (31, 0.03, 800, "regression"), (31, 0.03, 800, "huber")):
        out.append(TreeModel("lgbm", dict(num_leaves=leaves, learning_rate=lr, n_estimators=n, min_child_samples=50,
                                          objective=obj)))
    return out
