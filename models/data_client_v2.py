"""
data_client_v2.py - Stage 5 (v2) downloads. Keeps v1 (data_client.py, data/raw/) untouched.

Everything new goes to data/raw_v2/:
  firms/<source>_<start>_<end>.csv     extra VIIRS satellites + the NRT feed
  power_daily/power_<lat>_<lon>.json   NASA POWER daily, more parameters than v1
  power_hourly/...                     (optional) noon values for the Fire Weather Index

The FIRMS key is read from the environment variable FIRMS_MAP_KEY (never written anywhere).

Commands:
  python data_client_v2.py firms VIIRS_SNPP_SP        # one FIRMS source, its default date range
  python data_client_v2.py power-test                 # one POWER call with the v2 parameters
  python data_client_v2.py power-daily                # all weather cells (same cells as v1)
  python data_client_v2.py refresh-live 10            # last 10 days of the live NRT feed -> data/raw_v2/live/
  python data_client_v2.py refresh-live-weather       # last 45 days of POWER daily for live-fire cells -> data/raw_v2/power_live/
  python data_client_v2.py summary                    # rows, dates, failures, sizes

Live use (web app):
  refresh_live(10); refresh_live_weather(); dets = tracking.harmonize_v2(sources=load_live(), mask_file=tracking.DEPLOY_MASK)
  d, links, merges = tracking.track(dets); fires = tracking.summarise(d, merges)  -> api.Predictor / fire_hazard
"""
from datetime import datetime
from pathlib import Path
import json
import logging
import sys
import time

import pandas as pd

# Reuse the tested v1 helpers (chunking, retries, key handling, POWER cells) without changing them.
from data_client import (COMMON_COLUMNS, HOST, ENDPOINT, PAUSE_SECONDS, REGION_BBOX, POWER_URL,
                         POWER_COMMUNITY, POWER_START, check_power_text, fire_cells, get_map_key,
                         get_with_retries, make_chunks)

ROOT = Path(__file__).parent
RAW2 = ROOT / "data" / "raw_v2"
FIRMS_DIR = RAW2 / "firms"
POWER_DAILY_DIR = RAW2 / "power_daily"
LOG_FILE = RAW2 / "download_v2.log"

VIIRS_COLUMNS = COMMON_COLUMNS + ["bright_ti4", "bright_ti5"]
VIIRS_NRT_COLUMNS = [c for c in VIIRS_COLUMNS if c != "type"]     # NRT has no "type" (measured)

# source -> (expected columns, start, end). Date limits come from the FIRMS availability list.
FIRMS_SOURCES = {
    "VIIRS_SNPP_SP":    (VIIRS_COLUMNS, datetime(2019, 1, 1), datetime(2025, 12, 31)),   # labels
    "VIIRS_NOAA21_SP":  (VIIRS_COLUMNS, datetime(2023, 3, 1), datetime(2026, 7, 31)),    # live check + mask test
    "VIIRS_NOAA21_NRT": (VIIRS_NRT_COLUMNS, datetime(2024, 1, 17), datetime(2026, 7, 31)),  # SP/NRT overlap
}

# Live (near-real-time) feed for the web app: kept separate from the historical data in data_raw_v2/live/
LIVE_DIR = RAW2 / "live"
LIVE_SOURCES = {"VIIRS_NOAA20_NRT": "N20", "VIIRS_NOAA21_NRT": "N21"}
POWER_LIVE_DIR = RAW2 / "power_live"       # recent daily weather; the historical cache is never modified

# v1 parameters + soil wetness, max wind, specific humidity, cloud amount (all verified available)
POWER_V2_PARAMETERS = ("T2M,T2M_MAX,RH2M,WS10M,WD10M,PRECTOTCORR,"
                       "WS10M_MAX,QV2M,GWETTOP,GWETROOT,CLOUD_AMT")
POWER_V2_END = datetime(2025, 12, 31)

log = logging.getLogger("data_client_v2")


def setup_logging():
    for d in (FIRMS_DIR, POWER_DAILY_DIR):
        d.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
                        handlers=[logging.StreamHandler(sys.stdout), logging.FileHandler(LOG_FILE)])


