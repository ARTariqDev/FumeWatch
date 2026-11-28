"""
train_v2.py - Stage 5 (v2) Phase 5.5: train and evaluate the three models (Pakistan primary).

  Model 1  persistence classifier  (y_persist; censored excluded)
  Model 2  expansion classifier    (y_expand;  censored excluded)
  Model 3  additional area (statistical first; ML only if clearly better) on expanding snapshots

Splits (no fire in both train and test; snapshots grouped by the fire's 0.5-degree / weekly block, so a
re-started track of the same real fire stays in the same group):
  dev = 2019-2024, test = 2025 (used once).
  event-grouped CV (5 folds) on dev -> model choice, thresholds, calibration
  leave-one-province-out and 1-degree spatial-block CV on dev -> geographic generalisation
  land-cover transfer (train without wildland, test on wildland)
Run: python train_v2.py [section ...]   sections: persist expand model3 fwi cloud supplementary final
"""
import json
import sys
import time
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, log_loss, roc_auc_score
from sklearn.model_selection import GroupKFold, GroupShuffleSplit
from sklearn.preprocessing import StandardScaler

from features_v2 import FEATURES, FWI_FEATURES

ROOT = Path(__file__).parent
FEAT_FILE = ROOT / "data" / "v2" / "features" / "features.csv.gz"
OUT = ROOT / "data" / "v2" / "models"
MODEL_DIR = ROOT / "models_v2"
SEED = 42
TEST_YEAR = 2025
WILD = ["forest", "shrub_grass"]
WEATHER_INDIV = ["t2m", "t2m_max", "rh2m", "vpd_kpa", "ws10m_kmh", "ws10m_max_kmh", "wd_sin", "wd_cos",
                 "precip_mm", "days_since_rain", "soil_wet_top", "soil_wet_root"]
FEATS_NO_FWI = [f for f in FEATURES if f not in FWI_FEATURES]
# Persistence model inputs: no cloud_amt - NASA POWER publishes cloud amount months late, so it is never available
# for live fires (approved 2026-11-15; CV PR-AUC 0.4713 -> 0.4695, 2025 0.4879 -> 0.4878).
PERSIST_FEATS = [f for f in FEATS_NO_FWI if f != "cloud_amt"]
LOGIT_COLS = ["log_area", "log_frp", "log_n5", "age_nearby_h", "vpd_kpa", "ws10m_kmh", "wild_frac", "slope_deg"]
LINES = []


def say(*a):
    s = " ".join(str(x) for x in a)
    print(s, flush=True)
    LINES.append(s)


# ------------------------------------------------------------------ data ----

def load(pakistan_only=True):
    df = pd.read_csv(FEAT_FILE, parse_dates=["date"])
    if pakistan_only:
        df = df[df.province != "outside_pakistan"]
    df = df.reset_index(drop=True)
    # group = block of the fire's FIRST snapshot (0.5 degree x ISO week), shared by all its snapshots
    first = df.sort_values("pass_id").groupby("fire_id").first()
    blk = (np.floor(first.lat / 0.5).astype(int).astype(str) + "_" + np.floor(first.lon / 0.5).astype(int).astype(str)
           + "_" + first.date.dt.isocalendar().year.astype(str) + "w" + first.date.dt.isocalendar().week.astype(str))
    df["group"] = df.fire_id.map(blk)
    deg = np.floor(first.lat).astype(int).astype(str) + "_" + np.floor(first.lon).astype(int).astype(str)
    df["block1deg"] = df.fire_id.map(deg)
    df["wild"] = df.fire_type.isin(WILD)
    df["type_group"] = np.where(df.wild, "wildland", np.where(df.fire_type == "crop", "crop", "other"))
    df["crop_month"] = df.month.isin([4, 5, 10, 11])
    df["size_band"] = pd.cut(df.area_km2, [0, 0.3, 1, 1e9], labels=["<0.3", "0.3-1", ">=1"])
    df["log_area"] = np.log1p(df.area_km2)
    df["log_frp"] = np.log1p(df.frp_pass_mw)
    df["log_n5"] = np.log1p(df.n_det_5km_24h)
    df["wild_frac"] = df.lcfrac_forest + df.lcfrac_shrub_grass
    df["prev_active"] = ((df.n_det_5km_24h - df.n_det_pass) > 0).astype(float)
    return df


