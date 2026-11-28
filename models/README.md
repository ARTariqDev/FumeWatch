# fume_Detection — models, inputs and outputs

| Endpoint | Model used | Predicts |
|---|---|---|
| `POST /track_fires` | Rule-based spatio-temporal clustering (not ML) | groups satellite hotspots into fire events |
| `POST /predict/hazard` | Weighted index (not ML; weights fitted on 2019–2024 fires) | hazard score 0–100 and rating |
| `POST /predict/persistence` | Gradient boosting classifier (scikit-learn `HistGradientBoostingClassifier`, 41 features, calibrated) | probability the fire is still burning in 12–24 h |
| `POST /predict/expansion` | Logistic regression (8 inputs) | probability the area grows by ≥ 1 km² and ≥ 25% in 12–24 h |
| `POST /predict/expansion-area` | Statistical quantiles by fire type | additional area if the fire expands (10%, 50%, 90%) |
| `POST /predict/pm25` | Random Forest regressor (scikit-learn, 200 trees, 78 features) | change in PM2.5 over 24 h on a 1 km grid within 25 km |

All requests are JSON. Map outputs are GeoJSON with coordinates in `[longitude, latitude]` order; missing values
are `null`. The output of `/track_fires` (`fire_events`) is the input of every other endpoint.

---

## 1. Fire tracker — `POST /track_fires`

**Method.**
- Remove low-confidence hotspots, duplicates and permanent heat sources.
- Cluster hotspots within 0.75 km in each 12-hour satellite pass.
- Link each cluster to an active fire nearby: within 1 km and 2 days for wildland, 0.75 km and 1 day otherwise.
- Merge fires that touch, then summarise each fire.

**Input**
```json
{"hotspots": [{"latitude": 31.20, "longitude": 73.91, "acq_date": "2026-11-07", "acq_time": 821, "frp": 6.2,
               "confidence": "n", "daynight": "D", "satellite": "N20", "instrument": "VIIRS"}],
 "mask": "deployment"}
```
- **Required per hotspot:** `latitude`, `longitude`, `acq_date`, `acq_time` (HHMM, UTC), `frp`, `confidence`,
  `daynight`.
- **Also send:** `satellite` and `instrument`, exactly as FIRMS gives them.
- **`mask`:** `"deployment"`, `"evaluation"` or `null`.

**Output**
```json
{"geojson": {"type": "FeatureCollection", "features": [{"type": "Feature", "id": 41,
             "geometry": {"type": "Point", "coordinates": [73.91, 31.20]}, "properties": {"fire_final": 41, "...": "..."}}]},
 "fire_events": [{"fire": {...}, "detections": [...]}]}
```
- **`fire` fields:**
  - `fire_final` (ID), `lat`, `lon`;
  - `n_det`, `n_passes`, `first_pass`, `last_pass`, `duration_h`;
  - `area_km2`, `frp_sum`;
  - `lc_forest`, `lc_shrub_grass`, `lc_crop`, `lc_urban`, `lc_bare_other`, `lc_water`;
  - `fire_type`, `province`, `satellites`, `max_gap_passes`, `merges_in`.
- **`detections`:** `lat`, `lon`, `pass_id`, `frp`, `acq_date`, `acq_time`, `fire_final`, plus all original FIRMS
  columns.

---

## 2. Hazard rating — `POST /predict/hazard`

**Method.** Factors are scaled to 0–1 and averaged within three groups, which are then combined with weights:

| Group | Weight | Factors |
|---|---|---|
| Fire behaviour | 0.52 | FRP, area, duration |
| Weather | 0.15 | max temperature, wind, humidity, soil moisture (previous day) |
| Terrain and fuel | 0.33 | slope, fuel type, vegetation |

The result is a score of 0–100, rated as follows:

| Score | Rating |
|---|---|
| below 19 | Low |
| 19–25 | Moderate |
| 26–37 | High |
| 38–54 | Very High |
| 55 and above | Extreme |

**Input:** `{"fire_event": <one item of fire_events>, "environment": null}`

