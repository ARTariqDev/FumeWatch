"""Shared settings for the dPM2.5 model (paths, radii, periods). Imported by features/, training/, evaluation/."""
from pathlib import Path

import pandas as pd

MODEL_DIR = Path(__file__).resolve().parents[1]
PROJECT_ROOT = MODEL_DIR.parent                      # existing FireWatch code, used read-only
DATA = MODEL_DIR / "data"
ARTIFACTS = MODEL_DIR / "artifacts"

HORIZON_H = 24
OPERATIONAL_RADIUS_KM = 25.0                         # prediction grid radius and primary evaluation
TRAIN_RADIUS_KM = 50.0                               # training pairs (decision 2026-11-28)
CONTEXT_RADII_KM = (25, 50, 100)                     # other-fire context around the target point
CONTEXT_WINDOW_H = 24                                # other-fire detections in (t-24 h, t]
UPWIND_COS = 0.7071                                  # detection counts as upwind if within 45 deg of the wind

DEV_START = pd.Timestamp("2025-05-01", tz="UTC")     # cross-validation period (train + model selection)
TEST_START = pd.Timestamp("2026-09-01", tz="UTC")    # untouched until final evaluation
SNPP_END = pd.Timestamp("2026-11-03", tz="UTC")

# rolling-origin folds: train on everything before val_start (minus a 24 h embargo), validate on [start, end)
CV_FOLDS = [
    ("2025-10-01", "2025-11-01"),
    ("2025-11-01", "2025-12-01"),
    ("2025-12-01", "2026-02-01"),
    ("2026-02-01", "2026-04-01"),
    ("2026-04-01", "2026-06-01"),
    ("2026-06-01", "2026-09-01"),
]
SEED = 42