# --------------------------------------------------------------- metrics ----

def ece(y, p, bins=15):
    q = np.quantile(p, np.linspace(0, 1, bins + 1))
    idx = np.clip(np.searchsorted(q, p, side="right") - 1, 0, bins - 1)
    e = 0.0
    for b in range(bins):
        m = idx == b
        if m.any():
            e += m.mean() * abs(y[m].mean() - p[m].mean())
    return e


def thresholds_from(y, p):
    """Max-F1 threshold and the threshold giving recall >= 0.5 (both chosen on dev out-of-fold only)."""
    order = np.argsort(-p)
    ys, ps = y[order], p[order]
    tp = np.cumsum(ys)
    prec = tp / np.arange(1, len(ys) + 1)
    rec = tp / max(ys.sum(), 1)
    f1 = 2 * prec * rec / np.maximum(prec + rec, 1e-12)
    i = int(np.argmax(f1))
    j = int(np.searchsorted(rec, 0.5))
    return {"max_f1": float(ps[i]), "recall50": float(ps[min(j, len(ps) - 1)])}


def clf_metrics(y, p, thr=None, base=None):
    y, p = np.asarray(y, float), np.clip(np.asarray(p, float), 1e-6, 1 - 1e-6)
    out = {"n": int(len(y)), "pos": int(y.sum()), "base_rate": float(y.mean()),
           "pr_auc": float(average_precision_score(y, p)) if y.sum() else np.nan,
           "roc_auc": float(roc_auc_score(y, p)) if 0 < y.sum() < len(y) else np.nan,
           "brier": float(brier_score_loss(y, p)), "log_loss": float(log_loss(y, p, labels=[0, 1])),
           "ece": float(ece(y, p))}
    clim = np.full(len(y), y.mean() if base is None else base)
    out["brier_skill"] = float(1 - out["brier"] / max(brier_score_loss(y, clim), 1e-12))
    k1, k5 = max(1, int(0.01 * len(y))), max(1, int(0.05 * len(y)))
    order = np.argsort(-p)
    out["prec_top1pct"], out["prec_top5pct"] = float(y[order[:k1]].mean()), float(y[order[:k5]].mean())
    if thr:
        for name, t in thr.items():
            pred = p >= t
            tp = (pred & (y == 1)).sum()
            out[f"precision@{name}"] = float(tp / max(pred.sum(), 1))
            out[f"recall@{name}"] = float(tp / max(y.sum(), 1))
            out[f"f1@{name}"] = float(2 * tp / max(pred.sum() + y.sum(), 1))
    return out


def bootstrap_ci(y, p, groups, fn=average_precision_score, reps=200, seed=SEED):
    rng = np.random.default_rng(seed)
    ug, inv = np.unique(groups, return_inverse=True)
    vals = []
    for _ in range(reps):
        pick = rng.integers(0, len(ug), len(ug))
        w = np.bincount(pick, minlength=len(ug))[inv]
        m = w > 0
        if y[m].sum() == 0:
            continue
        vals.append(fn(np.repeat(y[m], w[m]), np.repeat(p[m], w[m])))
    return [float(np.percentile(vals, 2.5)), float(np.percentile(vals, 97.5))] if vals else [np.nan, np.nan]


# ---------------------------------------------------------------- models ----