**Output**
```json
{"fire_id": 41, "hazard_score": 32, "hazard_rating": "High",
 "hazard_pillar_fire_behaviour": 0.39, "hazard_pillar_weather": 0.76, "hazard_pillar_terrain_fuel": 0.01,
 "hf_frp_mw_value": 31.1, "hf_frp_mw_score": 0.75, "...": "one _value/_score pair per factor",
 "hazard_top_factors": "frp_mw, area_km2, temperature_c", "hazard_missing_factors": "",
 "environment_date": "2026-11-06", "weather_age_days": 0, "data_quality": "ok"}
```

---

## 3–5. Persistence, expansion and expansion area

**Model inputs (built automatically from the fire event):**
- fire area, FRP, hotspot counts, growth over the last 24 h;
- nearby hotspots within 5 km (last 24 h and 7 days), age of nearby activity;
- day or night;
- previous-day weather: temperature, humidity, vapour-pressure deficit, wind, rain, days since rain, soil moisture;
- terrain: elevation, slope, aspect;
- land cover, time of year.

**The three models:**
- **Persistence:** gradient boosting on 41 of these features, calibrated to probabilities.
- **Expansion:** logistic regression on area, FRP, nearby hotspots, age of nearby activity, vapour-pressure deficit,
  wind, wildland share and slope. Its probability is capped at the persistence probability.
- **Expansion area:** extra area of past expanding fires of the same type:

  | Fire type | p10 | p50 | p90 |
  |---|---|---|---|
  | Crop | 1.13 km² | 1.27 km² | 1.69 km² |
  | Wildland | 1.13 km² | 1.55 km² | 2.81 km² |
  | Other | 1.13 km² | 1.41 km² | 2.44 km² |

**Input (same for all three).** Send one of these forms:
```json
{"fire_event": {"fire": {...}, "detections": [...]}}
{"fire_events": [{"fire": {...}, "detections": [...]}, "..."]}
{"fires": [...], "detections": [...]}
```
Optionally add `"context_detections"`: all hotspots of the same tracking run, as `lat`, `lon`, `pass_id`.

**Output.** A GeoJSON FeatureCollection with `metadata` (`generated_at`, `model_version`, `status`,
`reason_code`, `n_events`).

**Fields on every feature:**
- `event_id`, `role`;
- `fire_type`, `province`;
- `prediction_status`: `expansion_likely`, `expansion_unlikely` or `low_confidence`;
- `confidence`: `NORMAL` or `LOW`;
- `data_quality`, `imputed_features`, `weather_age_days`;
- `observed_at`, `horizon` (`12-24h`), `model_version`;
- `center_lon`, `center_lat`.

**Features returned by each endpoint:**

| Endpoint | Features returned | Extra properties |
|---|---|---|
| `/predict/persistence` | one `current_footprint` polygon per fire | `persistence_probability` (0–1) |
| `/predict/expansion` | one `current_footprint` polygon per fire | `expansion_probability`, `expansion_threshold` (0.0845), `expansion_likely` (true/false), `persistence_probability` |
| `/predict/expansion-area` | `current_footprint`, `predicted_footprint`; plus `uncertainty_outer` and `growth_zone` when expansion is likely | on `predicted_footprint`: `current_area_km2`, `detected_area_km2`, `predicted_additional_area_km2`, `predicted_total_area_km2`, `additional_area_p10_km2`, `additional_area_p90_km2`, `expansion_probability`, `geometry_kind` |

**Example (`/predict/expansion`):**
```json
{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[72.85, 32.77], "..."]]},
 "properties": {"role": "current_footprint", "event_id": 1341, "expansion_probability": 0.30,
                "expansion_threshold": 0.0845, "expansion_likely": true, "persistence_probability": 0.67,
                "fire_type": "shrub_grass", "province": "Punjab", "confidence": "NORMAL", "horizon": "12-24h"}}
```

---

## 6. PM2.5 change — `POST /predict/pm25`

**Model.** A Random Forest regressor (200 trees, minimum 20 samples per leaf).
- **Target:** ΔPM2.5 = PM2.5(t + 24 h) − PM2.5(t), in µg/m³. This is the total change at each location, not
  only smoke from this fire.
