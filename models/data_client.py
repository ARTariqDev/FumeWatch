"""
data_client.py - downloads all raw data for the fire-spread model.

What it does, in plain words:
  1. Fire hotspots from NASA FIRMS (VIIRS + MODIS), a few days per request,
     each request saved to data/raw/<source>_<start>_<end>.csv
  2. Daily weather from NASA POWER, one request per 0.5-degree grid cell,
     each saved to data/raw/power_<lat>_<lon>.json
  3. Files that already exist are skipped, so you can re-run to resume.

The FIRMS key is read from the environment variable FIRMS_MAP_KEY.
It is never written to code, files or logs.

Commands (run from the project folder):
  python data_client.py pilot        # one month, one source, prints a sample
  python data_client.py firms        # full fire history, both sources
  python data_client.py power-test   # one weather call, prints raw response
  python data_client.py power        # weather for every cell that has fires
  python data_client.py summary      # columns, dtypes, row counts, sizes
  python data_client.py refresh      # top up the cache with newer data
"""
from datetime import datetime, timedelta
from io import StringIO
from pathlib import Path
import json
import logging
import os
import sys
import time

import pandas as pd
import requests

# --- CONFIGURATION (FIRMS part kept from the original script) ---
HOST = "firms.modaps.eosdis.nasa.gov"
ENDPOINT = "api/area/csv"
KEY_ENV_VAR = "FIRMS_MAP_KEY"            # the key lives here, not in code
SOURCES = ["VIIRS_NOAA20_SP", "MODIS_SP"]  # SP = standard processing
REGION_BBOX = "60,23,78,38"              # West, South, East, North
STEP_DAYS = 5                            # API limit, tested: "Expects [1..5]"

START_DATE = datetime(2019, 1, 1)
END_DATE = datetime(2025, 12, 31)

RAW_DIR = Path(__file__).parent / "data" / "raw"
LOG_FILE = RAW_DIR / "download.log"

PAUSE_SECONDS = 1.0                      # short rest between calls
RETRY_WAITS = [10, 30, 90]               # growing waits before retry 1, 2, 3

# Columns we expect in every FIRMS response (taken from real responses).
COMMON_COLUMNS = ["latitude", "longitude", "scan", "track", "acq_date",
                  "acq_time", "satellite", "instrument", "confidence",
                  "version", "frp", "daynight", "type"]
EXPECTED_COLUMNS = {
    "VIIRS_NOAA20_SP": COMMON_COLUMNS + ["bright_ti4", "bright_ti5"],
    "MODIS_SP": COMMON_COLUMNS + ["brightness", "bright_t31"],
}

# --- NASA POWER (weather). ASSUMPTION: endpoint + parameters, please verify.
POWER_URL = "https://power.larc.nasa.gov/api/temporal/daily/point"
POWER_PARAMETERS = "T2M,T2M_MAX,RH2M,WS10M,WD10M,PRECTOTCORR"
POWER_COMMUNITY = "AG"
POWER_CELL_DEG = 0.5                     # our cache grid: 0.5 x 0.5 degrees
POWER_START = datetime(2018, 12, 1)      # 1 month early, for "days since rain"

log = logging.getLogger("data_client")


def setup_logging():
    """Log to the screen and to data/raw/download.log."""
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        handlers=[logging.StreamHandler(sys.stdout),
                  logging.FileHandler(LOG_FILE)],
    )


def get_map_key():
    """Read the FIRMS key from the environment. Stop if it is missing."""
    key = os.environ.get(KEY_ENV_VAR, "").strip()
    if not key:
        sys.exit(f"ERROR: environment variable {KEY_ENV_VAR} is not set.")
    return key


def get_with_retries(url, label, secret=None, timeout=120):
    """
    GET a URL. On failure wait and retry, up to 3 retries.
    Returns the response text, or None if every attempt failed.
    `secret` (the API key) is removed from any error text before logging.
    """
    for attempt in range(len(RETRY_WAITS) + 1):
        try:
            response = requests.get(url, timeout=timeout)
            response.raise_for_status()
            return response.text
        except requests.exceptions.RequestException as e:
            message = str(e)
            if secret:
                message = message.replace(secret, "<KEY>")
            log.warning("%s attempt %d failed: %s", label, attempt + 1, message)
            if attempt < len(RETRY_WAITS):
                time.sleep(RETRY_WAITS[attempt])
    return None


# ---------------------------------------------------------------- FIRMS ----

def make_chunks(start_date, end_date, step_days=STEP_DAYS):
    """Split a date range into (chunk_start, number_of_days) pieces."""
    chunks = []
    current = start_date
    while current <= end_date:
        remaining = (end_date - current).days + 1
        days = min(step_days, remaining)
        chunks.append((current, days))
        current += timedelta(days=step_days)
    return chunks


