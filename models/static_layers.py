"""
static_layers.py - land cover (ESA WorldCover 2021) and terrain (Copernicus DEM GLO-90)
summarised onto one common grid for Stage 5 (v2).

Grid: 1/300 degree (about 370 m x 320 m) covering the FIRMS box 60-78E, 23-38N
      -> 4500 rows (north to south) x 5400 columns (west to east).
Each raw tile is downloaded, summarised, and DELETED, so temporary disk stays small.

Outputs (data/v2/static/):
  landcover_grid.npz : percent of each group per cell (uint8 0-100) + percent of valid pixels
       groups: forest (10), shrub_grass (20, 30, 90), crop (40), urban (50),
               bare_other (60, 70, 95, 100), water (80)
  terrain_grid.npz   : elevation (m, int16), slope (deg x 2, uint8), aspect sin/cos (x100, int8),
                       tpi (m, int16: elevation minus mean elevation within ~5 km)
  static_meta.json   : sources, tiles used/missing, coverage
Run: python static_layers.py worldcover | dem | summary
"""
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import rasterio
import requests
from scipy.ndimage import uniform_filter

ROOT = Path(__file__).parent
TMP = ROOT / "data" / "raw_v2" / "tmp_tiles"
OUT = ROOT / "data" / "v2" / "static"
W, S, E, N = 60, 23, 78, 38
CELLS_PER_DEG = 300
NROW, NCOL = (N - S) * CELLS_PER_DEG, (E - W) * CELLS_PER_DEG

WC_URL = "https://esa-worldcover.s3.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{tile}_Map.tif"
# The network here is slow (~50-250 KB/s), so instead of downloading 10 m tiles (~3 GB) we read
# the COG's built-in 4x overview (40 m pixels) directly from the bucket (~1/16 of the data).
# Each 370 m cell then holds 10 x 10 = 100 sampled pixels. Overview pixels are resampled from
# 10 m by ESA's processing (method not stated in the file) - recorded as a limitation.
WC_OVERVIEW_LEVEL = 1                       # 0 -> 2x, 1 -> 4x
WC_PX_PER_DEG = 12000 // 4                  # 40 m overview pixels: 1/3000 degree
WC_BLOCK = WC_PX_PER_DEG // CELLS_PER_DEG   # 10 x 10 pixels per grid cell
os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("GDAL_HTTP_MAX_RETRY", "6")
os.environ.setdefault("GDAL_HTTP_RETRY_DELAY", "15")
os.environ.setdefault("GDAL_HTTP_TIMEOUT", "180")
GROUPS = ["forest", "shrub_grass", "crop", "urban", "bare_other", "water"]
LUT = np.full(256, 255, np.uint8)           # 255 = no data
for code, g in {10: 0, 20: 1, 30: 1, 90: 1, 40: 2, 50: 3, 60: 4, 70: 4, 95: 4, 100: 4, 80: 5}.items():
    LUT[code] = g

DEM_URL = ("https://copernicus-dem-90m.s3.amazonaws.com/Copernicus_DSM_COG_30_{ns}{lat:02d}_00_"
           "{ew}{lon:03d}_00_DEM/Copernicus_DSM_COG_30_{ns}{lat:02d}_00_{ew}{lon:03d}_00_DEM.tif")
# Slow network: read the COG's 2x overview (~180 m) remotely instead of full 90 m tiles (~1.2 GB).
# Slope from 180 m pixels slightly underestimates very steep terrain - recorded as a limitation.
DEM_OVERVIEW_LEVEL = 0                      # 0 -> 2x overview
DEM_PX_PER_DEG = 1200 // 2                  # 6 arc-second pixels (valid below 50 degrees latitude)
DEM_BLOCK = DEM_PX_PER_DEG // CELLS_PER_DEG # 2 x 2 pixels per grid cell


