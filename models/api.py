"""
api.py - Stage 5 (v2) prediction API for tracked fires (Mapbox-ready GeoJSON).

INPUT: the tracker's own output (same format as fire_hazard.calculate_hazard):
    fire_event = {"fire": <row of tracking.summarise() / fires.csv as dict, incl. "fire_final">,
                  "detections": <that fire's detection rows (lat, lon, pass_id, frp)>}
    Nearby-activity features use the Predictor's detection context (all recent tracker detections);
    pass it when creating the Predictor or via predict_all(fires, detections).

OUTPUT: GeoJSON FeatureCollection; features linked by event_id with a "role":
    hotspot (Point)            detections of the latest pass
    current_footprint          detected footprint now
    predicted_footprint        approximate potential spread footprint (12-24 h); carries the main properties
    uncertainty_outer          90th-percentile additional area (only when expansion is likely)
    growth_zone                predicted minus current (only when expansion is likely)
Top-level "metadata": generated_at, model_version, status, reason_code.

Models: persistence (calibrated gradient boosting), expansion (logistic regression), additional area
(statistical quantiles by fire type). No network calls. The hazard rating is a SEPARATE call
(fire_hazard.calculate_hazard) and is not computed here.
"""
import json
import logging
import math
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import pandas as pd

import train_v2  # noqa: F401  (model classes; needed to load the saved models)
from features_v2 import Context, build_features_v2
from footprint import IsotropicGrowth, geojson_geometry
from labels_v2 import DLAT, DLON, pass_date
from train_v2 import LOGIT_COLS

log = logging.getLogger("api")
ROOT = Path(__file__).parent
MODEL_DIR = ROOT / "models_v2"
MODEL_VERSION = "2.0.0"
EXPANSION_THRESHOLD = 0.0845        # max-F1 on 2019-2024 out-of-fold predictions (Phase 5.5)
# Raw inputs of the expansion model (its derived columns are computed from these below)
EXPANSION_INPUTS = ["area_km2", "frp_pass_mw", "n_det_5km_24h", "age_nearby_h", "vpd_kpa", "ws10m_kmh",
                    "lcfrac_forest", "lcfrac_shrub_grass", "slope_deg"]
BOX = (60.0, 23.0, 78.0, 38.0)
WILD = ("forest", "shrub_grass")
EPOCH = pd.Timestamp("2000-01-01")


class LiveContext(Context):
    """Context for live use: only the given (recent) detections; FWI not loaded (not used by the models)."""
    def _load_fwi(self):
        return {}


def _clean(x):
    if isinstance(x, (np.integer,)):
        return int(x)
    if isinstance(x, (np.floating, float)):
        return None if math.isnan(x) else round(float(x), 6)
    if isinstance(x, (np.bool_,)):
        return bool(x)
    return x


def _empty(code, detail="", **extra):
    log.warning("prediction failed: %s %s %s", code, detail, extra or "")
    return {"type": "FeatureCollection", "features": [],
            "metadata": {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                         "model_version": MODEL_VERSION, "status": "failed", "reason_code": code, **extra}}


# ---- input contract (checked before any calculation)
LC_FIELDS = [f"lc_{g}" for g in ["forest", "shrub_grass", "crop", "urban", "bare_other", "water"]]
REQUIRED_FIRE_FIELDS = ["fire_final", "lat", "lon", "last_pass", "area_km2", "n_det", "fire_type"] + LC_FIELDS
FRP_FALLBACK_FIELDS = ["frp_sum", "n_passes"]       # needed only if the fire has no detections at its last pass
OPTIONAL_FIRE_FIELDS = ["province"] + FRP_FALLBACK_FIELDS
REQUIRED_DETECTION_FIELDS = ["fire_final", "lat", "lon", "pass_id", "frp"]
OPTIONAL_DETECTION_FIELDS = ["acq_date", "acq_time"]   # used for observed_at when present


def _isnull(v):
    try:
        return v is None or bool(pd.isna(v))
    except (TypeError, ValueError):
        return False                                      # lists etc. are not "null"