class Calibrated:
    """Gradient boosting + calibration fitted on held-out groups of the TRAINING data only."""
    def __init__(self, feats, params=None):
        self.feats = feats
        self.params = params or dict(max_iter=300, learning_rate=0.05, max_leaf_nodes=31,
                                     l2_regularization=1.0, early_stopping=False, random_state=SEED)

    def fit(self, df, y):
        tr, ca = next(GroupShuffleSplit(1, test_size=0.2, random_state=SEED).split(df, y, df.group))
        self.model = HistGradientBoostingClassifier(**self.params).fit(df.iloc[tr][self.feats], y[tr])
        raw = self.model.predict_proba(df.iloc[ca][self.feats])[:, 1]
        self.kind = "isotonic" if y[tr].sum() >= 1000 else "sigmoid"
        if self.kind == "isotonic":
            self.cal = IsotonicRegression(out_of_bounds="clip", y_min=1e-4, y_max=1 - 1e-4).fit(raw, y[ca])
        else:
            self.cal = LogisticRegression().fit(np.log(raw / (1 - raw + 1e-12) + 1e-12).reshape(-1, 1), y[ca])
        return self

    def predict(self, df):
        raw = np.clip(self.model.predict_proba(df[self.feats])[:, 1], 1e-6, 1 - 1e-6)
        if self.kind == "isotonic":
            return self.cal.predict(raw)
        return self.cal.predict_proba(np.log(raw / (1 - raw)).reshape(-1, 1))[:, 1]


class Climatology:
    def fit(self, df, y):
        t = pd.DataFrame({"p": df.province.values, "m": df.month.values, "y": y})
        self.rate = t.groupby(["p", "m"]).y.agg(["sum", "size"])
        self.overall = y.mean()
        return self

    def predict(self, df):
        k = pd.MultiIndex.from_arrays([df.province.values, df.month.values])
        r = self.rate.reindex(k)
        # shrink small cells towards the overall rate (20 pseudo-observations)
        return ((r["sum"].fillna(0) + 20 * self.overall) / (r["size"].fillna(0) + 20)).to_numpy()


class Logit:
    def fit(self, df, y):
        self.sc = StandardScaler().fit(df[LOGIT_COLS].fillna(0))
        self.m = LogisticRegression(max_iter=1000).fit(self.sc.transform(df[LOGIT_COLS].fillna(0)), y)
        return self

    def predict(self, df):
        return self.m.predict_proba(self.sc.transform(df[LOGIT_COLS].fillna(0)))[:, 1]


class Rule:
    """'Was active nearby in the previous 24 h' (persistence baseline); scores 0/1 smoothed by training rates."""
    def fit(self, df, y):
        self.r = pd.Series(y).groupby(df.prev_active.values).mean().to_dict()
        return self

    def predict(self, df):
        return df.prev_active.map(self.r).fillna(np.mean(list(self.r.values()))).to_numpy()


# ------------------------------------------------------------ evaluation ----

def oof(df, y, make, splitter, groups):
    p = np.full(len(df), np.nan)
    for tr, te in splitter.split(df, y, groups):
        p[te] = make().fit(df.iloc[tr], y[tr]).predict(df.iloc[te])
    return p


def evaluate_task(name, df, ycol, models, extra=None):
    say(f"\n################ {name} ################")
    use = df[df[ycol].notna()].reset_index(drop=True)
    dev, test = use[use.year < TEST_YEAR].reset_index(drop=True), use[use.year == TEST_YEAR].reset_index(drop=True)
    ydev, ytest = dev[ycol].to_numpy(), test[ycol].to_numpy()
    say(f"dev {len(dev):,} rows ({int(ydev.sum()):,} positives); test 2025 {len(test):,} ({int(ytest.sum()):,})")
    gkf = GroupKFold(5)
    res, oofs = {}, {}
    for mname, make in models.items():
        t0 = time.time()
        p = oof(dev, ydev, make, gkf, dev.group)
        oofs[mname] = p
        thr = thresholds_from(ydev, p)
        cv = clf_metrics(ydev, p, thr)
        fitted = make().fit(dev, ydev)
        pt = fitted.predict(test)
        te = clf_metrics(ytest, pt, thr)
        te["pr_auc_ci95"] = bootstrap_ci(ytest, pt, test.group.to_numpy())
        res[mname] = {"cv": cv, "test2025": te, "thresholds": thr}
        say(f"  {mname:<12} CV PR-AUC {cv['pr_auc']:.3f} | 2025 PR-AUC {te['pr_auc']:.3f} "
            f"[{te['pr_auc_ci95'][0]:.3f}-{te['pr_auc_ci95'][1]:.3f}] | base {te['base_rate']:.4f} | "
            f"Brier skill {te['brier_skill']:.3f} | ECE {te['ece']:.4f} | ({time.time() - t0:.0f}s)")
    table = pd.DataFrame({m: {**{f"cv_{k}": v for k, v in r["cv"].items() if not isinstance(v, list)},
                              **{f"t25_{k}": v for k, v in r["test2025"].items() if not isinstance(v, list)}}
                          for m, r in res.items()}).T
    show = ["cv_pr_auc", "cv_roc_auc", "cv_brier_skill", "cv_ece", "t25_pr_auc", "t25_roc_auc", "t25_brier",
            "t25_brier_skill", "t25_log_loss", "t25_ece", "t25_prec_top1pct", "t25_prec_top5pct",
            "t25_precision@max_f1", "t25_recall@max_f1", "t25_f1@max_f1", "t25_precision@recall50", "t25_recall@recall50"]
    say(table[show].round(4).to_string())
    return res, dev, test, oofs


