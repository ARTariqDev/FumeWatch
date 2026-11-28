import type { ViirsHotspot } from "./firms-viirs";

export interface ClusteredFire {
  id: string;
  fireNumber: number;
  lat: number;
  lng: number;
  detectionCount: number;
  passCount: number;
  frpSum: number;
  peakFrp: number;
  areaKm2: number;
  durationHours: number;
  firstDetectionUtc: string;
  lastDetectionUtc: string;
  satellites: string[];
  nearestCityId: string;
  nearestCityName: string;
  distanceKm: number;
  footprint: {
    type: "Polygon";
    coordinates: number[][][];
  };
}

export interface TrackingResult {
  trackerSource: "fire-watch-api" | "local-spatiotemporal";
  clusters: ClusteredFire[];
}

const EARTH_RADIUS_KM = 6371.0088;
const DEFAULT_ASSOCIATION_KM = 1.5;
const MAX_TIME_GAP_MS = 36 * 60 * 60 * 1000;
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const API_TIMEOUT_MS = 9000;

const REFERENCE_CITIES = [
  { id: "lahore", name: "Lahore", lat: 31.5204, lng: 74.3587 },
  { id: "islamabad", name: "Islamabad", lat: 33.6844, lng: 73.0479 },
  { id: "faisalabad", name: "Faisalabad", lat: 31.4504, lng: 73.135 },
  { id: "multan", name: "Multan", lat: 30.1575, lng: 71.5249 },
  { id: "peshawar", name: "Peshawar", lat: 34.0151, lng: 71.5249 },
  { id: "karachi", name: "Karachi", lat: 24.8607, lng: 67.0011 },
] as const;

export function haversineKm(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): number {
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dLat = p2 - p1;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.min(1, h)));
}

function findNearestCity(lat: number, lng: number) {
  let best: (typeof REFERENCE_CITIES)[number] = REFERENCE_CITIES[0];
  let bestDist = Infinity;
  for (const city of REFERENCE_CITIES) {
    const d = haversineKm(lng, lat, city.lng, city.lat);
    if (d < bestDist) {
      bestDist = d;
      best = city;
    }
  }
  return {
    id: best.id,
    name: best.name,
    distanceKm: Math.round(bestDist),
  };
}

function createFootprintPolygon(
  centerLon: number,
  centerLat: number,
  radiusKm = 0.5,
  steps = 18,
): { type: "Polygon"; coordinates: number[][][] } {
  const coords: number[][] = [];
  const latR = (radiusKm / EARTH_RADIUS_KM) * (180 / Math.PI);
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const lonR = latR / cosLat;

  for (let i = 0; i <= steps; i++) {
    const theta = (i * 2 * Math.PI) / steps;
    coords.push([
      Number((centerLon + lonR * Math.cos(theta)).toFixed(5)),
      Number((centerLat + latR * Math.sin(theta)).toFixed(5)),
    ]);
  }
  return {
    type: "Polygon",
    coordinates: [coords],
  };
}

function areaToRadiusKm(areaKm2: number): number {
  return Math.max(0.45, Math.sqrt(Math.max(0.14, areaKm2) / Math.PI));
}

/**
 * Local spatiotemporal clustering matching modis-viirs/lib/tracker.js:
 * - Chronological scan of VIIRS 375m detections
 * - 1.5 km spatial association radius + 36h temporal continuity window
 * - FRP-weighted centroid, dynamic spread footprint, pass count & duration
 */
