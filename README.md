# FumeWatch

FumeWatch is a satellite fire tracking, hazard assessment, and 24-hour PM2.5 forecasting platform for Pakistan. It ingests near-real-time VIIRS 375 m thermal anomalies, clusters individual hotspot pixels into tracked fire events, and runs statistical and machine learning models to estimate fire hazard, 12-24 hour persistence and spread, and localized PM2.5 change on a 1 km grid.

## Data Sources and APIs

- **NASA FIRMS (VIIRS only):** Near-real-time 375 m active and historical thermal anomalies from `VIIRS_NOAA20_NRT`, `VIIRS_SNPP_NRT`, and `VIIRS_NOAA21_NRT`. Detections are clipped to Pakistan's 50 m national boundary polygon (`lib/pakistan-boundary.json`) with low-confidence pixels filtered out.
- **NASA POWER:** Daily meteorological fields (~50 km grid) including temperature, relative humidity, vapour-pressure deficit, wind speed/direction, precipitation, days since rain, and soil moisture.
- **OpenAQ (AirGradient, Hawanama, and other ground networks):** Live and recent ground-level PM2.5 station measurements for baseline air quality.
- **CAMS (Copernicus Atmosphere Monitoring Service):** Gridded PM2.5 fallback for cells without nearby ground sensors (flagged as experimental).
- **Static Terrain and Land Cover:** ~370 m elevation, slope, aspect, relative height, and fractional land-cover composition (forest, shrub/grass, crop, urban, bare, water).
- **Mapbox GL JS:** Interactive 2D/3D globe rendering for Pakistan fire clusters, satellite pass trails, predicted spread footprints, and 1 km PM2.5 grids.

## Fire Clustering Algorithm

Raw VIIRS detections represent 375 m thermal pixels rather than discrete fire incidents. A single burning area frequently triggers multiple adjacent pixels across consecutive satellite passes. All downstream hazard, spread, and PM2.5 models operate on clustered fire events rather than raw pixels.

`POST /track_fires` executes rule-based spatio-temporal clustering:

1. Filters out low-confidence VIIRS detections, duplicates, and known permanent heat sources.
2. Groups detections within 0.75 km inside each 12-hour satellite pass.
3. Links pass clusters to active nearby fires: within 1.0 km and 2 days for wildland fires, and within 0.75 km and 1 day for crop and other fires.
4. Merges touching fires and summarizes each event (`fire_final`, centroid `lat`/`lon`, `n_det`, `n_passes`, `duration_h`, `area_km2`, `frp_sum`, dominant `fire_type`, `province`, land-cover shares, and constituent detections with `pass_id`).

If the remote tracker API is unreachable, `lib/fire-tracker.ts` falls back to a local chronological 1.5 km / 36-hour Haversine tracker with FRP-weighted centroids.

## Predictive Models

All models are served by the `fume_Detection` backend (`FUME_API_URL`) and consume the `fire_events` produced by `/track_fires`.

### 1. Fire Hazard Index (`POST /predict/hazard`)

A weighted relative index (not a probability) fitted on 2019-2024 Pakistan fires. Individual inputs are normalized to 0-1, averaged within three pillars, and combined into a 0-100 score:

| Pillar | Weight | Factors |
| --- | --- | --- |
| Fire behaviour | 0.52 | FRP, detected area, duration |
| Weather | 0.15 | Max temperature, wind speed, humidity, soil moisture (previous day) |
| Terrain and fuel | 0.33 | Slope, fuel type, vegetation cover |

Hazard rating bands: Low (< 19), Moderate (19-25), High (26-37), Very High (38-54), Extreme (>= 55).

### 2. Persistence Model (`POST /predict/persistence`)

- **Model:** Calibrated `HistGradientBoostingClassifier` (scikit-learn, 41 features).
- **Target:** Probability that a tracked fire is still burning in 12-24 hours.
- **Features:** Fire area, FRP, hotspot counts, 24 h growth, nearby hotspots within 5 km (24 h and 7 d), age of nearby activity, day/night, previous-day weather, terrain, land cover, and day of year. Cloud cover is excluded because it is unavailable for live NRT dates.
- **2025 holdout performance:** PR-AUC 0.488 against a base rate of 0.112.

### 3. Expansion Model (`POST /predict/expansion`)

- **Model:** Logistic regression on 8 inputs (fire area, FRP, nearby hotspots, age of nearby activity, vapour-pressure deficit, wind, wildland share, and slope).
- **Target:** Probability that detected area grows by at least 1 km^2 and at least 25% in 12-24 hours. Output probability is capped at the persistence probability.
- **Alert threshold:** 0.0845 (selected on 2019-2024 development folds).
- **2025 holdout performance:** PR-AUC 0.108 against a base rate of 0.004 (rare event: 543 expanding snapshots out of 289,788).