def check_firms_text(text, source):
    """
    Check one FIRMS response. Returns (ok, reason, n_rows).
    Bad: HTML page, error message, or missing columns. Empty is OK.
    """
    text = text.strip()
    if text.lower().startswith("<"):
        return False, "got an HTML page instead of CSV", 0
    if not text.startswith("latitude"):
        return False, f"API message: {text[:200]}", 0
    try:
        df = pd.read_csv(StringIO(text))
    except Exception as e:  # unreadable CSV
        return False, f"CSV could not be parsed: {e}", 0
    missing = [c for c in EXPECTED_COLUMNS[source] if c not in df.columns]
    if missing:
        return False, f"missing columns: {missing}", 0
    return True, "ok", len(df)


def download_firms(source, start_date, end_date):
    """
    Download one source for a date range, one file per chunk.
    Returns a dict with lists of failed and empty chunk names.
    """
    key = get_map_key()
    failed, empty, total_rows = [], [], 0
    chunks = make_chunks(start_date, end_date)

    for i, (chunk_start, days) in enumerate(chunks, 1):
        chunk_end = chunk_start + timedelta(days=days - 1)
        date_str = chunk_start.strftime("%Y-%m-%d")
        name = f"{source}_{date_str}_{chunk_end.strftime('%Y-%m-%d')}"
        out_file = RAW_DIR / f"{name}.csv"

        if out_file.exists():            # already downloaded -> resume
            continue

        url = f"https://{HOST}/{ENDPOINT}/{key}/{source}/{REGION_BBOX}/{days}/{date_str}"
        text = get_with_retries(url, name, secret=key)
        time.sleep(PAUSE_SECONDS)

        if text is None:
            log.error("FAILED chunk %s: no response after retries", name)
            failed.append(name)
            continue

        ok, reason, n_rows = check_firms_text(text, source)
        if not ok:
            log.error("FAILED chunk %s: %s", name, reason)
            failed.append(name)
            continue

        # Write to a temp file first so a crash never leaves a half file.
        tmp_file = out_file.with_suffix(".tmp")
        tmp_file.write_text(text.strip() + "\n")
        tmp_file.rename(out_file)

        total_rows += n_rows
        if n_rows == 0:
            log.info("EMPTY chunk %s (valid, 0 fires)", name)
            empty.append(name)
        if i % 20 == 0 or i == len(chunks):
            log.info("%s: chunk %d/%d done, %d new rows so far",
                     source, i, len(chunks), total_rows)

    log.info("%s finished: %d failed, %d empty", source, len(failed), len(empty))
    return {"failed": failed, "empty": empty}


def load_raw_firms(source):
    """Read every saved chunk of one source into a single table."""
    files = sorted(RAW_DIR.glob(f"{source}_*.csv"))
    frames = [pd.read_csv(f) for f in files]
    frames = [f for f in frames if not f.empty]
    if not frames:
        return pd.DataFrame()
    return pd.concat(frames, ignore_index=True)


# ---------------------------------------------------------------- POWER ----

