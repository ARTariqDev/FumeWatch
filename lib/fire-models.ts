import type {
  BackendFireEvent,
  ContextDetection,
  Pm25ContextDetection,
} from "./fire-tracker";

export interface FireHazardResult {
  fire_id: number | string;
  hazard_score: number;
  hazard_rating: "Low" | "Moderate" | "High" | "Very High" | "Extreme" | string;
  hazard_score_kind?: string;
  hazard_weighting?: string;
  hazard_pillar_fire_behaviour?: number | null;
  hazard_pillar_weather?: number | null;
  hazard_pillar_terrain_fuel?: number | null;
  hf_frp_mw_value?: number | null;
  hf_frp_mw_score?: number | null;
  hf_area_km2_value?: number | null;
  hf_area_km2_score?: number | null;
  hf_duration_h_value?: number | null;
  hf_duration_h_score?: number | null;
  hf_temperature_c_value?: number | null;
  hf_temperature_c_score?: number | null;
  hf_wind_kmh_value?: number | null;
  hf_wind_kmh_score?: number | null;
  hf_humidity_pct_value?: number | null;
  hf_humidity_pct_score?: number | null;
  hf_soil_moisture_value?: number | null;
  hf_soil_moisture_score?: number | null;
  hf_slope_deg_value?: number | null;
  hf_slope_deg_score?: number | null;
  hf_fuel_type_value?: number | null;
  hf_fuel_type_score?: number | null;
  hf_vegetation_pct_value?: number | null;
  hf_vegetation_pct_score?: number | null;
  hazard_top_factors?: string;
  hazard_missing_factors?: string;
  environment_date?: string;
  weather_age_days?: number | null;
  data_quality?: string;
}

export interface FirePredictionSummary {
  event_id: number | string;
  role: string;
  geometry_kind?: string;
  persistence_probability: number | null;
  expansion_probability: number | null;
  expansion_threshold: number;
  expansion_likely?: boolean;
  prediction_status:
    | "expansion_likely"
    | "expansion_unlikely"
    | "low_confidence"
    | string;
  confidence: "NORMAL" | "LOW" | string;
  current_area_km2: number | null;
  detected_area_km2: number | null;
  predicted_additional_area_km2: number | null;
  predicted_total_area_km2: number | null;
  additional_area_p10_km2: number | null;
  additional_area_p90_km2: number | null;
  center_lon?: number;
  center_lat?: number;
  shift_dx_km?: number;
  shift_dy_km?: number;
  direction_deg?: number | null;
  fire_type?: string;
  province?: string;
  data_quality?: string;
  imputed_features?: string;
  weather_age_days?: number | null;
  data_source?: string;
  observed_at?: string;
  horizon?: string;
  model_version?: string;
}

export interface PredictionGeoJsonFeature {
  type: "Feature";
  geometry: {
    type: string;
    coordinates: unknown;
  };
  properties: Record<string, unknown>;
}

export interface PredictionGeoJson {
  type: "FeatureCollection";
  features: PredictionGeoJsonFeature[];
  metadata?: {
    generated_at?: string;
    model_version?: string;
    status?: string;
    reason_code?: string | null;
    n_events?: number;
  };
}

export interface FireModelsResponse {
  hazard: FireHazardResult | null;
  prediction: FirePredictionSummary | null;
  predictionGeoJson: PredictionGeoJson | null;
  viirsOnly: boolean;
  hasNoaa21: boolean;
}

export interface Pm25CellProperties {
  cell_id: number;
  predicted_pm25_change: number | null;
  current_pm25: number | null;
  predicted_pm25: number | null;
  forecast_horizon_hours: number;
  current_pm25_source:
    | "ground_sensor_local"
    | "ground_sensor_50km"
    | "cams"
    | "unavailable"
    | string;
  experimental: boolean;
  n_sensors_used: number;
  nearest_sensor_km: number | null;
  sensor_network: string | null;
  distance_to_fire_km: number;
}

export interface Pm25GridGeoJson {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    geometry: {
      type: "Polygon";
      coordinates: number[][][];
    };
    properties: Pm25CellProperties;
  }>;
  metadata?: {
    valid_from_utc?: string;
    valid_to_utc?: string;
    n_cells?: number;
    cells_by_source?: Record<string, number>;
    ground_sensors?: Record<string, unknown>;
    cams?: Record<string, unknown>;
    weather_mode?: string;
    fire_context?: Record<string, unknown>;
  };
}

