import { isInsidePakistan } from "./pakistan-geo";
import {
  haversineKm,
  trackViirsFires,
  type ClusteredFire,
  type ContextDetection,
  type Pm25ContextDetection,
} from "./fire-tracker";
import {
  calculateHazardsForViirsClusters,
  predictAllViirsClusters,
  type PredictionGeoJson,
} from "./fire-models";

export type { ClusteredFire, ContextDetection, Pm25ContextDetection };

export interface ViirsHotspot {
  id: string;
  lat: number;
  lng: number;
  frp: number;
  confidence: "high" | "nominal" | "low";
  satellite: string;
  instrument: "VIIRS";
  acqDate: string;
  acqTime: string;
  acquiredUtc: string;
  acquiredMs: number;
  daynight: "D" | "N";
  brightTi4: number | null;
  nearestCityId: string;
  nearestCityName: string;
  distanceKm: number;
}

export interface ViirsHotspotsPayload {
  source: "NASA FIRMS VIIRS";
  trackerSource: "fire-watch-api" | "local-spatiotemporal";
  satellites: string[];
  dayRange: number;
  startDate: string | null;
  endDate: string | null;
  fetchedAt: string;
  latestPassUtc: string | null;
  totalFires: number;
  totalDetections: number;
  highConfidenceCount: number;
  peakFrp: number;
  totalFrp: number;
  cityCounts: Record<string, number>;
  clusters: ClusteredFire[];
  hotspots: ViirsHotspot[];
  contextDetections: ContextDetection[];
  pm25ContextDetections: Pm25ContextDetection[];
  predictionGeoJson: PredictionGeoJson | null;
}

export interface FetchViirsOptions {
  days?: number;
  startDate?: string | null;
  endDate?: string | null;
  startTime?: string | null;
  endTime?: string | null;
}

const FIRMS_AREA_API = "https://firms.modaps.eosdis.nasa.gov/api/area/csv";
const PAKISTAN_BBOX = "60.87,23.69,77.84,37.09";
const FETCH_TIMEOUT_MS = 14000;
const CITY_RADIUS_KM = 120;
const MAX_HOTSPOTS = 2500;

// VIIRS-only near-real-time feeds (no MODIS)
const VIIRS_SOURCES = [
  { id: "VIIRS_NOAA20_NRT", label: "NOAA-20", optional: false },
  { id: "VIIRS_SNPP_NRT", label: "Suomi-NPP", optional: true },
  { id: "VIIRS_NOAA21_NRT", label: "NOAA-21", optional: true },
] as const;

const REFERENCE_CITIES = [
  { id: "lahore", name: "Lahore", lat: 31.5204, lng: 74.3587 },
  { id: "islamabad", name: "Islamabad", lat: 33.6844, lng: 73.0479 },
  { id: "faisalabad", name: "Faisalabad", lat: 31.4504, lng: 73.135 },
  { id: "multan", name: "Multan", lat: 30.1575, lng: 71.5249 },
  { id: "peshawar", name: "Peshawar", lat: 34.0151, lng: 71.5249 },
  { id: "karachi", name: "Karachi", lat: 24.8607, lng: 67.0011 },
] as const;

function approxDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const avgLatRad = (((lat1 + lat2) / 2) * Math.PI) / 180;
  const dLat = (lat2 - lat1) * 111.32;
  const dLon = (lon2 - lon1) * 111.32 * Math.cos(avgLatRad);
  return Math.hypot(dLat, dLon);
}

