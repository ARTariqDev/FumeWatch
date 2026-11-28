"""
app.py - Hugging Face Space (Docker SDK) backend: a small FastAPI service exposing four operations.

    POST /track_fires       standalone_tracker.track_fires(hotspots, mask)
    POST /calculate_hazard  fire_hazard.calculate_hazard(fire_event, environment)
    POST /predict_event     api.Predictor.predict_event(fire_event)      (+ context detections)
    POST /predict_all       api.Predictor.predict_all(fires, detections) (+ context detections)
    GET  /health            status / versions

The service only wraps the existing functions: no satellite data is fetched, nothing is filtered by satellite,
tracking runs exactly once per /track_fires call, and events from different runs are never matched. Model files,
features, the tracker and the hazard methodology are used unchanged. Responses are plain JSON (NaN -> null).
Run locally:  uvicorn app:app --host 0.0.0.0 --port 7860
"""
import math
import os
import threading
from contextlib import asynccontextmanager

import numpy as np
import pandas as pd
from fastapi import Body, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse

import api as prediction_api
import features_v2
import fire_hazard
import standalone_tracker
import tracking
from labels_v2 import DLAT, DLON

MASKS = {"evaluation": tracking.EVAL_MASK, "deployment": tracking.DEPLOY_MASK}
CONTEXT_FIELDS = ["lat", "lon", "pass_id"]


# ------------------------------------------------------------------ JSON safety

