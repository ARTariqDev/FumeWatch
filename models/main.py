"""
fume_Detection API - all FireWatch fire models plus the PM2.5 change model, as one FastAPI service.

    GET  /health                  status, model versions, configuration (no secrets)
    POST /track_fires             existing tracker (standalone_tracker.track_fires), unchanged
    POST /predict/persistence     existing persistence model      } one shared run of the existing
    POST /predict/expansion       existing expansion model        } api.Predictor.predict_all (same parsing,
    POST /predict/expansion-area  existing expansion-area model   } features, models, thresholds); each endpoint
                                                                    returns its part of the output
    POST /predict/hazard          existing hazard rating (fire_hazard.calculate_hazard), unchanged
    POST /predict/pm25            PM2.5 24 h change on a 1 km grid within 25 km (pm25/predict.py)

The existing service code is imported unchanged from app.py (the existing FireWatch backend module). Run: uvicorn main:app --host 0.0.0.0 --port 8000
"""
import json
import os
from contextlib import asynccontextmanager

import pandas as pd
from fastapi import Body, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

import app as legacy                     # existing backend module (cached predictor, tracker endpoint, JSON helpers)
from pm25 import config as pm25_config
from pm25.predict import MODEL_PATH as PM25_MODEL_PATH, model as pm25_model, predict_pm25

COMMON = ["event_id", "fire_type", "province", "prediction_status", "confidence", "data_quality", "imputed_features",
          "weather_age_days", "data_source", "observed_at", "horizon", "model_version", "center_lon", "center_lat"]
PARTS = {
    "persistence": dict(props=["persistence_probability"], roles={"current_footprint"}),
    "expansion": dict(props=["persistence_probability", "expansion_probability", "expansion_threshold"],
                      roles={"current_footprint"}),
    "expansion-area": dict(props=["geometry_kind", "current_area_km2", "detected_area_km2",
                                  "predicted_additional_area_km2", "predicted_total_area_km2",
                                  "additional_area_p10_km2", "additional_area_p90_km2", "expansion_probability",
                                  "expansion_threshold", "shift_dx_km", "shift_dy_km", "direction_deg"],
                           roles={"current_footprint", "predicted_footprint", "uncertainty_outer", "growth_zone"}),
}


def _existing_predictions(payload):
    """run the existing /predict_event or /predict_all handler unchanged and return its JSON body + status"""
    handler = legacy.predict_event_endpoint if "fire_event" in payload else legacy.predict_all_endpoint
    resp = handler(payload)
    return json.loads(resp.body), resp.status_code


def _part(payload, name):
    body, status = _existing_predictions(payload)
    if status != 200 or "features" not in body:
        return legacy.JSONResponse(content=body, status_code=status)
    spec = PARTS[name]
    by_event = {f["properties"]["event_id"]: f["properties"] for f in body["features"]
                if f["properties"].get("role") == "predicted_footprint"}
    feats = []
    for f in body["features"]:
        role = f["properties"].get("role")
        if role not in spec["roles"]:
            continue
        main = by_event.get(f["properties"]["event_id"], {})
        props = {"role": role, **{k: main.get(k) for k in COMMON}, **{k: main.get(k) for k in spec["props"]}}
        if name == "expansion":
            thr, p = main.get("expansion_threshold"), main.get("expansion_probability")
            props["expansion_likely"] = None if p is None or thr is None else bool(p >= thr)
        if name == "expansion-area" and role != "predicted_footprint":
            props = {**{k: v for k, v in f["properties"].items()}, "event_id": f["properties"]["event_id"]}
        feats.append({"type": "Feature", "geometry": f["geometry"], "properties": props})
    meta = {**body.get("metadata", {}), "endpoint": f"/predict/{name}"}
    return legacy.ok({"type": "FeatureCollection", "features": feats, "metadata": meta})


@asynccontextmanager
async def lifespan(_app):
    """load the static grids (existing cached context), the hazard tables and the PM2.5 model once"""
    legacy.CachedContext(pd.DataFrame({"lat": [30.0], "lon": [70.0], "pass_id": [0]}), weather_cells=set())
    legacy.fire_hazard.default_lookup()
    legacy.fire_hazard.default_method()
    pm25_model()
    yield


app = FastAPI(title="fume_Detection API", version="1.0.0", lifespan=lifespan,
              description="FireWatch tracker, persistence / expansion / expansion-area models and 24 h PM2.5 change.")
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("ALLOWED_ORIGINS", "*").split(","),
                   allow_methods=["GET", "POST"], allow_headers=["*"])
app.add_middleware(GZipMiddleware, minimum_size=1000)


@app.get("/")
@app.get("/health")
def health():
    files = {"persistence_model": (legacy.prediction_api.MODEL_DIR / "persist_model.joblib").exists(),
             "expansion_model": (legacy.prediction_api.MODEL_DIR / "expand_model.joblib").exists(),
             "pm25_model": PM25_MODEL_PATH.exists()}
    return legacy.ok({"status": "ok" if all(files.values()) else "degraded", "service": "fume_Detection",
                      "model_version_fire": legacy.prediction_api.MODEL_VERSION, "model_files": files,
                      "openaq_key_configured": bool(os.environ.get(pm25_config.OPENAQ_KEY_ENV)),
                      "endpoints": ["/track_fires", "/predict/hazard", "/predict/persistence", "/predict/expansion",
                                    "/predict/expansion-area", "/predict/pm25"]})


@app.post("/track_fires")
def track_fires(payload: dict = Body(...)):
    return legacy.track_fires_endpoint(payload)


@app.post("/predict/hazard")
def predict_hazard(payload: dict = Body(...)):
    return legacy.calculate_hazard_endpoint(payload)


@app.post("/predict/persistence")
def predict_persistence(payload: dict = Body(...)):
    return _part(payload, "persistence")


@app.post("/predict/expansion")
def predict_expansion(payload: dict = Body(...)):
    return _part(payload, "expansion")


@app.post("/predict/expansion-area")
def predict_expansion_area(payload: dict = Body(...)):
    return _part(payload, "expansion-area")


@app.post("/predict/pm25")
def predict_pm25_endpoint(payload: dict = Body(...)):
    if any("pm25" in k.lower() or "pm2_5" in k.lower() for k in payload):
        return legacy.bad_input("PM2.5 values are retrieved automatically; do not send them")
    ctx = payload.get("context_detections")
    if ctx is not None and not isinstance(ctx, list):
        return legacy.bad_input("'context_detections' must be a list of detection records")
    fc = predict_pm25(payload.get("fire_event"), ctx, payload.get("time_utc"))
    status = 422 if fc["metadata"].get("reason_code") == "BAD_INPUT" else 200
    return legacy.ok(fc, status=status)
