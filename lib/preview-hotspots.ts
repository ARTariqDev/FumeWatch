// Deterministic illustrative hotspots for the landing globe only.
// Live Pakistan VIIRS detections are fetched only when the user opens the full map.
export interface PreviewHotspot {
  id: string;
  lng: number;
  lat: number;
  frp: number;
}

const REGIONS: Array<[number, number, number, number]> = [
  // [lng, lat, spreadDeg, count]
  [-120.5, 37.5, 3.2, 6],
  [-122.0, 44.5, 2.2, 3],
  [-102.5, 21.8, 3.0, 4],
  [-55.0, -9.0, 5.2, 12],
  [-48.0, -14.0, 3.2, 6],
  [-61.0, -23.0, 3.0, 4],
  [22.0, -5.0, 6.0, 10],
  [10.0, 11.0, 6.0, 8],
  [28.0, -14.0, 4.0, 6],
  [22.0, 39.0, 3.5, 4],
  [71.8, 30.8, 2.4, 8],
  [102.0, 16.0, 4.0, 5],
  [115.0, -3.0, 4.0, 5],
  [105.0, 56.5, 7.0, 4],
  [146.0, -24.0, 4.0, 5],
  [47.0, -19.0, 2.0, 3],
];

function mulberry32(seed: number) {
  let t = seed;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), t | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function buildPreviewHotspots(): PreviewHotspot[] {
  const random = mulberry32(20261128);
  const items: PreviewHotspot[] = [];
  let idx = 0;

  for (const [lng, lat, spread, count] of REGIONS) {
    for (let i = 0; i < count; i++) {
      const frp = 6 + random() ** 2.6 * 130;
      items.push({
        id: `preview-${idx++}`,
        lng: Number((lng + (random() - 0.5) * 2 * spread).toFixed(2)),
        lat: Number((lat + (random() - 0.5) * 2 * spread).toFixed(2)),
        frp: Number(frp.toFixed(1)),
      });
    }
  }
  return items;
}

export const PREVIEW_HOTSPOTS: PreviewHotspot[] = buildPreviewHotspots();

export const PREVIEW_HOTSPOTS_GEOJSON = {
  type: "FeatureCollection" as const,
  features: PREVIEW_HOTSPOTS.map((p) => ({
    type: "Feature" as const,
    geometry: {
      type: "Point" as const,
      coordinates: [p.lng, p.lat],
    },
    properties: {
      id: p.id,
      frp: p.frp,
      confidence: "nominal",
      satellite: "PREVIEW",
      acqDate: "",
      acqTime: "",
      nearestCityName: "",
      distanceKm: 0,
      brightTi4: 0,
    },
  })),
};
