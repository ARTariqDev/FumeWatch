import type { BackendFireEvent, ContextDetection } from "./fire-tracker";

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

const MODEL_TIMEOUT_MS = 25000;

function getFireApiBaseUrl(): string {
  const configured = process.env.FIRE_API_URL?.trim();
  if (!configured) {
    throw new Error("FIRE_API_URL is not configured in .env.local");
  }
  return configured.replace(/\/+$/, "");
}

/**
 * Ensures only VIIRS detections are passed to the Fire Watch models (zero MODIS)
 * and strips any undefined fields.
 */
function sanitizeViirsFireEvent(fireEvent: BackendFireEvent): {
  sanitized: BackendFireEvent;
  hasNoaa21: boolean;
} {
  const viirsDetections = (fireEvent.detections ?? [])
    .filter((d) => {
      const inst = String(d.instrument ?? "VIIRS").toUpperCase();
      const sat = String(d.satellite_id ?? d.sat ?? d.satellite ?? "").toUpperCase();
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

async function postFireApi<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${getFireApiBaseUrl()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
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
    const detail = errObj?.detail || errObj?.error || text || `HTTP ${res.status}`;
    throw new Error(`Fire API ${path} failed (${res.status}): ${detail}`);
  }

  return json as T;
}

export async function runViirsFireModels(
  fireEvent: BackendFireEvent,
  contextDetections: ContextDetection[] = [],
  options: {
    includeHazard?: boolean;
    includePrediction?: boolean;
    dataSource?: string;
  } = {},
): Promise<FireModelsResponse> {
  const {
    includeHazard = true,
    includePrediction = true,
    dataSource = "NRT",
  } = options;

  const { sanitized, hasNoaa21 } = sanitizeViirsFireEvent(fireEvent);

  const cleanContext = contextDetections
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

  const [hazard, predictionGeoJson] = await Promise.all([
    includeHazard
      ? postFireApi<FireHazardResult>("/calculate_hazard", {
          fire_event: sanitized,
        }).catch((err) => {
          console.warn(
            "Hazard model failed:",
            err instanceof Error ? err.message : err,
          );
          return null;
        })
      : Promise.resolve(null),
    includePrediction
      ? postFireApi<PredictionGeoJson>("/predict_event", {
          fire_event: sanitized,
          ...(cleanContext.length ? { context_detections: cleanContext } : {}),
          data_source: dataSource,
        }).catch((err) => {
          console.warn(
            "Predict event failed:",
            err instanceof Error ? err.message : err,
          );
          return null;
        })
      : Promise.resolve(null),
  ]);

  let prediction: FirePredictionSummary | null = null;
  if (predictionGeoJson?.features) {
    const fp = predictionGeoJson.features.find(
      (f) => f?.properties?.role === "predicted_footprint",
    );
    if (fp?.properties) {
      prediction = fp.properties as unknown as FirePredictionSummary;
    }
  }

  return {
    hazard,
    prediction,
    predictionGeoJson,
    viirsOnly: true,
    hasNoaa21,
  };
}