def validate_inputs(fires, dets):
    """
    Returns (missing_fields, invalid) where
      missing_fields : required columns absent from the input (the whole request is invalid)
      invalid        : {fire_final: {"missing_fields": [...], "null_fields": [...]}} for individual fires with
                       None/NaN in required fields, None in their detections' required fields, or no detection at
                       the last pass while frp_sum/n_passes are absent or None.
    Optional fields (province, frp_sum, n_passes when not needed, acq_date/acq_time, any extra tracker fields)
    are never required.
    """
    missing = [f"fire.{c}" for c in REQUIRED_FIRE_FIELDS if c not in fires.columns]
    missing += [f"detections.{c}" for c in REQUIRED_DETECTION_FIELDS if c not in dets.columns]
    if missing:
        return missing, {}
    invalid = {}
    for row in fires.to_dict("records"):
        fid = row["fire_final"]
        nulls = [f"fire.{c}" for c in REQUIRED_FIRE_FIELDS if _isnull(row[c])]
        d = dets[dets.fire_final == fid]
        if d.empty:                                   # no detections: no footprint can be built
            invalid[fid] = {"missing_fields": ["detections"], "null_fields": nulls}
            continue
        nulls += [f"detections.{c}" for c in REQUIRED_DETECTION_FIELDS[1:] if d[c].isna().any()]
        miss = []
        if not _isnull(row["last_pass"]) and not (d.pass_id == row["last_pass"]).any():
            for c in FRP_FALLBACK_FIELDS:
                if c not in fires.columns:
                    miss.append(f"fire.{c}")
                elif _isnull(row[c]):
                    nulls.append(f"fire.{c}")
        if nulls or miss:
            invalid[fid] = {"missing_fields": miss, "null_fields": nulls}
    return [], invalid


