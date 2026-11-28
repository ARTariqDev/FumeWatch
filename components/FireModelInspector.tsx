"use client";

import type { ClusteredFire } from "@/lib/firms-viirs";
import type {
  FireModelsResponse,
  Pm25PredictionResponse,
} from "@/lib/fire-models";
import type { Pm25DisplayMetric } from "./GlobeStage";

interface FireModelInspectorProps {
  cluster: ClusteredFire;
  models: FireModelsResponse | null;
  loading: boolean;
  error: string | null;
  pm25: Pm25PredictionResponse | null;
  pm25Loading: boolean;
  pm25Error: string | null;
  showPm25Grid: boolean;
  pm25Metric: Pm25DisplayMetric;
  onTogglePm25Grid: () => void;
  onChangePm25Metric: (metric: Pm25DisplayMetric) => void;
  onRetryPm25: () => void;
  onClose: () => void;
  onRetry: () => void;
}

const LAND_COVER_ITEMS = [
  { key: "crop" as const, label: "Crop", color: "#eab308" },
  { key: "shrub_grass" as const, label: "Shrub/Grass", color: "#84cc16" },
  { key: "forest" as const, label: "Forest", color: "#22c55e" },
  { key: "urban" as const, label: "Urban", color: "#94a3b8" },
  { key: "bare_other" as const, label: "Bare", color: "#a87654" },
  { key: "water" as const, label: "Water", color: "#38bdf8" },
];

function ratingColor(rating: string | undefined): string {
  switch (rating) {
    case "Extreme":
      return "bg-[#c026d3] text-white";
    case "Very High":
      return "bg-[#ef4444] text-white";
    case "High":
      return "bg-[#fb923c] text-white";
    case "Moderate":
      return "bg-[#facc15] text-[#0b0b0a]";
    case "Low":
      return "bg-[#22c55e] text-white";
    default:
      return "bg-[#2b2724] text-[#e6dfd5]";
  }
}

function statusBadge(status: string | undefined): {
  label: string;
  cls: string;
} {
  if (status === "expansion_likely") {
    return {
      label: "EXPANSION LIKELY",
      cls: "bg-[#dc2626] text-white",
    };
  }
  if (status === "expansion_unlikely") {
    return {
      label: "EXPANSION UNLIKELY",
      cls: "bg-[#1f2937] text-[#e5e7eb] border border-white/15",
    };
  }
  if (status === "low_confidence") {
    return {
      label: "LOW CONFIDENCE",
      cls: "bg-[#7c2d12] text-[#fdba74]",
    };
  }
  return {
    label: status ? status.toUpperCase() : "UNAVAILABLE",
    cls: "bg-[#262320] text-[#a39a8e]",
  };
}

function formatPct(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
}

function formatNum(value: number | null | undefined, digits = 1): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toFixed(digits);
}

