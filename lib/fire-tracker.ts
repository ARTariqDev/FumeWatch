import type { ViirsHotspot } from "./firms-viirs";
import type { FireHazardResult, FirePredictionSummary } from "./fire-models";

export interface LandCoverMix {
  forest: number;
  shrub_grass: number;
  crop: number;
  urban: number;
  bare_other: number;
  water: number;
}

export interface ContextDetection {
  lat: number;
  lon: number;
  pass_id: number;
}

export interface Pm25ContextDetection {
  lat: number;
  lon: number;
  frp: number;
  acq_date: string;
  acq_time: number;
}

export interface BackendFireSummary {
  fire_final: number | string;
  lat: number;
  lon: number;
  n_det: number;
  n_passes: number;
  first_pass?: number;
  last_pass?: number;
  first_detection_utc?: string;
  last_detection_utc?: string;
  duration_h?: number;
  area_km2?: number;
  frp_sum?: number;
  lc_forest?: number;
  lc_shrub_grass?: number;
  lc_crop?: number;
  lc_urban?: number;
  lc_bare_other?: number;
  lc_water?: number;
  fire_type?: string;
  province?: string;
  satellites?: string[];
  max_gap_passes?: number;
  merges_in?: number;
  [key: string]: unknown;
}

export interface BackendFireDetection {
  lat?: number;
  latitude?: number;
  lon?: number;
  longitude?: number;
  frp?: number;
  pass_id?: number;
  satellite_id?: string;
  sat?: string;
  satellite?: string;
  instrument?: string;
  acq_date?: string;
  acq_time?: number | string;
  acq_datetime_utc?: string;
  confidence?: string;
  daynight?: string;
  [key: string]: unknown;
}

export interface BackendFireEvent {
  fire: BackendFireSummary;
  detections: BackendFireDetection[];
}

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
  fireType: string;
  province: string;
  landCover: LandCoverMix;
  nearestCityId: string;
  nearestCityName: string;
  distanceKm: number;
  footprint: {
    type: "Polygon";
    coordinates: number[][][];
  };
  hazardScore?: number | null;
  hazardRating?: string | null;
  hazard?: FireHazardResult | null;
  prediction?: FirePredictionSummary | null;
  rawFireEvent: BackendFireEvent;
}

export interface TrackingResult {
  trackerSource: "fire-watch-api" | "local-spatiotemporal";
  clusters: ClusteredFire[];
  contextDetections: ContextDetection[];
  pm25ContextDetections: Pm25ContextDetection[];
}

const EARTH_RADIUS_KM = 6371.0088;
const DEFAULT_ASSOCIATION_KM = 1.5;
const MAX_TIME_GAP_MS = 36 * 60 * 60 * 1000;
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const API_TIMEOUT_MS = 40000;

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
    const sortedPasses = [...passBuckets].sort((a, b) => a - b);
    const firstPass = sortedPasses[0] ?? 0;
    const lastPass = sortedPasses[sortedPasses.length - 1] ?? firstPass;
    const firstIso = new Date(c.firstMs).toISOString();
    const lastIso = new Date(c.lastMs).toISOString();
    const sats = [...satSet];

    const rawDetections: BackendFireDetection[] = c.items.map((item) => {
      const satId =
        item.satellite === "Suomi-NPP"
          ? "VIIRS_SNPP"
          : item.satellite === "NOAA-21"
            ? "VIIRS_NOAA21"
            : "VIIRS_NOAA20";
      return {
        latitude: item.lat,
        longitude: item.lng,
        lat: item.lat,
        lon: item.lng,
        acq_date: item.acqDate,
        acq_time: Number(item.acqTime.replace(/[:\sA-Z]/g, "")) || 0,
        acq_datetime_utc: item.acquiredUtc,
        frp: item.frp,
        confidence: item.confidence === "high" ? "h" : "n",
        daynight: item.daynight,
        satellite:
          item.satellite === "Suomi-NPP"
            ? "N"
            : item.satellite === "NOAA-21"
              ? "N21"
              : "N20",
        satellite_id: satId,
        sat: satId,
        instrument: "VIIRS",
        pass_id: Math.floor(item.acquiredMs / TWELVE_HOURS_MS),
        fire_final: idx + 1,
        fire_id_at_detection: idx + 1,
      };
    });

    const rawFireEvent: BackendFireEvent = {
      fire: {
        fire_final: idx + 1,
        lat,
        lon: lng,
        n_det: c.items.length,
        n_passes: Math.max(1, passBuckets.size),
        first_pass: firstPass,
        last_pass: lastPass,
        first_detection_utc: firstIso,
        last_detection_utc: lastIso,
        duration_h: durationHours,
        area_km2: areaKm2,
        frp_sum: Number(c.frpSum.toFixed(1)),
        lc_forest: 0,
        lc_shrub_grass: 0,
        lc_crop: 0,
        lc_urban: 0,
        lc_bare_other: 0,
        lc_water: 0,
        fire_type: "other",
        province: "Pakistan",
        satellites: rawDetections
          .map((d) => d.satellite_id)
          .filter((v, i, arr): v is string => Boolean(v) && arr.indexOf(v) === i),
        max_gap_passes: 0,
        merges_in: 0,
      },
      detections: rawDetections,
    };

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
      firstDetectionUtc: firstIso,
      lastDetectionUtc: lastIso,
      satellites: sats,
      fireType: "other",
      province: "Pakistan",
      landCover: {
        forest: 0,
        shrub_grass: 0,
        crop: 0,
        urban: 0,
        bare_other: 0,
        water: 0,
      },
      nearestCityId: nearest.id,
      nearestCityName: nearest.name,
      distanceKm: nearest.distanceKm,
      footprint: createFootprintPolygon(lng, lat, radiusKm),
      rawFireEvent,
    };
  });

  // Sort by total FRP descending and assign clean 1..N rank numbers
  results.sort(
    (a, b) => b.frpSum - a.frpSum || b.detectionCount - a.detectionCount,
  );
  return results.map((item, i) => ({ ...item, fireNumber: i + 1 }));
}

