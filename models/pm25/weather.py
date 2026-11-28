"""
Weather features at time t for 0.25 deg cells, computed with the SAME function as in training
(wildfire_pm25_model/features/build_features.weather_table).

  t within LIVE_WEATHER_DAYS of now : Open-Meteo forecast API (past + next 48 h, one run). The next-24 h values
                                      are a fresh forecast (lead 0-24 h); training used day-ahead forecasts
                                      (lead ~24-48 h) -> documented mismatch, forecasts are usually better live.
  older t                           : the training sources (historical-forecast API for <= t, previous-runs
                                      *_previous_day1 for t+1..t+24), i.e. identical to the training features.
"""
import logging
from concurrent.futures import ThreadPoolExecutor

import pandas as pd
import requests

from . import config as C

log = logging.getLogger("pm25.weather")
NOW_VARS = ["temperature_2m", "relative_humidity_2m", "precipitation", "wind_speed_10m", "wind_direction_10m",
            "boundary_layer_height"]
FC_VARS = NOW_VARS[:5]


def cell_key(lat, lon):
    return round(round(lat / 0.25) * 0.25, 2), round(round(lon / 0.25) * 0.25, 2)


def _get(url, params, tries=2):
    for k in range(tries):
        try:
            r = requests.get(url, params=params, timeout=C.WEATHER_TIMEOUT_S)
            r.raise_for_status()
            break
        except requests.RequestException:
            if k == tries - 1:
                raise
    h = pd.DataFrame(r.json()["hourly"])
    h["time"] = pd.to_datetime(h.time)
    return h.set_index("time").rename(columns=lambda c: c.replace("_previous_day1", ""))


def weather_at(cells, t, weather_table):
    """{cell: Series of weather features at hour t} ; mode in {"live_forecast", "training_sources"}"""
    t_naive = t.tz_convert("UTC").tz_localize(None)
    live = (pd.Timestamp.now(tz="UTC") - t) <= pd.Timedelta(days=C.LIVE_WEATHER_DAYS)

    def one(cell):
        la, lo = cell
        base = dict(latitude=la, longitude=lo, timezone="GMT", wind_speed_unit="ms")
        try:
            if live:
                n = _get(C.OPENMETEO_FORECAST, {**base, "hourly": ",".join(NOW_VARS), "past_days": 3, "forecast_days": 2})
                f = n[FC_VARS]
            else:
                d0, d1 = (t_naive - pd.Timedelta(days=2)).strftime("%Y-%m-%d"), (t_naive + pd.Timedelta(days=2)).strftime("%Y-%m-%d")
                n = _get(C.OPENMETEO_HIST_FC, {**base, "hourly": ",".join(NOW_VARS), "start_date": d0, "end_date": d1})
                f = _get(C.OPENMETEO_PREV, {**base, "hourly": ",".join(f"{v}_previous_day1" for v in FC_VARS),
                                             "start_date": d0, "end_date": d1})
            tab = weather_table(n, f)
            return cell, (tab.loc[t_naive] if t_naive in tab.index else None)
        except (requests.RequestException, KeyError, ValueError) as e:
            log.warning("weather request failed for %s,%s: %s", la, lo, e)
            return cell, None

    with ThreadPoolExecutor(8) as pool:                  # cells in parallel (keeps requests under the gateway limit)
        out = dict(pool.map(one, cells))
    return out, ("live_forecast" if live else "training_sources")
