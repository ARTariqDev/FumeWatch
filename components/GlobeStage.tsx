"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import gsap from "gsap";
import type mapboxgl from "mapbox-gl";
import type { ClusteredFire, ViirsHotspot } from "@/lib/firms-viirs";
import type { Pm25GridGeoJson, PredictionGeoJson } from "@/lib/fire-models";
import { PAKISTAN_BOUNDARY_GEOJSON } from "@/lib/pakistan-geo";
import { PREVIEW_HOTSPOTS_GEOJSON } from "@/lib/preview-hotspots";

export interface PakistanCity {
  id: string;
  code: string;
  name: string;
  province: string;
  corridor: string;
  lng: number;
  lat: number;
  zoom: number;
}

export const PAKISTAN_CITIES: PakistanCity[] = [
  {
    id: "lahore",
    code: "01",
    name: "Lahore",
    province: "Punjab",
    corridor: "Ravi Plain · Sheikhupura Upwind",
    lng: 74.3587,
    lat: 31.5204,
    zoom: 9.1,
  },
  {
    id: "islamabad",
    code: "02",
    name: "Islamabad",
    province: "ICT",
    corridor: "Potohar Foothills · Margalla Belt",
    lng: 73.0479,
    lat: 33.6844,
    zoom: 9.3,
  },
  {
    id: "faisalabad",
    code: "03",
    name: "Faisalabad",
    province: "Punjab",
    corridor: "Rechna Doab · Central Agricultural Belt",
    lng: 73.135,
    lat: 31.4504,
    zoom: 9.1,
  },
  {
    id: "multan",
    code: "04",
    name: "Multan",
    province: "Punjab",
    corridor: "Lower Chenab · Southern Punjab Basin",
    lng: 71.5249,
    lat: 30.1575,
    zoom: 9.1,
  },
  {
    id: "peshawar",
    code: "05",
    name: "Peshawar",
    province: "KP",
    corridor: "Peshawar Valley · Khyber Airshed",
    lng: 71.5249,
    lat: 34.0151,
    zoom: 9.3,
  },
  {
    id: "karachi",
    code: "06",
    name: "Karachi",
    province: "Sindh",
    corridor: "Indus Delta · Arabian Sea Breeze",
    lng: 67.0011,
    lat: 24.8607,
    zoom: 9.1,
  },
];

export type MapViewMode = "2d" | "3d";
export type Pm25DisplayMetric = "delta" | "predicted";

export interface GlobeStageHandle {
  flyToPakistan: (
    drawerOpen: boolean,
    initialCity?: PakistanCity | null,
  ) => Promise<boolean>;
  returnToOrbit: () => Promise<boolean>;
  focusCity: (city: PakistanCity, drawerOpen: boolean) => void;
  focusCluster: (cluster: ClusteredFire, drawerOpen: boolean) => void;
  resetPakistan: (drawerOpen: boolean) => void;
  setViewMode: (mode: MapViewMode) => Promise<void>;
}

interface GlobeStageProps {
  slotRef: React.RefObject<HTMLDivElement | null>;
  showLiveHotspots: boolean;
  clusters: ClusteredFire[];
  hotspots: ViirsHotspot[];
  clusterColors?: Record<string, string>;
  hotspotColors?: Record<string, string>;
  predictionGeoJson?: PredictionGeoJson | null;
  pm25Grid?: Pm25GridGeoJson | null;
  pm25Metric?: Pm25DisplayMetric;
  selectedCityId: string | null;
  selectedClusterId: string | null;
  onSelectCity: (city: PakistanCity) => void;
  onSelectCluster: (cluster: ClusteredFire) => void;
}

const TILE_SIZE = 512;
const RENDERED_GLOBE_RATIO = 1.14;
const START_LNG = 66;
const ORBIT_LAT = 18;
const SPIN_DEGREES_PER_MS = 0.005;

const PAKISTAN_CENTER: [number, number] = [69.3451, 30.3753];
const PAKISTAN_BOUNDS: [[number, number], [number, number]] = [
  [60.87, 23.69],
  [77.84, 37.09],
];

const EMBER_FOG = {
  color: "rgb(22, 13, 10)",
  "high-color": "rgb(138, 44, 18)",
  "horizon-blend": 0.055,
  "space-color": "rgb(11, 11, 10)",
  "star-intensity": 0,
};

