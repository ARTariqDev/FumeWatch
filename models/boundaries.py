"""
boundaries.py - Pakistan administrative boundaries for Stage 5 (v2).

Source: OCHA HDX "Pakistan - Subnational Administrative Boundaries" (COD-AB),
        licence CC BY-IGO, provider WFP SDI. Downloaded zip kept in data/raw_v2/boundaries/.
Writes: data/v2/boundaries/pak_adm0.geojson, pak_adm1.geojson, pak_adm2.geojson
        data/v2/boundaries/boundaries_meta.json   (version, checksum, validation results)
Run   : python boundaries.py

Validation (printed and saved):
  * every geometry is valid (repaired with shapely.make_valid if not, and reported)
  * our geodesic area vs. the area_sqkm stored in the dataset
  * provinces do not overlap each other
  * provinces cover the national outline (no gaps)
  * cross-check of province areas against geoBoundaries (an independent source), if available
  * the national outline lies inside the FIRMS download box

Disputed areas: Azad Kashmir and Gilgit-Baltistan are drawn as in this dataset; other
sources draw them differently. This is recorded in the metadata.
"""
import hashlib
import json
import zipfile
from pathlib import Path

import numpy as np
import shapely
from pyproj import Geod
from shapely.geometry import mapping, shape

ROOT = Path(__file__).parent
ZIP_FILE = ROOT / "data" / "raw_v2" / "boundaries" / "pak_admin_boundaries.geojson.zip"
OUT_DIR = ROOT / "data" / "v2" / "boundaries"
META_FILE = OUT_DIR / "boundaries_meta.json"
SOURCE_INFO = {
    "dataset": "Pakistan - Subnational Administrative Boundaries (COD-AB)",
    "hdx_id": "cod-ab-pak",
    "resource_url": ("https://data.humdata.org/dataset/a64d1ff2-7158-48c7-887d-6af69ce21906/resource/"
                     "c6521e04-75e1-41be-8e02-0554a424d9f4/download/pak_admin_boundaries.geojson.zip"),
    "resource_last_modified": "2026-08-14T07:22:35",
    "licence": "CC BY-IGO",
    "provider": "World Food Programme SDI",
    "disputed_areas_note": ("Azad Kashmir and Gilgit-Baltistan boundaries follow this dataset; "
                            "other sources differ."),
}
BOX = (60.0, 23.0, 78.0, 38.0)        # FIRMS download box: W, S, E, N
GEOD = Geod(ellps="WGS84")
OUTSIDE = "outside_pakistan"


def geodesic_area_km2(geom):
    area, _ = GEOD.geometry_area_perimeter(geom)
    return abs(area) / 1e6


def read_layer(z, name):
    return json.loads(z.read(name))["features"]