function findNearestCity(lat: number, lng: number) {
  let best: (typeof REFERENCE_CITIES)[number] = REFERENCE_CITIES[0];
  let bestDist = Infinity;
  for (const city of REFERENCE_CITIES) {
    const d = approxDistanceKm(lat, lng, city.lat, city.lng);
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

function normalizeConfidence(raw: string | undefined): "high" | "nominal" | "low" {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "h" || v === "high") return "high";
  if (v === "l" || v === "low") return "low";
  return "nominal";
}

function normalizeSatellite(raw: string | undefined, fallback: string): string {
  const v = String(raw ?? "").trim().toUpperCase();
  if (v === "N20" || v === "1" || v.includes("NOAA20") || v.includes("NOAA-20")) {
    return "NOAA-20";
  }
  if (v === "N21" || v.includes("NOAA21") || v.includes("NOAA-21")) {
    return "NOAA-21";
  }
  if (v === "N" || v.includes("SNPP") || v.includes("SUOMI")) {
    return "Suomi-NPP";
  }
  return fallback;
}

function parseViirsCsv(
  csvText: string,
  defaultSatellite: string,
): ViirsHotspot[] {
  const lines = csvText.trim().split(/\r?\n/);
  if (lines.length < 2) return [];

  const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const latIdx = header.indexOf("latitude");
  const lonIdx = header.indexOf("longitude");
  const frpIdx = header.indexOf("frp");
  const dateIdx = header.indexOf("acq_date");
  const timeIdx = header.indexOf("acq_time");
  const confIdx = header.indexOf("confidence");
  const satIdx = header.indexOf("satellite");
  const dnIdx = header.indexOf("daynight");
  const ti4Idx = header.indexOf("bright_ti4");

  if ([latIdx, lonIdx, frpIdx, dateIdx, timeIdx].some((i) => i < 0)) {
    return [];
  }

  const results: ViirsHotspot[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const cols = line.split(",");
    const lat = Number(cols[latIdx]);
    const lng = Number(cols[lonIdx]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    // Strictly clip detections to Pakistan's 50m national boundary polygon
    if (!isInsidePakistan(lng, lat)) continue;

    const acqDate = (cols[dateIdx] ?? "").trim();
    const rawTime = (cols[timeIdx] ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(acqDate) || !/^\d{1,4}$/.test(rawTime)) {
      continue;
    }

    const hhmm = rawTime.padStart(4, "0");
    const hours = Number(hhmm.slice(0, 2));
    const minutes = Number(hhmm.slice(2));
    if (hours > 23 || minutes > 59) continue;

    const acquiredUtc = `${acqDate}T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`;
    const acquiredMs = Date.parse(acquiredUtc);
    if (!Number.isFinite(acquiredMs)) continue;

    const confidence = normalizeConfidence(confIdx >= 0 ? cols[confIdx] : undefined);
    // Filter out low-confidence VIIRS noise pixels for cleaner map attribution
    if (confidence === "low") continue;

    const frp = Number((Number(cols[frpIdx]) || 0).toFixed(1));
    const satellite = normalizeSatellite(
      satIdx >= 0 ? cols[satIdx] : undefined,
      defaultSatellite,
    );
    const dnRaw = (dnIdx >= 0 ? cols[dnIdx] : "").trim().toUpperCase();
    const daynight: "D" | "N" = dnRaw === "N" ? "N" : "D";
    const ti4Val = ti4Idx >= 0 ? Number(cols[ti4Idx]) : NaN;
    const brightTi4 = Number.isFinite(ti4Val) ? Number(ti4Val.toFixed(1)) : null;

    const nearest = findNearestCity(lat, lng);
    const id = `${satellite}:${acqDate}:${hhmm}:${lat.toFixed(4)}:${lng.toFixed(4)}`;

    results.push({
      id,
      lat,
      lng,
      frp,
      confidence,
      satellite,
      instrument: "VIIRS",
      acqDate,
      acqTime: `${hhmm.slice(0, 2)}:${hhmm.slice(2)} UTC`,
      acquiredUtc,
      acquiredMs,
      daynight,
      brightTi4,
      nearestCityId: nearest.id,
      nearestCityName: nearest.name,
      distanceKm: nearest.distanceKm,
    });
  }

  return results;
}

async function fetchSingleViirsFeed(
  mapKey: string,
  sourceId: string,
  label: string,
  dayRange: number,
  startDate?: string | null,
): Promise<ViirsHotspot[]> {
  const dateSegment = startDate ? `/${startDate}` : "";
  const url = `${FIRMS_AREA_API}/${mapKey}/${sourceId}/${PAKISTAN_BBOX}/${dayRange}${dateSegment}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`FIRMS ${sourceId} failed (${response.status})`);
  }

  const text = await response.text();
  if (!text.trim().toLowerCase().startsWith("latitude")) {
    throw new Error(`Unexpected FIRMS ${sourceId} response`);
  }

  return parseViirsCsv(text, label);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SERVER_CACHE_TTL_MS = 60 * 1000;

const inFlightRequests = new Map<string, Promise<ViirsHotspotsPayload>>();
const cachedResponses = new Map<
  string,
  { expiresAt: number; payload: ViirsHotspotsPayload }
>();

export async function fetchPakistanViirsHotspots(
  options: number | (FetchViirsOptions & { bypassCache?: boolean }) = 2,
): Promise<ViirsHotspotsPayload> {
  const opts: FetchViirsOptions & { bypassCache?: boolean } =
    typeof options === "number" ? { days: options } : options;

  const cacheKey = [
    opts.days ?? 2,
    opts.startDate ?? "",
    opts.startTime ?? "",
    opts.endDate ?? "",
    opts.endTime ?? "",
  ].join("|");

  if (!opts.bypassCache) {
    const hit = cachedResponses.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.payload;
    }
    const pending = inFlightRequests.get(cacheKey);
    if (pending) {
      return pending;
    }
  }

  const promise = fetchPakistanViirsHotspotsUncached(opts)
    .then((payload) => {
      cachedResponses.set(cacheKey, {
        expiresAt: Date.now() + SERVER_CACHE_TTL_MS,
        payload,
      });
      return payload;
    })
    .finally(() => {
      inFlightRequests.delete(cacheKey);
    });

  inFlightRequests.set(cacheKey, promise);
  return promise;
}

async function fetchPakistanViirsHotspotsUncached(
  opts: FetchViirsOptions,
): Promise<ViirsHotspotsPayload> {
  const mapKey = process.env.FIRMS_MAP_KEY?.trim();
  if (!mapKey) {
    throw new Error("FIRMS_MAP_KEY is not configured in .env.local");
  }

  let startDate =
    opts.startDate && ISO_DATE_RE.test(opts.startDate) ? opts.startDate : null;
  let endDate =
    opts.endDate && ISO_DATE_RE.test(opts.endDate) ? opts.endDate : null;
  let startTime =
    opts.startTime && TIME_HHMM_RE.test(opts.startTime)
      ? opts.startTime
      : "00:00";
  let endTime =
    opts.endTime && TIME_HHMM_RE.test(opts.endTime) ? opts.endTime : "23:59";

  if (startDate && !endDate) endDate = startDate;
  if (endDate && !startDate) startDate = endDate;

  let rangeStartMs: number | null = null;
  let rangeEndMs: number | null = null;
  let firmsStartDate: string | null = null;
  let dayRange = Math.min(10, Math.max(1, Math.round(opts.days ?? 2)));

  if (startDate && endDate) {
    // Interpret picker date/time in Pakistan Standard Time (UTC+05:00)
    let sMs = Date.parse(`${startDate}T${startTime}:00+05:00`);
    let eMs = Date.parse(`${endDate}T${endTime}:59+05:00`);
    if (Number.isFinite(sMs) && Number.isFinite(eMs)) {
      if (sMs > eMs) {
        [sMs, eMs] = [eMs, sMs];
        [startDate, endDate] = [endDate, startDate];
        [startTime, endTime] = [endTime, startTime];
      }
      rangeStartMs = sMs;
      rangeEndMs = eMs;
      // Compute UTC dates needed from NASA FIRMS (covers PKT midnight offset)
      const utcStartDay = new Date(sMs).toISOString().slice(0, 10);
      const utcEndDay = new Date(eMs).toISOString().slice(0, 10);
      firmsStartDate = utcStartDay;
      const spanDays =
        Math.round(
          (Date.parse(`${utcEndDay}T00:00:00Z`) -
            Date.parse(`${utcStartDay}T00:00:00Z`)) /
            86400000,
        ) + 1;
      dayRange = Math.min(10, Math.max(1, spanDays));
    }
  }

  const settled = await Promise.allSettled(
    VIIRS_SOURCES.map((src) =>
      fetchSingleViirsFeed(mapKey, src.id, src.label, dayRange, firmsStartDate),
    ),
  );

  const combined: ViirsHotspot[] = [];
  let succeededCount = 0;

  settled.forEach((result, idx) => {
    if (result.status === "fulfilled") {
      succeededCount++;
      combined.push(...result.value);
    } else if (!VIIRS_SOURCES[idx].optional) {
      console.warn(
        `Primary VIIRS source ${VIIRS_SOURCES[idx].id} failed:`,
        result.reason,
      );
    }
  });

  if (succeededCount === 0) {
    throw new Error("All NASA FIRMS VIIRS feeds failed to respond");
  }

  // Deduplicate overlapping VIIRS detections (grid cell ~0.005 deg + 1h bucket), keeping highest FRP
  const deduped = new Map<string, ViirsHotspot>();
  for (const item of combined) {
    if (rangeStartMs !== null && item.acquiredMs < rangeStartMs) continue;
    if (rangeEndMs !== null && item.acquiredMs > rangeEndMs) continue;
    const hourBucket = Math.floor(item.acquiredMs / 3600000);
    const key = `${Math.round(item.lat * 200)}:${Math.round(item.lng * 200)}:${hourBucket}`;
    const existing = deduped.get(key);
    if (!existing || item.frp > existing.frp) {
      deduped.set(key, item);
    }
  }

  const hotspots = [...deduped.values()]
    .sort((a, b) => b.frp - a.frp || b.acquiredMs - a.acquiredMs)
    .slice(0, MAX_HOTSPOTS);

  const satellites = [...new Set(hotspots.map((h) => h.satellite))];
  let latestMs = -Infinity;
  let highConfidenceCount = 0;
  let peakFrp = 0;
  let totalFrp = 0;

  // Cluster raw VIIRS pixels into tracked fire events via fume_Detection /track_fires
  const {
    trackerSource,
    clusters: rawClusters,
    contextDetections,
    pm25ContextDetections,
  } = await trackViirsFires(hotspots);

  // Run batch /predict/expansion + /predict/expansion-area first, then gentle concurrency=4 /predict/hazard batch
  const { byId: predictionsById, geojson: predictionGeoJson } =
    await predictAllViirsClusters(rawClusters, contextDetections, {
      maxEvents: 60,
    });
  const hazardsById = await calculateHazardsForViirsClusters(rawClusters, {
    concurrency: 4,
    maxPreload: 24,
  });

  const clusters: ClusteredFire[] = rawClusters.map((c) => {
    const h = hazardsById[c.id] ?? null;
    const p = predictionsById[c.id] ?? null;
    return {
      ...c,
      hazardScore: h ? Math.round(h.hazard_score) : null,
      hazardRating: h ? h.hazard_rating : null,
      hazard: h,
      prediction: p,
    };
  });

  const cityCounts: Record<string, number> = {};
  for (const city of REFERENCE_CITIES) {
    cityCounts[city.id] = 0;
  }

  for (const h of hotspots) {
    if (h.acquiredMs > latestMs) latestMs = h.acquiredMs;
    if (h.confidence === "high") highConfidenceCount++;
    if (h.frp > peakFrp) peakFrp = h.frp;
    totalFrp += h.frp;
  }

  for (const cluster of clusters) {
    for (const city of REFERENCE_CITIES) {
      if (
        haversineKm(cluster.lng, cluster.lat, city.lng, city.lat) <=
        CITY_RADIUS_KM
      ) {
        cityCounts[city.id] = (cityCounts[city.id] ?? 0) + 1;
      }
    }
  }

  return {
    source: "NASA FIRMS VIIRS",
    trackerSource,
    satellites,
    dayRange,
    startDate,
    endDate,
    fetchedAt: new Date().toISOString(),
    latestPassUtc: Number.isFinite(latestMs)
      ? new Date(latestMs).toISOString()
      : null,
    totalFires: clusters.length,
    totalDetections: hotspots.length,
    highConfidenceCount,
    peakFrp: Number(peakFrp.toFixed(1)),
    totalFrp: Number(totalFrp.toFixed(1)),
    cityCounts,
    clusters,
    hotspots,
    contextDetections,
    pm25ContextDetections,
    predictionGeoJson,
  };
}
