import pakistanFeature from "./pakistan-boundary.json";

type Ring = number[][];
type PolygonCoords = Ring[];

interface IndexedPolygon {
  rings: PolygonCoords;
  bbox: [number, number, number, number];
}

function bboxOf(ring: Ring): [number, number, number, number] {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return [west, south, east, north];
}

function insideRing(lon: number, lat: number, ring: Ring): -1 | 0 | 1 {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const dx = xj - xi;
    const dy = yj - yi;
    const epsilon = 1e-12;
    const cross = (lon - xi) * dy - (lat - yi) * dx;
    if (
      Math.abs(cross) <= epsilon * Math.max(1, Math.abs(dx), Math.abs(dy)) &&
      lon >= Math.min(xi, xj) - epsilon &&
      lon <= Math.max(xi, xj) + epsilon &&
      lat >= Math.min(yi, yj) - epsilon &&
      lat <= Math.max(yi, yj) + epsilon
    ) {
      return 0;
    }
    if (
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside ? 1 : -1;
}

const rawGeom = pakistanFeature.geometry as
  | { type: "Polygon"; coordinates: PolygonCoords }
  | { type: "MultiPolygon"; coordinates: PolygonCoords[] };

const parts: PolygonCoords[] =
  rawGeom.type === "Polygon" ? [rawGeom.coordinates] : rawGeom.coordinates;

const indexedPolygons: IndexedPolygon[] = parts.map((rings) => ({
  rings,
  bbox: bboxOf(rings[0]),
}));

export const PAKISTAN_BOUNDARY_GEOJSON = {
  type: "FeatureCollection" as const,
  features: [
    {
      type: "Feature" as const,
      properties: { name: "Pakistan", iso3: "PAK" },
      geometry: rawGeom,
    },
  ],
};

export function isInsidePakistan(lon: number, lat: number): boolean {
  for (const { rings, bbox } of indexedPolygons) {
    if (lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3]) {
      continue;
    }
    const outer = insideRing(lon, lat, rings[0]);
    if (outer === 0) return true;
    if (outer < 0) continue;

    let inHole = false;
    for (const hole of rings.slice(1)) {
      const location = insideRing(lon, lat, hole);
      if (location === 0) return true;
      if (location > 0) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}