def breakdown(label, dev, test, y_col, p_dev, p_test):
    say(f"\n-- {label}: PR-AUC (base rate) by group; dev = out-of-fold, 2025 = held-out")
    rows = []
    for col in ["type_group", "province", "crop_month", "size_band"]:
        for g in sorted(set(dev[col].astype(str)) | set(test[col].astype(str))):
            md, mt = dev[col].astype(str) == g, test[col].astype(str) == g
            yd, yt = dev[y_col].to_numpy()[md], test[y_col].to_numpy()[mt]
            rows.append({"by": col, "group": g, "dev_n": int(md.sum()), "dev_pos": int(yd.sum()),
                         "dev_pr_auc": average_precision_score(yd, p_dev[md]) if yd.sum() else np.nan,
                         "dev_base": yd.mean() if len(yd) else np.nan,
                         "t25_pos": int(yt.sum()),
                         "t25_pr_auc": average_precision_score(yt, p_test[mt]) if yt.sum() else np.nan,
                         "t25_base": yt.mean() if len(yt) else np.nan,
                         "flag": "indicative" if min(yd.sum(), yt.sum() if len(yt) else 0) < 30 else ""})
    say(pd.DataFrame(rows).round(4).to_string(index=False))


def geo_tests(name, df, ycol, make):
    say(f"\n-- {name}: geographic generalisation (dev years); PR-AUC vs base rate")
    use = df[(df[ycol].notna()) & (df.year < TEST_YEAR)].reset_index(drop=True)
    y = use[ycol].to_numpy()
    # leave one province out
    prov = use.province.where(~use.province.isin(["Azad Kashmir", "Gilgit Baltistan", "Islamabad"]), "North (AJK+GB+ICT)")
    for g in sorted(prov.unique()):
        te = (prov == g).to_numpy()
        if y[te].sum() < 5:
            say(f"  leave-out {g:<22} skipped ({int(y[te].sum())} positives)")
            continue
        p = make().fit(use[~te], y[~te]).predict(use[te])
        say(f"  leave-out {g:<22} PR-AUC {average_precision_score(y[te], p):.3f} (base {y[te].mean():.4f}, "
            f"{int(y[te].sum())} pos)")
    # 1-degree spatial blocks
    p = oof(use, y, make, GroupKFold(5), use.block1deg)
    say(f"  spatial-block CV (1 degree)   PR-AUC {average_precision_score(y, p):.3f} (base {y.mean():.4f})")
    p2 = oof(use, y, make, GroupKFold(5), use.group)
    say(f"  event-grouped CV (reference)  PR-AUC {average_precision_score(y, p2):.3f}")
    # land-cover transfer
    w = use.wild.to_numpy()
    if y[w].sum() >= 5:
        p = make().fit(use[~w], y[~w]).predict(use[w])
        say(f"  train WITHOUT wildland -> test wildland: PR-AUC {average_precision_score(y[w], p):.3f} "
            f"(base {y[w].mean():.4f}; with wildland in training (CV): {average_precision_score(y[w], p2[w]):.3f})")


# ------------------------------------------------------------- Model 3 ----

