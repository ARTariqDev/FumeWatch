"""Settings of the PM2.5 inference service (values can be overridden with environment variables)."""
import os


def _f(name, default):
    return float(os.environ.get(name, default))


GRID_RADIUS_KM = 25.0                       # operational radius (= training evaluation radius)
CELL_KM = 1.0
HORIZON_H = 24

# ground-sensor selection per cell
LOCAL_KM = _f("PM25_LOCAL_KM", 10)          # "local": at least LOCAL_MIN valid sensors within this distance
LOCAL_MIN = int(_f("PM25_LOCAL_MIN", 1))
WIDE_KM = _f("PM25_WIDE_KM", 50)            # "50 km": at least WIDE_MIN valid sensors within this distance
WIDE_MIN = int(_f("PM25_WIDE_MIN", 2))
IDW_POWER = 2.0
MAX_SENSORS = int(_f("PM25_MAX_SENSORS", 60))    # closest fresh sensors fetched per request (OpenAQ: 60 calls/min)
MAX_REPORT_LAG_H = int(_f("PM25_MAX_REPORT_LAG_H", 4))   # Hawanama publishes hourly values ~3 h late
SENSOR_CACHE_S = int(_f("PM25_SENSOR_CACHE_S", 1800))

# training quality-control rules (wildfire_pm25_model/preprocessing/pm25_qc.py)
QC_MIN, QC_MAX, QC_STUCK_H, QC_SPIKE_X, QC_SPIKE_ABS = 0.0, 1000.0, 12, 3.0, 150.0

OPENAQ_URL = os.environ.get("OPENAQ_BASE_URL", "https://api.openaq.org/v3")
OPENAQ_KEY_ENV = "OPENAQ_API_KEY"
OPENAQ_COUNTRY_ID = 109                     # Pakistan
OPENMETEO_FORECAST = os.environ.get("OPENMETEO_FORECAST_URL", "https://api.open-meteo.com/v1/forecast")
OPENMETEO_HIST_FC = os.environ.get("OPENMETEO_HISTFC_URL", "https://historical-forecast-api.open-meteo.com/v1/forecast")
OPENMETEO_PREV = os.environ.get("OPENMETEO_PREVRUNS_URL", "https://previous-runs-api.open-meteo.com/v1/forecast")
OPENMETEO_AQ = os.environ.get("OPENMETEO_AIRQUALITY_URL", "https://air-quality-api.open-meteo.com/v1/air-quality")
WEATHER_TIMEOUT_S = _f("PM25_WEATHER_TIMEOUT_S", 25)   # per request, 2 tries
LIVE_WEATHER_DAYS = 2                       # t within this many days of now -> live forecast API

# CAMS vs ground sensors (12 sensors, 6 cities, Oct 2025 - Feb 2026)
CAMS_COMPAT = {"median_level_ratio_cams_to_sensor": 0.60, "r_hourly": 0.56, "r_current_input": 0.52,
               "r_24h_change": 0.34, "cams_24h_change_spread_vs_sensor": 0.33}
