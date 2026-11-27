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

export interface PakistanCity {
  id: string;
  name: string;
  province: string;
  lng: number;
  lat: number;
  zoom: number;
}

export const PAKISTAN_CITIES: PakistanCity[] = [
  {
    id: "lahore",
    name: "Lahore",
    province: "Punjab",
    lng: 74.3587,
    lat: 31.5204,
    zoom: 9.1,
  },
  {
    id: "islamabad",
    name: "Islamabad",
    province: "ICT",
    lng: 73.0479,
    lat: 33.6844,
    zoom: 9.3,
  },
  {
    id: "faisalabad",
    name: "Faisalabad",
    province: "Punjab",
    lng: 73.135,
    lat: 31.4504,
    zoom: 9.1,
  },
  {
    id: "multan",
    name: "Multan",
    province: "Punjab",
    lng: 71.5249,
    lat: 30.1575,
    zoom: 9.1,
  },
  {
    id: "peshawar",
    name: "Peshawar",
    province: "KP",
    lng: 71.5249,
    lat: 34.0151,
    zoom: 9.3,
  },
  {
    id: "karachi",
    name: "Karachi",
    province: "Sindh",
    lng: 67.0011,
    lat: 24.8607,
    zoom: 9.1,
  },
];

export type MapViewMode = "2d" | "3d";

export interface GlobeStageHandle {
  flyToPakistan: (drawerOpen: boolean) => Promise<boolean>;
  returnToOrbit: () => Promise<boolean>;
  focusCity: (city: PakistanCity, drawerOpen: boolean) => void;
  resetPakistan: (drawerOpen: boolean) => void;
  setViewMode: (mode: MapViewMode) => Promise<void>;
}

interface GlobeStageProps {
  slotRef: React.RefObject<HTMLDivElement | null>;
  selectedCityId: string | null;
  onSelectCity: (city: PakistanCity) => void;
}

const TILE_SIZE = 512;
const RENDERED_GLOBE_RATIO = 1.14;
const START_LNG = 68;
const ORBIT_LAT = 23;
const SPIN_DEGREES_PER_MS = 0.0052;

const PAKISTAN_CENTER: [number, number] = [69.3451, 30.3753];
const PAKISTAN_BOUNDS: [[number, number], [number, number]] = [
  [60.87, 23.69],
  [77.84, 37.09],
];

