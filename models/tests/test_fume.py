"""
Focused tests for fume_Detection.   Run:  cd fume_Detection && ../.venv/bin/python -m pytest tests -q
Network tests (OpenAQ, Open-Meteo) are marked "network"; skip them with  -m "not network".
Some tests read the project's training data (../wildfire_pm25_model/data); they are skipped if it is absent
(e.g. inside the container).
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

APP = Path(__file__).resolve().parents[1]
ROOT = APP.parent
sys.path.insert(0, str(APP))
PMDATA = ROOT / "wildfire_pm25_model/data"
FIRMS = PMDATA / "raw/firms_2026/VIIRS_NOAA20_NRT_2026-11-05_2026-11-09.csv"
needs_data = pytest.mark.skipif(not FIRMS.exists(), reason="project training data not available")


@pytest.fixture(scope="module")
def client():
    from fastapi.testclient import TestClient
    import main
    with TestClient(main.app) as c:
        yield c


@pytest.fixture(scope="module")
def events(client):
    hs = pd.read_csv(FIRMS)
    hs = hs[hs.latitude.between(30.5, 32.5) & hs.longitude.between(72.5, 75.0)]
    r = client.post("/track_fires", json={"hotspots": hs.to_dict("records"), "mask": "deployment"})
    assert r.status_code == 200
    return r.json()["fire_events"]


# ------------------------------------------------------------------ service
def test_health_lists_all_endpoints(client):
    j = client.get("/health").json()
    assert j["status"] == "ok" and all(j["model_files"].values())
    assert set(j["endpoints"]) == {"/track_fires", "/predict/hazard", "/predict/persistence", "/predict/expansion",
                                   "/predict/expansion-area", "/predict/pm25"}
    assert "key" not in json.dumps({k: v for k, v in j.items() if k != "openaq_key_configured"}).lower()


# ------------------------------------------------------------------ existing models: identical outputs
@needs_data
def test_split_endpoints_match_existing_predict_all(client, events):
    import app as legacy
    ev = sorted(events, key=lambda e: -e["fire"]["n_det"])[:25]
    payload = {"fire_events": ev}
    ref = json.loads(legacy.predict_all_endpoint(payload).body)
    refp = {f["properties"]["event_id"]: f["properties"] for f in ref["features"]
            if f["properties"]["role"] == "predicted_footprint"}
    assert len(refp) == len(ev)
    per = client.post("/predict/persistence", json=payload).json()
    exp = client.post("/predict/expansion", json=payload).json()
    area = client.post("/predict/expansion-area", json=payload).json()
    for f in per["features"]:
        assert f["properties"]["persistence_probability"] == refp[f["properties"]["event_id"]]["persistence_probability"]
    for f in exp["features"]:
        r = refp[f["properties"]["event_id"]]
        assert f["properties"]["expansion_probability"] == r["expansion_probability"]
        assert f["properties"]["expansion_likely"] == (r["expansion_probability"] >= r["expansion_threshold"])
    pf = [f for f in area["features"] if f["properties"]["role"] == "predicted_footprint"]
    for f in pf:
        r = refp[f["properties"]["event_id"]]
        assert f["properties"]["predicted_total_area_km2"] == r["predicted_total_area_km2"]
    ref_geoms = {(f["properties"]["event_id"], f["properties"]["role"]): f["geometry"] for f in ref["features"]}
    for f in area["features"]:
        assert f["geometry"] == ref_geoms[(f["properties"]["event_id"], f["properties"]["role"])]


@needs_data
def test_single_event_and_hazard_match_existing(client, events):
    import app as legacy
    ev = max(events, key=lambda e: e["fire"]["n_det"])
    ref = json.loads(legacy.predict_event_endpoint({"fire_event": ev}).body)
    p = client.post("/predict/persistence", json={"fire_event": ev}).json()
    rp = [f for f in ref["features"] if f["properties"]["role"] == "predicted_footprint"][0]["properties"]
    assert p["features"][0]["properties"]["persistence_probability"] == rp["persistence_probability"]
    h = client.post("/predict/hazard", json={"fire_event": ev})
    assert h.status_code == 200
    assert h.json() == json.loads(legacy.calculate_hazard_endpoint({"fire_event": ev}).body)


def test_bad_inputs_are_rejected(client):
    assert client.post("/track_fires", json={"hotspots": "x"}).status_code == 422
    assert client.post("/predict/pm25", json={"fire_event": {}, "current_pm25": 80}).status_code == 422
    assert client.post("/predict/pm25", json={"fire_event": {"fire": {}}}).status_code == 422


# ------------------------------------------------------------------ PM2.5 building blocks
def test_grid_is_1km_cells_within_25km_in_lon_lat_order():
    from pm25.grid import make_grid
    from shapely.geometry import Polygon
    from pyproj import Geod
    g = make_grid(31.5, 74.3)
    assert 1900 <= len(g["lat"]) <= 2000
    assert np.hypot(g["x_km"], g["y_km"]).max() <= 25
    poly = g["polygons"][0]
    assert 73.9 < poly[0, 0] < 74.7 and 31.2 < poly[0, 1] < 31.8          # [lon, lat]
    area = abs(Geod(ellps="WGS84").geometry_area_perimeter(Polygon(poly))[0]) / 1e6
    assert 0.98 < area < 1.02


def test_quality_control_and_input_windows():
    from pm25.sources import qc_hourly, window_values
    idx = pd.date_range("2026-11-01", periods=40, freq="h", tz="UTC")
    s = pd.Series(np.linspace(50, 89, 40), index=idx)
    s.iloc[5:18] = 70.0                       # stuck 13 h -> removed
    s.iloc[30] = 900.0                        # one-hour spike -> removed
    s.iloc[34] = 1500.0                       # out of range -> removed
    v = qc_hourly(s)
    assert v.iloc[5:18].isna().all() and np.isnan(v.iloc[30]) and np.isnan(v.iloc[34])
    t = idx[-1]
    w = window_values(v, t, 4)
    assert np.isclose(w["pm25_t"], s.iloc[37:40].mean()) and w["lag_h"] == 0
    assert np.isclose(w["pm25_mean24"], v.iloc[16:40].mean())
    assert np.isnan(window_values(v.iloc[:30], t, 4)["pm25_t"])        # latest value 10 h old > 4 h lag


# ------------------------------------------------------------------ PM2.5 parity with the training features
@needs_data
@pytest.mark.network
def test_pm25_inputs_reproduce_training_features(monkeypatch):
    """At a sensor location and a historical time, inference must rebuild the exact training features."""
    import pm25.predict as P
    feats = pd.read_csv(PMDATA / "processed/features.csv.gz", nrows=200000)
    row = feats[(feats.distance_km < 25) & feats.pm25_tm24.notna() & feats.nbr_pm25_t.notna()
                & (feats.fires_n_25km > 3)].iloc[100]
    sn = pd.read_csv(PMDATA / "interim/fire_snapshots.csv.gz")
    s = sn[(sn.fire_id == row.fire_id) & (sn.pass_id == row.pass_id)].iloc[0]
    fire = {k: s[k] for k in ["lat", "lon", "n_det", "n_passes", "frp_sum", "area_km2", "duration_h",
                              "max_gap_passes", "merges_in", "fire_type", "lc_forest", "lc_shrub_grass", "lc_crop",
                              "lc_urban", "lc_bare_other", "lc_water"]}
    fire["last_pass"] = int(s.pass_id)
    dets = [{"lat": s.lat, "lon": s.lon, "pass_id": int(s.pass_id), "frp": s.frp_pass / s.n_det_pass}] * int(s.n_det_pass)
    det = pd.read_csv(PMDATA / "interim/tracking_2025_2026/detections.csv", usecols=["lat", "lon", "frp", "t_hours"])
    ctx = det[(det.t_hours > row.t_exact_h - 25) & (det.t_hours <= row.t_exact_h)].to_dict("records")
    one = dict(x_km=np.array([0.0]), y_km=np.array([0.0]), lat=np.array([row.sensor_lat]),
               lon=np.array([row.sensor_lon]), polygons=np.zeros((1, 5, 2)))
    monkeypatch.setattr(P, "make_grid", lambda *a, **k: one)
    sens = pd.DataFrame([dict(sensor_id=row.sensor_id, provider=row.provider, lat=row.sensor_lat, lon=row.sensor_lon,
                              pm25_t=row.pm25_t, pm25_tm24=row.pm25_tm24, pm25_mean24=row.pm25_mean24, lag_h=0)])
    monkeypatch.setattr(P, "ground_sensors", lambda *a, **k: (sens, {}))
    fc, X, src = P.predict_pm25({"fire": fire, "detections": dets}, ctx, s.time_utc, return_features=True)
    assert src[0] == "ground_sensor_local" and fc["metadata"]["weather_mode"] == "training_sources"
    from training.common import FEATURES
    skip = {"nbr_pm25_t", "nbr_pm25_change_prev24", "nbr_n_sensors"}        # training excludes the sensor itself
    tr = {"fire_crop": int(row.fire_class == "crop"), "fire_wildland": int(row.fire_class == "wildland"),
          "fire_other": int(row.fire_class == "other"), "net_airgradient": int(row.provider == "AirGradient"),
          "net_hawanama": int(row.provider == "Hawanama"),
          "net_other": int(row.provider not in ("AirGradient", "Hawanama"))}
    bad = {}
    for f in FEATURES:
        if f in skip:
            continue
        a, b = float(X[f].iloc[0]), float(tr.get(f, row.get(f)))
        if not np.isclose(a, b, rtol=1e-4, atol=1e-3):
            bad[f] = (a, b)
    assert not bad, bad


# ------------------------------------------------------------------ PM2.5 endpoint
@needs_data
@pytest.mark.network
def test_pm25_endpoint_labels_every_cell(client, events):
    ev = max(events, key=lambda e: e["fire"]["n_det"])
    r = client.post("/predict/pm25", json={"fire_event": ev, "context_detections": [d for e in events for d in e["detections"]]})
    assert r.status_code == 200
    fc = r.json()
    allowed = {"ground_sensor_local", "ground_sensor_50km", "cams", "unavailable"}
    assert len(fc["features"]) == fc["metadata"]["n_cells"] > 1900
    for f in fc["features"]:
        p = f["properties"]
        assert p["current_pm25_source"] in allowed
        assert p["experimental"] == (p["current_pm25_source"] == "cams")
        if p["current_pm25_source"] == "unavailable":
            assert p["predicted_pm25_change"] is None
        else:
            assert np.isclose(p["predicted_pm25"], p["current_pm25"] + p["predicted_pm25_change"])
        lon, lat = f["geometry"]["coordinates"][0][0]
        assert 60 < lon < 78 and 23 < lat < 38
    print("\ncells by source:", fc["metadata"]["cells_by_source"], "| sensors:", fc["metadata"]["ground_sensors"])


@needs_data
@pytest.mark.network
def test_pm25_cams_fallback_is_flagged(events, monkeypatch):
    import pm25.predict as P
    monkeypatch.setattr(P, "ground_sensors", lambda *a, **k: (pd.DataFrame(), {"usable": 0}))
    ev = max(events, key=lambda e: e["fire"]["n_det"])
    fc = P.predict_pm25(ev)
    srcs = {f["properties"]["current_pm25_source"] for f in fc["features"]}
    assert srcs <= {"cams", "unavailable"} and "cams" in srcs
    assert all(f["properties"]["experimental"] for f in fc["features"] if f["properties"]["current_pm25_source"] == "cams")
    assert fc["metadata"]["cams"]["compatibility"]["r_24h_change"] == 0.34
