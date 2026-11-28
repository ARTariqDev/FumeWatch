"""
standalone_tracker.py - backend entry point for the existing fire tracker.

    from standalone_tracker import track_fires
    geojson, fire_events = track_fires(hotspots, mask=None)

The tracking itself is the EXISTING implementation in tracking.py, called unchanged:
  tracking.harmonize_v2  - drop low confidence ("l"), duplicates and static sources (mask); add pass ids
  tracking.track         - cluster each 12-hour pass (0.75 km), link clusters to active fires (land-cover
                           dependent buffer and active window), merge fires
  tracking.summarise     - one row per fire (the fire table)
This module only (1) splits the input by satellite for the tracker, (2) re-attaches every original detection
attribute afterwards (native confidence values unchanged), and (3) formats the outputs.

INPUT
  hotspots : DataFrame (or list of dicts) of raw FIRMS detections, any mix of satellites, e.g. columns
             latitude, longitude, acq_date, acq_time, frp, confidence, daynight, satellite, instrument,
             [type, version, bright_ti4/brightness, scan, track, ...]. The caller obtains the data; this
             module never downloads anything.
  mask     : static-source mask file passed to the tracker. None = the tracker's default (the evaluation mask,
             unchanged behaviour); for live data pass tracking.DEPLOY_MASK.

OUTPUT
  geojson     : FeatureCollection, one Point per fire at its mean detection location ([lon, lat]);
                feature.id = properties.fire_final. These are event locations, not fire perimeters.
  fire_events : list of {"fire": <fire-table row incl. fire_final and satellites>,
                         "detections": <that fire's detection rows: original attributes + tracker fields>}
                - the input format of fire_hazard.calculate_hazard and api.Predictor.predict_event.

NOTES
  * fire_final identifiers are only meaningful within one run; independent runs can number fires differently.
  * "satellites" lists the satellites that contributed detections. It is NOT a confidence score.
  * The tracker settings, and the prediction models, were tuned on VIIRS (NOAA-20 + SNPP) detections. MODIS
    detections (1 km pixels, numeric confidence) are tracked with the same rules if supplied; this changes
    fire areas and counts relative to what the models were trained on (see the Phase 5.7 audit).
"""
import math

import numpy as np
import pandas as pd

import tracking

REQUIRED = ["latitude", "longitude", "acq_date", "acq_time", "frp", "confidence", "daynight"]
SAT_NAMES = {("VIIRS", "N20"): "VIIRS_NOAA20", ("VIIRS", "N"): "VIIRS_SNPP", ("VIIRS", "N21"): "VIIRS_NOAA21",
             ("VIIRS", "1"): "VIIRS_SNPP", ("MODIS", "Terra"): "MODIS_TERRA", ("MODIS", "Aqua"): "MODIS_AQUA",
             ("MODIS", "T"): "MODIS_TERRA", ("MODIS", "A"): "MODIS_AQUA"}
KEY = ["lat", "lon", "acq_date", "acq_time", "sat"]          # unique per detection after harmonize_v2


def satellite_labels(hs):
    """Satellite identifier per detection, from FIRMS 'instrument' + 'satellite' (or an existing 'sat' column)."""
    if "sat" in hs:
        return hs["sat"].astype(str)
    inst = hs["instrument"].astype(str) if "instrument" in hs else pd.Series("UNKNOWN", index=hs.index)
    sat = hs["satellite"].astype(str) if "satellite" in hs else pd.Series("UNKNOWN", index=hs.index)
    return pd.Series([SAT_NAMES.get((i, s), f"{i}_{s}") for i, s in zip(inst, sat)], index=hs.index)


def _py(v):
    """JSON-safe Python value."""
    if isinstance(v, (list, tuple)):
        return [_py(x) for x in v]
    if isinstance(v, np.integer):
        return int(v)
    if isinstance(v, (np.floating, float)):
        return None if math.isnan(v) else float(v)
    if isinstance(v, np.bool_):
        return bool(v)
    if isinstance(v, pd.Timestamp):
        return v.isoformat()
    if v is pd.NaT:
        return None
    return v


def _records(df):
    return [{k: _py(v) for k, v in r.items()} for r in df.to_dict("records")]


def track_fires(hotspots, mask=None):
    hs = pd.DataFrame(hotspots).copy()
    missing = [c for c in REQUIRED if c not in hs]
    if missing:
        raise ValueError(f"hotspots is missing required columns: {missing}")
    empty = {"type": "FeatureCollection", "features": []}
    if hs.empty:
        return empty, []
    hs["sat_label"] = satellite_labels(hs)

    # ---- existing tracker, unchanged
    sources = {lab: g.drop(columns=["sat_label"]) for lab, g in hs.groupby("sat_label")}
    d = tracking.harmonize_v2(sources=sources, mask_file=mask)
    if d.empty:
        return empty, []
    d, links, merges = tracking.track(d)
    fires = tracking.summarise(d, merges)
    root = tracking.final_fire(merges)
    d["fire_final"] = [root(f) for f in d.fire_id_at_detection]

    # ---- re-attach every original attribute (native confidence/type values, brightness, scan, version, ...)
    orig = hs.assign(lat=hs.latitude.astype(float), lon=hs.longitude.astype(float),
                     acq_time=hs.acq_time.astype(int), sat=hs.sat_label)
    orig = orig.drop_duplicates(subset=KEY)
    extra = [c for c in orig.columns if c not in d.columns or c in ("confidence", "type")]
    det = d.drop(columns=["confidence", "type"]).merge(orig[KEY + [c for c in extra if c not in KEY]],
                                                         on=KEY, how="left")
    det = det.drop(columns=["sat_label"]).rename(columns={"sat": "satellite_id"})
    det["sat"] = det.satellite_id                     # keep the tracker's column name for downstream code
    t = pd.to_datetime(det.acq_date) + pd.to_timedelta(det.acq_time // 100, "h") + pd.to_timedelta(det.acq_time % 100, "m")
    det["acq_datetime_utc"] = t.dt.strftime("%Y-%m-%dT%H:%MZ")

    # ---- fire table + satellites list + first/last detection time
    fires = fires.reset_index()                         # index -> "fire_final" column
    g = det.groupby("fire_final")
    sats = g.satellite_id.agg(lambda s: sorted(set(s)))
    fires["satellites"] = fires.fire_final.map(sats)
    fires["first_detection_utc"] = fires.fire_final.map(g.acq_datetime_utc.min())
    fires["last_detection_utc"] = fires.fire_final.map(g.acq_datetime_utc.max())

    by_fire = {f: grp for f, grp in det.groupby("fire_final")}
    fire_events = [{"fire": {k: _py(v) for k, v in row.items()}, "detections": _records(by_fire[row["fire_final"]])}
                   for row in fires.to_dict("records")]

    props = ["fire_final", "n_det", "n_passes", "first_detection_utc", "last_detection_utc", "duration_h",
             "area_km2", "frp_sum", "fire_type", "province", "satellites", "merges_in"]
    features = [{"type": "Feature", "id": _py(r["fire_final"]),
                 "geometry": {"type": "Point", "coordinates": [_py(r["lon"]), _py(r["lat"])]},
                 "properties": {k: _py(r[k]) for k in props}}
                for r in fires.to_dict("records")]
    geojson = {"type": "FeatureCollection", "features": features,
               "metadata": {"n_fires": len(features), "n_detections_in": int(len(hs)),
                            "n_detections_tracked": int(len(det)),
                            "note": "Points are mean detection locations of tracked fires, not perimeters. "
                                    "fire_final ids are valid within this run only."}}
    return geojson, fire_events