def download(url, dest, tries=5):
    """Stream a file to disk with resume and growing waits. Returns False on 404."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(tries):
        try:
            have = dest.stat().st_size if dest.exists() else 0
            headers = {"Range": f"bytes={have}-"} if have else {}
            with requests.get(url, stream=True, timeout=120, headers=headers) as r:
                if r.status_code == 404:
                    return False
                if r.status_code == 416:          # already complete
                    return True
                r.raise_for_status()
                mode = "ab" if r.status_code == 206 else "wb"
                with open(dest, mode) as f:
                    for chunk in r.iter_content(1 << 20):
                        f.write(chunk)
            return True
        except requests.RequestException as e:
            print(f"   download attempt {attempt + 1} failed: {e}", flush=True)
            time.sleep([10, 30, 60, 120, 240][attempt])
    raise RuntimeError(f"download failed after {tries} tries: {url}")


def grid_rows_cols(lat_top, lon_left, n_lat_deg, n_lon_deg):
    """Grid slice covered by a tile whose top-left corner is (lat_top, lon_left), clipped to the box."""
    top, bottom = min(lat_top, N), max(lat_top - n_lat_deg, S)
    left, right = max(lon_left, W), min(lon_left + n_lon_deg, E)
    if top <= bottom or right <= left:
        return None
    r0, r1 = round((N - top) * CELLS_PER_DEG), round((N - bottom) * CELLS_PER_DEG)
    c0, c1 = round((left - W) * CELLS_PER_DEG), round((right - W) * CELLS_PER_DEG)
    return (top, bottom, left, right), (r0, r1, c0, c1)


# ------------------------------------------------------------- WorldCover ----

def build_worldcover():
    OUT.mkdir(parents=True, exist_ok=True)
    out_file = OUT / "landcover_grid.npz"
    part_file = OUT / "landcover_partial.npz"          # resume support
    if part_file.exists():
        z = np.load(part_file, allow_pickle=True)
        frac, valid, done = z["frac"], z["valid"], set(z["done"].tolist())
    else:
        frac = np.zeros((len(GROUPS), NROW, NCOL), np.uint8)
        valid = np.zeros((NROW, NCOL), np.uint8)
        done = set()
    tiles = [f"N{lat:02d}E{lon:03d}" for lat in range(21, 37, 3) for lon in range(60, 76, 3)]
    missing = []
    for k, tile in enumerate(tiles, 1):
        if tile in done:
            continue
        lat_s, lon_w = int(tile[1:3]), int(tile[4:7])
        span = grid_rows_cols(lat_s + 3, lon_w, 3, 3)
        if span is None:
            done.add(tile)
            continue
        (top, bottom, left, right), (r0, r1, c0, c1) = span
        t0 = time.time()
        url = "/vsicurl/" + WC_URL.format(tile=tile)
        try:
            src = rasterio.open(url, overview_level=WC_OVERVIEW_LEVEL)
        except rasterio.errors.RasterioIOError:
            missing.append(tile)                               # no tile = all sea
            done.add(tile)
            continue
        with src:
            # pixel offsets inside the (overview) tile for the clipped area
            pr0 = round((src.bounds.top - top) * WC_PX_PER_DEG)
            pc0 = round((left - src.bounds.left) * WC_PX_PER_DEG)
            n_rows_cells, n_cols_cells = r1 - r0, c1 - c0
            strip = 100                                        # grid rows per read
            for rr in range(0, n_rows_cells, strip):
                nr = min(strip, n_rows_cells - rr)
                win = rasterio.windows.Window(pc0, pr0 + rr * WC_BLOCK, n_cols_cells * WC_BLOCK, nr * WC_BLOCK)
                for attempt in range(6):                       # slow/unstable network: retry reads
                    try:
                        raw = src.read(1, window=win)
                        break
                    except rasterio.errors.RasterioIOError as e:
                        print(f"   read retry {attempt + 1} for {tile}: {e}", flush=True)
                        time.sleep([10, 30, 60, 120, 240, 300][attempt])
                else:
                    raise RuntimeError(f"WorldCover {tile}: read failed 6 times")
                grp = LUT[raw]
                grp = grp.reshape(nr, WC_BLOCK, n_cols_cells, WC_BLOCK)
                total_valid = (grp != 255).sum(axis=(1, 3))
                for g in range(len(GROUPS)):
                    cnt = (grp == g).sum(axis=(1, 3))
                    frac[g, r0 + rr:r0 + rr + nr, c0:c1] = np.where(
                        total_valid > 0, np.round(100 * cnt / np.maximum(total_valid, 1)), 0)
                valid[r0 + rr:r0 + rr + nr, c0:c1] = np.round(100 * total_valid / WC_BLOCK ** 2)
        done.add(tile)
        np.savez(part_file, frac=frac, valid=valid, done=np.array(sorted(done)))
        print(f"WorldCover {tile} ({k}/{len(tiles)}) done in {time.time() - t0:.0f}s", flush=True)
    np.savez_compressed(out_file, frac=frac, valid=valid, groups=np.array(GROUPS),
                        grid=np.array([W, S, E, N, CELLS_PER_DEG]))
    part_file.unlink(missing_ok=True)
    meta_update({"worldcover": {"source": "ESA WorldCover 10 m 2021 v200 (AWS esa-worldcover)",
                                "read_resolution": "4x COG overview (40 m), 100 samples per 370 m cell",
                                "tiles": tiles, "missing_tiles": missing, "groups": GROUPS}})
    print(f"Saved {out_file}; missing tiles: {missing}")


# ------------------------------------------------------------------- DEM -----

def build_dem():
    OUT.mkdir(parents=True, exist_ok=True)
    elev = np.full((NROW, NCOL), np.nan, np.float32)
    slope = np.full((NROW, NCOL), np.nan, np.float32)
    asin = np.full((NROW, NCOL), np.nan, np.float32)
    acos = np.full((NROW, NCOL), np.nan, np.float32)
    missing = []
    for lat in range(S, N):
        for lon in range(W, E):
            url = "/vsicurl/" + DEM_URL.format(ns="N", lat=lat, ew="E", lon=lon)
            try:
                src = rasterio.open(url, overview_level=DEM_OVERVIEW_LEVEL)
            except rasterio.errors.RasterioIOError:
                missing.append(f"N{lat}E{lon}")       # no tile = sea (Copernicus convention)
                continue
            with src:
                for attempt in range(6):                   # slow/unstable network: retry reads
                    try:
                        z = src.read(1).astype(np.float32)
                        break
                    except rasterio.errors.RasterioIOError as e:
                        print(f"   read retry {attempt + 1} for N{lat}E{lon}: {e}", flush=True)
                        time.sleep([10, 30, 60, 120, 240, 300][attempt])
                else:
                    raise RuntimeError(f"DEM N{lat}E{lon}: read failed 6 times")
                if src.nodata is not None:
                    z[z == src.nodata] = np.nan
                b = src.bounds
            ny, nx = z.shape
            if nx != DEM_PX_PER_DEG or ny != DEM_PX_PER_DEG:
                raise ValueError(f"unexpected DEM tile shape {z.shape} at N{lat}E{lon}")
            # slope/aspect with metric pixel spacing (rows run north -> south)
            lat_rows = b.top - (np.arange(ny) + 0.5) / DEM_PX_PER_DEG
            dy_m = 111_320 / DEM_PX_PER_DEG
            dx_m = dy_m * np.cos(np.radians(lat_rows))[:, None]
            dz_drow, dz_dcol = np.gradient(z)
            dz_de = dz_dcol / dx_m
            dz_dn = -dz_drow / dy_m
            s = np.degrees(np.arctan(np.hypot(dz_de, dz_dn)))
            asp = np.arctan2(-dz_de, -dz_dn)                 # direction the slope faces (from north)

            def block(a):
                return np.nanmean(a.reshape(ny // DEM_BLOCK, DEM_BLOCK, nx // DEM_BLOCK, DEM_BLOCK), axis=(1, 3))

            span = grid_rows_cols(lat + 1, lon, 1, 1)
            (_, _, _, _), (r0, r1, c0, c1) = span
            elev[r0:r1, c0:c1] = block(z)
            slope[r0:r1, c0:c1] = block(s)
            asin[r0:r1, c0:c1] = block(np.sin(asp))
            acos[r0:r1, c0:c1] = block(np.cos(asp))
        print(f"DEM latitude band N{lat} done", flush=True)
    # TPI: elevation minus mean elevation in a 15 x 15 cell window (~5 km)
    filled = np.where(np.isnan(elev), 0, elev)
    w = uniform_filter((~np.isnan(elev)).astype(np.float32), 15)
    mean15 = uniform_filter(filled, 15) / np.maximum(w, 1e-6)
    tpi = elev - mean15
    np.savez_compressed(OUT / "terrain_grid.npz",
                        elevation=np.nan_to_num(elev, nan=-32768).round().astype(np.int16),
                        slope_x2=np.nan_to_num(slope * 2, nan=255).clip(0, 255).round().astype(np.uint8),
                        aspect_sin_x100=np.nan_to_num(asin * 100, nan=-128).round().astype(np.int8),
                        aspect_cos_x100=np.nan_to_num(acos * 100, nan=-128).round().astype(np.int8),
                        tpi=np.nan_to_num(tpi, nan=-32768).clip(-32000, 32000).round().astype(np.int16),
                        grid=np.array([W, S, E, N, CELLS_PER_DEG]))
    meta_update({"dem": {"source": "Copernicus DEM GLO-90 (AWS copernicus-dem-90m)",
                         "read_resolution": "2x COG overview (~180 m), 2 x 2 samples per 370 m cell",
                         "tiles_missing_sea_or_absent": missing}})
    print(f"Saved terrain grid; missing tiles (sea/absent): {len(missing)}")


def meta_update(d):
    f = OUT / "static_meta.json"
    meta = json.loads(f.read_text()) if f.exists() else {}
    meta.update(d)
    f.write_text(json.dumps(meta, indent=1))


# ------------------------------------------------------------- lookups -------

def cell_index(lat, lon):
    r = np.floor((N - np.asarray(lat, float)) * CELLS_PER_DEG).astype(int).clip(0, NROW - 1)
    c = np.floor((np.asarray(lon, float) - W) * CELLS_PER_DEG).astype(int).clip(0, NCOL - 1)
    return r, c


if __name__ == "__main__":
    {"worldcover": build_worldcover, "dem": build_dem}[sys.argv[1]]()