### 4. Expansion Area Model (`POST /predict/expansion-area`)

- **Model:** Empirical quantiles grouped by dominant fire type (outperformed ML regression on 2025 holdout log error: 0.279 vs 0.296).
- **Output:** Expected additional area when expansion is likely, rendered as an isotropic circle (`predicted_footprint`, `growth_zone`, and 90th-percentile `uncertainty_outer`), since spread direction is not predictable from coarse inputs.

| Fire type | Low (p10) | Typical (p50) | High (p90) |
| --- | --- | --- | --- |
| Crop | 1.13 km^2 | 1.27 km^2 | 1.69 km^2 |
| Wildland | 1.13 km^2 | 1.55 km^2 | 2.81 km^2 |
| Other | 1.13 km^2 | 1.41 km^2 | 2.44 km^2 |

### 5. 24-Hour PM2.5 Change Model (`POST /predict/pm25`)

- **Model:** Random Forest regressor (scikit-learn, 200 trees, minimum 20 samples per leaf, 78 features), selected over XGBoost, LightGBM, ridge regression, and baselines via time-ordered cross-validation on 362,981 fire-sensor pairs (May 2025 to August 2026).
- **Target:** Total ambient change `Delta PM2.5 = PM2.5(t + 24 h) - PM2.5(t)` in ug/m^3 on a 1 km x 1 km grid (~1,960 cells) within 25 km of a fire.
- **Features:** PM2.5 history (3 h mean, 24 h lag, 24 h mean/change, 50 km sensor median/count), current and 24 h past/forecast meteorology (temperature, humidity, u/v wind, boundary-layer height, precipitation), relative downwind/crosswind geometry, fire metrics, surrounding/upwind fires within 25/50/100 km, terrain/land cover, and sensor network.
- **Per-cell PM2.5 baseline priority:**
  1. `ground_sensor_local`: >= 1 valid OpenAQ sensor within 10 km (IDW).
  2. `ground_sensor_50km`: >= 2 valid sensors within 50 km (IDW).
  3. `cams`: CAMS gridded estimate (`experimental: true`).
  4. `unavailable`: no baseline data (`null` predictions).

## Backend and Frontend Architecture

### External `fume_Detection` Endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Service and model availability check |
| `POST` | `/track_fires` | Cluster raw VIIRS hotspots into fire events |
| `POST` | `/predict/hazard` | Weighted 0-100 hazard score and pillar breakdown |
| `POST` | `/predict/persistence` | 12-24 h persistence probability |
| `POST` | `/predict/expansion` | 12-24 h expansion probability and status |
| `POST` | `/predict/expansion-area` | Spread polygons (`current_footprint`, `predicted_footprint`, `growth_zone`, `uncertainty_outer`) |
| `POST` | `/predict/pm25` | 24 h PM2.5 change on a 1 km grid within 25 km |

### Next.js Application Routes

- `GET /api/hotspots`: Fetches VIIRS-only FIRMS feeds for a rolling window (`days`) or PKT date/time interval (`startDate`, `startTime`, `endDate`, `endTime`), clips to Pakistan, tracks fires via `/track_fires`, and preloads batch spread predictions and hazard ratings with server-side in-flight deduplication and 60 s caching.
- `POST /api/fire-models`: Runs `/predict/hazard`, `/predict/expansion`, and `/predict/expansion-area` for a selected VIIRS fire event.
- `POST /api/pm25`: Runs `/predict/pm25` for a selected fire event and returns the 1 km GeoJSON grid plus aggregated summary metrics.

### Frontend Features

- **Landing globe and live Pakistan airshed view:** Global preview points on the landing globe; live Pakistan-clipped VIIRS clusters load when entering map mode.
- **Temporal controls:** Active fires default to a 12-hour lookback with a 1-24 hour slider, a PKT date/time range picker (up to 10 days per query), and a 30-minute automatic refresh and page reload that preserves map state.
- **Map layers:** Hazard-color-coded enclosing cluster circles containing constituent VIIRS hotspot dots, chronological satellite pass trails (`P1 -> P2 -> ...`), on-map 12-24 h forecast callouts, predicted expansion polygons, 120 km city airshed isolation, and a toggleable 1 km PM2.5 grid (`Delta PM2.5` vs `Forecast PM2.5`) with per-cell hover popups.
- **Sidebar inspector:** Fires sorted by hazard rating (Extreme to Low), per-city airshed counts, hazard pillar breakdown, 12-24 h persistence/expansion/area metrics, 24 h PM2.5 plume summary, and land-cover mix.

## Operational Challenges