def check_firms_text(text, expected):
    """Same checks as v1: not HTML, not an API message, parseable, expected columns present."""
    text = text.strip()
    if text.lower().startswith("<"):
        return False, "got an HTML page instead of CSV", 0
    if not text.startswith("latitude"):
        return False, f"API message: {text[:200]}", 0
    try:
        from io import StringIO
        df = pd.read_csv(StringIO(text))
    except Exception as e:
        return False, f"CSV could not be parsed: {e}", 0
    missing = [c for c in expected if c not in df.columns]
    if missing:
        return False, f"missing columns: {missing}", 0
    return True, "ok", len(df)


def download_firms(source):
    """Download one source in 5-day chunks; skip chunks already on disk (resumable)."""
    expected, start, end = FIRMS_SOURCES[source]
    key = get_map_key()
    failed, empty, rows = [], [], 0
    chunks = make_chunks(start, end)
    for i, (c_start, days) in enumerate(chunks, 1):
        c_end = c_start + pd.Timedelta(days=days - 1)
        name = f"{source}_{c_start:%Y-%m-%d}_{c_end:%Y-%m-%d}"
        out = FIRMS_DIR / f"{name}.csv"
        if out.exists():
            continue
        url = f"https://{HOST}/{ENDPOINT}/{key}/{source}/{REGION_BBOX}/{days}/{c_start:%Y-%m-%d}"
        text = get_with_retries(url, name, secret=key)
        time.sleep(PAUSE_SECONDS)
        if text is None:
            log.error("FAILED chunk %s: no response after retries", name)
            failed.append(name)
            continue
        ok, reason, n = check_firms_text(text, expected)
        if not ok:
            log.error("FAILED chunk %s: %s", name, reason)
            failed.append(name)
            continue
        tmp = out.with_suffix(".tmp")
        tmp.write_text(text.strip() + "\n")
        tmp.rename(out)
        rows += n
        if n == 0:
            log.info("EMPTY chunk %s (valid, 0 fires)", name)
            empty.append(name)
        if i % 50 == 0 or i == len(chunks):
            log.info("%s: chunk %d/%d, %d new rows", source, i, len(chunks), rows)
    log.info("%s finished: %d failed, %d empty", source, len(failed), len(empty))
    return failed, empty


def load_firms_v2(source):
    files = sorted(FIRMS_DIR.glob(f"{source}_*.csv"))
    frames = [pd.read_csv(f) for f in files]
    frames = [f for f in frames if not f.empty]
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()


def power_daily_url(lat, lon, start, end):
    return (f"{POWER_URL}?parameters={POWER_V2_PARAMETERS}&community={POWER_COMMUNITY}"
            f"&longitude={lon}&latitude={lat}&start={start:%Y%m%d}&end={end:%Y%m%d}&format=JSON")


def check_power_v2(text):
    ok, reason = check_power_text(text)          # v1 check (v1 parameters present)
    if not ok:
        return ok, reason
    params = json.loads(text)["properties"]["parameter"]
    missing = [p for p in POWER_V2_PARAMETERS.split(",") if p not in params]
    return (not missing), (f"missing parameters: {missing}" if missing else "ok")


POWER_HOURLY_URL = "https://power.larc.nasa.gov/api/temporal/hourly/point"
POWER_HOURLY_DIR = RAW2 / "power_hourly"
POWER_HOURLY_PARAMS = "T2M,RH2M,WS10M,PRECTOTCORR"


def noon_values(text):
    """
    Hourly POWER CSV (local solar time) -> one row per day with the inputs the Canadian FWI needs:
      t12, rh12, ws12_kmh = values at 12:00 local solar time
      p24_noon            = rain summed from 13:00 the previous day to 12:00 this day (mm)
    Returns None if the response is not the expected CSV.
    """
    from io import StringIO
    if "-END HEADER-" not in text:
        return None
    body = text.split("-END HEADER-", 1)[1].strip()
    df = pd.read_csv(StringIO(body))
    need = {"YEAR", "MO", "DY", "HR", "T2M", "RH2M", "WS10M", "PRECTOTCORR"}
    if not need.issubset(df.columns):
        return None
    df = df.replace(-999.0, float("nan"))
    df["time"] = pd.to_datetime(dict(year=df.YEAR, month=df.MO, day=df.DY)) + pd.to_timedelta(df.HR, "h")
    # shift by 12 h so that "13:00 previous day .. 12:00 this day" falls on one calendar date
    df["fwi_day"] = (df.time + pd.Timedelta(hours=11)).dt.normalize()
    p24 = df.groupby("fwi_day").PRECTOTCORR.agg(["sum", "count"])
    noon = df[df.HR == 12].set_index(df.time[df.HR == 12].dt.normalize())
    out = pd.DataFrame({"t12": noon.T2M, "rh12": noon.RH2M, "ws12_kmh": noon.WS10M * 3.6})
    out["p24_noon"] = p24["sum"].where(p24["count"] == 24)          # incomplete days -> NaN
    out.index.name = "date"
    return out