function extractContextDetections(
  clusters: ClusteredFire[],
): {
  contextDetections: ContextDetection[];
  pm25ContextDetections: Pm25ContextDetection[];
} {
  const contextDetections: ContextDetection[] = [];
  const pm25ContextDetections: Pm25ContextDetection[] = [];
  for (const c of clusters) {
    for (const d of c.rawFireEvent?.detections ?? []) {
      const lat = Number(d.lat ?? d.latitude);
      const lon = Number(d.lon ?? d.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const passId = Number(d.pass_id);
      if (Number.isFinite(passId)) {
        contextDetections.push({ lat, lon, pass_id: passId });
      }
      const acqDate =
        typeof d.acq_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.acq_date)
          ? d.acq_date
          : typeof d.acq_datetime_utc === "string"
            ? d.acq_datetime_utc.slice(0, 10)
            : "";
      const rawTime =
        typeof d.acq_time === "number"
          ? d.acq_time
          : Number(String(d.acq_time ?? "").replace(/[:\sA-Z]/g, ""));
      if (acqDate) {
        pm25ContextDetections.push({
          lat,
          lon,
          frp: Number(d.frp) || 0,
          acq_date: acqDate,
          acq_time: Number.isFinite(rawTime) ? rawTime : 0,
        });
      }
    }
  }
  return { contextDetections, pm25ContextDetections };
}

/**
 * Primary fume_Detection clustering flow: sends VIIRS-only hotspots to FUME_API_URL/track_fires,
 * falling back cleanly to the local spatiotemporal tracker if unreachable.
 */
export async function trackViirsFires(
  hotspots: ViirsHotspot[],
): Promise<TrackingResult> {
  if (!hotspots.length) {
    return {
      trackerSource: "local-spatiotemporal",
      clusters: [],
      contextDetections: [],
      pm25ContextDetections: [],
    };
  }

  const apiBase = (
    process.env.FUME_API_URL?.trim() || process.env.FIRE_API_URL?.trim()
  )?.replace(/\/+$/, "");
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
              fireType: String(f.fire_type || "other"),
              province: String(f.province || "Pakistan"),
              landCover: {
                forest: Number(f.lc_forest) || 0,
                shrub_grass: Number(f.lc_shrub_grass) || 0,
                crop: Number(f.lc_crop) || 0,
                urban: Number(f.lc_urban) || 0,
                bare_other: Number(f.lc_bare_other) || 0,
                water: Number(f.lc_water) || 0,
              },
              nearestCityId: nearest.id,
              nearestCityName: nearest.name,
              distanceKm: nearest.distanceKm,
              footprint: createFootprintPolygon(
                lng,
                lat,
                areaToRadiusKm(areaKm2),
              ),
              rawFireEvent: {
                fire: f,
                detections: dets,
              },
            });
          }

          if (mapped.length > 0) {
            mapped.sort(
              (a, b) =>
                b.frpSum - a.frpSum || b.detectionCount - a.detectionCount,
            );
            const ranked = mapped.map((c, i) => ({ ...c, fireNumber: i + 1 }));
            const extracted = extractContextDetections(ranked);
            return {
              trackerSource: "fire-watch-api",
              clusters: ranked,
              contextDetections: extracted.contextDetections,
              pm25ContextDetections: extracted.pm25ContextDetections,
            };
          }
        }
      }
    } catch (error) {
      console.warn(
        "FUME_API_URL /track_fires unavailable, using local spatiotemporal tracker:",
        error instanceof Error ? error.message : error,
      );
    }
  }

  const localClusters = clusterViirsLocally(hotspots);
  const extracted = extractContextDetections(localClusters);
  return {
    trackerSource: "local-spatiotemporal",
    clusters: localClusters,
    contextDetections: extracted.contextDetections,
    pm25ContextDetections: extracted.pm25ContextDetections,
  };
}
