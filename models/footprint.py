"""
footprint.py - Stage 5 (v2) Phase 5.6: map polygons for a fire (Mapbox-ready GeoJSON geometry).

FootprintGenerator.generate(...) returns geometries + areas; the API does not depend on which
generator is used (IsotropicGrowth now; a future ProbabilitySurface could plug in here).

IsotropicGrowth (Model 3 found no reliable direction, so growth is the same in every direction):
  current footprint   = union of 187.5 m discs around each detection (half a VIIRS pixel), closed with
                        a 0.5 km buffer out and back in (approximates FEDS's alpha shape)
  predicted footprint = current footprint grown outward until its area = current + predicted additional area
  uncertainty outer   = grown to current + 90th-percentile additional area (Model 3 10-90% range)
  growth zone         = predicted minus current
All shapes are built in a local azimuthal-equidistant projection (km) centred on the fire, then converted
to WGS84 lon/lat, oriented counter-clockwise, simplified to <= 64 vertices, rounded to 6 decimals,
re-validated, and their geodesic area is checked against the target (within 1%).
These are APPROXIMATE POTENTIAL SPREAD FOOTPRINTS, not forecasts of the exact future perimeter.
"""
import time

import numpy as np
import shapely
from pyproj import CRS, Geod, Transformer
from shapely.geometry import MultiPoint, mapping
from shapely.geometry.polygon import orient
from shapely.ops import transform

GEOD = Geod(ellps="WGS84")
PIXEL_R_KM = 0.1875
CLOSE_KM = 0.5
MAX_VERTICES = 64          # target per part (simplify towards it while area stays within tolerance)
HARD_MAX_VERTICES = 256    # never exceeded; large irregular footprints keep shape rather than hit 64
AREA_TOL = 0.01
GEOMETRY_KIND = "approximate_potential_spread_footprint"


def geodesic_km2(geom_lonlat):
    return abs(GEOD.geometry_area_perimeter(geom_lonlat)[0]) / 1e6


def n_vertices(g):
    polys = getattr(g, "geoms", [g])
    return sum(len(p.exterior.coords) + sum(len(r.coords) for r in p.interiors) for p in polys)


class FootprintGenerator:
    """Interface: generate(lats, lons, add_median_km2, add_p10_km2, add_p90_km2) -> dict."""
    def generate(self, lats, lons, add_median_km2, add_p10_km2=None, add_p90_km2=None):
        raise NotImplementedError