export function clusterViirsLocally(
  hotspots: ViirsHotspot[],
  associationKm = DEFAULT_ASSOCIATION_KM,
): ClusteredFire[] {
  if (!hotspots.length) return [];

  const sorted = [...hotspots].sort((a, b) => a.acquiredMs - b.acquiredMs);

  interface WorkingCluster {
    items: ViirsHotspot[];
    firstMs: number;
    lastMs: number;
    centroidLng: number;
    centroidLat: number;
    frpSum: number;
    peakFrp: number;
  }

  const clusters: WorkingCluster[] = [];

  for (const h of sorted) {
    let target: WorkingCluster | null = null;
    let minDist = Infinity;

    for (const c of clusters) {
      if (Math.abs(h.acquiredMs - c.lastMs) > MAX_TIME_GAP_MS) continue;
      const dist = haversineKm(h.lng, h.lat, c.centroidLng, c.centroidLat);
      if (dist <= associationKm && dist < minDist) {
        minDist = dist;
        target = c;
      }
    }

    if (target) {
      target.items.push(h);
      target.lastMs = Math.max(target.lastMs, h.acquiredMs);
      target.frpSum += h.frp;
      target.peakFrp = Math.max(target.peakFrp, h.frp);
      // Keep running FRP-weighted centroid updated for accurate chaining
      let wSum = 0;
      let wLng = 0;
      let wLat = 0;
      for (const item of target.items) {
        const w = Math.max(0.1, item.frp);
        wLng += item.lng * w;
        wLat += item.lat * w;
        wSum += w;
      }
      target.centroidLng = wLng / wSum;
      target.centroidLat = wLat / wSum;
    } else {
      clusters.push({
        items: [h],
        firstMs: h.acquiredMs,
        lastMs: h.acquiredMs,
        centroidLng: h.lng,
        centroidLat: h.lat,
        frpSum: h.frp,
        peakFrp: h.frp,
      });
    }
  }

  const results: ClusteredFire[] = clusters.map((c, idx) => {
    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    const passBuckets = new Set<number>();
    const satSet = new Set<string>();

    for (const item of c.items) {
      if (item.lng < minLng) minLng = item.lng;
      if (item.lng > maxLng) maxLng = item.lng;
      if (item.lat < minLat) minLat = item.lat;
      if (item.lat > maxLat) maxLat = item.lat;
      passBuckets.add(Math.floor(item.acquiredMs / TWELVE_HOURS_MS));
      satSet.add(item.satellite);
    }

    const lng = Number(c.centroidLng.toFixed(5));
    const lat = Number(c.centroidLat.toFixed(5));
    const spanKm = haversineKm(minLng, minLat, maxLng, maxLat);
    const radiusKm = Math.max(0.5, spanKm / 2 + 0.375);
    const areaKm2 = Number(
      Math.max(0.140625, c.items.length * 0.140625).toFixed(2),
    );
    const durationHours = Number(
      ((c.lastMs - c.firstMs) / (3600 * 1000)).toFixed(1),
    );
    const nearest = findNearestCity(lat, lng);

    return {
      id: `fire_${Math.round(lat * 100)}_${Math.round(lng * 100)}_${idx + 1}`,
      fireNumber: idx + 1,
      lat,
      lng,
      detectionCount: c.items.length,
      passCount: Math.max(1, passBuckets.size),
      frpSum: Number(c.frpSum.toFixed(1)),
      peakFrp: Number(c.peakFrp.toFixed(1)),
      areaKm2,
      durationHours,
      firstDetectionUtc: new Date(c.firstMs).toISOString(),
      lastDetectionUtc: new Date(c.lastMs).toISOString(),
      satellites: [...satSet],
      nearestCityId: nearest.id,
      nearestCityName: nearest.name,
      distanceKm: nearest.distanceKm,
      footprint: createFootprintPolygon(lng, lat, radiusKm),
    };
  });

  // Sort by total FRP descending and assign clean 1..N rank numbers
  results.sort(
    (a, b) => b.frpSum - a.frpSum || b.detectionCount - a.detectionCount,
  );
  return results.map((item, i) => ({ ...item, fireNumber: i + 1 }));
}

interface BackendFireEvent {
  fire?: {
    fire_final?: number | string;
    lat?: number;
    lon?: number;
    n_det?: number;
    n_passes?: number;
    first_detection_utc?: string;
    last_detection_utc?: string;
    duration_h?: number;
    area_km2?: number;
    frp_sum?: number;
    satellites?: string[];
  };
  detections?: Array<{
    frp?: number;
    lat?: number;
    latitude?: number;
    lon?: number;
    longitude?: number;
  }>;
}