interface CameraState {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function shortestLng(from: number, to: number): number {
  const delta = ((((to - from) % 360) + 540) % 360) - 180;
  return from + delta;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function extractLngLat(
  center: mapboxgl.LngLatLike | undefined,
  fallback: [number, number],
): [number, number] {
  if (!center) return fallback;
  if (Array.isArray(center)) return [center[0], center[1]];
  if ("lng" in center) return [center.lng, center.lat];
  if ("lon" in center) return [center.lon, center.lat];
  return fallback;
}

function safePadding(
  pad: { left: number; right: number; top: number; bottom: number },
  width: number,
  height: number,
) {
  const minViewport = 150;
  const maxH = Math.max(0, width - minViewport);
  const maxV = Math.max(0, height - minViewport);
  const sumH = Math.max(0, pad.left) + Math.max(0, pad.right);
  const sumV = Math.max(0, pad.top) + Math.max(0, pad.bottom);
  const scaleH = sumH > maxH && sumH > 0 ? maxH / sumH : 1;
  const scaleV = sumV > maxV && sumV > 0 ? maxV / sumV : 1;

  return {
    left: Math.round(Math.max(0, pad.left) * scaleH),
    right: Math.round(Math.max(0, pad.right) * scaleH),
    top: Math.round(Math.max(0, pad.top) * scaleV),
    bottom: Math.round(Math.max(0, pad.bottom) * scaleV),
  };
}

function computeOrbitLayout(shell: HTMLElement, slot: HTMLElement | null) {
  const rect = shell.getBoundingClientRect();
  const width = rect.width;
  const height = rect.height;

  if (!slot || width < 48 || height < 48) {
    return {
      padL: 0,
      padR: 0,
      padT: 0,
      padB: 0,
      zoom: width < 768 ? 1.3 : 1.95,
    };
  }

  const slotRect = slot.getBoundingClientRect();
  if (slotRect.width < 48 || slotRect.height < 48) {
    return {
      padL: 0,
      padR: 0,
      padT: 0,
      padB: 0,
      zoom: width < 768 ? 1.3 : 1.95,
    };
  }

  const targetX = slotRect.left + slotRect.width / 2;
  const targetY = slotRect.top + slotRect.height / 2;
  const dx = 2 * (targetX - rect.left) - width;
  const dy = 2 * (targetY - rect.top) - height;

  const clamped = safePadding(
    {
      left: Math.max(0, dx),
      right: Math.max(0, -dx),
      top: Math.max(0, dy),
      bottom: Math.max(0, -dy),
    },
    width,
    height,
  );

  const diameter = Math.min(slotRect.width, slotRect.height) * 0.96;
  const rawZoom = Math.log2(
    (Math.max(200, diameter) * Math.PI) / (TILE_SIZE * RENDERED_GLOBE_RATIO),
  );

  return {
    padL: clamped.left,
    padR: clamped.right,
    padT: clamped.top,
    padB: clamped.bottom,
    zoom: clamp(rawZoom, 0.95, 2.65),
  };
}

function setMapInteractive(
  map: mapboxgl.Map,
  enabled: boolean,
  allowTilt: boolean,
) {
  const handlers = [
    map.dragPan,
    map.scrollZoom,
    map.doubleClickZoom,
    map.touchZoomRotate,
    map.keyboard,
  ];
  handlers.forEach((h) => (enabled ? h.enable() : h.disable()));

  if (enabled && allowTilt) {
    map.dragRotate.enable();
    map.touchPitch.enable();
    map.touchZoomRotate.enableRotation();
  } else {
    map.dragRotate.disable();
    map.touchPitch.disable();
    map.touchZoomRotate.disableRotation();
  }
}

function buildCitiesGeoJson() {
  return {
    type: "FeatureCollection" as const,
    features: PAKISTAN_CITIES.map((city) => ({
      type: "Feature" as const,
      id: city.id,
      geometry: {
        type: "Point" as const,
        coordinates: [city.lng, city.lat],
      },
      properties: {
        id: city.id,
        name: city.name,
        province: city.province,
      },
    })),
  };
}

function buildClustersPointsGeoJson(
  clusters: ClusteredFire[],
  colorMap?: Record<string, string>,
) {
  return {
    type: "FeatureCollection" as const,
    features: clusters.map((c) => {
      const pred = c.prediction ?? null;
      const persistPct =
        typeof pred?.persistence_probability === "number" &&
        Number.isFinite(pred.persistence_probability)
          ? Math.round(pred.persistence_probability * 100)
          : -1;
      const expandPct =
        typeof pred?.expansion_probability === "number" &&
        Number.isFinite(pred.expansion_probability)
          ? Math.round(pred.expansion_probability * 100)
          : -1;
      const addAreaKm2 =
        typeof pred?.predicted_additional_area_km2 === "number" &&
        Number.isFinite(pred.predicted_additional_area_km2)
          ? Number(pred.predicted_additional_area_km2.toFixed(2))
          : 0;
      const isExpanding = pred?.prediction_status === "expansion_likely";
      let predLabel = "";
      if (persistPct >= 0) {
        if (isExpanding && addAreaKm2 > 0) {
          predLabel = `P ${persistPct}% · +${addAreaKm2.toFixed(1)}km²`;
        } else if (expandPct >= 0) {
          predLabel = `P ${persistPct}% · E ${expandPct}%`;
        } else {
          predLabel = `P ${persistPct}%`;
        }
      }

      return {
        type: "Feature" as const,
        geometry: {
          type: "Point" as const,
          coordinates: [c.lng, c.lat],
        },
        properties: {
          id: c.id,
          fireNumber: c.fireNumber,
          frpSum: c.frpSum,
          peakFrp: c.peakFrp,
          detectionCount: c.detectionCount,
          passCount: c.passCount,
          areaKm2: c.areaKm2,
          durationHours: c.durationHours,
          nearestCityName: c.nearestCityName,
          distanceKm: c.distanceKm,
          hazardRating: c.hazardRating ?? "",
          hazardScore: c.hazardScore ?? -1,
          persistPct,
          expandPct,
          predStatus: pred?.prediction_status ?? "",
          addAreaKm2,
          predLabel,
          color: colorMap?.[c.id] ?? "#ff6a32",
        },
      };
    }),
  };
}

function buildPassTrailsGeoJson(
  clusters: ClusteredFire[],
  colorMap?: Record<string, string>,
) {
  const features: Array<
    | {
        type: "Feature";
        geometry: { type: "LineString"; coordinates: number[][] };
        properties: {
          kind: "trail";
          clusterId: string;
          passCount: number;
          color: string;
        };
      }
    | {
        type: "Feature";
        geometry: { type: "Point"; coordinates: number[] };
        properties: {
          kind: "node";
          clusterId: string;
          passIndex: number;
          passLabel: string;
          isLatest: boolean;
          color: string;
        };
      }
  > = [];

  for (const c of clusters) {
    const dets = c.rawFireEvent?.detections ?? [];
    if (dets.length < 2) continue;

    // Group detections chronologically by 12h satellite pass_id
    const byPass = new Map<
      number,
      { wLng: number; wLat: number; wSum: number }
    >();
    for (const d of dets) {
      const lat = Number(d.lat ?? d.latitude);
      const lon = Number(d.lon ?? d.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      let passId = Number(d.pass_id);
      if (!Number.isFinite(passId)) {
        const ms = d.acq_datetime_utc ? Date.parse(d.acq_datetime_utc) : NaN;
        passId = Number.isFinite(ms) ? Math.floor(ms / (12 * 3600000)) : 0;
      }
      const w = Math.max(0.1, Number(d.frp) || 1);
      const acc = byPass.get(passId) ?? { wLng: 0, wLat: 0, wSum: 0 };
      acc.wLng += lon * w;
      acc.wLat += lat * w;
      acc.wSum += w;
      byPass.set(passId, acc);
    }

    if (byPass.size < 2) continue;

    const sortedPasses = [...byPass.entries()].sort((a, b) => a[0] - b[0]);
    const coords = sortedPasses.map(([, acc]) => [
      Number((acc.wLng / acc.wSum).toFixed(5)),
      Number((acc.wLat / acc.wSum).toFixed(5)),
    ]);
    const color = colorMap?.[c.id] ?? "#fdba74";

    features.push({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: coords,
      },
      properties: {
        kind: "trail",
        clusterId: c.id,
        passCount: coords.length,
        color,
      },
    });

    coords.forEach((coord, idx) => {
      features.push({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: coord,
        },
        properties: {
          kind: "node",
          clusterId: c.id,
          passIndex: idx + 1,
          passLabel: `P${idx + 1}`,
          isLatest: idx === coords.length - 1,
          color,
        },
      });
    });
  }

  return {
    type: "FeatureCollection" as const,
    features,
  };
}

function buildClustersFootprintsGeoJson(
  clusters: ClusteredFire[],
  colorMap?: Record<string, string>,
) {
  return {
    type: "FeatureCollection" as const,
    features: clusters.map((c) => ({
      type: "Feature" as const,
      geometry: c.footprint,
      properties: {
        id: c.id,
        fireNumber: c.fireNumber,
        frpSum: c.frpSum,
        detectionCount: c.detectionCount,
        color: colorMap?.[c.id] ?? "#ff6a32",
      },
    })),
  };
}

const EMPTY_FC = { type: "FeatureCollection" as const, features: [] };

const PM25_DELTA_COLOR_EXPR: mapboxgl.Expression = [
  "case",
  ["==", ["get", "predicted_pm25_change"], null],
  "rgba(0,0,0,0)",
  [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "predicted_pm25_change"], 0],
    -40,
    "#0369a1",
    -15,
    "#0284c7",
    -4,
    "#38bdf8",
    0,
    "rgba(20, 19, 17, 0.08)",
    4,
    "#fde047",
    15,
    "#fb923c",
    30,
    "#ef4444",
    60,
    "#c026d3",
  ],
];

const PM25_PREDICTED_COLOR_EXPR: mapboxgl.Expression = [
  "case",
  ["==", ["get", "predicted_pm25"], null],
  "rgba(0,0,0,0)",
  [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "predicted_pm25"], 0],
    0,
    "#22c55e",
    35,
    "#84cc16",
    55,
    "#facc15",
    150,
    "#fb923c",
    250,
    "#ef4444",
    350,
    "#c026d3",
  ],
];

const CITY_REGION_RADIUS_KM = 120;

function buildSelectedCityRegionGeoJson(
  cityId: string | null,
  radiusKm = CITY_REGION_RADIUS_KM,
) {
  if (!cityId) return EMPTY_FC;
  const city = PAKISTAN_CITIES.find((c) => c.id === cityId);
  if (!city) return EMPTY_FC;

  const steps = 72;
  const earthRadiusKm = 6371.0088;
  const latR = (radiusKm / earthRadiusKm) * (180 / Math.PI);
  const cosLat = Math.max(0.2, Math.cos((city.lat * Math.PI) / 180));
  const lonR = latR / cosLat;
  const ring: number[][] = [];
  for (let i = 0; i <= steps; i++) {
    const theta = (i * 2 * Math.PI) / steps;
    ring.push([
      Number((city.lng + lonR * Math.cos(theta)).toFixed(5)),
      Number((city.lat + latR * Math.sin(theta)).toFixed(5)),
    ]);
  }

  return {
    type: "FeatureCollection" as const,
    features: [
      {
        type: "Feature" as const,
        geometry: {
          type: "Polygon" as const,
          coordinates: [ring],
        },
        properties: {
          id: city.id,
          name: city.name,
        },
      },
    ],
  };
}