def circle_iou(r1, r2, d):
    r1, r2, d = np.asarray(r1), np.asarray(r2), np.asarray(d)
    out = np.zeros_like(d, dtype=float)
    small, big = np.minimum(r1, r2), np.maximum(r1, r2)
    inside = d <= big - small
    out[inside] = (small[inside] / big[inside]) ** 2
    part = (~inside) & (d < r1 + r2)
    a, b, c = r1[part], r2[part], d[part]
    inter = (a ** 2 * np.arccos(np.clip((c ** 2 + a ** 2 - b ** 2) / (2 * c * a), -1, 1)) +
             b ** 2 * np.arccos(np.clip((c ** 2 + b ** 2 - a ** 2) / (2 * c * b), -1, 1)) -
             0.5 * np.sqrt(np.clip((-c + a + b) * (c + a - b) * (c - a + b) * (c + a + b), 0, None)))
    out[part] = inter / (np.pi * a ** 2 + np.pi * b ** 2 - inter)
    return out


def m3_predict(kind, tr, te, q=0.5):
    """Predicted log additional area (km2) for test rows."""
    ytr = np.log(tr.new_area_km2.to_numpy())
    if kind == "global_median":
        return np.full(len(te), np.quantile(ytr, q))
    if kind == "type_median":
        med = pd.Series(ytr).groupby(tr.type_group.values).quantile(q)
        return te.type_group.map(med).fillna(np.quantile(ytr, q)).to_numpy()
    if kind == "last_growth":
        base = m3_predict("type_median", tr, te, q)
        g = te.growth_24h_km2.to_numpy()
        return np.where(g >= 0.5, np.log(np.maximum(g, 0.14)), base)
    if kind == "hgb":
        m = HistGradientBoostingRegressor(loss="quantile", quantile=q, max_iter=200, learning_rate=0.05,
                                          max_leaf_nodes=15, min_samples_leaf=20, random_state=SEED)
        return m.fit(tr[FEATS_NO_FWI], ytr).predict(te[FEATS_NO_FWI])


def m3_shift(kind, tr, te):
    if kind == "stationary":
        return np.zeros(len(te)), np.zeros(len(te))
    if kind == "downwind":
        ux, uy = -tr.wd_sin.to_numpy(), -tr.wd_cos.to_numpy()
        proj = tr.shift_dx_km.to_numpy() * ux + tr.shift_dy_km.to_numpy() * uy
        k = float(np.sum(proj * tr.ws10m_kmh) / np.sum(tr.ws10m_kmh ** 2))
        return k * te.ws10m_kmh.to_numpy() * -te.wd_sin.to_numpy(), k * te.ws10m_kmh.to_numpy() * -te.wd_cos.to_numpy()
    if kind == "hgb":
        out = []
        for t in ["shift_dx_km", "shift_dy_km"]:
            m = HistGradientBoostingRegressor(max_iter=200, learning_rate=0.05, max_leaf_nodes=15,
                                              min_samples_leaf=20, random_state=SEED)
            out.append(m.fit(tr[FEATS_NO_FWI], tr[t]).predict(te[FEATS_NO_FWI]))
        return out[0], out[1]


def m3_scores(te, logpred, lo, hi, sdx, sdy):
    y = np.log(te.new_area_km2.to_numpy())
    a_now = te.area_km2.to_numpy()
    true_add, pred_add = np.exp(y), np.exp(logpred)
    # circle approximation of the total footprint: centre moves by shift * added / total
    c_true = np.column_stack([te.shift_dx_km, te.shift_dy_km]) * (true_add / (a_now + true_add))[:, None]
    c_pred = np.column_stack([sdx, sdy]) * (pred_add / (a_now + pred_add))[:, None]
    d = np.hypot(*(c_true - c_pred).T)
    iou = circle_iou(np.sqrt((a_now + pred_add) / np.pi), np.sqrt((a_now + true_add) / np.pi), d)
    return {"mae_log": float(np.mean(np.abs(logpred - y))), "mae_km2": float(np.mean(np.abs(pred_add - true_add))),
            "rmse_km2": float(np.sqrt(np.mean((pred_add - true_add) ** 2))),
            "coverage_10_90": float(np.mean((y >= lo) & (y <= hi))),
            "shift_error_km": float(np.mean(np.hypot(sdx - te.shift_dx_km, sdy - te.shift_dy_km))),
            "iou_circle": float(np.mean(iou))}