export function FireModelInspector({
  cluster,
  models,
  loading,
  error,
  pm25,
  pm25Loading,
  pm25Error,
  showPm25Grid,
  pm25Metric,
  onTogglePm25Grid,
  onChangePm25Metric,
  onRetryPm25,
  onClose,
  onRetry,
}: FireModelInspectorProps) {
  const hazard = models?.hazard ?? cluster.hazard ?? null;
  const pred = models?.prediction ?? cluster.prediction ?? null;
  const lcTotal = LAND_COVER_ITEMS.reduce(
    (sum, item) => sum + (cluster.landCover?.[item.key] || 0),
    0,
  );

  const persistProb = pred?.persistence_probability ?? null;
  const expandProb = pred?.expansion_probability ?? null;
  const expandThresh = pred?.expansion_threshold ?? 0.0845;
  const isExpanding = pred?.prediction_status === "expansion_likely";
  const stBadge = statusBadge(pred?.prediction_status);

  return (
    <div className="space-y-3">
      {/* Top Bar */}
      <div className="flex items-center justify-between border-b border-white/10 pb-2">
        <button
          type="button"
          onClick={onClose}
          className="cursor-pointer font-mono text-[9px] font-bold tracking-[0.14em] text-[#fdba74] uppercase transition-colors hover:text-white"
        >
          &larr; Back to Fires
        </button>
        <span className="cut-slant-badge bg-black px-2 py-0.5 font-mono text-[8px] font-bold tracking-[0.14em] text-[#ff6a32] uppercase border border-white/15">
          VIIRS-ONLY MODELS
        </span>
      </div>

      {/* Selected Fire Summary */}
      <div className="border border-white/15 bg-black p-3 persona-hard-shadow-sm">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="font-mono text-[11px] font-bold text-white">
              {cluster.distanceKm} km {cluster.nearestCityName}
            </div>
            <div className="mt-0.5 font-mono text-[9px] text-[#9a9186] uppercase">
              {cluster.province} &middot; {cluster.fireType.replace("_", "/")}
            </div>
          </div>
          <div className="text-right font-mono">
            <div className="text-[12px] font-bold text-[#ff6a32]">
              {cluster.frpSum.toFixed(1)} MW
            </div>
            <div className="text-[8px] text-[#8d877f] uppercase">
              {cluster.detectionCount} det &middot; {cluster.passCount} pass
            </div>
          </div>
        </div>

        <div className="mt-2 grid grid-cols-3 gap-1.5 border-t border-white/10 pt-2 font-mono text-[9px]">
          <div>
            <span className="block text-[7px] text-[#756d63] uppercase">
              Area
            </span>
            <span className="text-white">{cluster.areaKm2.toFixed(2)} km²</span>
          </div>
          <div>
            <span className="block text-[7px] text-[#756d63] uppercase">
              Duration
            </span>
            <span className="text-white">{cluster.durationHours}h</span>
          </div>
          <div>
            <span className="block text-[7px] text-[#756d63] uppercase">
              Peak FRP
            </span>
            <span className="text-[#fdba74]">
              {cluster.peakFrp.toFixed(0)} MW
            </span>
          </div>
        </div>
      </div>

      {loading && (
        <div className="border border-white/10 bg-[#141311] px-3 py-4 font-mono text-[10px] text-[#fdba74]">
          Running Hazard + 12–24h Spread Models on VIIRS event…
        </div>
      )}

      {error && !loading && (
        <div className="space-y-2 border border-[#8c1d18] bg-[#2a1210] p-3 font-mono text-[10px] text-[#f4b3aa]">
          <p>{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="cursor-pointer border border-[#ff6a32]/60 bg-[#ff6a32]/20 px-2.5 py-1 text-[9px] font-bold text-white uppercase hover:bg-[#ff6a32]"
          >
            Retry Models
          </button>
        </div>
      )}

      {/* Hazard Index (POST /calculate_hazard) */}
      {hazard && (
        <div className="border border-white/15 bg-[#121110] p-3">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[9px] font-bold tracking-[0.14em] text-[#fdba74] uppercase">
              Fire Hazard Index
            </span>
            <span
              className={`cut-slant-badge px-2 py-0.5 font-mono text-[8px] font-bold tracking-[0.12em] uppercase ${ratingColor(hazard.hazard_rating)}`}
            >
              {hazard.hazard_rating} &middot; {Math.round(hazard.hazard_score)}/100
            </span>
          </div>

          <div className="mt-2.5 space-y-1.5">
            {[
              {
                label: "Fire Behaviour",
                val: hazard.hazard_pillar_fire_behaviour,
                color: "#ff6a32",
              },
              {
                label: "Weather",
                val: hazard.hazard_pillar_weather,
                color: "#fbbf24",
              },
              {
                label: "Terrain & Fuel",
                val: hazard.hazard_pillar_terrain_fuel,
                color: "#fb923c",
              },
            ].map((pillar) => {
              const w =
                typeof pillar.val === "number" && Number.isFinite(pillar.val)
                  ? Math.min(100, Math.max(0, pillar.val * 100))
                  : 0;
              return (
                <div key={pillar.label}>
                  <div className="flex justify-between font-mono text-[8px] text-[#b4aba0] uppercase">
                    <span>{pillar.label}</span>
                    <span className="text-white">{formatPct(pillar.val)}</span>
                  </div>
                  <div className="mt-0.5 h-1.5 w-full bg-white/10">
                    <div
                      className="h-full transition-all duration-300"
                      style={{ width: `${w}%`, backgroundColor: pillar.color }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Key Environmental Conditions */}
          <div className="mt-2.5 grid grid-cols-3 gap-1.5 border-t border-white/10 pt-2 font-mono text-[8px]">
            <div>
              <span className="block text-[#756d63] uppercase">Temp</span>
              <span className="text-white">
                {formatNum(hazard.hf_temperature_c_value)}°C
              </span>
            </div>
            <div>
              <span className="block text-[#756d63] uppercase">Wind</span>
              <span className="text-white">
                {formatNum(hazard.hf_wind_kmh_value)} km/h
              </span>
            </div>
            <div>
              <span className="block text-[#756d63] uppercase">Humidity</span>
              <span className="text-white">
                {formatNum(hazard.hf_humidity_pct_value, 0)}%
              </span>
            </div>
          </div>

          {hazard.hazard_top_factors && (
            <div className="mt-2 border-t border-white/10 pt-1.5 font-mono text-[8px] text-[#9a9186]">
              <span className="text-[#fdba74] uppercase">Top Drivers: </span>
              {hazard.hazard_top_factors.replaceAll("_", " ")}
            </div>
          )}
        </div>
      )}

      {/* Three Prediction Models (12–24h Horizon) */}
      {pred && (
        <div className="border border-[#ff6a32]/35 bg-[#121110] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[9px] font-bold tracking-[0.14em] text-[#ff6a32] uppercase">
              12–24h Forecast
            </span>
            <span
              className={`cut-slant-badge px-2 py-0.5 font-mono text-[8px] font-bold tracking-[0.1em] uppercase ${stBadge.cls}`}
            >
              {stBadge.label}
            </span>
          </div>

          {/* Model 1: Persistence */}
          <div className="mt-2.5">
            <div className="flex items-baseline justify-between font-mono text-[9px]">
              <span className="text-[#c7beb4]">
                M1 &middot; Persistence (12–24h)
              </span>
              <span className="font-bold text-white">
                {formatPct(persistProb)}
              </span>
            </div>
            <div className="mt-1 h-1.5 w-full bg-white/10">
              <div
                className="h-full bg-[#fb923c]"
                style={{
                  width: `${Math.min(100, Math.max(0, (persistProb ?? 0) * 100))}%`,
                }}
              />
            </div>
          </div>

          {/* Model 2: Expansion */}
          <div className="mt-2.5">
            <div className="flex items-baseline justify-between font-mono text-[9px]">
              <span className="text-[#c7beb4]">
                M2 &middot; Expansion (≥1km² &amp; +25%)
              </span>
              <span
                className={`font-bold ${isExpanding ? "text-[#fde047]" : "text-white"}`}
              >
                {formatPct(expandProb)}
              </span>
            </div>
            <div className="relative mt-1 h-1.5 w-full bg-white/10">
              <div
                className="h-full bg-[#ff6a32]"
                style={{
                  width: `${Math.min(100, Math.max(0, (expandProb ?? 0) * 100))}%`,
                }}
              />
              {/* 8.45% alert threshold tick */}
              <div
                title={`Alert threshold ${(expandThresh * 100).toFixed(2)}%`}
                className="absolute top-[-2px] bottom-[-2px] w-[2px] bg-[#fde047]"
                style={{ left: `${Math.min(98, expandThresh * 100)}%` }}
              />
            </div>
            <div className="mt-0.5 font-mono text-[7px] text-[#756d63] uppercase">
              Alert threshold: {(expandThresh * 100).toFixed(2)}% (capped ≤
              persistence)
            </div>
          </div>

          {/* Model 3: Additional Area */}
          <div className="mt-2.5 border-t border-white/10 pt-2 font-mono text-[9px]">
            <div className="flex items-center justify-between text-[#c7beb4]">
              <span>M3 &middot; Projected Spread</span>
              <span className="font-bold text-[#fde047]">
                {isExpanding
                  ? `+${formatNum(pred.predicted_additional_area_km2, 2)} km²`
                  : "No expansion"}
              </span>
            </div>
            <div className="mt-1 grid grid-cols-2 gap-1.5 text-[8px]">
              <div className="bg-black/70 px-2 py-1 border border-white/10">
                <span className="block text-[#756d63] uppercase">
                  Est. Total Area
                </span>
                <span className="text-white font-semibold">
                  {formatNum(pred.predicted_total_area_km2, 2)} km²
                </span>
              </div>
              <div className="bg-black/70 px-2 py-1 border border-white/10">
                <span className="block text-[#756d63] uppercase">
                  10%–90% Extra
                </span>
                <span className="text-white font-semibold">
                  {isExpanding &&
                  pred.additional_area_p10_km2 !== null &&
                  pred.additional_area_p90_km2 !== null
                    ? `${formatNum(pred.additional_area_p10_km2, 2)}–${formatNum(pred.additional_area_p90_km2, 2)} km²`
                    : "—"}
                </span>
              </div>
            </div>
            {isExpanding && (
              <p className="mt-1.5 text-[8px] leading-snug text-[#9a9186]">
                Map shows isotropic growth ring (gold = predicted, dashed = 90%
                extent). Spread direction is not predicted.
              </p>
            )}
          </div>
        </div>
      )}

      {/* 24h PM2.5 Plume Forecast (Random Forest · 1 km Grid within 25 km · POST /predict/pm25) */}
      <div className="border border-[#38bdf8]/35 bg-[#121110] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[9px] font-bold tracking-[0.14em] text-[#38bdf8] uppercase">
            24h PM2.5 Plume (25 km)
          </span>
          <button
            type="button"
            onClick={onTogglePm25Grid}
            className={`cursor-pointer cut-slant-badge px-2 py-0.5 font-mono text-[8px] font-bold tracking-[0.1em] uppercase transition-colors ${
              showPm25Grid
                ? "bg-[#38bdf8] text-[#0b0b0a]"
                : "bg-black text-[#9a9186] border border-white/15 hover:text-white"
            }`}
          >
            {showPm25Grid ? "Grid ON" : "Grid OFF"}
          </button>
        </div>

        {pm25Loading && !pm25 && (
          <p className="mt-2 font-mono text-[9px] text-[#9a9186]">
            Computing 1 km × 1 km PM2.5 forecast (OpenAQ / CAMS)…
          </p>
        )}

        {pm25Error && !pm25Loading && !pm25 && (
          <div className="mt-2 space-y-1.5 font-mono text-[9px] text-[#f4b3aa]">
            <p>{pm25Error}</p>
            <button
              type="button"
              onClick={onRetryPm25}
              className="cursor-pointer border border-[#38bdf8]/50 bg-[#38bdf8]/15 px-2 py-0.5 text-[8px] font-bold text-white uppercase hover:bg-[#38bdf8] hover:text-black"
            >
              Retry PM2.5
            </button>
          </div>
        )}

        {pm25 && (
          <div className="mt-2.5 space-y-2">
            {/* Metric switcher: ΔPM2.5 24h vs Forecast PM2.5 */}
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => onChangePm25Metric("delta")}
                className={`cursor-pointer px-2 py-1 font-mono text-[8px] font-bold tracking-[0.1em] uppercase transition-colors ${
                  pm25Metric === "delta"
                    ? "bg-[#ff6a32] text-white"
                    : "bg-black text-[#8d877f] border border-white/10 hover:text-white"
                }`}
              >
                &Delta;PM2.5 (24h)
              </button>
              <button
                type="button"
                onClick={() => onChangePm25Metric("predicted")}
                className={`cursor-pointer px-2 py-1 font-mono text-[8px] font-bold tracking-[0.1em] uppercase transition-colors ${
                  pm25Metric === "predicted"
                    ? "bg-[#ff6a32] text-white"
                    : "bg-black text-[#8d877f] border border-white/10 hover:text-white"
                }`}
              >
                Forecast PM2.5
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5 font-mono text-[8px]">
              <div className="border border-white/10 bg-black/70 px-2 py-1">
                <span className="block text-[#756d63] uppercase">
                  Peak &Delta;PM2.5
                </span>
                <span
                  className={`text-[10px] font-bold ${
                    (pm25.summary.peakDelta ?? 0) > 0
                      ? "text-[#fb923c]"
                      : "text-[#38bdf8]"
                  }`}
                >
                  {pm25.summary.peakDelta !== null
                    ? `${pm25.summary.peakDelta >= 0 ? "+" : ""}${pm25.summary.peakDelta.toFixed(1)} µg/m³`
                    : "—"}
                </span>
              </div>
              <div className="border border-white/10 bg-black/70 px-2 py-1">
                <span className="block text-[#756d63] uppercase">
                  Peak +24h PM2.5
                </span>
                <span className="text-[10px] font-bold text-white">
                  {pm25.summary.peakPredictedPm25 !== null
                    ? `${pm25.summary.peakPredictedPm25.toFixed(1)} µg/m³`
                    : "—"}
                </span>
              </div>
              <div className="border border-white/10 bg-black/70 px-2 py-1">
                <span className="block text-[#756d63] uppercase">
                  Mean &Delta;PM2.5
                </span>
                <span className="text-white">
                  {pm25.summary.meanDelta !== null
                    ? `${pm25.summary.meanDelta >= 0 ? "+" : ""}${pm25.summary.meanDelta.toFixed(1)} µg/m³`
                    : "—"}
                </span>
              </div>
              <div className="border border-white/10 bg-black/70 px-2 py-1">
                <span className="block text-[#756d63] uppercase">
                  Now Mean PM2.5
                </span>
                <span className="text-white">
                  {pm25.summary.meanCurrentPm25 !== null
                    ? `${pm25.summary.meanCurrentPm25.toFixed(1)} µg/m³`
                    : "—"}
                </span>
              </div>
            </div>

            {/* Color Scale Bar */}
            <div>
              <div
                className="h-1.5 w-full"
                style={{
                  background:
                    pm25Metric === "delta"
                      ? "linear-gradient(90deg, #0369a1 0%, #38bdf8 30%, #262320 48%, #fde047 62%, #fb923c 76%, #ef4444 88%, #c026d3 100%)"
                      : "linear-gradient(90deg, #22c55e 0%, #facc15 28%, #fb923c 55%, #ef4444 78%, #c026d3 100%)",
                }}
              />
              <div className="mt-0.5 flex justify-between font-mono text-[7px] text-[#8d877f]">
                {pm25Metric === "delta" ? (
                  <>
                    <span>-40 (Cleaner)</span>
                    <span>0</span>
                    <span>+60 µg/m³</span>
                  </>
                ) : (
                  <>
                    <span>0</span>
                    <span>55</span>
                    <span>150</span>
                    <span>350+ µg/m³</span>
                  </>
                )}
              </div>
            </div>

            {/* Data Source Info */}
            <div className="border-t border-white/10 pt-1.5 font-mono text-[8px] text-[#9a9186]">
              <div>
                {pm25.summary.validCells.toLocaleString()} /{" "}
                {pm25.summary.totalCells.toLocaleString()} cells (1 km grid)
                {pm25.summary.dominantNetwork
                  ? ` · ${pm25.summary.dominantNetwork}`
                  : ""}
                {pm25.summary.nearestSensorKm !== null
                  ? ` (${pm25.summary.nearestSensorKm} km)`
                  : ""}
              </div>
              {pm25.summary.experimentalCells > 0 && (
                <div className="mt-0.5 text-[#fdba74]">
                  {pm25.summary.experimentalCells === pm25.summary.totalCells
                    ? "CAMS baseline (experimental · no OpenAQ sensor within 50 km)"
                    : `${pm25.summary.experimentalCells} cells use CAMS baseline (experimental)`}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Land Cover Mix */}
      {lcTotal > 0 && (
        <div className="border border-white/10 bg-[#121110] p-2.5">
          <div className="font-mono text-[8px] font-bold tracking-[0.12em] text-[#9a9186] uppercase">
            Land Cover Under Fire
          </div>
          <div className="mt-1.5 flex h-2 w-full overflow-hidden bg-black">
            {LAND_COVER_ITEMS.map((item) => {
              const v = cluster.landCover[item.key] || 0;
              if (v <= 0) return null;
              return (
                <div
                  key={item.key}
                  style={{
                    width: `${(v / lcTotal) * 100}%`,
                    backgroundColor: item.color,
                  }}
                  title={`${item.label}: ${v.toFixed(1)}%`}
                />
              );
            })}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono text-[8px] text-[#b4aba0]">
            {LAND_COVER_ITEMS.filter((i) => (cluster.landCover[i.key] || 0) >= 1).map(
              (item) => (
                <span key={item.key} className="inline-flex items-center gap-1">
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: item.color }}
                  />
                  {item.label} {cluster.landCover[item.key].toFixed(0)}%
                </span>
              ),
            )}
          </div>
        </div>
      )}

      {/* Data Quality & VIIRS-Only Caveats */}
      {!loading && (models?.hasNoaa21 || pred?.data_quality !== "ok") && (
        <div className="border border-white/10 bg-black/70 px-2.5 py-2 font-mono text-[8px] leading-relaxed text-[#9a9186]">
          {pred?.data_quality && pred.data_quality !== "ok" && (
            <div>
              Quality: <span className="text-[#fdba74] uppercase">{pred.data_quality}</span>
              {pred.weather_age_days ? ` · weather ${pred.weather_age_days}d old` : ""}
            </div>
          )}
          {models?.hasNoaa21 && (
            <div>
              Includes VIIRS NOAA-21 (same 375m VIIRS sensor; not in 2019–2025 training set).
            </div>
          )}
        </div>
      )}
    </div>
  );
}