class Predictor:
    """Loads models, static grids and weather once; predicts for tracker fire events."""

    def __init__(self, context_detections=None):
        self.spec = json.loads((MODEL_DIR / "spec_v2.json").read_text())
        self.persist = joblib.load(MODEL_DIR / "persist_model.joblib")
        self.expand = joblib.load(MODEL_DIR / "expand_model.joblib")
        self.medians = self.spec["medians"]
        self.q = self.spec["model3"]["quantiles_km2"]
        self.footprints = IsotropicGrowth()
        self.ctx = None
        if context_detections is not None:
            self.set_context(context_detections)

    def set_context(self, detections):
        det = pd.DataFrame(detections)[["lat", "lon", "pass_id"]].copy()
        cells = {(round(math.floor(a / 0.5) * 0.5 + 0.25, 2), round(math.floor(b / 0.5) * 0.5 + 0.25, 2))
                 for a, b in zip(det.lat, det.lon)}
        self.ctx = LiveContext(det, weather_cells=cells)

    # ---------------------------------------------------------------- core
    def _snapshots(self, fires, dets):
        """Tracker fire rows -> feature-builder snapshot rows (+ a row 24 h earlier for the growth feature)."""
        rows, prev, pass_cells = [], [], {}
        for f in fires.itertuples():
            d = dets[dets.fire_final == f.fire_final]
            last = d[d.pass_id == f.last_pass]
            pass_cells[(f.fire_final, f.last_pass)] = list(zip(last.lat, last.lon))
            row = {"fire_id": f.fire_final, "pass_id": f.last_pass, "lat": f.lat, "lon": f.lon,
                   "area_km2": f.area_km2, "n_det_pass": max(len(last), 1),
                   "frp_pass_mw": float(last.frp.sum()) if len(last) else f.frp_sum / max(f.n_passes, 1),
                   "n_det_cum": f.n_det, **{f"lcfrac_{g}": getattr(f, f"lc_{g}") for g in
                                            ["forest", "shrub_grass", "crop", "urban", "bare_other", "water"]}}
            rows.append(row)
            before = d[d.pass_id <= f.last_pass - 2]
            if len(before):
                cy = np.floor(before.lat / DLAT).astype(int)
                cx = np.floor(before.lon / DLON).astype(int)
                prev.append({**row, "pass_id": int(before.pass_id.max()),
                             "area_km2": len(set(zip(cy, cx))) * 0.375 ** 2})
        snaps = pd.DataFrame(rows + prev)
        return snaps, len(rows), pass_cells

    def predict_all(self, fires, detections, data_source="unknown"):
        """FeatureCollection for every fire row (tracker fire table) using the tracker detections."""
        fires = pd.DataFrame(fires).copy()
        dets = pd.DataFrame(detections)
        if "fire_final" not in fires:
            fires["fire_final"] = fires.index
        missing, invalid = validate_inputs(fires, dets)
        if missing:
            return _empty("BAD_INPUT", missing_fields=missing, null_fields=[])
        invalid_events = [{"event_id": _clean(k), **v} for k, v in invalid.items()]
        if invalid:
            fires = fires[~fires.fire_final.isin(list(invalid))].reset_index(drop=True)
            if fires.empty:
                return _empty("BAD_INPUT", missing_fields=[], null_fields=[], invalid_events=invalid_events)
        if self.ctx is None:
            self.set_context(dets.dropna(subset=["lat", "lon", "pass_id"]))
        ok = fires.lat.between(BOX[1], BOX[3]) & fires.lon.between(BOX[0], BOX[2])
        if not ok.any():
            return _empty("OUT_OF_REGION")
        fires = fires[ok].reset_index(drop=True)
        snaps, n, pass_cells = self._snapshots(fires, dets)
        Xall = build_features_v2(snaps, self.ctx, pass_cells)
        w_age = np.asarray(Xall.attrs.get("weather_age_days", np.full(len(Xall), np.nan)))[:n]
        X = Xall.iloc[:n].reset_index(drop=True)
        used = list(dict.fromkeys(list(self.persist.feats) + EXPANSION_INPUTS))   # inputs the models actually use
        miss_mask = X[used].isna()
        missing = miss_mask.any(axis=1)
        imputed_list = miss_mask.apply(lambda r: ", ".join(r.index[r]), axis=1)
        X = X.fillna({k: v for k, v in self.medians.items() if k in X})
        # derived columns used by the expansion model (same definitions as in training)
        X["log_area"], X["log_frp"] = np.log1p(X.area_km2), np.log1p(X.frp_pass_mw)
        X["log_n5"] = np.log1p(X.n_det_5km_24h)
        X["wild_frac"] = X.lcfrac_forest + X.lcfrac_shrub_grass
        p_persist = self.persist.predict(X)
        p_expand = np.minimum(self.expand.predict(X), p_persist)        # expansion implies persistence

        feats = []
        for i, f in enumerate(fires.itertuples()):
            d = dets[(dets.fire_final == f.fire_final) & (dets.pass_id <= f.last_pass)]
            group = "wildland" if f.fire_type in WILD else ("crop" if f.fire_type == "crop" else "other")
            q = self.q.get(group, self.q["all"])
            likely = p_expand[i] >= EXPANSION_THRESHOLD
            province = getattr(f, "province", None)
            low_conf = bool(missing.iloc[i]) or province == "outside_pakistan"
            status = "low_confidence" if low_conf else ("expansion_likely" if likely else "expansion_unlikely")
            add_med = q["0.5"] if likely else 0.0
            fp = self.footprints.generate(d.lat, d.lon, add_med, q["0.1"] if likely else None, q["0.9"] if likely else None)
            last_rows = d[d.pass_id == f.last_pass]
            if {"acq_date", "acq_time"} <= set(last_rows.columns) and len(last_rows):
                t_last = (pd.to_datetime(last_rows.acq_date) + pd.to_timedelta(last_rows.acq_time.astype(int) // 100, "h")
                          + pd.to_timedelta(last_rows.acq_time.astype(int) % 100, "m")).max()
                obs = t_last                                          # actual satellite time (UTC)
            else:
                obs = EPOCH + pd.Timedelta(hours=12 * int(f.last_pass))   # centre of the 12-hour pass
            props = {
                "event_id": int(f.fire_final), "geometry_kind": fp["geometry_kind"],
                "persistence_probability": float(p_persist[i]), "expansion_probability": float(p_expand[i]),
                "expansion_threshold": EXPANSION_THRESHOLD,
                "current_area_km2": fp["current_area_km2"],              # area of the current_footprint polygon
                "detected_area_km2": float(f.area_km2),                  # tracker: distinct 375 m cells x 0.14 km2
                "predicted_additional_area_km2": float(add_med),
                "predicted_total_area_km2": fp["predicted_area_km2"],
                "additional_area_p10_km2": float(q["0.1"]) if likely else None,
                "additional_area_p90_km2": float(q["0.9"]) if likely else None,
                "center_lon": fp["centre"][0], "center_lat": fp["centre"][1],
                "shift_dx_km": 0.0, "shift_dy_km": 0.0, "direction_deg": None,
                "fire_type": f.fire_type, "province": province,
                "prediction_status": status, "confidence": "LOW" if low_conf else "NORMAL",
                "data_quality": "imputed" if missing.iloc[i] else ("stale_weather" if w_age[i] > 0 else "ok"),
                "imputed_features": imputed_list.iloc[i],
                "weather_age_days": None if np.isnan(w_age[i]) else int(w_age[i]),
                "data_source": data_source,
                "observed_at": pd.Timestamp(obs).isoformat() + "Z", "horizon": "12-24h", "model_version": MODEL_VERSION,
            }
            props = {k: _clean(v) for k, v in props.items()}
            eid = props["event_id"]
            last = d[d.pass_id == f.last_pass]
            for r in last.itertuples():
                feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [float(r.lon), float(r.lat)]},
                              "properties": {"event_id": eid, "role": "hotspot", "frp_mw": _clean(r.frp),
                                             "observed_at": props["observed_at"]}})
            feats.append({"type": "Feature", "geometry": geojson_geometry(fp["current"]),
                          "properties": {"event_id": eid, "role": "current_footprint",
                                         "current_area_km2": props["current_area_km2"]}})
            feats.append({"type": "Feature", "geometry": geojson_geometry(fp["predicted"]),
                          "properties": {**props, "role": "predicted_footprint"}})
            if likely and fp.get("uncertainty_outer") is not None:
                feats.append({"type": "Feature", "geometry": geojson_geometry(fp["uncertainty_outer"]),
                              "properties": {"event_id": eid, "role": "uncertainty_outer", "quantile": 0.9,
                                             "area_km2": _clean(fp["uncertainty_outer_area_km2"])}})
                gz = fp["growth_zone"]
                if gz is not None and not gz.is_empty:
                    feats.append({"type": "Feature", "geometry": geojson_geometry(gz),
                                  "properties": {"event_id": eid, "role": "growth_zone"}})
        meta = {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "model_version": MODEL_VERSION, "status": "ok", "reason_code": None, "n_events": int(len(fires))}
        if invalid_events:                                   # only present when some fires were rejected
            meta["invalid_events"] = invalid_events
        return {"type": "FeatureCollection", "features": feats, "metadata": meta}

    def predict_event(self, fire_event, data_source="unknown"):
        """FeatureCollection for ONE tracker fire event."""
        if not isinstance(fire_event, dict) or not isinstance(fire_event.get("fire"), dict):
            return _empty("BAD_INPUT", "fire_event must be a dict with a 'fire' dict",
                          missing_fields=["fire"], null_fields=[])
        try:
            fire = dict(fire_event["fire"])
            dets = pd.DataFrame(list(fire_event.get("detections") or []))
            if dets.empty:
                return _empty("NO_DETECTIONS")
            if "fire_final" not in fire:
                return _empty("BAD_INPUT", missing_fields=["fire.fire_final"], null_fields=[])
            if "fire_final" not in dets:
                dets["fire_final"] = fire["fire_final"]
            fires = pd.DataFrame([fire])
            missing, invalid = validate_inputs(fires, dets)
            if missing:
                return _empty("BAD_INPUT", missing_fields=missing, null_fields=[])
            if invalid:
                v = next(iter(invalid.values()))
                return _empty("BAD_INPUT", missing_fields=v["missing_fields"], null_fields=v["null_fields"])
            return self.predict_all(fires, dets, data_source)
        except (KeyError, ValueError, TypeError) as e:
            return _empty("BAD_INPUT", repr(e))