def model3(df):
    say("\n################ Model 3: additional area of expanding fires ################")
    ex = df[df.y_expand == 1].reset_index(drop=True)
    dev, test = ex[ex.year < TEST_YEAR].reset_index(drop=True), ex[ex.year == TEST_YEAR].reset_index(drop=True)
    say(f"expanding snapshots: dev {len(dev)}, test 2025 {len(test)}")
    combos = [("global_median", "stationary"), ("type_median", "stationary"), ("last_growth", "stationary"),
              ("type_median", "downwind"), ("hgb", "hgb")]
    rows = []
    for area_kind, shift_kind in combos:
        cv = []
        for tr, te in GroupKFold(5).split(dev, groups=dev.group):
            a, b = dev.iloc[tr], dev.iloc[te]
            lo_kind = area_kind if area_kind != "last_growth" else "type_median"
            cv.append(m3_scores(b, m3_predict(area_kind, a, b), m3_predict(lo_kind, a, b, 0.1),
                                m3_predict(lo_kind, a, b, 0.9), *m3_shift(shift_kind, a, b)))
        lo_kind = area_kind if area_kind != "last_growth" else "type_median"
        t = m3_scores(test, m3_predict(area_kind, dev, test), m3_predict(lo_kind, dev, test, 0.1),
                      m3_predict(lo_kind, dev, test, 0.9), *m3_shift(shift_kind, dev, test))
        rows.append({"area_model": area_kind, "shift_model": shift_kind,
                     **{f"cv_{k}": v for k, v in pd.DataFrame(cv).mean().items()},
                     **{f"t25_{k}": v for k, v in t.items()}})
    tab = pd.DataFrame(rows)
    say(tab.round(3).to_string(index=False))
    base = tab[(tab.area_model == "type_median") & (tab.shift_model == "stationary")].iloc[0]
    ml = tab[tab.area_model == "hgb"].iloc[0]
    better = (ml.cv_mae_log < 0.9 * base.cv_mae_log) and (ml.t25_mae_log < 0.9 * base.t25_mae_log)
    say(f"\nML vs statistical (type median): CV MAE(log) {ml.cv_mae_log:.3f} vs {base.cv_mae_log:.3f}; "
        f"2025 {ml.t25_mae_log:.3f} vs {base.t25_mae_log:.3f} -> "
        f"{'ML is >=10% better on both: replace' if better else 'ML NOT clearly better: keep the statistical model'}")
    return tab, better


# ---------------------------------------------------------------- main ----

def run_persist(df):
    feats = PERSIST_FEATS
    models = {"climatology": Climatology, "rule_prev24h": Rule, "logistic": Logit,
              "boosting": lambda: Calibrated(feats)}
    res, dev, test, oofs = evaluate_task("Model 1: persistence (12-24 h)", df, "y_persist", models)
    best = Calibrated(feats).fit(dev, dev.y_persist.to_numpy())
    breakdown("Model 1 boosting", dev, test, "y_persist", oofs["boosting"], best.predict(test))
    geo_tests("Model 1 boosting", df, "y_persist", lambda: Calibrated(feats))
    return res


def run_expand(df):
    feats = FEATS_NO_FWI
    models = {"climatology": Climatology, "logistic": Logit, "boosting": lambda: Calibrated(feats)}
    res, dev, test, oofs = evaluate_task("Model 2: expansion (>=1 km2 & >=25% in 12-24 h)", df, "y_expand", models)
    best = Calibrated(feats).fit(dev, dev.y_expand.to_numpy())
    breakdown("Model 2 boosting", dev, test, "y_expand", oofs["boosting"], best.predict(test))
    geo_tests("Model 2 boosting", df, "y_expand", lambda: Calibrated(feats))
    return res