/**
 * Primary modis-viirs clustering flow: sends VIIRS hotspots to FIRE_API_URL/track_fires,
 * falling back cleanly to the identical local spatiotemporal tracker if unreachable.
 */
export async function trackViirsFires(
  hotspots: ViirsHotspot[],
): Promise<TrackingResult> {
  if (!hotspots.length) {
    return { trackerSource: "local-spatiotemporal", clusters: [] };
  }

  const apiBase = process.env.FIRE_API_URL?.trim()?.replace(/\/+$/, "");
  if (apiBase) {
    try {
      const payloadHotspots = hotspots.map((h) => ({
        latitude: h.lat,
        longitude: h.lng,
        acq_date: h.acqDate,
        acq_time: Number(h.acqTime.replace(/[:\sA-Z]/g, "")) || 0,
        frp: h.frp,
        confidence: h.confidence === "high" ? "h" : "n",
        daynight: h.daynight,
        satellite:
          h.satellite === "Suomi-NPP"
            ? "N"
            : h.satellite === "NOAA-21"
              ? "N21"
              : "N20",
        instrument: "VIIRS",
        ...(h.brightTi4 !== null ? { bright_ti4: h.brightTi4 } : {}),
      }));

      const res = await fetch(`${apiBase}/track_fires`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hotspots: payloadHotspots,
          mask: "deployment",
        }),
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
        cache: "no-store",
      });

      if (res.ok) {
        const json = (await res.json()) as {
          fire_events?: BackendFireEvent[];
        };
        if (Array.isArray(json.fire_events) && json.fire_events.length > 0) {
          const mapped: ClusteredFire[] = [];
          for (const ev of json.fire_events) {
            const f = ev.fire;
            if (!f || !Number.isFinite(f.lat) || !Number.isFinite(f.lon)) {
              continue;
            }
            const lat = Number(f.lat);
            const lng = Number(f.lon);
            const dets = Array.isArray(ev.detections) ? ev.detections : [];
            const peakFrp = dets.reduce(
              (max, d) => Math.max(max, Number(d.frp) || 0),
              0,
            );
            const areaKm2 = Number(
              Math.max(0.14, Number(f.area_km2) || 0.14).toFixed(2),
            );
            const nearest = findNearestCity(lat, lng);

            mapped.push({
              id: `api_fire_${f.fire_final ?? mapped.length + 1}`,
              fireNumber: Number(f.fire_final) || mapped.length + 1,
              lat,
              lng,
              detectionCount: Number(f.n_det) || dets.length || 1,
              passCount: Number(f.n_passes) || 1,
              frpSum: Number((Number(f.frp_sum) || peakFrp).toFixed(1)),
              peakFrp: Number((peakFrp || Number(f.frp_sum) || 0).toFixed(1)),
              areaKm2,
              durationHours: Number((Number(f.duration_h) || 0).toFixed(1)),
              firstDetectionUtc: f.first_detection_utc || "",
              lastDetectionUtc: f.last_detection_utc || "",
              satellites: Array.isArray(f.satellites)
                ? f.satellites
                : ["VIIRS"],
              nearestCityId: nearest.id,
              nearestCityName: nearest.name,
              distanceKm: nearest.distanceKm,
              footprint: createFootprintPolygon(
                lng,
                lat,
                areaToRadiusKm(areaKm2),
              ),
            });
          }

          if (mapped.length > 0) {
            mapped.sort(
              (a, b) =>
                b.frpSum - a.frpSum || b.detectionCount - a.detectionCount,
            );
            return {
              trackerSource: "fire-watch-api",
              clusters: mapped.map((c, i) => ({ ...c, fireNumber: i + 1 })),
            };
          }
        }
      }
    } catch (error) {
      console.warn(
        "FIRE_API_URL /track_fires unavailable, using local spatiotemporal tracker:",
        error instanceof Error ? error.message : error,
      );
    }
  }

  return {
    trackerSource: "local-spatiotemporal",
    clusters: clusterViirsLocally(hotspots),
  };
}