During live inference testing, out of 580 registered PM2.5 sensors across Pakistan on OpenAQ, only 162 (27.9%) were usable: 61% had stopped reporting entirely, and the remainder suffered from incomplete hourly logs or upstream HTTP 500 errors.

A key hurdle was a consistent 3-hour reporting delay on the Hawanama sensor network, which initially caused strict recency filters to drop all 70 working Hawanama stations. Expanding the sensor fetch window to 32 hours and permitting up to a 4-hour reporting lag recovered those stations.

Even after recovering Hawanama, ground sensors remain heavily concentrated in urban hubs such as Lahore and Islamabad, leaving rural Sindh, Khyber Pakhtunkhwa, Balochistan, and Gilgit-Baltistan sparsely covered. Sensor-only coverage accounts for 16% of Pakistan's area and 48% of recent fire events. Cells without at least two sensors within 50 km therefore fall back to CAMS baselines, which are marked `experimental` because the PM2.5 Random Forest model was trained on ground-sensor observations rather than CAMS fields.

## Hardware Integration

To close the rural ground-sensor gap in Pakistan's fire-prone agricultural and wildland corridors, we propose deploying low-cost networked PM2.5 sensor nodes that stream live particulate readings directly into the inference pipeline.

- *Hardware schematics, 3D enclosure model, and bill of materials (Wasiq): pending addition.*

## Research Abstract

- *Link to full research abstract and evaluation paper: pending addition.*

## Known Limitations

- Models and hazard cutoffs were developed on 2019-2025 Pakistan fires and should not be assumed to generalize outside Pakistan.
- Polar-orbiting VIIRS passes occur a few times per day; activity between passes or under thick cloud/smoke is unobserved.
- `VIIRS_NOAA21_NRT` uses the same 375 m VIIRS instrument as NOAA-20 and Suomi-NPP, but NOAA-21 was not present in the 2019-2025 training set.
- Expansion is rare (~0.4% of snapshots), so expansion alerts have substantial false-positive rates and represent risk indicators rather than certainties.
- `Delta PM2.5` predicts total ambient PM2.5 change (meteorology + background + nearby fires), not isolated smoke from a single fire.

## Local Development

### Environment Variables

Create `.env.local` in the project root:

```env
NEXT_PUBLIC_MAPBOX_TOKEN=your_mapbox_public_token
MAPBOX_ACCESS_TOKEN=your_mapbox_public_token
FIRMS_MAP_KEY=your_nasa_firms_map_key
FUME_API_URL=https://fume-detection-api.delightfulriver-be4a336e.centralindia.azurecontainerapps.io
FIRE_API_URL=https://fume-detection-api.delightfulriver-be4a336e.centralindia.azurecontainerapps.io
```

### Commands

```bash
npm install
npm run dev      # Start local development server (Next.js 16 + Turbopack)
npm run lint     # Run ESLint
npm run build    # Type-check and build production bundle
npm run start    # Serve production build
```


# API's and Data Used:
- Nasa Firms (Active and Historical Fire Data)
- Nasa Power (Meteorological Data: Temperature, Humidity, etc.)

Research Abstract and Paper:
https://www.overleaf.com/project/6b0b23e41f0f7cdcb581af85/share#6e0c9217670cc6369e9409e124191dccb28bc8f54a0a461d


# Challanges we faced
During live inference testing, we found that out of 580 registered PM2.5 sensors across Pakistan on OpenAQ, only 162 (27.9%) are usable because 61% have stopped reporting data altogether, while others suffer from incomplete hourly logs or server-side HTTP 500 API errors. A key technical hurdle we resolved was a consistent 3-hour reporting delay on the Hawanama network that initially caused strict recency filters to drop all 70 of its working sensors, which we fixed by expanding the fetch window to 32 hours and allowing up to a 4-hour delay.  Moreover, due to limited ground based sensor readings, we would take readings from sensors within 50km of that region and if that region does not have any sensors within 50km, use cams data as fallback. However, cams data is experimental since our model has not been trained on it.

Even with those sensors recovered, the geographic distribution remains heavily concentrated in major urban centers like Lahore and Islamabad, leaving large parts of rural Sindh, KP, Balochistan, and Gilgit-Baltistan uncovered and limiting sensor-only coverage to just 16% of the country and 48% of recent fire events, meaning we will need to combine live ground sensors with CAMS data to achieve nationwide coverage.


To further fix this we propose employing a hardware based solution that reports AQI and PM2.5 data for regions where no AQI monitors exist, and also alerts local authorities about it. Although we have fallbacks in place, this low-cost hardware gives us real, on-the-ground readings where none are otherwise available. We have included hardware as part of our project, along with 3D models and a paper explaining our methodology, and we encourage the judges to read it.