def ordered_cells():
    """Every weather cell with a hotspot; cells in/near Pakistan (within ~0.5 degree) first."""
    cells = fire_cells()
    try:
        from boundaries import assign_province, OUTSIDE
        import numpy as np
        lat = np.array([c[0] for c in cells])
        lon = np.array([c[1] for c in cells])
        near = np.zeros(len(cells), bool)
        for dlat in (-0.5, 0, 0.5):
            for dlon in (-0.5, 0, 0.5):
                near |= assign_province(lat + dlat, lon + dlon) != OUTSIDE
        return [c for c, n in zip(cells, near) if n] + [c for c, n in zip(cells, near) if not n], int(near.sum())
    except FileNotFoundError:
        return cells, None


def download_power_hourly():
    """Noon FWI inputs per cell, 2018-12-01 (FWI spin-up) to 2025-12-31. Raw hourly data is discarded."""
    POWER_HOURLY_DIR.mkdir(parents=True, exist_ok=True)
    cells, n_pk = ordered_cells()
    log.info("POWER hourly: %d cells (%s in/near Pakistan first)", len(cells), n_pk)
    failed = []
    for i, (lat, lon) in enumerate(cells, 1):
        out = POWER_HOURLY_DIR / f"noon_{lat:.2f}_{lon:.2f}.csv"
        if out.exists():
            continue
        url = (f"{POWER_HOURLY_URL}?parameters={POWER_HOURLY_PARAMS}&community={POWER_COMMUNITY}"
               f"&longitude={lon}&latitude={lat}&start={POWER_START:%Y%m%d}&end={POWER_V2_END:%Y%m%d}"
               f"&format=CSV&time-standard=LST")
        text = get_with_retries(url, out.stem, timeout=300)
        time.sleep(PAUSE_SECONDS)
        df = None if text is None else noon_values(text)
        if df is None or df.empty:
            log.error("FAILED hourly cell %s: %s", out.stem, "no response" if text is None else text[:200])
            failed.append(out.stem)
            continue
        tmp = out.with_suffix(".tmp")
        df.round(3).to_csv(tmp)
        tmp.rename(out)
        if i % 50 == 0 or i == len(cells):
            log.info("POWER hourly: cell %d/%d", i, len(cells))
    log.info("POWER hourly finished: %d failed", len(failed))
    return failed


def download_power_daily():
    """Same 0.5-degree cells as v1 (every cell that contains a hotspot)."""
    cells = fire_cells()
    # Pakistan first (primary experiment); cells within ~0.5 degree of Pakistan count as Pakistan,
    # so border fires have weather. The rest (supplementary experiment) are fetched afterwards.
    try:
        from boundaries import assign_province, OUTSIDE
        import numpy as np
        lat = np.array([c[0] for c in cells])
        lon = np.array([c[1] for c in cells])
        near = np.zeros(len(cells), bool)
        for dlat in (-0.5, 0, 0.5):
            for dlon in (-0.5, 0, 0.5):
                near |= assign_province(lat + dlat, lon + dlon) != OUTSIDE
        cells = [c for c, n in zip(cells, near) if n] + [c for c, n in zip(cells, near) if not n]
        log.info("POWER daily v2: %d cells in/near Pakistan fetched first", int(near.sum()))
    except FileNotFoundError:
        pass
    log.info("POWER daily v2: %d cells", len(cells))
    failed = []
    for i, (lat, lon) in enumerate(cells, 1):
        out = POWER_DAILY_DIR / f"power_{lat:.2f}_{lon:.2f}.json"
        if out.exists():
            continue
        text = get_with_retries(power_daily_url(lat, lon, POWER_START, POWER_V2_END), out.stem)
        time.sleep(PAUSE_SECONDS)
        ok, reason = (False, "no response after retries") if text is None else check_power_v2(text)
        if not ok:
            log.error("FAILED weather cell %s: %s", out.stem, reason)
            failed.append(out.stem)
            continue
        tmp = out.with_suffix(".tmp")
        tmp.write_text(text)
        tmp.rename(out)
        if i % 50 == 0 or i == len(cells):
            log.info("POWER daily v2: cell %d/%d", i, len(cells))
    log.info("POWER daily v2 finished: %d failed", len(failed))
    return failed