def to_json(x):
    """Recursively convert NumPy / pandas values to JSON-safe Python values (NaN/inf -> None)."""
    if isinstance(x, dict):
        return {str(k): to_json(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [to_json(v) for v in x]
    if isinstance(x, np.ndarray):
        return [to_json(v) for v in x.tolist()]
    if isinstance(x, (np.integer,)):
        return int(x)
    if isinstance(x, (np.floating, float)):
        return None if (math.isnan(x) or math.isinf(x)) else float(x)
    if isinstance(x, (np.bool_,)):
        return bool(x)
    if isinstance(x, pd.Timestamp):
        return x.isoformat()
    if x is pd.NaT:
        return None
    return x


def ok(obj, status=200):
    return JSONResponse(content=to_json(obj), status_code=status)


def bad_input(detail, status=422, **extra):
    return JSONResponse(content=to_json({"error": "BAD_INPUT", "detail": detail, **extra}), status_code=status)


# ------------------------------------------------------------------ prediction context (loaded once)

class CachedContext(features_v2.Context):
    """features_v2.Context with the static grids and weather cells loaded once per process.
    The per-request part (detections -> passes, coordinates, cell index) is the same code as Context.__init__."""
    _grids = None
    _weather = {}
    _lock = threading.Lock()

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
        with CachedContext._lock:
            if CachedContext._grids is None:
                lc = np.load(features_v2.STATIC_DIR / "landcover_grid.npz")["frac"]
                t = np.load(features_v2.STATIC_DIR / "terrain_grid.npz")
                terrain = {k: t[k] for k in ["elevation", "slope_x2", "aspect_sin_x100", "aspect_cos_x100", "tpi"]}
                CachedContext._grids = (lc, terrain)
            new = set(weather_cells or ()) - set(CachedContext._weather)
            if new:
                loaded = self._load_weather(new)
                for c in new:
                    CachedContext._weather[c] = loaded.get(c)
        self.lc, self.terrain = CachedContext._grids
        self.weather = {c: CachedContext._weather[c] for c in (weather_cells or ()) if CachedContext._weather.get(c) is not None}
        self.fwi = {}                                   # FWI is not used by the models


class ServicePredictor(prediction_api.Predictor):
    """api.Predictor with the cached context (identical inputs and outputs, faster per request)."""
    def set_context(self, detections):
        det = pd.DataFrame(detections)[CONTEXT_FIELDS].copy()
        cells = {(round(math.floor(a / 0.5) * 0.5 + 0.25, 2), round(math.floor(b / 0.5) * 0.5 + 0.25, 2))
                 for a, b in zip(det.lat, det.lon)}
        self.ctx = CachedContext(det, weather_cells=cells)


PREDICTOR = ServicePredictor()
PREDICT_LOCK = threading.Lock()                         # the predictor holds per-request context


def _check_context(context):
    """Context detections: list of records with lat, lon, pass_id (e.g. all detections of the VIIRS-only run)."""
    if not isinstance(context, list):
        return "context_detections must be a list of detection records"
    if not context:
        return "context_detections is empty"
    df = pd.DataFrame(context)
    missing = [c for c in CONTEXT_FIELDS if c not in df.columns]
    if missing:
        return f"context_detections missing required fields: {missing}"
    nulls = [c for c in CONTEXT_FIELDS if df[c].isna().any()]
    if nulls:
        return f"None/NaN not allowed in context_detections fields: {nulls}"
    return None


def _run_prediction(fn, context):
    with PREDICT_LOCK:
        if context is None:
            PREDICTOR.ctx = None                       # existing behaviour: context = the events' own detections
        else:
            PREDICTOR.set_context(context)
        return fn()


# ------------------------------------------------------------------ app

@asynccontextmanager
async def lifespan(_app):
    """Load the static grids, hazard lookup and methodology once at start-up."""
    CachedContext(pd.DataFrame({"lat": [30.0], "lon": [70.0], "pass_id": [0]}), weather_cells=set())
    fire_hazard.default_lookup()
    fire_hazard.default_method()
    yield


app = FastAPI(title="Fire Watch Model API", version=prediction_api.MODEL_VERSION, lifespan=lifespan,
              description="Tracker, hazard rating and fire-behaviour predictions for satellite-detected fires (Pakistan).")
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("ALLOWED_ORIGINS", "*").split(","),
                   allow_methods=["GET", "POST"], allow_headers=["*"])
# gzip responses when the client accepts it (keeps large /track_fires responses under Cloud Run's 32 MiB limit)
app.add_middleware(GZipMiddleware, minimum_size=1000)


@app.get("/")
@app.get("/health")
def health():
    method = fire_hazard.default_method()
    return ok({"status": "ok", "model_version": prediction_api.MODEL_VERSION,
               "hazard_methodology": method.get("version"), "hazard_weighting": method.get("hazard_weighting"),
               "operations": ["/track_fires", "/calculate_hazard", "/predict_event", "/predict_all"]})


@app.post("/track_fires")
def track_fires_endpoint(payload: dict = Body(...)):
    hotspots = payload.get("hotspots")
    if not isinstance(hotspots, list):
        return bad_input("'hotspots' must be a list of detection records")
    mask = payload.get("mask")
    if mask is not None and mask not in MASKS:
        return bad_input(f"'mask' must be null, 'evaluation' or 'deployment' (got {mask!r})")
    try:
        geojson, fire_events = standalone_tracker.track_fires(pd.DataFrame(hotspots), mask=MASKS.get(mask))
    except ValueError as e:
        return bad_input(str(e))
    return ok({"geojson": geojson, "fire_events": fire_events})


@app.post("/calculate_hazard")
def calculate_hazard_endpoint(payload: dict = Body(...)):
    fire_event = payload.get("fire_event")
    environment = payload.get("environment")
    if environment is not None and not isinstance(environment, dict):
        return bad_input("'environment' must be an object or null")
    try:
        result = fire_hazard.calculate_hazard(fire_event, environment=environment)
    except ValueError as e:
        return bad_input(str(e))
    return ok(result)


@app.post("/predict_event")
def predict_event_endpoint(payload: dict = Body(...)):
    context = payload.get("context_detections")
    if context is not None and (err := _check_context(context)):
        return bad_input(err)
    data_source = payload.get("data_source", "unknown")
    fc = _run_prediction(lambda: PREDICTOR.predict_event(payload.get("fire_event"), data_source=data_source), context)
    return ok(fc)


@app.post("/predict_all")
def predict_all_endpoint(payload: dict = Body(...)):
    context = payload.get("context_detections")
    if context is not None and (err := _check_context(context)):
        return bad_input(err)
    data_source = payload.get("data_source", "unknown")
    if "fire_events" in payload:
        if "fires" in payload or "detections" in payload:
            return bad_input("send either 'fire_events' or 'fires' + 'detections', not both")
        events = payload["fire_events"]
        if not isinstance(events, list) or not all(isinstance(e, dict) and isinstance(e.get("fire"), dict) for e in events):
            return bad_input("'fire_events' must be a list of {'fire': {...}, 'detections': [...]} objects")
        fires = [e["fire"] for e in events]
        detections = [{"fire_final": e["fire"].get("fire_final"), **d} if "fire_final" not in d else d
                      for e in events for d in (e.get("detections") or [])]
    else:
        fires, detections = payload.get("fires"), payload.get("detections")
        if not isinstance(fires, list) or not isinstance(detections, list):
            return bad_input("send 'fire_events', or 'fires' and 'detections' as lists of records")
    fc = _run_prediction(lambda: PREDICTOR.predict_all(pd.DataFrame(fires), pd.DataFrame(detections),
                                                       data_source=data_source), context)
    return ok(fc)