function buildHotspotsGeoJson(
  hotspots: ViirsHotspot[],
  colorMap?: Record<string, string>,
) {
  return {
    type: "FeatureCollection" as const,
    features: hotspots.map((h) => ({
      type: "Feature" as const,
      geometry: {
        type: "Point" as const,
        coordinates: [h.lng, h.lat],
      },
      properties: {
        id: h.id,
        frp: h.frp,
        confidence: h.confidence,
        satellite: h.satellite,
        acqDate: h.acqDate,
        acqTime: h.acqTime,
        nearestCityName: h.nearestCityName,
        distanceKm: h.distanceKm,
        brightTi4: h.brightTi4 ?? 0,
        color: colorMap?.[h.id] ?? "#ff6a32",
      },
    })),
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export const GlobeStage = forwardRef<GlobeStageHandle, GlobeStageProps>(
  function GlobeStage(
    {
      slotRef,
      showLiveHotspots,
      clusters,
      hotspots,
      clusterColors,
      hotspotColors,
      predictionGeoJson,
      pm25Grid,
      pm25Metric = "delta",
      selectedCityId,
      selectedClusterId,
      onSelectCity,
      onSelectCluster,
    },
    ref,
  ) {
    const shellRef = useRef<HTMLDivElement | null>(null);
    const canvasHostRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<mapboxgl.Map | null>(null);
    const popupRef = useRef<mapboxgl.Popup | null>(null);
    const modeRef = useRef<"boot" | "intro" | "orbit" | "flight" | "app">(
      "boot",
    );
    const viewModeRef = useRef<MapViewMode>("2d");
    const readyPromiseRef = useRef<{
      promise: Promise<boolean>;
      resolve: (ok: boolean) => void;
    } | null>(null);
    const cameraRef = useRef<CameraState>({
      lng: START_LNG,
      lat: ORBIT_LAT,
      zoom: 1.65,
      pitch: 0,
      bearing: 0,
      padL: 0,
      padR: 0,
      padT: 0,
      padB: 0,
    });

    const clustersRef = useRef<ClusteredFire[]>(clusters);
    const hotspotsRef = useRef<ViirsHotspot[]>(hotspots);
    const clusterColorsRef = useRef<Record<string, string> | undefined>(
      clusterColors,
    );
    const hotspotColorsRef = useRef<Record<string, string> | undefined>(
      hotspotColors,
    );
    const showLiveRef = useRef<boolean>(showLiveHotspots);
    const selectedCityIdRef = useRef<string | null>(selectedCityId);
    const predictionGeoJsonRef = useRef<PredictionGeoJson | null | undefined>(
      predictionGeoJson,
    );
    const pm25GridRef = useRef<Pm25GridGeoJson | null | undefined>(pm25Grid);
    const pm25MetricRef = useRef<Pm25DisplayMetric>(pm25Metric);
    const onSelectCityRef = useRef(onSelectCity);
    const onSelectClusterRef = useRef(onSelectCluster);

    const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN?.trim() || "";
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      clustersRef.current = clusters;
      hotspotsRef.current = hotspots;
      clusterColorsRef.current = clusterColors;
      hotspotColorsRef.current = hotspotColors;
      showLiveRef.current = showLiveHotspots;
      selectedCityIdRef.current = selectedCityId;
      predictionGeoJsonRef.current = predictionGeoJson;
      pm25GridRef.current = pm25Grid;
      pm25MetricRef.current = pm25Metric;
      const map = mapRef.current;
      if (!map || !map.isStyleLoaded()) return;

      const rawSource = map.getSource("viirs-hotspots") as
        | mapboxgl.GeoJSONSource
        | undefined;
      if (rawSource) {
        rawSource.setData(
          showLiveHotspots
            ? buildHotspotsGeoJson(hotspots, hotspotColors)
            : PREVIEW_HOTSPOTS_GEOJSON,
        );
      }

      const clusterPtSource = map.getSource("viirs-clusters") as
        | mapboxgl.GeoJSONSource
        | undefined;
      if (clusterPtSource) {
        clusterPtSource.setData(
          showLiveHotspots
            ? buildClustersPointsGeoJson(clusters, clusterColors)
            : EMPTY_FC,
        );
      }

      const footprintSource = map.getSource("viirs-footprints") as
        | mapboxgl.GeoJSONSource
        | undefined;
      if (footprintSource) {
        footprintSource.setData(
          showLiveHotspots
            ? buildClustersFootprintsGeoJson(clusters, clusterColors)
            : EMPTY_FC,
        );
      }

      const trailSource = map.getSource("viirs-pass-trails") as
        | mapboxgl.GeoJSONSource
        | undefined;
      if (trailSource) {
        trailSource.setData(
          showLiveHotspots
            ? buildPassTrailsGeoJson(clusters, clusterColors)
            : EMPTY_FC,
        );
      }

      const cityRegionSource = map.getSource("selected-city-region") as
        | mapboxgl.GeoJSONSource
        | undefined;
      if (cityRegionSource) {
        cityRegionSource.setData(
          showLiveHotspots
            ? buildSelectedCityRegionGeoJson(selectedCityId)
            : EMPTY_FC,
        );
      }

      const predSource = map.getSource("viirs-prediction") as
        | mapboxgl.GeoJSONSource
        | undefined;
      if (predSource) {
        predSource.setData(
          showLiveHotspots && predictionGeoJson?.features?.length
            ? (predictionGeoJson as unknown as Parameters<
                mapboxgl.GeoJSONSource["setData"]
              >[0])
            : EMPTY_FC,
        );
      }

      const pm25Source = map.getSource("viirs-pm25-grid") as
        | mapboxgl.GeoJSONSource
        | undefined;
      if (pm25Source) {
        pm25Source.setData(
          showLiveHotspots && pm25Grid?.features?.length
            ? (pm25Grid as unknown as Parameters<
                mapboxgl.GeoJSONSource["setData"]
              >[0])
            : EMPTY_FC,
        );
      }

      if (map.getLayer("pm25-grid-fill")) {
        map.setPaintProperty(
          "pm25-grid-fill",
          "fill-color",
          pm25Metric === "predicted"
            ? PM25_PREDICTED_COLOR_EXPR
            : PM25_DELTA_COLOR_EXPR,
        );
      }

      const vis = showLiveHotspots ? "visible" : "none";
      for (const layerId of [
        "pakistan-boundary-fill",
        "pakistan-boundary-line",
        "selected-city-region-fill",
        "selected-city-region-line",
        "pm25-grid-fill",
        "viirs-footprints-fill",
        "viirs-footprints-line",
        "viirs-pass-trail-line",
        "viirs-pass-trail-nodes",
        "viirs-pass-trail-labels",
        "pred-uncertainty-outer-fill",
        "pred-uncertainty-outer-line",
        "pred-growth-zone-fill",
        "pred-predicted-footprint-line",
        "pred-current-footprint-line",
        "viirs-clusters-glow",
        "viirs-clusters-core",
        "viirs-expanding-ring",
        "viirs-clusters-pred-label",
        "viirs-selected-pred-label",
        "viirs-selected-ring",
      ]) {
        if (map.getLayer(layerId)) {
          map.setLayoutProperty(layerId, "visibility", vis);
        }
      }

      // Landing globe uses soft glow on preview dots; live map uses enclosing cluster circles around constituent hotspots
      if (map.getLayer("viirs-hotspots-glow")) {
        map.setLayoutProperty(
          "viirs-hotspots-glow",
          "visibility",
          showLiveHotspots ? "none" : "visible",
        );
      }
      if (map.getLayer("viirs-hotspots-core")) {
        map.setLayerZoomRange("viirs-hotspots-core", 0, 24);
      }
    }, [
      clusters,
      hotspots,
      clusterColors,
      hotspotColors,
      predictionGeoJson,
      pm25Grid,
      pm25Metric,
      selectedCityId,
      showLiveHotspots,
    ]);

    useEffect(() => {
      onSelectCityRef.current = onSelectCity;
    }, [onSelectCity]);

    useEffect(() => {
      onSelectClusterRef.current = onSelectCluster;
    }, [onSelectCluster]);

    const applyCamera = () => {
      const map = mapRef.current;
      const shell = shellRef.current;
      if (!map || !shell) return;

      const width = shell.clientWidth;
      const height = shell.clientHeight;
      if (width < 48 || height < 48) return;

      const c = cameraRef.current;
      const pad = safePadding(
        { left: c.padL, right: c.padR, top: c.padT, bottom: c.padB },
        width,
        height,
      );

      map.jumpTo({
        center: [clamp(c.lng, -540, 540), clamp(c.lat, -82, 82)],
        zoom: clamp(c.zoom, 0.5, 16),
        pitch: clamp(c.pitch, 0, 70),
        bearing: clamp(c.bearing, -360, 360),
        padding: pad,
      });
    };

    const syncFromMap = () => {
      const map = mapRef.current;
      if (!map) return;
      const center = map.getCenter();
      cameraRef.current = {
        lng: center.lng,
        lat: center.lat,
        zoom: map.getZoom(),
        pitch: map.getPitch(),
        bearing: map.getBearing(),
        padL: 0,
        padR: 0,
        padT: 0,
        padB: 0,
      };
    };

    const getAppPadding = (drawerOpen: boolean) => {
      const shell = shellRef.current;
      const width = shell?.clientWidth ?? window.innerWidth;
      const height = shell?.clientHeight ?? window.innerHeight;
      const isDesktop = width >= 960;

      return safePadding(
        isDesktop
          ? {
              top: 92,
              bottom: 52,
              left: drawerOpen ? 376 : 56,
              right: 56,
            }
          : {
              top: 84,
              bottom: drawerOpen ? Math.min(280, Math.round(height * 0.44)) : 48,
              left: 24,
              right: 24,
            },
        width,
        height,
      );
    };

    useEffect(() => {
      if (!token) return;

      const shell = shellRef.current;
      const host = canvasHostRef.current;
      if (!shell || !host) return;

      let resolveReady: (ok: boolean) => void = () => {};
      const promise = new Promise<boolean>((resolve) => {
        resolveReady = resolve;
      });
      readyPromiseRef.current = { promise, resolve: resolveReady };

      let cancelled = false;
      let visible = true;
      let pendingMs = 0;
      let mapInstance: mapboxgl.Map | null = null;
      let initObserver: ResizeObserver | null = null;
      let layoutObserver: ResizeObserver | null = null;
      let visObserver: IntersectionObserver | null = null;
      let spinTicker: ((time: number, delta: number) => void) | null = null;
      let pulseTween: gsap.core.Tween | null = null;

      const handleRelayout = () => {
        const map = mapRef.current;
        if (!map || !shell) return;
        if (shell.clientWidth < 48 || shell.clientHeight < 48) return;
        map.resize();
        if (modeRef.current === "orbit") {
          const layout = computeOrbitLayout(shell, slotRef.current);
          Object.assign(cameraRef.current, layout);
          applyCamera();
        }
      };

      const mountMap = () => {
        if (cancelled || mapInstance) return;
        if (shell.clientWidth < 48 || shell.clientHeight < 48) return;

        import("mapbox-gl")
          .then(({ default: mapboxglLib }) => {
            if (cancelled || !shell || !host) return;
            if (shell.clientWidth < 48 || shell.clientHeight < 48) return;

            mapboxglLib.accessToken = token;
            const compact = window.matchMedia(
              "(max-width: 1000px), (pointer: coarse)",
            ).matches;
            const minFrameMs = compact ? 33 : 0;

            const initialLayout = computeOrbitLayout(shell, slotRef.current);

            const map = new mapboxglLib.Map({
              container: host,
              accessToken: token,
              style: "mapbox://styles/mapbox/dark-v11",
              projection: "globe",
              center: [START_LNG + 110, ORBIT_LAT],
              zoom: Math.max(0.75, initialLayout.zoom - 0.9),
              minZoom: 0.5,
              maxZoom: 15,
              maxPitch: 70,
              antialias: !compact,
              fadeDuration: 0,
              attributionControl: true,
            });

            mapInstance = map;
            mapRef.current = map;
            popupRef.current = new mapboxglLib.Popup({
              closeButton: false,
              closeOnClick: false,
              offset: 12,
              className: "fw-hotspot-popup",
            });
            setMapInteractive(map, false, false);

            map.on("style.load", () => {
              if (cancelled) return;
              map.setFog(EMBER_FOG);
              shell.classList.add("is-ready");
            });

            map.on("load", () => {
              if (cancelled) return;
              map.resize();
              map.setFog(EMBER_FOG);

              // Crisp Pakistan national boundary highlight beneath hotspots
              if (!map.getSource("pakistan-boundary")) {
                map.addSource("pakistan-boundary", {
                  type: "geojson",
                  data: PAKISTAN_BOUNDARY_GEOJSON,
                });
              }

              if (!map.getLayer("pakistan-boundary-fill")) {
                map.addLayer({
                  id: "pakistan-boundary-fill",
                  type: "fill",
                  source: "pakistan-boundary",
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "fill-color": "#ff6a32",
                    "fill-opacity": [
                      "interpolate",
                      ["linear"],
                      ["zoom"],
                      1,
                      0.07,
                      5,
                      0.045,
                      9,
                      0.02,
                    ],
                  },
                });
              }

              if (!map.getLayer("pakistan-boundary-line")) {
                map.addLayer({
                  id: "pakistan-boundary-line",
                  type: "line",
                  source: "pakistan-boundary",
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "line-color": "#ff7a45",
                    "line-width": [
                      "interpolate",
                      ["linear"],
                      ["zoom"],
                      1,
                      1,
                      5,
                      1.5,
                      9,
                      2,
                    ],
                    "line-opacity": 0.58,
                  },
                });
              }

              // Highlighted 120 km airshed region for the currently selected city
              if (!map.getSource("selected-city-region")) {
                map.addSource("selected-city-region", {
                  type: "geojson",
                  data: showLiveRef.current
                    ? buildSelectedCityRegionGeoJson(selectedCityIdRef.current)
                    : EMPTY_FC,
                });
              }

              if (!map.getLayer("selected-city-region-fill")) {
                map.addLayer({
                  id: "selected-city-region-fill",
                  type: "fill",
                  source: "selected-city-region",
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "fill-color": "#ff6a32",
                    "fill-opacity": 0.14,
                  },
                });
              }

              if (!map.getLayer("selected-city-region-line")) {
                map.addLayer({
                  id: "selected-city-region-line",
                  type: "line",
                  source: "selected-city-region",
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "line-color": "#fdba74",
                    "line-width": 1.8,
                    "line-opacity": 0.88,
                    "line-dasharray": [4, 2],
                  },
                });
              }

              // 1 km × 1 km 24h PM2.5 Forecast Grid (within 25 km of selected fire via POST /predict/pm25)
              if (!map.getSource("viirs-pm25-grid")) {
                map.addSource("viirs-pm25-grid", {
                  type: "geojson",
                  data:
                    showLiveRef.current && pm25GridRef.current?.features?.length
                      ? (pm25GridRef.current as unknown as mapboxgl.GeoJSONSourceSpecification["data"])
                      : EMPTY_FC,
                });
              }

              if (!map.getLayer("pm25-grid-fill")) {
                map.addLayer({
                  id: "pm25-grid-fill",
                  type: "fill",
                  source: "viirs-pm25-grid",
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "fill-color":
                      pm25MetricRef.current === "predicted"
                        ? PM25_PREDICTED_COLOR_EXPR
                        : PM25_DELTA_COLOR_EXPR,
                    "fill-opacity": 0.48,
                    "fill-outline-color": "rgba(11, 11, 10, 0.14)",
                  },
                });
              }

              // Reference cities layer (subtle rings — basemap already provides crisp city names)
              if (!map.getSource("pakistan-cities")) {
                map.addSource("pakistan-cities", {
                  type: "geojson",
                  data: buildCitiesGeoJson(),
                });
              }

              if (!map.getLayer("pakistan-cities-dot")) {
                map.addLayer({
                  id: "pakistan-cities-dot",
                  type: "circle",
                  source: "pakistan-cities",
                  minzoom: 3.5,
                  paint: {
                    "circle-radius": [
                      "interpolate",
                      ["linear"],
                      ["zoom"],
                      3.5,
                      3.5,
                      9,
                      5.5,
                    ],
                    "circle-color": "#141311",
                    "circle-stroke-color": "#f0ece5",
                    "circle-stroke-width": 1.4,
                  },
                });
              }

              // Clustered Fire Footprints (1.5km / 36h spatiotemporal clusters)
              if (!map.getSource("viirs-footprints")) {
                map.addSource("viirs-footprints", {
                  type: "geojson",
                  data: showLiveRef.current
                    ? buildClustersFootprintsGeoJson(
                        clustersRef.current,
                        clusterColorsRef.current,
                      )
                    : EMPTY_FC,
                });
              }

              if (!map.getLayer("viirs-footprints-fill")) {
                map.addLayer({
                  id: "viirs-footprints-fill",
                  type: "fill",
                  source: "viirs-footprints",
                  minzoom: 6.5,
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "fill-color": ["coalesce", ["get", "color"], "#ff6a32"],
                    "fill-opacity": 0.16,
                  },
                });
              }

              if (!map.getLayer("viirs-footprints-line")) {
                map.addLayer({
                  id: "viirs-footprints-line",
                  type: "line",
                  source: "viirs-footprints",
                  minzoom: 6.5,
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "line-color": ["coalesce", ["get", "color"], "#fb923c"],
                    "line-width": 1.3,
                    "line-opacity": 0.78,
                  },
                });
              }

              // Chronological Satellite Pass Trails (P1 -> P2 -> ... for multi-pass VIIRS fires)
              if (!map.getSource("viirs-pass-trails")) {
                map.addSource("viirs-pass-trails", {
                  type: "geojson",
                  data: showLiveRef.current
                    ? buildPassTrailsGeoJson(
                        clustersRef.current,
                        clusterColorsRef.current,
                      )
                    : EMPTY_FC,
                });
              }

              if (!map.getLayer("viirs-pass-trail-line")) {
                map.addLayer({
                  id: "viirs-pass-trail-line",
                  type: "line",
                  source: "viirs-pass-trails",
                  filter: ["==", ["get", "kind"], "trail"],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                    "line-cap": "round",
                    "line-join": "round",
                  },
                  paint: {
                    "line-color": ["coalesce", ["get", "color"], "#fdba74"],
                    "line-width": [
                      "interpolate",
                      ["linear"],
                      ["zoom"],
                      5,
                      1.4,
                      9,
                      2.4,
                    ],
                    "line-opacity": 0.88,
                    "line-dasharray": [2.2, 1.8],
                  },
                });
              }

              if (!map.getLayer("viirs-pass-trail-nodes")) {
                map.addLayer({
                  id: "viirs-pass-trail-nodes",
                  type: "circle",
                  source: "viirs-pass-trails",
                  filter: ["==", ["get", "kind"], "node"],
                  minzoom: 6,
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "circle-radius": [
                      "case",
                      ["boolean", ["get", "isLatest"], false],
                      4.2,
                      3,
                    ],
                    "circle-color": "#0b0b0a",
                    "circle-stroke-color": [
                      "coalesce",
                      ["get", "color"],
                      "#fdba74",
                    ],
                    "circle-stroke-width": 1.6,
                  },
                });
              }

              if (!map.getLayer("viirs-pass-trail-labels")) {
                map.addLayer({
                  id: "viirs-pass-trail-labels",
                  type: "symbol",
                  source: "viirs-pass-trails",
                  filter: ["==", ["get", "kind"], "node"],
                  minzoom: 8.5,
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                    "text-field": ["get", "passLabel"],
                    "text-font": ["DIN Pro Bold", "Arial Unicode MS Bold"],
                    "text-size": 9,
                    "text-offset": [0, -1.1],
                    "text-allow-overlap": false,
                  },
                  paint: {
                    "text-color": "#ffffff",
                    "text-halo-color": "#0b0b0a",
                    "text-halo-width": 1.4,
                  },
                });
              }

              // 12–24h Prediction Polygons (Model 1/2/3 output: current, predicted, growth_zone, 90% uncertainty_outer)
              if (!map.getSource("viirs-prediction")) {
                map.addSource("viirs-prediction", {
                  type: "geojson",
                  data:
                    showLiveRef.current &&
                    predictionGeoJsonRef.current?.features?.length
                      ? (predictionGeoJsonRef.current as unknown as mapboxgl.GeoJSONSourceSpecification["data"])
                      : EMPTY_FC,
                });
              }

              if (!map.getLayer("pred-uncertainty-outer-fill")) {
                map.addLayer({
                  id: "pred-uncertainty-outer-fill",
                  type: "fill",
                  source: "viirs-prediction",
                  filter: ["==", ["get", "role"], "uncertainty_outer"],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "fill-color": "#fbbf24",
                    "fill-opacity": 0.1,
                  },
                });
              }

              if (!map.getLayer("pred-uncertainty-outer-line")) {
                map.addLayer({
                  id: "pred-uncertainty-outer-line",
                  type: "line",
                  source: "viirs-prediction",
                  filter: ["==", ["get", "role"], "uncertainty_outer"],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "line-color": "#fde047",
                    "line-width": 1.4,
                    "line-opacity": 0.72,
                    "line-dasharray": [3, 3],
                  },
                });
              }

              if (!map.getLayer("pred-growth-zone-fill")) {
                map.addLayer({
                  id: "pred-growth-zone-fill",
                  type: "fill",
                  source: "viirs-prediction",
                  filter: ["==", ["get", "role"], "growth_zone"],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "fill-color": "#ff6a32",
                    "fill-opacity": 0.34,
                  },
                });
              }

              if (!map.getLayer("pred-predicted-footprint-line")) {
                map.addLayer({
                  id: "pred-predicted-footprint-line",
                  type: "line",
                  source: "viirs-prediction",
                  filter: ["==", ["get", "role"], "predicted_footprint"],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "line-color": [
                      "case",
                      ["==", ["get", "prediction_status"], "expansion_likely"],
                      "#fde047",
                      "#fb923c",
                    ],
                    "line-width": [
                      "case",
                      ["==", ["get", "prediction_status"], "expansion_likely"],
                      2.4,
                      1.3,
                    ],
                    "line-opacity": [
                      "case",
                      ["==", ["get", "prediction_status"], "expansion_likely"],
                      0.96,
                      0.65,
                    ],
                  },
                });
              }

              if (!map.getLayer("pred-current-footprint-line")) {
                map.addLayer({
                  id: "pred-current-footprint-line",
                  type: "line",
                  source: "viirs-prediction",
                  filter: ["==", ["get", "role"], "current_footprint"],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "line-color": "#ffffff",
                    "line-width": 1.5,
                    "line-opacity": 0.9,
                  },
                });
              }

              // Clustered Fire Enclosures (one translucent circle grouping constituent VIIRS hotspots — color-coded by time interval)
              if (!map.getSource("viirs-clusters")) {
                map.addSource("viirs-clusters", {
                  type: "geojson",
                  data: showLiveRef.current
                    ? buildClustersPointsGeoJson(
                        clustersRef.current,
                        clusterColorsRef.current,
                      )
                    : EMPTY_FC,
                });
              }

              if (!map.getLayer("viirs-clusters-glow")) {
                map.addLayer({
                  id: "viirs-clusters-glow",
                  type: "circle",
                  source: "viirs-clusters",
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "circle-radius": [
                      "interpolate",
                      ["linear"],
                      ["get", "detectionCount"],
                      1,
                      14,
                      3,
                      22,
                      8,
                      30,
                      20,
                      42,
                    ],
                    "circle-color": ["coalesce", ["get", "color"], "#ff6a32"],
                    "circle-opacity": 0.28,
                    "circle-blur": 0.85,
                  },
                });
              }

              if (!map.getLayer("viirs-clusters-core")) {
                map.addLayer({
                  id: "viirs-clusters-core",
                  type: "circle",
                  source: "viirs-clusters",
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "circle-radius": [
                      "interpolate",
                      ["linear"],
                      ["zoom"],
                      4.5,
                      [
                        "interpolate",
                        ["linear"],
                        ["get", "detectionCount"],
                        1,
                        7,
                        2,
                        10.5,
                        5,
                        14.5,
                        15,
                        21,
                      ],
                      8.5,
                      [
                        "interpolate",
                        ["linear"],
                        ["get", "detectionCount"],
                        1,
                        11,
                        2,
                        16,
                        5,
                        23,
                        15,
                        34,
                      ],
                    ],
                    "circle-color": ["coalesce", ["get", "color"], "#ff6a32"],
                    "circle-opacity": 0.2,
                    "circle-stroke-color": [
                      "coalesce",
                      ["get", "color"],
                      "#ff6a32",
                    ],
                    "circle-stroke-width": 1.5,
                    "circle-stroke-opacity": 0.92,
                  },
                });
              }

              // Landing globe preview points + constituent VIIRS hotspot dots sitting inside each cluster circle
              if (!map.getSource("viirs-hotspots")) {
                map.addSource("viirs-hotspots", {
                  type: "geojson",
                  data: showLiveRef.current
                    ? buildHotspotsGeoJson(
                        hotspotsRef.current,
                        hotspotColorsRef.current,
                      )
                    : PREVIEW_HOTSPOTS_GEOJSON,
                });
              }

              if (!map.getLayer("viirs-hotspots-glow")) {
                map.addLayer({
                  id: "viirs-hotspots-glow",
                  type: "circle",
                  source: "viirs-hotspots",
                  layout: {
                    visibility: showLiveRef.current ? "none" : "visible",
                  },
                  paint: {
                    "circle-radius": [
                      "interpolate",
                      ["linear"],
                      ["get", "frp"],
                      0,
                      6,
                      40,
                      11,
                      150,
                      17,
                    ],
                    "circle-color": [
                      "interpolate",
                      ["linear"],
                      ["get", "frp"],
                      0,
                      "#d3321d",
                      15,
                      "#ff6a32",
                      60,
                      "#ffb347",
                      180,
                      "#fff1c9",
                    ],
                    "circle-opacity": 0.34,
                    "circle-blur": 0.85,
                  },
                });
              }

              if (!map.getLayer("viirs-hotspots-core")) {
                map.addLayer({
                  id: "viirs-hotspots-core",
                  type: "circle",
                  source: "viirs-hotspots",
                  paint: {
                    "circle-radius": [
                      "interpolate",
                      ["linear"],
                      ["zoom"],
                      1,
                      2.1,
                      6,
                      2.5,
                      10,
                      3.6,
                    ],
                    "circle-color": ["coalesce", ["get", "color"], "#ff6a32"],
                    "circle-opacity": 0.94,
                    "circle-stroke-color": "#0b0b0a",
                    "circle-stroke-width": 0.5,
                  },
                });
              }

              // Gold outer expansion alert ring on the map for any fire with expansion_likely (visible even at country zoom)
              if (!map.getLayer("viirs-expanding-ring")) {
                map.addLayer({
                  id: "viirs-expanding-ring",
                  type: "circle",
                  source: "viirs-clusters",
                  filter: ["==", ["get", "predStatus"], "expansion_likely"],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "circle-radius": [
                      "interpolate",
                      ["linear"],
                      ["zoom"],
                      4.5,
                      16,
                      8.5,
                      28,
                    ],
                    "circle-color": "rgba(253, 224, 71, 0.08)",
                    "circle-stroke-color": "#fde047",
                    "circle-stroke-width": 1.8,
                    "circle-stroke-opacity": 0.92,
                  },
                });
              }

              if (!map.getLayer("viirs-selected-ring")) {
                map.addLayer({
                  id: "viirs-selected-ring",
                  type: "circle",
                  source: "viirs-clusters",
                  filter: ["==", ["get", "id"], ""],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                  },
                  paint: {
                    "circle-radius": 24,
                    "circle-color": "rgba(255, 106, 50, 0.14)",
                    "circle-stroke-color": "#fdba74",
                    "circle-stroke-width": 2,
                  },
                });
              }

              // On-map 12–24h predicted metric callouts (visible on zoom >= 6.8, or always for the selected fire)
              if (!map.getLayer("viirs-clusters-pred-label")) {
                map.addLayer({
                  id: "viirs-clusters-pred-label",
                  type: "symbol",
                  source: "viirs-clusters",
                  minzoom: 6.8,
                  filter: ["!=", ["get", "predLabel"], ""],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                    "text-field": ["get", "predLabel"],
                    "text-font": ["DIN Pro Bold", "Arial Unicode MS Bold"],
                    "text-size": 9.5,
                    "text-offset": [0, 1.75],
                    "text-anchor": "top",
                    "text-allow-overlap": false,
                  },
                  paint: {
                    "text-color": [
                      "case",
                      ["==", ["get", "predStatus"], "expansion_likely"],
                      "#fde047",
                      "#f0ece5",
                    ],
                    "text-halo-color": "#0b0b0a",
                    "text-halo-width": 1.6,
                  },
                });
              }

              if (!map.getLayer("viirs-selected-pred-label")) {
                map.addLayer({
                  id: "viirs-selected-pred-label",
                  type: "symbol",
                  source: "viirs-clusters",
                  filter: ["==", ["get", "id"], ""],
                  layout: {
                    visibility: showLiveRef.current ? "visible" : "none",
                    "text-field": ["get", "predLabel"],
                    "text-font": ["DIN Pro Bold", "Arial Unicode MS Bold"],
                    "text-size": 10.5,
                    "text-offset": [0, 2.0],
                    "text-anchor": "top",
                    "text-allow-overlap": true,
                  },
                  paint: {
                    "text-color": "#fde047",
                    "text-halo-color": "#0b0b0a",
                    "text-halo-width": 1.8,
                  },
                });
              }

              // Subtle GSAP thermal pulse on glow layers
              if (!prefersReducedMotion()) {
                const pulse = { opacity: 0.24 };
                pulseTween = gsap.to(pulse, {
                  opacity: 0.48,
                  duration: 1.8,
                  repeat: -1,
                  yoyo: true,
                  ease: "sine.inOut",
                  onUpdate: () => {
                    if (!visible || document.hidden || !map.isStyleLoaded()) {
                      return;
                    }
                    const activeLayer = showLiveRef.current
                      ? "viirs-clusters-glow"
                      : "viirs-hotspots-glow";
                    if (map.getLayer(activeLayer)) {
                      map.setPaintProperty(
                        activeLayer,
                        "circle-opacity",
                        pulse.opacity,
                      );
                    }
                  },
                });
              }

              // Hover & click interactions on clustered VIIRS fires
              map.on("mouseenter", "viirs-clusters-core", (e) => {
                if (modeRef.current !== "app") return;
                map.getCanvas().style.cursor = "pointer";
                const feature = e.features?.[0] as
                  | {
                      geometry?: { coordinates?: [number, number] };
                      properties?: {
                        fireNumber?: number;
                        frpSum?: number;
                        peakFrp?: number;
                        detectionCount?: number;
                        passCount?: number;
                        areaKm2?: number;
                        durationHours?: number;
                        nearestCityName?: string;
                        distanceKm?: number;
                        hazardRating?: string;
                        hazardScore?: number;
                        persistPct?: number;
                        expandPct?: number;
                        predStatus?: string;
                        addAreaKm2?: number;
                        color?: string;
                      };
                    }
                  | undefined;
                const coords = feature?.geometry?.coordinates;
                const props = feature?.properties;
                if (!coords || !props || !popupRef.current) return;

                const detCount = Number(props.detectionCount || 1);
                const passes = Number(props.passCount || 1);
                const hazardRating = String(props.hazardRating || "").trim();
                const hazardScore = Number(props.hazardScore);
                const badgeColor = String(props.color || "#ff6a32");
                const persistPct = Number(props.persistPct);
                const expandPct = Number(props.expandPct);
                const addAreaKm2 = Number(props.addAreaKm2 || 0);
                const isExpanding = props.predStatus === "expansion_likely";
                const hazardBadgeHtml = hazardRating
                  ? `<span style="display:inline-block;padding:1px 6px;font-size:9px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;background:${escapeHtml(badgeColor)};color:${hazardRating === "Moderate" ? "#0b0b0a" : "#ffffff"};">${escapeHtml(hazardRating)}${Number.isFinite(hazardScore) && hazardScore >= 0 ? ` · ${hazardScore}` : ""}</span>`
                  : `<span class="fw-popup-conf">${detCount} PIXEL${detCount > 1 ? "S" : ""} &middot; ${passes} PASS</span>`;
                const predRowHtml =
                  Number.isFinite(persistPct) && persistPct >= 0
                    ? `<div style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(255,255,255,0.12);font-size:9px;letter-spacing:0.08em;color:#fdba74;">12–24H: <strong style="color:#fff">PERSIST ${persistPct}%</strong>${Number.isFinite(expandPct) && expandPct >= 0 ? ` &middot; <strong style="color:${isExpanding ? "#fde047" : "#fff"}">EXPAND ${expandPct}%</strong>` : ""}${isExpanding && addAreaKm2 > 0 ? ` &middot; <strong style="color:#fde047">+${addAreaKm2.toFixed(2)} km&sup2;</strong>` : ""}</div>`
                    : "";
                const html = `
                  <div class="fw-popup-body">
                    <div class="fw-popup-head">
                      <span>${detCount} PIXEL${detCount > 1 ? "S" : ""} &middot; ${passes} PASS${passes > 1 ? "ES" : ""}</span>
                      ${hazardBadgeHtml}
                    </div>
                    <div class="fw-popup-frp">${Number(props.frpSum || 0).toFixed(1)} <span>MW TOTAL</span></div>
                    <div class="fw-popup-meta">Peak ${Number(props.peakFrp || 0).toFixed(1)} MW &middot; ${Number(props.areaKm2 || 0.14).toFixed(2)} km&sup2; &middot; ${Number(props.durationHours || 0).toFixed(1)}h</div>
                    <div class="fw-popup-city">${Number(props.distanceKm || 0)} km from ${escapeHtml(String(props.nearestCityName || ""))}</div>
                    ${predRowHtml}
                  </div>
                `;
                popupRef.current.setLngLat(coords).setHTML(html).addTo(map);
              });

              map.on("mouseleave", "viirs-clusters-core", () => {
                map.getCanvas().style.cursor = "";
                popupRef.current?.remove();
              });

              // Interactive hover popup for 1 km PM2.5 grid cells
              map.on("mousemove", "pm25-grid-fill", (e) => {
                if (modeRef.current !== "app" || !popupRef.current) return;
                // Don't override fire circle popup when cursor is directly over a fire cluster
                const overFire = map.queryRenderedFeatures(e.point, {
                  layers: ["viirs-clusters-core"],
                });
                if (overFire.length > 0) return;

                const feature = e.features?.[0] as
                  | {
                      properties?: {
                        predicted_pm25_change?: number | null;
                        current_pm25?: number | null;
                        predicted_pm25?: number | null;
                        current_pm25_source?: string;
                        experimental?: boolean;
                        n_sensors_used?: number;
                        nearest_sensor_km?: number | null;
                        sensor_network?: string | null;
                        distance_to_fire_km?: number;
                      };
                    }
                  | undefined;
                const p = feature?.properties;
                if (!p || p.predicted_pm25_change === null || p.predicted_pm25_change === undefined) {
                  return;
                }
                const delta = Number(p.predicted_pm25_change);
                const cur = Number(p.current_pm25);
                const pred = Number(p.predicted_pm25);
                if (!Number.isFinite(delta) || !Number.isFinite(cur) || !Number.isFinite(pred)) {
                  return;
                }
                const deltaSign = delta >= 0 ? "+" : "";
                const deltaColor = delta > 2 ? "#fb923c" : delta < -2 ? "#38bdf8" : "#f0ece5";
                const srcLabel =
                  p.current_pm25_source === "cams"
                    ? "CAMS (Experimental)"
                    : `${p.sensor_network || "OpenAQ"} · ${Number(p.n_sensors_used || 0)} sensors`;
                const html = `
                  <div class="fw-popup-body">
                    <div class="fw-popup-head">
                      <span>24H PM2.5 CELL (1 KM)</span>
                      <span style="color:${deltaColor};font-weight:700;">${deltaSign}${delta.toFixed(1)} µg/m³</span>
                    </div>
                    <div class="fw-popup-frp">${pred.toFixed(1)} <span>µg/m³ (+24H)</span></div>
                    <div class="fw-popup-meta">Now ${cur.toFixed(1)} µg/m³ &middot; ${Number(p.distance_to_fire_km || 0).toFixed(1)} km from fire</div>
                    <div class="fw-popup-city">${escapeHtml(srcLabel)}</div>
                  </div>
                `;
                popupRef.current.setLngLat(e.lngLat).setHTML(html).addTo(map);
              });

              map.on("mouseleave", "pm25-grid-fill", () => {
                popupRef.current?.remove();
              });

              map.on("click", "viirs-clusters-core", (e) => {
                if (modeRef.current !== "app") return;
                const feature = e.features?.[0] as
                  | { properties?: { id?: string } }
                  | undefined;
                const id = feature?.properties?.id;
                const match = clustersRef.current.find((c) => c.id === id);
                if (match) {
                  onSelectClusterRef.current(match);
                }
              });

              map.on("mouseenter", "pakistan-cities-dot", () => {
                if (modeRef.current === "app") {
                  map.getCanvas().style.cursor = "pointer";
                }
              });

              map.on("mouseleave", "pakistan-cities-dot", () => {
                map.getCanvas().style.cursor = "";
              });

              map.on("click", "pakistan-cities-dot", (e) => {
                if (modeRef.current !== "app") return;
                const first = e.features?.[0] as
                  | { properties?: { id?: string } }
                  | undefined;
                const cityId = first?.properties?.id;
                const match = PAKISTAN_CITIES.find((c) => c.id === cityId);
                if (match) {
                  onSelectCityRef.current(match);
                }
              });

              const layout = computeOrbitLayout(shell, slotRef.current);
              cameraRef.current = {
                ...layout,
                lng: START_LNG + 115,
                lat: ORBIT_LAT,
                zoom: Math.max(0.75, layout.zoom - 1.15),
                pitch: 0,
                bearing: 0,
              };
              applyCamera();
              shell.classList.add("is-ready");
              modeRef.current = "intro";
              resolveReady(true);

              gsap.to(cameraRef.current, {
                lng: START_LNG,
                zoom: layout.zoom,
                duration: prefersReducedMotion() ? 0.01 : 3.0,
                ease: "power4.out",
                onUpdate: applyCamera,
                onComplete: () => {
                  if (modeRef.current === "intro") {
                    modeRef.current = "orbit";
                  }
                },
              });

              if (!prefersReducedMotion()) {
                spinTicker = (_time: number, delta: number) => {
                  if (
                    modeRef.current !== "orbit" ||
                    document.hidden ||
                    !visible
                  ) {
                    return;
                  }
                  pendingMs += delta;
                  if (pendingMs < minFrameMs) return;
                  const stepMs = Math.min(pendingMs, 100);
                  cameraRef.current.lng -= stepMs * SPIN_DEGREES_PER_MS;
                  pendingMs = 0;
                  if (cameraRef.current.lng < -180) {
                    cameraRef.current.lng += 360;
                  }
                  applyCamera();
                };
                gsap.ticker.add(spinTicker);
              }
            });

            map.on("error", (e) => {
              const status = (e.error as { status?: number } | undefined)
                ?.status;
              if (status === 401 || status === 403) {
                setFailed(true);
                resolveReady(false);
              }
            });
          })
          .catch(() => {
            if (!cancelled) {
              setFailed(true);
              resolveReady(false);
            }
          });
      };

      if (shell.clientWidth >= 48 && shell.clientHeight >= 48) {
        mountMap();
      } else {
        initObserver = new ResizeObserver(() => {
          if (shell.clientWidth >= 48 && shell.clientHeight >= 48) {
            initObserver?.disconnect();
            initObserver = null;
            mountMap();
          }
        });
        initObserver.observe(shell);
      }

      layoutObserver = new ResizeObserver(handleRelayout);
      if (slotRef.current) {
        layoutObserver.observe(slotRef.current);
      }
      window.addEventListener("resize", handleRelayout);

      visObserver = new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
      });
      visObserver.observe(shell);

      return () => {
        cancelled = true;
        resolveReady(false);
        initObserver?.disconnect();
        layoutObserver?.disconnect();
        visObserver?.disconnect();
        window.removeEventListener("resize", handleRelayout);
        pulseTween?.kill();
        if (spinTicker) {
          gsap.ticker.remove(spinTicker);
        }
        gsap.killTweensOf(cameraRef.current);
        popupRef.current?.remove();
        popupRef.current = null;
        document.documentElement.classList.remove("map-locked");
        if (mapInstance) {
          mapInstance.remove();
          mapInstance = null;
        }
        mapRef.current = null;
      };
    }, [token, slotRef]);

    // Highlight selected city
    useEffect(() => {
      const map = mapRef.current;
      if (!map || !map.isStyleLoaded() || !map.getLayer("pakistan-cities-dot")) {
        return;
      }
      map.setPaintProperty("pakistan-cities-dot", "circle-stroke-color", [
        "case",
        ["==", ["get", "id"], selectedCityId ?? ""],
        "#ff6a32",
        "#f0ece5",
      ]);
      map.setPaintProperty("pakistan-cities-dot", "circle-radius", [
        "case",
        ["==", ["get", "id"], selectedCityId ?? ""],
        7,
        ["interpolate", ["linear"], ["zoom"], 3.5, 3.5, 9, 5.5],
      ]);
    }, [selectedCityId]);

    // Highlight selected clustered fire
    useEffect(() => {
      const map = mapRef.current;
      if (!map || !map.isStyleLoaded()) {
        return;
      }
      if (map.getLayer("viirs-selected-ring")) {
        map.setFilter("viirs-selected-ring", [
          "==",
          ["get", "id"],
          selectedClusterId ?? "",
        ]);
      }
      if (map.getLayer("viirs-selected-pred-label")) {
        map.setFilter("viirs-selected-pred-label", [
          "==",
          ["get", "id"],
          selectedClusterId ?? "",
        ]);
      }
    }, [selectedClusterId]);

    useImperativeHandle(
      ref,
      () => ({
        async flyToPakistan(
          drawerOpen: boolean,
          initialCity?: PakistanCity | null,
        ) {
          const ok = await readyPromiseRef.current?.promise;
          const map = mapRef.current;
          const shell = shellRef.current;
          if (!ok || !map || !shell) return false;

          gsap.killTweensOf(cameraRef.current);
          popupRef.current?.remove();
          modeRef.current = "flight";
          viewModeRef.current = "2d";
          setMapInteractive(map, false, false);
          document.documentElement.classList.add("map-locked");

          const slot = slotRef.current;
          const restingRect = slot?.getBoundingClientRect();
          shell.classList.add("is-fixed");
          map.resize();

          if (restingRect && restingRect.width > 0 && restingRect.height > 0) {
            const shellRect = shell.getBoundingClientRect();
            const dx =
              2 * (restingRect.left + restingRect.width / 2 - shellRect.left) -
              shellRect.width;
            const dy =
              2 * (restingRect.top + restingRect.height / 2 - shellRect.top) -
              shellRect.height;
            const pad = safePadding(
              {
                left: Math.max(0, dx),
                right: Math.max(0, -dx),
                top: Math.max(0, dy),
                bottom: Math.max(0, -dy),
              },
              shellRect.width,
              shellRect.height,
            );
            cameraRef.current.padL = pad.left;
            cameraRef.current.padR = pad.right;
            cameraRef.current.padT = pad.top;
            cameraRef.current.padB = pad.bottom;
            applyCamera();
          }

          const appPad = getAppPadding(drawerOpen);
          let targetLng = PAKISTAN_CENTER[0];
          let targetLat = PAKISTAN_CENTER[1];
          let targetZoom = 5.1;

          if (initialCity) {
            targetLng = initialCity.lng;
            targetLat = initialCity.lat;
            targetZoom = Math.min(initialCity.zoom, 7.3);
          } else {
            const framed = map.cameraForBounds(PAKISTAN_BOUNDS, {
              padding: appPad,
              maxZoom: 6.1,
            });
            [targetLng, targetLat] = extractLngLat(
              framed?.center,
              PAKISTAN_CENTER,
            );
            targetZoom = clamp(framed?.zoom ?? 5.1, 4.2, 6.1);
          }

          await new Promise<void>((resolve) => {
            gsap.to(cameraRef.current, {
              lng: shortestLng(cameraRef.current.lng, targetLng),
              lat: targetLat,
              zoom: targetZoom,
              pitch: 0,
              bearing: 0,
              padL: initialCity ? appPad.left : 0,
              padR: initialCity ? appPad.right : 0,
              padT: initialCity ? appPad.top : 0,
              padB: initialCity ? appPad.bottom : 0,
              duration: prefersReducedMotion() ? 0.01 : 2.1,
              ease: "power3.inOut",
              onUpdate: applyCamera,
              onComplete: resolve,
            });
          });

          modeRef.current = "app";
          setMapInteractive(map, true, false);
          return true;
        },

        async returnToOrbit() {
          const map = mapRef.current;
          const shell = shellRef.current;
          if (!map || !shell) return false;

          gsap.killTweensOf(cameraRef.current);
          popupRef.current?.remove();
          modeRef.current = "flight";
          setMapInteractive(map, false, false);
          syncFromMap();

          const layout = computeOrbitLayout(shell, slotRef.current);

          await new Promise<void>((resolve) => {
            gsap.to(cameraRef.current, {
              lng: shortestLng(cameraRef.current.lng, START_LNG),
              lat: ORBIT_LAT,
              zoom: layout.zoom,
              pitch: 0,
              bearing: shortestLng(cameraRef.current.bearing, 0),
              padL: layout.padL,
              padR: layout.padR,
              padT: layout.padT,
              padB: layout.padB,
              duration: prefersReducedMotion() ? 0.01 : 1.35,
              ease: "power3.inOut",
              onUpdate: applyCamera,
              onComplete: resolve,
            });
          });

          shell.classList.remove("is-fixed");
          map.resize();
          Object.assign(
            cameraRef.current,
            computeOrbitLayout(shell, slotRef.current),
          );
          applyCamera();
          document.documentElement.classList.remove("map-locked");
          modeRef.current = "orbit";
          return true;
        },

        focusCity(city: PakistanCity, drawerOpen: boolean) {
          const map = mapRef.current;
          if (!map || modeRef.current !== "app") return;
          gsap.killTweensOf(cameraRef.current);
          const pad = getAppPadding(drawerOpen);
          map.easeTo({
            center: [city.lng, city.lat],
            zoom: Math.min(city.zoom, 7.3),
            pitch: viewModeRef.current === "3d" ? 50 : 0,
            bearing: viewModeRef.current === "3d" ? -14 : 0,
            padding: pad,
            duration: prefersReducedMotion() ? 10 : 1050,
          });
        },

        focusCluster(cluster: ClusteredFire, drawerOpen: boolean) {
          const map = mapRef.current;
          if (!map || modeRef.current !== "app") return;
          gsap.killTweensOf(cameraRef.current);
          const pad = getAppPadding(drawerOpen);
          const targetZoom =
            cluster.areaKm2 > 4 ? 9.5 : cluster.areaKm2 > 1 ? 9.8 : 10.1;
          map.easeTo({
            center: [cluster.lng, cluster.lat],
            zoom: targetZoom,
            pitch: viewModeRef.current === "3d" ? 52 : 0,
            bearing: viewModeRef.current === "3d" ? -14 : 0,
            padding: pad,
            duration: prefersReducedMotion() ? 10 : 900,
          });
        },

        resetPakistan(drawerOpen: boolean) {
          const map = mapRef.current;
          if (!map || modeRef.current !== "app") return;
          gsap.killTweensOf(cameraRef.current);
          const pad = getAppPadding(drawerOpen);
          const framed = map.cameraForBounds(PAKISTAN_BOUNDS, {
            padding: pad,
            maxZoom: 6.1,
          });
          if (!framed) return;
          map.easeTo({
            center: framed.center,
            zoom: clamp(framed.zoom ?? 5.1, 4.2, 6.1),
            pitch: viewModeRef.current === "3d" ? 45 : 0,
            bearing: 0,
            padding: { left: 0, right: 0, top: 0, bottom: 0 },
            duration: prefersReducedMotion() ? 10 : 900,
          });
        },

        async setViewMode(mode: MapViewMode) {
          const map = mapRef.current;
          if (
            !map ||
            modeRef.current !== "app" ||
            viewModeRef.current === mode
          ) {
            return;
          }
          viewModeRef.current = mode;
          syncFromMap();
          setMapInteractive(map, false, false);

          await new Promise<void>((resolve) => {
            gsap.to(cameraRef.current, {
              pitch: mode === "3d" ? 52 : 0,
              bearing: shortestLng(
                cameraRef.current.bearing,
                mode === "3d" ? -16 : 0,
              ),
              duration: prefersReducedMotion() ? 0.01 : 0.7,
              ease: "power2.inOut",
              onUpdate: applyCamera,
              onComplete: resolve,
            });
          });

          setMapInteractive(map, true, mode === "3d");
        },
      }),
      [slotRef],
    );

    const showFallback = !token || failed;

    return (
      <div
        ref={shellRef}
        className={`fw-globe-shell ${showFallback ? "is-ready" : ""}`}
        role="region"
        aria-label="Interactive rotating Earth globe showing live VIIRS fire hotspots in Pakistan"
      >
        {!showFallback ? (
          <div ref={canvasHostRef} className="fw-globe-canvas" />
        ) : (
          <div className="fw-globe-fallback">
            <div className="fw-globe-fallback-orb" aria-hidden="true" />
            <span className="fw-globe-fallback-note">
              {token
                ? "MAPBOX UNABLE TO INITIALIZE — CHECK TOKEN"
                : "SET NEXT_PUBLIC_MAPBOX_TOKEN IN .ENV.LOCAL"}
            </span>
          </div>
        )}
      </div>
    );
  },
);