class IsotropicGrowth(FootprintGenerator):
    def __init__(self, quad_segs=4):
        self.quad_segs = quad_segs

    # ---- helpers
    def _proj(self, lat0, lon0):
        aeqd = CRS.from_proj4(f"+proj=aeqd +lat_0={lat0} +lon_0={lon0} +units=km +datum=WGS84")
        fwd = Transformer.from_crs("EPSG:4326", aeqd, always_xy=True)
        inv = Transformer.from_crs(aeqd, "EPSG:4326", always_xy=True)
        return fwd, inv

    def _grow(self, poly_km, target_km2):
        """Outward buffer distance r (km) so the planar area equals target (bisection)."""
        if target_km2 <= poly_km.area:
            return poly_km
        lo, hi = 0.0, 1.0
        while poly_km.buffer(hi, quad_segs=self.quad_segs).area < target_km2:
            hi *= 2
        for _ in range(40):
            mid = (lo + hi) / 2
            if poly_km.buffer(mid, quad_segs=self.quad_segs).area < target_km2:
                lo = mid
            else:
                hi = mid
        return poly_km.buffer((lo + hi) / 2, quad_segs=self.quad_segs)

    @staticmethod
    def _simplify_parts(g, max_rel_area_change=AREA_TOL / 2):
        """Simplify each part to <= MAX_VERTICES (in km), keeping the area change small."""
        parts = list(getattr(g, "geoms", [g]))
        out = []
        for part in parts:
            tol, best = 0.002, part
            while n_vertices(best) > MAX_VERTICES and tol < 5:
                cand = part.simplify(tol, preserve_topology=True)
                if cand.is_empty or (abs(cand.area - part.area) / part.area > max_rel_area_change
                                     and n_vertices(best) <= HARD_MAX_VERTICES):
                    break
                best, tol = cand, tol * 1.5
            out.append(best)
        return out[0] if len(out) == 1 else shapely.MultiPolygon(out)

    def _fit_area(self, poly_km, target_km2):
        """Simplify, then nudge the outline (tiny buffer) until the simplified area matches the target."""
        g = self._simplify_parts(poly_km)
        for _ in range(10):
            err = target_km2 - g.area
            if abs(err) / target_km2 < AREA_TOL / 3:
                break
            poly_km = poly_km.buffer(err / max(g.length, 1e-6), quad_segs=self.quad_segs)
            g = self._simplify_parts(poly_km)
        return g

    def _to_lonlat(self, poly_km, inv, target_km2=None):
        g_km = self._fit_area(poly_km, target_km2) if target_km2 else self._simplify_parts(poly_km)
        g = transform(lambda x, y: inv.transform(x, y), g_km)
        g = shapely.set_precision(shapely.make_valid(g), 1e-6)          # round to 6 decimals
        if g.geom_type == "GeometryCollection":                           # keep polygonal parts only
            g = shapely.unary_union([q for q in g.geoms if q.geom_type in ("Polygon", "MultiPolygon")])
        g = shapely.make_valid(g)
        return orient(g, sign=1.0) if g.geom_type == "Polygon" else \
            shapely.MultiPolygon([orient(q, sign=1.0) for q in g.geoms])

    # ---- main entry
    def generate(self, lats, lons, add_median_km2, add_p10_km2=None, add_p90_km2=None):
        lats, lons = np.asarray(lats, float), np.asarray(lons, float)
        lat0, lon0 = float(lats.mean()), float(lons.mean())
        fwd, inv = self._proj(lat0, lon0)
        x, y = fwd.transform(lons, lats)
        cur_km = MultiPoint(np.column_stack([x, y])).buffer(PIXEL_R_KM, quad_segs=self.quad_segs)
        cur_km = cur_km.buffer(CLOSE_KM, quad_segs=self.quad_segs).buffer(-CLOSE_KM, quad_segs=self.quad_segs)
        cur = self._to_lonlat(cur_km, inv)
        a_now = geodesic_km2(cur)
        out = {"geometry_kind": GEOMETRY_KIND, "centre": (lon0, lat0), "current": cur, "current_area_km2": a_now}
        for key, add in [("predicted", add_median_km2), ("uncertainty_outer", add_p90_km2)]:
            if add is None or add <= 0:
                out[key], out[f"{key}_area_km2"] = (cur, a_now) if key == "predicted" else (None, None)
                continue
            target = a_now + float(add)
            g = self._to_lonlat(self._grow(cur_km, cur_km.area * target / a_now), inv, target)
            out[key], out[f"{key}_area_km2"] = g, geodesic_km2(g)
        out["growth_zone"] = (out["predicted"].difference(cur) if out["predicted"] is not None else None)
        return out


def geojson_geometry(g):
    """Plain GeoJSON geometry dict (lists, floats)."""
    m = mapping(g)
    def fix(c):
        return [fix(v) for v in c] if isinstance(c, (list, tuple)) and c and isinstance(c[0], (list, tuple)) \
            else [float(c[0]), float(c[1])]
    return {"type": m["type"], "coordinates": fix(m["coordinates"])}


# ----------------------------------------------------------------- checks ----