export interface Pm25Summary {
  totalCells: number;
  validCells: number;
  peakDelta: number | null;
  minDelta: number | null;
  meanDelta: number | null;
  peakPredictedPm25: number | null;
  meanCurrentPm25: number | null;
  meanPredictedPm25: number | null;
  cellsBySource: Record<string, number>;
  experimentalCells: number;
  dominantNetwork: string | null;
  nearestSensorKm: number | null;
  validFromUtc: string | null;
  validToUtc: string | null;
}

export interface Pm25PredictionResponse {
  geojson: Pm25GridGeoJson;
  summary: Pm25Summary;
}

export const HAZARD_RATING_LEGEND = [
  { rating: "Low", short: "Low", color: "#22c55e" },
  { rating: "Moderate", short: "Mod", color: "#facc15" },
  { rating: "High", short: "High", color: "#fb923c" },
  { rating: "Very High", short: "V.High", color: "#ef4444" },
  { rating: "Extreme", short: "Extreme", color: "#c026d3" },
] as const;

export function getHazardRatingColor(
  rating: string | null | undefined,
): string {
  switch (rating) {
    case "Extreme":
      return "#c026d3";
    case "Very High":
      return "#ef4444";
    case "High":
      return "#fb923c";
    case "Moderate":
      return "#facc15";
    case "Low":
      return "#22c55e";
    default:
      return "#ff6a32";
  }
}

const MODEL_TIMEOUT_MS = 35000;
const BATCH_HAZARD_TIMEOUT_MS = 20000;
const PM25_TIMEOUT_MS = 45000;

function getFumeApiBaseUrl(): string {
  const configured =
    process.env.FUME_API_URL?.trim() || process.env.FIRE_API_URL?.trim();
  if (!configured) {
    throw new Error("FUME_API_URL is not configured in .env.local");
  }
  return configured.replace(/\/+$/, "");
}

function hasFumeApiConfigured(): boolean {
  return Boolean(
    process.env.FUME_API_URL?.trim() || process.env.FIRE_API_URL?.trim(),
  );
}

/**
 * Ensures only VIIRS detections are passed to the fume_Detection models (zero MODIS).
 */
function sanitizeViirsFireEvent(fireEvent: BackendFireEvent): {
  sanitized: BackendFireEvent;
  hasNoaa21: boolean;
} {
  const viirsDetections = (fireEvent.detections ?? [])
    .filter((d) => {
      const inst = String(d.instrument ?? "VIIRS").toUpperCase();
      const sat = String(
        d.satellite_id ?? d.sat ?? d.satellite ?? "",
      ).toUpperCase();
      return inst !== "MODIS" && !sat.startsWith("MODIS");
    })
    .map((d) => ({
      ...d,
      instrument: "VIIRS",
    }));

  const fireSats = Array.isArray(fireEvent.fire.satellites)
    ? fireEvent.fire.satellites.filter(
        (s) => !String(s).toUpperCase().includes("MODIS"),
      )
    : ["VIIRS"];

  const hasNoaa21 =
    fireSats.some((s) => String(s).toUpperCase().includes("21")) ||
    viirsDetections.some((d) =>
      String(d.satellite_id ?? d.sat ?? d.satellite ?? "")
        .toUpperCase()
        .includes("21"),
    );

  return {
    sanitized: {
      fire: {
        ...fireEvent.fire,
        satellites: fireSats.length ? fireSats : ["VIIRS"],
      },
      detections: viirsDetections.length
        ? viirsDetections
        : fireEvent.detections ?? [],
    },
    hasNoaa21,
  };
}