def validate_and_save():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    sha = hashlib.sha256(ZIP_FILE.read_bytes()).hexdigest()
    z = zipfile.ZipFile(ZIP_FILE)
    report = {"sha256": sha, "layers": {}}

    layers = {}
    for level, fname, name_key in [(0, "pak_admin0.geojson", "adm0_name"),
                                   (1, "pak_admin1.geojson", "adm1_name"),
                                   (2, "pak_admin2.geojson", "adm2_name")]:
        feats = read_layer(z, fname)
        rows, repaired = [], []
        for f in feats:
            g = shape(f["geometry"])
            if not g.is_valid:
                repaired.append((f["properties"][name_key], shapely.is_valid_reason(g)))
                g = shapely.make_valid(g)
            ours = geodesic_area_km2(g)
            rows.append({"props": f["properties"], "geom": g, "area_ours": ours})
        versions = sorted({str(r["props"].get("version")) for r in rows})
        valid_on = sorted({str(r["props"].get("valid_on")) for r in rows})
        max_diff = max(abs(r["area_ours"] - r["props"]["area_sqkm"]) / r["props"]["area_sqkm"] for r in rows)
        report["layers"][f"adm{level}"] = {"features": len(rows), "version": versions, "valid_on": valid_on,
                                           "repaired_geometries": repaired,
                                           "max_area_diff_vs_dataset": round(max_diff, 5)}
        layers[level] = rows
        print(f"ADM{level}: {len(rows)} features, version {versions}, valid_on {valid_on}, "
              f"repaired {len(repaired)}, max area difference vs dataset {max_diff:.3%}")

    # --- provinces: overlaps, gaps, cross-check
    prov = layers[1]
    nat = layers[0][0]["geom"]
    print("\nProvince areas (km2):")
    for r in prov:
        print(f"  {r['props']['adm1_name']:<20} {r['area_ours']:>12,.0f}  (pcode {r['props']['adm1_pcode']})")
    overlap = 0.0
    for i in range(len(prov)):
        for j in range(i + 1, len(prov)):
            inter = prov[i]["geom"].intersection(prov[j]["geom"])
            if not inter.is_empty and inter.area > 0:
                overlap += geodesic_area_km2(inter)
    union = shapely.union_all([r["geom"] for r in prov])
    gap = geodesic_area_km2(nat.difference(union))
    spill = geodesic_area_km2(union.difference(nat))
    nat_area = geodesic_area_km2(nat)
    print(f"\nOverlap between provinces: {overlap:.2f} km2")
    print(f"National area not covered by provinces (gaps): {gap:.2f} km2 ({gap / nat_area:.4%})")
    print(f"Province area outside the national outline: {spill:.2f} km2 ({spill / nat_area:.4%})")
    minx, miny, maxx, maxy = nat.bounds
    inside_box = minx >= BOX[0] and miny >= BOX[1] and maxx <= BOX[2] and maxy <= BOX[3]
    print(f"National bounds {tuple(round(v, 3) for v in nat.bounds)} inside download box {BOX}: {inside_box}")
    report.update({"province_overlap_km2": round(overlap, 3), "gap_km2": round(gap, 3),
                   "spill_km2": round(spill, 3), "national_area_km2": round(nat_area, 1),
                   "inside_download_box": inside_box,
                   "province_areas_km2": {r["props"]["adm1_name"]: round(r["area_ours"], 1) for r in prov}})

    # --- independent cross-check: geoBoundaries ADM1 (simplified), if present
    gb_file = ROOT / "data" / "raw_v2" / "boundaries" / "geoBoundaries-PAK-ADM1_simplified.geojson"
    if gb_file.exists():
        gb = {f["properties"]["shapeName"]: geodesic_area_km2(shape(f["geometry"]))
              for f in json.loads(gb_file.read_text())["features"]}
        alias = {"Gilgit Baltistan": "Gilgit-Baltistan", "Islamabad": "Islamabad Capital Territory"}
        print("\nCross-check vs geoBoundaries ADM1 (simplified):")
        cross = {}
        for r in prov:
            n = r["props"]["adm1_name"]
            other = gb.get(alias.get(n, n))
            if other:
                cross[n] = round((r["area_ours"] - other) / other, 4)
                print(f"  {n:<20} HDX {r['area_ours']:>10,.0f}  geoBoundaries {other:>10,.0f}  diff {cross[n]:+.1%}")
        report["cross_check_geoboundaries_rel_diff"] = cross

    # --- save cleaned layers
    for level, rows in layers.items():
        fc = {"type": "FeatureCollection",
              "features": [{"type": "Feature", "properties": r["props"], "geometry": mapping(r["geom"])}
                           for r in rows]}
        (OUT_DIR / f"pak_adm{level}.geojson").write_text(json.dumps(fc))
    META_FILE.write_text(json.dumps({**SOURCE_INFO, **report}, indent=1, default=str))
    print(f"\nSaved cleaned layers and {META_FILE}")


# ----------------------------------------------------------------- lookup ----

_PROV = None


def _load_provinces():
    global _PROV
    if _PROV is None:
        feats = json.loads((OUT_DIR / "pak_adm1.geojson").read_text())["features"]
        _PROV = []
        for f in feats:
            g = shape(f["geometry"])
            shapely.prepare(g)
            _PROV.append((f["properties"]["adm1_name"], g))
    return _PROV


def assign_province(lat, lon):
    """Vectorised: province name for each point, or 'outside_pakistan'."""
    lat = np.asarray(lat, float)
    lon = np.asarray(lon, float)
    out = np.full(lat.shape, OUTSIDE, dtype=object)
    for name, g in _load_provinces():
        minx, miny, maxx, maxy = g.bounds
        cand = (out == OUTSIDE) & (lon >= minx) & (lon <= maxx) & (lat >= miny) & (lat <= maxy)
        idx = np.where(cand)[0]
        if len(idx):
            hit = shapely.contains_xy(g, lon[idx], lat[idx])
            out[idx[hit]] = name
    return out


if __name__ == "__main__":
    validate_and_save()