// Smoked Basalt atmospheric horizon seamlessly blending into #1A1E1D
const BASALT_FOG = {
  color: "#242A28",
  "high-color": "#4E2B1D",
  "horizon-blend": 0.065,
  "space-color": "#1A1E1D",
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
      zoom: width < 768 ? 1.3 : 1.9,
    };
  }

  const slotRect = slot.getBoundingClientRect();
  if (slotRect.width < 48 || slotRect.height < 48) {
    return {
      padL: 0,
      padR: 0,
      padT: 0,
      padB: 0,
      zoom: width < 768 ? 1.3 : 1.9,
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

  const diameter = Math.min(slotRect.width, slotRect.height) * 0.9;
  const rawZoom = Math.log2(
    (Math.max(200, diameter) * Math.PI) / (TILE_SIZE * RENDERED_GLOBE_RATIO),
  );

  return {
    padL: clamped.left,
    padR: clamped.right,
    padT: clamped.top,
    padB: clamped.bottom,
    zoom: clamp(rawZoom, 0.95, 2.55),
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

/**
 * Tunes Mapbox dark-v11 into our Smoked Basalt olive-charcoal palette so
 * the map never looks pitch black and fire signals stand out unmistakably.
 */
function applyBasaltBasemap(map: mapboxgl.Map) {
  const style = map.getStyle();
  if (!style?.layers) return;

  for (const layer of style.layers) {
    const id = layer.id.toLowerCase();
    try {
      if (layer.type === "background") {
        map.setPaintProperty(layer.id, "background-color", "#262C2A");
      } else if (layer.type === "fill") {
        if (id === "water" || id.startsWith("water-")) {
          map.setPaintProperty(layer.id, "fill-color", "#151918");
        } else if (
          id.includes("landuse") ||
          id.includes("park") ||
          id.includes("landcover")
        ) {
          map.setPaintProperty(layer.id, "fill-color", "#2B322F");
        }
      } else if (layer.type === "line") {
        if (id.includes("admin-0-boundary")) {
          map.setPaintProperty(layer.id, "line-color", "#56615D");
        } else if (id.includes("admin-1-boundary")) {
          map.setPaintProperty(layer.id, "line-color", "#3A4340");
        } else if (id.includes("road")) {
          map.setPaintProperty(layer.id, "line-color", "#3A423F");
        }
      }
    } catch {
      // Ignore individual layer properties not supported
    }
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

export const GlobeStage = forwardRef<GlobeStageHandle, GlobeStageProps>(
  function GlobeStage({ slotRef, selectedCityId, onSelectCity }, ref) {
    const shellRef = useRef<HTMLDivElement | null>(null);
    const canvasHostRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<mapboxgl.Map | null>(null);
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
      zoom: 1.6,
      pitch: 0,
      bearing: 0,
      padL: 0,
      padR: 0,
      padT: 0,
      padB: 0,
    });
    const onSelectCityRef = useRef(onSelectCity);

    const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN?.trim() || "";
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      onSelectCityRef.current = onSelectCity;
    }, [onSelectCity]);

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

    // Reserve left-side padding for the left-docked sidebar on desktop
    const getAppPadding = (drawerOpen: boolean) => {
      const shell = shellRef.current;
      const width = shell?.clientWidth ?? window.innerWidth;
      const height = shell?.clientHeight ?? window.innerHeight;
      const isDesktop = width >= 960;

      return safePadding(
        isDesktop
          ? {
              top: 96,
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
              center: [START_LNG + 32, ORBIT_LAT],
              zoom: initialLayout.zoom,
              minZoom: 0.5,
              maxZoom: 15,
              maxPitch: 70,
              antialias: !compact,
              fadeDuration: 0,
              attributionControl: true,
            });

            mapInstance = map;
            mapRef.current = map;
            setMapInteractive(map, false, false);

            map.on("style.load", () => {
              if (cancelled) return;
              map.setFog(BASALT_FOG);
              applyBasaltBasemap(map);
              shell.classList.add("is-ready");
            });

            map.on("load", () => {
              if (cancelled) return;
              map.resize();
              map.setFog(BASALT_FOG);
              applyBasaltBasemap(map);

              if (!map.getSource("pakistan-cities")) {
                map.addSource("pakistan-cities", {
                  type: "geojson",
                  data: buildCitiesGeoJson(),
                });
              }

              if (!map.getLayer("pakistan-cities-haze")) {
                map.addLayer({
                  id: "pakistan-cities-haze",
                  type: "circle",
                  source: "pakistan-cities",
                  paint: {
                    "circle-radius": [
                      "interpolate",
                      ["linear"],
                      ["zoom"],
                      1,
                      9,
                      5,
                      15,
                      10,
                      22,
                    ],
                    "circle-color": "#7F939C",
                    "circle-opacity": 0.24,
                    "circle-blur": 0.65,
                  },
                });
              }

              if (!map.getLayer("pakistan-cities-dot")) {
                map.addLayer({
                  id: "pakistan-cities-dot",
                  type: "circle",
                  source: "pakistan-cities",
                  paint: {
                    "circle-radius": [
                      "interpolate",
                      ["linear"],
                      ["zoom"],
                      1,
                      3.2,
                      5,
                      5,
                      10,
                      6.5,
                    ],
                    "circle-color": "#FF6A32",
                    "circle-stroke-color": "#161918",
                    "circle-stroke-width": 1.3,
                  },
                });
              }

              if (!map.getLayer("pakistan-cities-label")) {
                map.addLayer({
                  id: "pakistan-cities-label",
                  type: "symbol",
                  source: "pakistan-cities",
                  minzoom: 4.2,
                  layout: {
                    "text-field": ["upcase", ["get", "name"]],
                    "text-font": ["DIN Pro Medium", "Arial Unicode MS Regular"],
                    "text-size": 10,
                    "text-letter-spacing": 0.14,
                    "text-offset": [0, 1.35],
                    "text-anchor": "top",
                    "text-allow-overlap": false,
                  },
                  paint: {
                    "text-color": "#EBECE8",
                    "text-halo-color": "#1A1E1D",
                    "text-halo-width": 1.6,
                  },
                });
              }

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
                lng: START_LNG + 36,
                lat: ORBIT_LAT,
                zoom: Math.max(0.85, layout.zoom - 0.55),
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
                duration: prefersReducedMotion() ? 0.01 : 2.1,
                ease: "power3.out",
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
        if (spinTicker) {
          gsap.ticker.remove(spinTicker);
        }
        gsap.killTweensOf(cameraRef.current);
        document.documentElement.classList.remove("map-locked");
        if (mapInstance) {
          mapInstance.remove();
          mapInstance = null;
        }
        mapRef.current = null;
      };
    }, [token, slotRef]);

    useEffect(() => {
      const map = mapRef.current;
      if (!map || !map.isStyleLoaded() || !map.getLayer("pakistan-cities-dot")) {
        return;
      }
      map.setPaintProperty("pakistan-cities-dot", "circle-color", [
        "case",
        ["==", ["get", "id"], selectedCityId ?? ""],
        "#EBECE8",
        "#FF6A32",
      ]);
      map.setPaintProperty("pakistan-cities-dot", "circle-stroke-color", [
        "case",
        ["==", ["get", "id"], selectedCityId ?? ""],
        "#FF6A32",
        "#161918",
      ]);
      map.setPaintProperty("pakistan-cities-dot", "circle-radius", [
        "case",
        ["==", ["get", "id"], selectedCityId ?? ""],
        7.5,
        ["interpolate", ["linear"], ["zoom"], 1, 3.2, 5, 5, 10, 6.5],
      ]);
    }, [selectedCityId]);

    useImperativeHandle(
      ref,
      () => ({
        async flyToPakistan(drawerOpen: boolean) {
          const ok = await readyPromiseRef.current?.promise;
          const map = mapRef.current;
          const shell = shellRef.current;
          if (!ok || !map || !shell) return false;

          gsap.killTweensOf(cameraRef.current);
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
          const framed = map.cameraForBounds(PAKISTAN_BOUNDS, {
            padding: appPad,
            maxZoom: 6.1,
          });
          const [targetLng, targetLat] = extractLngLat(
            framed?.center,
            PAKISTAN_CENTER,
          );
          const targetZoom = clamp(framed?.zoom ?? 5.1, 4.2, 6.1);

          await new Promise<void>((resolve) => {
            gsap.to(cameraRef.current, {
              lng: shortestLng(cameraRef.current.lng, targetLng),
              lat: targetLat,
              zoom: targetZoom,
              pitch: 0,
              bearing: 0,
              padL: 0,
              padR: 0,
              padT: 0,
              padB: 0,
              duration: prefersReducedMotion() ? 0.01 : 2.0,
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
            zoom: city.zoom,
            pitch: viewModeRef.current === "3d" ? 50 : 0,
            bearing: viewModeRef.current === "3d" ? -14 : 0,
            padding: pad,
            duration: prefersReducedMotion() ? 10 : 1050,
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
        aria-label="Interactive rotating Earth globe centered on Pakistan"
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