- **Training data:** 362,981 pairs of fire snapshots and ground-sensor readings, May 2025 – August 2026.
- **Selection:** chosen over XGBoost, LightGBM, ridge regression and baselines by time-ordered cross-validation.

**Model inputs (78, computed automatically for each 1 km cell):**

| Group | Inputs |
|---|---|
| PM2.5 history | PM2.5 now (3 h average), 24 h ago, 24 h average, change over the last 24 h; median and count of sensors within 50 km |
| Weather now and past 24 h | temperature, humidity, wind (u/v, speed), boundary-layer height (now, 24 h mean and minimum), rain |
| Weather forecast, next 24 h | mean temperature, mean and max humidity, wind (u/v, speed), rain; changes from now |
| Position relative to the fire | distance, east/north offset, downwind and crosswind distance (past and forecast wind) |
| Fire | hotspots, passes, FRP (total and latest pass), area, duration, land-cover shares, fire class |
| Other fires | hotspots and FRP within 25/50/100 km in the past 24 h; upwind hotspots and FRP within 100 km |
| Surroundings | land cover, urban share within about 5 km, elevation, terrain position, elevation difference to the fire |
| Time and sensor network | hour, day of year (sin/cos); AirGradient / Hawanama / other |

**PM2.5 data source, chosen per cell.** PM2.5 values are fetched automatically and can't be sent in the request.

| `current_pm25_source` | Rule |
|---|---|
| `ground_sensor_local` | at least 1 valid OpenAQ sensor within 10 km, inverse-distance weighted |
| `ground_sensor_50km` | otherwise at least 2 valid sensors within 50 km, inverse-distance weighted |
| `cams` | otherwise the CAMS model estimate; such cells have `experimental: true` |
| `unavailable` | no data; the prediction fields are `null` |

**Input**
```json
{"fire_event": {"fire": {...}, "detections": [...]},
 "context_detections": [{"lat": 31.2, "lon": 73.9, "frp": 5.1, "acq_date": "2026-11-07", "acq_time": 821}, "..."],
 "time_utc": "2026-11-07T08:00:00Z"}
```
- `fire_event` is one item of `fire_events` from `/track_fires`.
- `context_detections` is optional: all hotspots of the run, used for the "other fires" inputs.
- `time_utc` is optional; the default is the fire's latest detection.

**Output.** A FeatureCollection of about 1,960 polygons, one per 1 km × 1 km cell within 25 km of the fire.

**Example cell:**
```json
{"type": "Feature",
 "geometry": {"type": "Polygon", "coordinates": [[[73.71, 31.02], [73.72, 31.02], [73.72, 31.03], [73.71, 31.03], [73.71, 31.02]]]},
 "properties": {"cell_id": 0, "predicted_pm25_change": -34.7, "current_pm25": 296.9, "predicted_pm25": 262.2,
                "forecast_horizon_hours": 24, "current_pm25_source": "ground_sensor_50km", "experimental": false,
                "n_sensors_used": 4, "nearest_sensor_km": 21.3, "sensor_network": "AirGradient",
                "distance_to_fire_km": 24.6}}
```

| Property | Meaning |
|---|---|
| `predicted_pm25_change` | predicted 24 h change (µg/m³; negative = cleaner air) |
| `current_pm25` | PM2.5 now for this cell |
| `predicted_pm25` | `current_pm25 + predicted_pm25_change` |
| `forecast_horizon_hours` | 24 |
| `current_pm25_source` | `ground_sensor_local`, `ground_sensor_50km`, `cams` or `unavailable` |
| `experimental` | `true` when the PM2.5 input came from CAMS |
| `n_sensors_used`, `nearest_sensor_km`, `sensor_network` | ground sensors behind the value |
| `distance_to_fire_km` | distance from the cell centre to the fire |

**`metadata` fields:**
- `valid_from_utc`, `valid_to_utc`;
- `n_cells`, `cells_by_source`;
- `ground_sensors` (sensors found, used, and why the others were skipped);
- `cams`, `weather_mode`, `fire_context`.