async function postFumeApi<T>(
  path: string,
  body: unknown,
  timeoutMs = MODEL_TIMEOUT_MS,
): Promise<T> {
  const res = await fetch(`${getFumeApiBaseUrl()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });

  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const errObj = json as { detail?: string; error?: string } | null;
    const detail =
      errObj?.detail || errObj?.error || text || `HTTP ${res.status}`;
    throw new Error(`fume_Detection ${path} failed (${res.status}): ${detail}`);
  }

  return json as T;
}

function cleanTrackingContext(contextDetections: ContextDetection[]) {
  return contextDetections
    .map((d) => ({
      lat: Number(d.lat),
      lon: Number(d.lon),
      pass_id: Number(d.pass_id),
    }))
    .filter(
      (d) =>
        Number.isFinite(d.lat) &&
        Number.isFinite(d.lon) &&
        Number.isFinite(d.pass_id),
    );
}

/**
 * Runs /predict/hazard, /predict/expansion (gives persistence + expansion probs),
 * and /predict/expansion-area (gives footprint, growth_zone, uncertainty_outer polygons)
 * for one VIIRS-only fire event.
 */
export async function runViirsFireModels(
  fireEvent: BackendFireEvent,
  contextDetections: ContextDetection[] = [],
  options: {
    includeHazard?: boolean;
    includePrediction?: boolean;
  } = {},
): Promise<FireModelsResponse> {
  const { includeHazard = true, includePrediction = true } = options;

  const { sanitized, hasNoaa21 } = sanitizeViirsFireEvent(fireEvent);
  const cleanContext = cleanTrackingContext(contextDetections);
  const ctxPayload = cleanContext.length
    ? { context_detections: cleanContext }
    : {};

  const [hazard, expansionGeo, areaGeo] = await Promise.all([
    includeHazard
      ? postFumeApi<FireHazardResult>("/predict/hazard", {
          fire_event: sanitized,
          environment: null,
        }).catch((err) => {
          console.warn(
            "/predict/hazard failed:",
            err instanceof Error ? err.message : err,
          );
          return null;
        })
      : Promise.resolve(null),
    includePrediction
      ? postFumeApi<PredictionGeoJson>("/predict/expansion", {
          fire_event: sanitized,
          ...ctxPayload,
        }).catch((err) => {
          console.warn(
            "/predict/expansion failed:",
            err instanceof Error ? err.message : err,
          );
          return null;
        })
      : Promise.resolve(null),
    includePrediction
      ? postFumeApi<PredictionGeoJson>("/predict/expansion-area", {
          fire_event: sanitized,
          ...ctxPayload,
        }).catch((err) => {
          console.warn(
            "/predict/expansion-area failed:",
            err instanceof Error ? err.message : err,
          );
          return null;
        })
      : Promise.resolve(null),
  ]);

  const expProps = expansionGeo?.features?.[0]?.properties ?? null;
  const areaFpProps =
    areaGeo?.features?.find((f) => f?.properties?.role === "predicted_footprint")
      ?.properties ?? null;

  let prediction: FirePredictionSummary | null = null;
  if (expProps || areaFpProps) {
    prediction = {
      ...(expProps ?? {}),
      ...(areaFpProps ?? {}),
      persistence_probability:
        typeof expProps?.persistence_probability === "number"
          ? expProps.persistence_probability
          : typeof areaFpProps?.persistence_probability === "number"
            ? areaFpProps.persistence_probability
            : null,
      expansion_probability:
        typeof expProps?.expansion_probability === "number"
          ? expProps.expansion_probability
          : typeof areaFpProps?.expansion_probability === "number"
            ? areaFpProps.expansion_probability
            : null,
      expansion_threshold:
        typeof expProps?.expansion_threshold === "number"
          ? expProps.expansion_threshold
          : typeof areaFpProps?.expansion_threshold === "number"
            ? areaFpProps.expansion_threshold
            : 0.0845,
      expansion_likely:
        typeof expProps?.expansion_likely === "boolean"
          ? expProps.expansion_likely
          : areaFpProps?.prediction_status === "expansion_likely",
    } as unknown as FirePredictionSummary;
  }

  return {
    hazard,
    prediction,
    predictionGeoJson: areaGeo ?? expansionGeo ?? null,
    viirsOnly: true,
    hasNoaa21,
  };
}

/**
 * Preloads hazard ratings via POST /predict/hazard in gentle batches (concurrency=4).
 */
export async function calculateHazardsForViirsClusters(
  events: Array<{ id: string; rawFireEvent: BackendFireEvent }>,
  { concurrency = 4, maxPreload = 24 } = {},
): Promise<Record<string, FireHazardResult>> {
  if (!events.length || !hasFumeApiConfigured()) return {};

  const target = events.slice(0, maxPreload);
  const byId: Record<string, FireHazardResult> = {};

  for (let i = 0; i < target.length; i += concurrency) {
    const batch = target.slice(i, i + concurrency);
    const settled = await Promise.all(
      batch.map((item) => {
        const { sanitized } = sanitizeViirsFireEvent(item.rawFireEvent);
        return postFumeApi<FireHazardResult>(
          "/predict/hazard",
          { fire_event: sanitized, environment: null },
          BATCH_HAZARD_TIMEOUT_MS,
        ).catch(() => null);
      }),
    );
    batch.forEach((item, idx) => {
      const res = settled[idx];
      if (res && typeof res.hazard_score === "number") {
        byId[item.id] = res;
      }
    });
  }

  return byId;
}

/**
 * Batch-calls POST /predict/expansion + POST /predict/expansion-area on fume_Detection
 * so every fire on the map gets persistence, expansion, and spread polygons immediately.
 */
export async function predictAllViirsClusters(
  clusters: Array<{ id: string; rawFireEvent: BackendFireEvent }>,
  contextDetections: ContextDetection[] = [],
  { maxEvents = 60 } = {},
): Promise<{
  byId: Record<string, FirePredictionSummary>;
  geojson: PredictionGeoJson | null;
}> {
  if (!clusters.length || !hasFumeApiConfigured()) {
    return { byId: {}, geojson: null };
  }

  const target = clusters.slice(0, maxEvents);
  const fireFinalToClusterId = new Map<string, string>();
  const sanitizedEvents: BackendFireEvent[] = [];

  for (const item of target) {
    const { sanitized } = sanitizeViirsFireEvent(item.rawFireEvent);
    sanitizedEvents.push(sanitized);
    fireFinalToClusterId.set(String(sanitized.fire.fire_final), item.id);
  }

  const cleanContext = cleanTrackingContext(contextDetections);
  const body = {
    fire_events: sanitizedEvents,
    ...(cleanContext.length ? { context_detections: cleanContext } : {}),
  };

  try {
    const [expGeo, areaGeo] = await Promise.all([
      postFumeApi<PredictionGeoJson>("/predict/expansion", body, 35000).catch(
        (err) => {
          console.warn(
            "Batch /predict/expansion unavailable:",
            err instanceof Error ? err.message : err,
          );
          return null;
        },
      ),
      postFumeApi<PredictionGeoJson>(
        "/predict/expansion-area",
        body,
        35000,
      ).catch((err) => {
        console.warn(
          "Batch /predict/expansion-area unavailable:",
          err instanceof Error ? err.message : err,
        );
        return null;
      }),
    ]);

    const expByEventId = new Map<string, Record<string, unknown>>();
    for (const f of expGeo?.features ?? []) {
      const eid = String(f?.properties?.event_id ?? "");
      if (eid && f.properties) {
        expByEventId.set(eid, f.properties);
      }
    }

    const byId: Record<string, FirePredictionSummary> = {};
    const polygonFeatures: PredictionGeoJsonFeature[] = [];

    for (const feature of areaGeo?.features ?? []) {
      const props = feature?.properties;
      if (!props) continue;
      const eventId = String(props.event_id ?? "");
      const clusterId = fireFinalToClusterId.get(eventId);
      if (!clusterId) continue;

      const expProps = expByEventId.get(eventId);
      if (props.role === "predicted_footprint") {
        byId[clusterId] = {
          ...(expProps ?? {}),
          ...props,
          persistence_probability:
            typeof expProps?.persistence_probability === "number"
              ? expProps.persistence_probability
              : null,
          expansion_probability:
            typeof expProps?.expansion_probability === "number"
              ? expProps.expansion_probability
              : typeof props.expansion_probability === "number"
                ? props.expansion_probability
                : null,
          expansion_threshold:
            typeof expProps?.expansion_threshold === "number"
              ? expProps.expansion_threshold
              : typeof props.expansion_threshold === "number"
                ? props.expansion_threshold
                : 0.0845,
          expansion_likely:
            typeof expProps?.expansion_likely === "boolean"
              ? expProps.expansion_likely
              : props.prediction_status === "expansion_likely",
        } as unknown as FirePredictionSummary;
      }

      if (
        props.role === "current_footprint" ||
        props.role === "predicted_footprint" ||
        props.role === "growth_zone" ||
        props.role === "uncertainty_outer"
      ) {
        polygonFeatures.push({
          ...feature,
          properties: {
            ...props,
            clusterId,
          },
        });
      }
    }

    // If /predict/expansion succeeded for events missing from /predict/expansion-area, include them
    for (const [eventId, expProps] of expByEventId.entries()) {
      const clusterId = fireFinalToClusterId.get(eventId);
      if (clusterId && !byId[clusterId]) {
        byId[clusterId] = expProps as unknown as FirePredictionSummary;
      }
    }

    return {
      byId,
      geojson: polygonFeatures.length
        ? {
            type: "FeatureCollection",
            features: polygonFeatures,
            metadata: areaGeo?.metadata ?? expGeo?.metadata,
          }
        : null,
    };
  } catch (err) {
    console.warn(
      "Batch fume_Detection predictions unavailable:",
      err instanceof Error ? err.message : err,
    );
    return { byId: {}, geojson: null };
  }
}

/**
 * Calls POST /predict/pm25 for one VIIRS fire event, returning the ~1,960 1 km × 1 km
 * grid cells within 25 km plus computed summary statistics.
 */
export async function predictPm25ForViirsFire(
  fireEvent: BackendFireEvent,
  pm25ContextDetections: Pm25ContextDetection[] = [],
  timeUtc?: string | null,
): Promise<Pm25PredictionResponse> {
  const { sanitized } = sanitizeViirsFireEvent(fireEvent);

  const cleanContext = pm25ContextDetections
    .map((d) => ({
      lat: Number(d.lat),
      lon: Number(d.lon),
      frp: Number(d.frp) || 0,
      acq_date: String(d.acq_date || ""),
      acq_time: Number(d.acq_time) || 0,
    }))
    .filter(
      (d) =>
        Number.isFinite(d.lat) &&
        Number.isFinite(d.lon) &&
        /^\d{4}-\d{2}-\d{2}$/.test(d.acq_date),
    );

  const geojson = await postFumeApi<Pm25GridGeoJson>(
    "/predict/pm25",
    {
      fire_event: sanitized,
      ...(cleanContext.length ? { context_detections: cleanContext } : {}),
      ...(timeUtc ? { time_utc: timeUtc } : {}),
    },
    PM25_TIMEOUT_MS,
  );

  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  let validCells = 0;
  let peakDelta = -Infinity;
  let minDelta = Infinity;
  let sumDelta = 0;
  let peakPred = -Infinity;
  let sumCurrent = 0;
  let sumPred = 0;
  let experimentalCells = 0;
  let nearestSensorKm = Infinity;
  const cellsBySource: Record<string, number> = {};
  const networkCounts = new Map<string, number>();

  for (const f of features) {
    const p = f?.properties;
    if (!p) continue;
    const src = String(p.current_pm25_source || "unavailable");
    cellsBySource[src] = (cellsBySource[src] ?? 0) + 1;
    if (p.experimental) experimentalCells++;
    if (
      typeof p.nearest_sensor_km === "number" &&
      Number.isFinite(p.nearest_sensor_km) &&
      p.nearest_sensor_km < nearestSensorKm
    ) {
      nearestSensorKm = p.nearest_sensor_km;
    }
    if (p.sensor_network) {
      networkCounts.set(
        p.sensor_network,
        (networkCounts.get(p.sensor_network) ?? 0) + 1,
      );
    }
    if (
      typeof p.predicted_pm25_change === "number" &&
      Number.isFinite(p.predicted_pm25_change) &&
      typeof p.current_pm25 === "number" &&
      Number.isFinite(p.current_pm25) &&
      typeof p.predicted_pm25 === "number" &&
      Number.isFinite(p.predicted_pm25)
    ) {
      validCells++;
      if (p.predicted_pm25_change > peakDelta) peakDelta = p.predicted_pm25_change;
      if (p.predicted_pm25_change < minDelta) minDelta = p.predicted_pm25_change;
      sumDelta += p.predicted_pm25_change;
      if (p.predicted_pm25 > peakPred) peakPred = p.predicted_pm25;
      sumCurrent += p.current_pm25;
      sumPred += p.predicted_pm25;
    }
  }

  let dominantNetwork: string | null = null;
  let maxNetCount = 0;
  for (const [net, count] of networkCounts.entries()) {
    if (count > maxNetCount) {
      maxNetCount = count;
      dominantNetwork = net;
    }
  }

  const summary: Pm25Summary = {
    totalCells: features.length,
    validCells,
    peakDelta: validCells ? Number(peakDelta.toFixed(1)) : null,
    minDelta: validCells ? Number(minDelta.toFixed(1)) : null,
    meanDelta: validCells ? Number((sumDelta / validCells).toFixed(1)) : null,
    peakPredictedPm25: validCells ? Number(peakPred.toFixed(1)) : null,
    meanCurrentPm25: validCells ? Number((sumCurrent / validCells).toFixed(1)) : null,
    meanPredictedPm25: validCells ? Number((sumPred / validCells).toFixed(1)) : null,
    cellsBySource: geojson?.metadata?.cells_by_source ?? cellsBySource,
    experimentalCells,
    dominantNetwork,
    nearestSensorKm: Number.isFinite(nearestSensorKm)
      ? Number(nearestSensorKm.toFixed(1))
      : null,
    validFromUtc: geojson?.metadata?.valid_from_utc ?? null,
    validToUtc: geojson?.metadata?.valid_to_utc ?? null,
  };

  return {
    geojson,
    summary,
  };
}