def run_fwi(df):
    say("\n################ FWI vs individual weather features (event-grouped CV, dev years) ################")
    sets = {"individual weather (no FWI)": FEATS_NO_FWI,
            "individual + FWI": FEATURES,
            "FWI instead of individual": [f for f in FEATURES if f not in WEATHER_INDIV]}
    for ycol in ["y_persist", "y_expand"]:
        use = df[(df[ycol].notna()) & (df.year < TEST_YEAR)].reset_index(drop=True)
        y = use[ycol].to_numpy()
        for name, feats in sets.items():
            p = oof(use, y, lambda: Calibrated(feats), GroupKFold(5), use.group)
            w = use.wild.to_numpy()
            say(f"  {ycol:<10} {name:<30} PR-AUC all {average_precision_score(y, p):.4f} | "
                f"wildland {average_precision_score(y[w], p[w]):.4f} | Brier {brier_score_loss(y, p):.5f}")


def run_cloud(df):
    from labels_v2 import persistence_state
    say("\n################ Cloud threshold sensitivity (Model 1, event-grouped CV, dev years) ################")
    snaps = pd.read_csv(ROOT / "data" / "v2" / "labels" / "snapshots.csv.gz",
                        usecols=["fire_id", "pass_id", "persisted", "reappeared_1p5_5d", "outage_in_window",
                                 "cloud_amt_window"])
    m = df[["fire_id", "pass_id"]].merge(snaps, on=["fire_id", "pass_id"], how="left")
    for thr in (70, 80, 90):
        st, _ = persistence_state(m, thr)
        y_all = np.where(st == "censored", np.nan, (st == "persisted").astype(float))
        use = df.assign(yc=y_all)
        use = use[use.yc.notna() & (use.year < TEST_YEAR)].reset_index(drop=True)
        y = use.yc.to_numpy()
        p = oof(use, y, lambda: Calibrated(FEATS_NO_FWI), GroupKFold(5), use.group)
        say(f"  cloud >= {thr}% censored: usable {len(use):,}, base {y.mean():.4f}, PR-AUC {average_precision_score(y, p):.4f}, "
            f"Brier skill {1 - brier_score_loss(y, p) / brier_score_loss(y, np.full(len(y), y.mean())):.4f}")


def run_supplementary():
    say("\n################ Supplementary: add outside-Pakistan training data (evaluate on Pakistan only) ################")
    full = load(pakistan_only=False)
    for ycol in ["y_persist", "y_expand"]:
        use = full[(full[ycol].notna()) & (full.year < TEST_YEAR)].reset_index(drop=True)
        y = use[ycol].to_numpy()
        pk = (use.province != "outside_pakistan").to_numpy()
        p_pk_only, p_with = np.full(len(use), np.nan), np.full(len(use), np.nan)
        for tr, te in GroupKFold(5).split(use, y, use.group):
            te_pk = te[pk[te]]
            tr_pk = tr[pk[tr]]
            p_pk_only[te_pk] = Calibrated(FEATS_NO_FWI).fit(use.iloc[tr_pk], y[tr_pk]).predict(use.iloc[te_pk])
            p_with[te_pk] = Calibrated(FEATS_NO_FWI).fit(use.iloc[tr], y[tr]).predict(use.iloc[te_pk])
        yp = y[pk]
        say(f"  {ycol:<10} Pakistan-only training PR-AUC {average_precision_score(yp, p_pk_only[pk]):.4f} | "
            f"with outside-Pakistan data {average_precision_score(yp, p_with[pk]):.4f} "
            f"(Pakistan base rate {yp.mean():.4f})")


# Choices made in Phase 5.5 on event-grouped CV of 2019-2024 (see data/v2/models/report.txt):
#   persistence: calibrated boosting (CV PR-AUC 0.471 vs logistic 0.393)
#   expansion  : logistic regression (CV PR-AUC 0.108 vs boosting 0.086); Pakistan-only training
#   Model 3    : statistical (fire-type quantiles); ML not >=10% better on CV and 2025
#   FWI        : not used (no meaningful gain over individual weather features)
FINAL_MAKERS = {"y_persist": lambda: Calibrated(PERSIST_FEATS), "y_expand": Logit}