def power_test():
    url = power_daily_url(31.25, 70.25, datetime(2022, 5, 10), datetime(2022, 5, 12))
    text = get_with_retries(url, "power-v2-test")
    print("URL:", url)
    print(text[:1500] if text else "NO RESPONSE")
    print("check:", check_power_v2(text) if text else None)


def refresh_live(days=10, today=None):
    """
    Download the last `days` days of the near-real-time feed (NOAA-20 and NOAA-21) to data/raw_v2/live/.
    Chunks are always re-downloaded (today's file grows during the day) and files outside the window are
    removed, so data/raw_v2/live/ always holds exactly the recent window. Returns {source: (rows, failed)}.
    """
    from datetime import timedelta
    LIVE_DIR.mkdir(parents=True, exist_ok=True)
    key = get_map_key()
    from datetime import timezone
    end = (today or datetime.now(timezone.utc).replace(tzinfo=None)).replace(hour=0, minute=0, second=0, microsecond=0)
    start = end - timedelta(days=days - 1)
    keep, result = set(), {}
    for source in LIVE_SOURCES:
        rows, failed = 0, []
        for c_start, n_days in make_chunks(start, end):
            c_end = c_start + timedelta(days=n_days - 1)
            name = f"{source}_{c_start:%Y-%m-%d}_{c_end:%Y-%m-%d}"
            url = f"https://{HOST}/{ENDPOINT}/{key}/{source}/{REGION_BBOX}/{n_days}/{c_start:%Y-%m-%d}"
            text = get_with_retries(url, name, secret=key)
            time.sleep(PAUSE_SECONDS)
            ok, reason, n = (False, "no response after retries", 0) if text is None else check_firms_text(text, VIIRS_NRT_COLUMNS)
            if not ok:
                log.error("FAILED live chunk %s: %s", name, reason)
                failed.append(name)
                continue
            out = LIVE_DIR / f"{name}.csv"
            tmp = out.with_suffix(".tmp")
            tmp.write_text(text.strip() + "\n")
            tmp.rename(out)
            keep.add(out.name)
            rows += n
        result[source] = (rows, failed)
        log.info("live %s: %d rows, %d failed chunks", source, rows, len(failed))
    # keep an existing copy of any chunk that failed this time; drop everything outside the current window
    keep |= {f"{name}.csv" for _, failed in result.values() for name in failed}
    for f in LIVE_DIR.glob("*.csv"):
        if f.name not in keep:
            f.unlink()
    return result