def checks(n=500, seed=0):
    """Build footprints for real Pakistan snapshots and verify validity, closure, orientation,
    vertex count and area consistency; report timing."""
    import pandas as pd
    from pathlib import Path
    from labels_v2 import resolve_ids
    root = Path(__file__).parent
    det = pd.read_csv(root / "data/v2/tracking/detections.csv", usecols=["lat", "lon", "pass_id", "fire_id_at_detection"])
    merges = pd.read_csv(root / "data/v2/tracking/merges.csv")
    det["rid"] = resolve_ids(det, merges)
    snaps = pd.read_csv(root / "data/v2/features/features.csv.gz",
                        usecols=["fire_id", "pass_id", "province", "type_group", "area_km2"] if False else
                        ["fire_id", "pass_id", "province", "fire_type", "area_km2"])
    snaps = snaps[snaps.province != "outside_pakistan"]
    pick = pd.concat([snaps.sample(n - 50, random_state=seed), snaps.nlargest(50, "area_km2")])
    # merge tree: fire -> sources merged into it (with pass)
    kids = {}
    for p, s, t in merges[["pass_id", "source_fire", "target_fire"]].itertuples(index=False):
        kids.setdefault(int(t), []).append((int(s), int(p)))

    def members(f, k):
        out, stack = {f}, [f]
        while stack:
            for s, p in kids.get(stack.pop(), []):
                if p <= k and s not in out:
                    out.add(s); stack.append(s)
        return out

    gen = IsotropicGrowth()
    add = {"crop": (0.56, 1.12, 2.4), "forest": (0.8, 1.55, 3.3), "shrub_grass": (0.8, 1.55, 3.3)}
    problems, times, verts, err_pred = [], [], [], []
    by_rid = det.groupby("rid")
    for r in pick.itertuples():
        ids = members(int(r.fire_id), int(r.pass_id))
        pts = pd.concat([by_rid.get_group(i) for i in ids if i in by_rid.groups])
        pts = pts[pts.pass_id <= r.pass_id]
        lo, med, hi = add.get(r.fire_type, (0.8, 1.55, 3.3))
        t0 = time.time()
        fp = gen.generate(pts.lat, pts.lon, med, lo, hi)
        times.append(time.time() - t0)
        for key, target in [("current", None), ("predicted", fp["current_area_km2"] + med),
                            ("uncertainty_outer", fp["current_area_km2"] + hi)]:
            g = fp[key]
            fails = []
            if not (g.is_valid and g.geom_type in ("Polygon", "MultiPolygon")):
                fails.append("invalid")
            for p in getattr(g, "geoms", [g]):
                ring = list(p.exterior.coords)
                if ring[0] != ring[-1]:
                    fails.append("not_closed")
                if not p.exterior.is_ccw:
                    fails.append("not_ccw")
                if not all(23.0 <= c[1] <= 38.0 and 60.0 <= c[0] <= 78.0 for c in ring):
                    fails.append("out_of_box")
                if n_vertices(p) > HARD_MAX_VERTICES:
                    fails.append("too_many_vertices")
            verts.append(n_vertices(g))
            if target:
                e = abs(geodesic_km2(g) - target) / target
                err_pred.append(e)
                if e > AREA_TOL:
                    fails.append("area_off")
            if fails:
                problems.append((int(r.fire_id), int(r.pass_id), key, sorted(set(fails))))
    print(f"footprints built: {len(pick)} snapshots x 3 geometries")
    print(f"  problems (invalid / not closed / not CCW / out of box / area off >1% / too many vertices): {len(problems)}")
    if problems:
        print("  first problems:", problems[:5])
    print(f"  vertices per geometry: median {np.median(verts):.0f}, 95th pct {np.percentile(verts, 95):.0f}, max {np.max(verts)}; "
          f"share <= {MAX_VERTICES}: {np.mean(np.array(verts) <= MAX_VERTICES):.1%}")
    print(f"  area error vs target (predicted & outer): median {np.median(err_pred):.4%}, max {np.max(err_pred):.4%}")
    print(f"  time per snapshot: median {np.median(times) * 1000:.0f} ms, max {np.max(times) * 1000:.0f} ms")
    return problems


if __name__ == "__main__":
    checks()