def power_cell(lat, lon):
    """Snap a point to the centre of its 0.5-degree cache cell."""
    half = POWER_CELL_DEG / 2
    cell_lat = (lat // POWER_CELL_DEG) * POWER_CELL_DEG + half
    cell_lon = (lon // POWER_CELL_DEG) * POWER_CELL_DEG + half
    return round(float(cell_lat), 2), round(float(cell_lon), 2)


def power_file(cell_lat, cell_lon):
    return RAW_DIR / f"power_{cell_lat:.2f}_{cell_lon:.2f}.json"


def power_url(cell_lat, cell_lon, start_date, end_date):
    return (f"{POWER_URL}?parameters={POWER_PARAMETERS}"
            f"&community={POWER_COMMUNITY}"
            f"&longitude={cell_lon}&latitude={cell_lat}"
            f"&start={start_date.strftime('%Y%m%d')}"
            f"&end={end_date.strftime('%Y%m%d')}&format=JSON")


def check_power_text(text):
    """Check a POWER response. Returns (ok, reason)."""
    try:
        data = json.loads(text)
        params = data["properties"]["parameter"]
    except (ValueError, KeyError, TypeError):
        return False, f"not the expected JSON: {text[:200]}"
    missing = [p for p in POWER_PARAMETERS.split(",") if p not in params]
    if missing:
        return False, f"missing parameters: {missing}"
    return True, "ok"


def download_power_cell(cell_lat, cell_lon, start_date, end_date, force=False):
    """Download one grid cell of daily weather. Returns True if saved/cached."""
    out_file = power_file(cell_lat, cell_lon)
    if out_file.exists() and not force:
        return True
    label = out_file.stem
    text = get_with_retries(power_url(cell_lat, cell_lon, start_date, end_date), label)
    time.sleep(PAUSE_SECONDS)
    if text is None:
        log.error("FAILED weather cell %s: no response after retries", label)
        return False
    ok, reason = check_power_text(text)
    if not ok:
        log.error("FAILED weather cell %s: %s", label, reason)
        return False
    tmp_file = out_file.with_suffix(".tmp")
    tmp_file.write_text(text)
    tmp_file.rename(out_file)
    return True


def fire_cells():
    """All weather cells that contain at least one downloaded hotspot."""
    cells = set()
    for source in SOURCES:
        df = load_raw_firms(source)
        for lat, lon in zip(df.get("latitude", []), df.get("longitude", [])):
            cells.add(power_cell(lat, lon))
    return sorted(cells)


def download_power(start_date, end_date, force=False):
    """Download weather for every cell with fires. Returns failed cell names."""
    cells = fire_cells()
    log.info("Weather: %d grid cells contain hotspots", len(cells))
    failed = []
    for i, (cell_lat, cell_lon) in enumerate(cells, 1):
        if not download_power_cell(cell_lat, cell_lon, start_date, end_date, force):
            failed.append(power_file(cell_lat, cell_lon).stem)
        if i % 25 == 0 or i == len(cells):
            log.info("Weather: cell %d/%d done", i, len(cells))
    log.info("Weather finished: %d failed cells", len(failed))
    return failed


# -------------------------------------------------------------- REFRESH ----

def refresh_cache():
    """
    Top up the local cache (needs internet; predict() never calls this).
    - FIRMS: downloads any chunks from START_DATE up to yesterday that are
      not on disk yet. Standard-processing data lags a few months, so recent
      chunks may fail the check and are simply logged.
    - POWER: re-downloads every weather cell up to yesterday.
    """
    setup_logging()
    yesterday = datetime.now().replace(hour=0, minute=0, second=0,
                                       microsecond=0) - timedelta(days=1)
    for source in SOURCES:
        download_firms(source, START_DATE, yesterday)
    download_power(POWER_START, yesterday, force=True)


# -------------------------------------------------------------- REPORTS ----

def print_summary():
    """Print columns, dtypes, row counts per year, date range and sizes."""
    for source in SOURCES:
        df = load_raw_firms(source)
        n_files = len(list(RAW_DIR.glob(f"{source}_*.csv")))
        print(f"\n===== {source}: {n_files} chunk files, {len(df)} rows =====")
        if df.empty:
            continue
        print("columns:", list(df.columns))
        print("dtypes:")
        print(df.dtypes.to_string())
        print("date range:", df["acq_date"].min(), "to", df["acq_date"].max())
        print("rows per year:")
        print(df["acq_date"].str[:4].value_counts().sort_index().to_string())

    power_files = list(RAW_DIR.glob("power_*.json"))
    print(f"\n===== NASA POWER: {len(power_files)} cell files =====")

    all_files = [f for f in RAW_DIR.iterdir() if f.is_file()]
    size_mb = sum(f.stat().st_size for f in all_files) / 1e6
    print(f"\nTotal size of data/raw: {size_mb:.1f} MB in {len(all_files)} files")


def run_pilot():
    """Small proof run: one source, one month. Prints a sample."""
    source = SOURCES[0]
    result = download_firms(source, datetime(2025, 10, 1), datetime(2025, 10, 31))
    files = sorted(RAW_DIR.glob(f"{source}_2025-10-*.csv"))
    df = pd.concat([pd.read_csv(f) for f in files], ignore_index=True)
    print(f"\nPILOT: {source}, October 2025, {len(files)} files, {len(df)} rows")
    print("failed chunks:", result["failed"], "| empty chunks:", result["empty"])
    print("columns:", list(df.columns))
    print(df.dtypes.to_string())
    print(df.head(5).to_string())


def run_power_test():
    """One weather call, raw response printed (cut to the first 3 days)."""
    cell_lat, cell_lon = power_cell(31.52, 74.35)   # cell containing Lahore
    url = power_url(cell_lat, cell_lon, datetime(2025, 10, 1), datetime(2025, 10, 3))
    print("URL:", url)
    text = get_with_retries(url, "power-test")
    if text is None:
        sys.exit("ERROR: POWER test call failed after retries.")
    print("RAW RESPONSE:")
    print(text)
    print("\ncheck:", check_power_text(text))


if __name__ == "__main__":
    setup_logging()
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command == "pilot":
        run_pilot()
    elif command == "firms":
        problems = {s: download_firms(s, START_DATE, END_DATE) for s in SOURCES}
        for s, p in problems.items():
            print(f"{s}: failed={p['failed']} empty={p['empty']}")
    elif command == "power-test":
        run_power_test()
    elif command == "power":
        print("failed cells:", download_power(POWER_START, END_DATE))
    elif command == "summary":
        print_summary()
    elif command == "refresh":
        refresh_cache()
    else:
        print(__doc__)