def run_final(df):
    """Out-of-fold predictions for every Pakistan snapshot (for the hazard rating) + deployable models."""
    MODEL_DIR.mkdir(exist_ok=True)
    preds = df[["fire_id", "pass_id", "year", "province", "type_group", "group"]].copy()
    for ycol, name in [("y_persist", "p_persist"), ("y_expand", "p_expand")]:
        make = FINAL_MAKERS[ycol]
        dev_mask = (df.year < TEST_YEAR).to_numpy()
        lab = df[ycol].to_numpy()
        p = np.full(len(df), np.nan)
        dev = df[dev_mask]
        # out-of-fold for dev rows (fit on labelled training rows only; predict every dev row)
        for tr, te in GroupKFold(5).split(dev, groups=dev.group):
            trd = dev.iloc[tr]
            trd = trd[trd[ycol].notna()]
            p[np.flatnonzero(dev_mask)[te]] = make().fit(trd, trd[ycol].to_numpy()).predict(dev.iloc[te])
        devl = dev[dev[ycol].notna()]
        p[~dev_mask] = make().fit(devl, devl[ycol].to_numpy()).predict(df[~dev_mask])
        preds[name] = p
        allp = df[df[ycol].notna()]
        joblib.dump(make().fit(allp, allp[ycol].to_numpy()), MODEL_DIR / f"{name[2:]}_model.joblib",
                    compress=3)
    preds["p_expand"] = np.minimum(preds.p_expand, preds.p_persist)      # expansion implies persistence
    # Model 3 (statistical unless ML clearly won): additional area quantiles by fire-type group
    ex = df[df.y_expand == 1]
    q = {g: {str(k): float(v) for k, v in np.exp(np.log(s.new_area_km2).quantile([0.1, 0.5, 0.9])).items()}
         for g, s in ex.groupby("type_group")}
    q["all"] = {str(k): float(v) for k, v in np.exp(np.log(ex.new_area_km2).quantile([0.1, 0.5, 0.9])).items()}
    ex_dev = ex[ex.year < TEST_YEAR]
    q_dev = {g: float(np.exp(np.log(s.new_area_km2).median())) for g, s in ex_dev.groupby("type_group")}
    preds["pred_add_km2"] = preds.type_group.map(q_dev).fillna(float(np.exp(np.log(ex_dev.new_area_km2).median())))
    preds.to_csv(OUT / "oof_predictions.csv.gz", index=False)
    spec = {"features": FEATS_NO_FWI, "fwi_used": False, "test_year": TEST_YEAR,
            "model3": {"kind": "statistical_type_quantiles", "quantiles_km2": q},
            "persistence": {"model": "calibrated HistGradientBoosting", "features": PERSIST_FEATS},
            "expansion": {"model": "logistic regression", "logit_columns": LOGIT_COLS},
            "medians": {f: float(df[f].median()) for f in FEATS_NO_FWI},
            "trained_on": "Pakistan 2019-2025 (final refit after evaluation)"}
    (MODEL_DIR / "spec_v2.json").write_text(json.dumps(spec, indent=1, default=float))
    say(f"\nSaved models_v2/ (persist_model, expand_model, spec_v2.json) and {OUT / 'oof_predictions.csv.gz'}")


def cli():
    OUT.mkdir(parents=True, exist_ok=True)
    sections = sys.argv[1:] or ["persist", "expand", "model3", "fwi", "cloud", "supplementary", "final"]
    t0 = time.time()
    df = load()
    say(f"Loaded {len(df):,} Pakistan snapshots ({time.time() - t0:.0f}s)")
    results = {}
    if "persist" in sections:
        results["persist"] = run_persist(df)
    if "expand" in sections:
        results["expand"] = run_expand(df)
    if "model3" in sections:
        results["model3"] = model3(df)
    if "fwi" in sections:
        run_fwi(df)
    if "cloud" in sections:
        run_cloud(df)
    if "supplementary" in sections:
        run_supplementary()
    if "final" in sections:
        run_final(df)
    (OUT / "report.txt").write_text("\n".join(LINES))
    say(f"\nTotal time {time.time() - t0:.0f}s")


if __name__ == "__main__":
    # run through "import train_v2" so saved models refer to train_v2.Calibrated (not __main__.Calibrated)
    import train_v2
    train_v2.cli()