def refresh_live_weather(days=45, only_fire_cells=True, max_age_hours=6):
    """
    Download the last `days` days of NASA POWER daily weather (same parameters as the historical cache) into
    data/raw_v2/power_live/power_<lat>_<lon>.json (overwritten each time). 45 days keeps "days since rain"
    (capped at 30) correct for recent dates. Cells: those containing the current live detections and their
    8 neighbours (only_fire_cells=True), or every cell in/near Pakistan. Days POWER has not published yet come
    back as -999 and are treated as missing (readers then use the latest published day, up to 3 days older).
    Returns the list of failed cells.
    """
    from datetime import timedelta, timezone
    import numpy as np
    POWER_LIVE_DIR.mkdir(parents=True, exist_ok=True)
    end = datetime.now(timezone.utc).replace(tzinfo=None, hour=0, minute=0, second=0, microsecond=0)
    start = end - timedelta(days=days)
    if only_fire_cells:
        live = load_live()
        pts = pd.concat([df[["latitude", "longitude"]] for df in live.values()]) if live else pd.DataFrame(columns=["latitude", "longitude"])
        cells = set()
        for la, lo in zip(pts.latitude, pts.longitude):
            for dla in (-0.5, 0, 0.5):
                for dlo in (-0.5, 0, 0.5):
                    a, b = la + dla, lo + dlo
                    cells.add((round(np.floor(a / 0.5) * 0.5 + 0.25, 2), round(np.floor(b / 0.5) * 0.5 + 0.25, 2)))
        cells = sorted(c for c in cells if 23 <= c[0] <= 38 and 60 <= c[1] <= 78)
        # keep cells in/near Pakistan only (the primary system); a cell counts if any point 0.5 deg around it is in Pakistan
        from boundaries import OUTSIDE, assign_province
        lat = np.array([c[0] for c in cells])
        lon = np.array([c[1] for c in cells])
        near = np.zeros(len(cells), bool)
        for dla in (-0.5, 0, 0.5):
            for dlo in (-0.5, 0, 0.5):
                near |= assign_province(lat + dla, lon + dlo) != OUTSIDE
        cells = [c for c, n in zip(cells, near) if n]
    else:
        cells, n_pk = ordered_cells()
        cells = cells[:n_pk] if n_pk else cells
    log.info("live weather: %d cells, %s to %s", len(cells), f"{start:%Y-%m-%d}", f"{end:%Y-%m-%d}")
    failed = []
    for i, (lat, lon) in enumerate(cells, 1):
        out = POWER_LIVE_DIR / f"power_{lat:.2f}_{lon:.2f}.json"
        if out.exists() and (time.time() - out.stat().st_mtime) < max_age_hours * 3600:
            continue                                     # refreshed recently enough
        text = get_with_retries(power_daily_url(lat, lon, start, end), out.stem)
        time.sleep(PAUSE_SECONDS)
        ok, reason = (False, "no response after retries") if text is None else check_power_v2(text)
        if not ok:
            log.error("FAILED live weather cell %s: %s", out.stem, reason)
            failed.append(out.stem)
            continue
        tmp = out.with_suffix(".tmp")
        tmp.write_text(text)
        tmp.rename(out)
        if i % 25 == 0 or i == len(cells):
            log.info("live weather: cell %d/%d", i, len(cells))
    log.info("live weather finished: %d failed", len(failed))
    return failed


def load_live():
    """Recent NRT detections as {"N20": DataFrame, "N21": DataFrame}, ready for tracking.harmonize_v2(sources=...)."""
    out = {}
    for source, sat in LIVE_SOURCES.items():
        frames = [pd.read_csv(f) for f in sorted(LIVE_DIR.glob(f"{source}_*.csv"))]
        frames = [f for f in frames if not f.empty]
        if frames:
            out[sat] = pd.concat(frames, ignore_index=True).drop_duplicates()
    return out


def summary():
    for source in FIRMS_SOURCES:
        files = list(FIRMS_DIR.glob(f"{source}_*.csv"))
        df = load_firms_v2(source)
        print(f"\n===== {source}: {len(files)} files, {len(df):,} rows =====")
        if df.empty:
            continue
        print("columns:", list(df.columns))
        print("date range:", df.acq_date.min(), "to", df.acq_date.max())
        print("rows per year:", df.acq_date.str[:4].value_counts().sort_index().to_dict())
        print("version values:", df.version.astype(str).unique()[:5].tolist())
    n_power = len(list(POWER_DAILY_DIR.glob("power_*.json")))
    print(f"\n===== POWER daily v2: {n_power} cell files =====")
    for line in (LOG_FILE.read_text().splitlines() if LOG_FILE.exists() else []):
        if "FAILED" in line or "EMPTY" in line:
            print("  log:", line)
    files = [f for f in RAW2.rglob("*") if f.is_file()]
    print(f"\nTotal size of data/raw_v2: {sum(f.stat().st_size for f in files) / 1e6:.1f} MB in {len(files)} files")


if __name__ == "__main__":
    setup_logging()
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "firms":
        print(download_firms(sys.argv[2]))
    elif cmd == "power-test":
        power_test()
    elif cmd == "power-daily":
        print("failed cells:", download_power_daily())
    elif cmd == "power-hourly":
        print("failed cells:", download_power_hourly())
    elif cmd == "refresh-live":
        print(refresh_live(int(sys.argv[2]) if len(sys.argv) > 2 else 10))
    elif cmd == "refresh-live-weather":
        print("failed cells:", refresh_live_weather(only_fire_cells="--all" not in sys.argv))
    elif cmd == "summary":
        summary()
    else:
        print(__doc__)
