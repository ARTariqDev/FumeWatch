"use client";

import "./hero.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { ClusteredFire, ViirsHotspotsPayload } from "@/lib/firms-viirs";
import type { FireModelsResponse } from "@/lib/fire-models";
import { isInsidePakistan } from "@/lib/pakistan-geo";
import Button from "./Button";
import { FireModelInspector } from "./FireModelInspector";
import {
  GlobeStage,
  PAKISTAN_CITIES,
  type GlobeStageHandle,
  type MapViewMode,
  type PakistanCity,
} from "./GlobeStage";
import { Navbar } from "./Navbar";
import { AirshedPipelineSection } from "./AirshedPipelineSection";
import { CityCorridorsSection } from "./CityCorridorsSection";
import { PersonaCalendarBadge } from "./PersonaCalendarBadge";
import {
  PersonaTransitionSlash,
  type PersonaSlashHandle,
} from "./PersonaTransitionSlash";
import { SidebarCityMenu } from "./SidebarCityMenu";
import { SiteFooter } from "./SiteFooter";

gsap.registerPlugin(useGSAP, ScrollTrigger);

type HeroPhase = "orbit" | "flying" | "app" | "returning";
type FeedStatus = "loading" | "ready" | "error";
type TimeMode = "active" | "range";

const AUTO_REFRESH_MS = 30 * 60 * 1000; // 30 minutes
const AUTO_RELOAD_STORAGE_KEY = "fw_auto_reload_state";

const CONTOUR_PATHS = Array.from({ length: 5 }, (_, index) => {
  const y = 30 * index;
  return `M-60 ${160 + y} C70 ${110 + y} 105 ${225 + y} 224 ${180 + y} S365 ${88 + y} 498 ${144 + y} 615 ${215 + y} 744 ${160 + y} 872 ${84 + y} 1015 ${148 + y} 1134 ${232 + y} 1280 ${156 + y}`;
});

const ACTIVE_RECENCY_LEGEND = [
  { label: "0–3H", color: "#fde047" },
  { label: "3–6H", color: "#ff6a32" },
  { label: "6–12H", color: "#ea580c" },
  { label: "12–24H", color: "#dc2626" },
] as const;

const RANGE_DATE_PALETTE = [
  "#38bdf8",
  "#34d399",
  "#a3e635",
  "#fde047",
  "#fb923c",
  "#ff6a32",
  "#f43f5e",
  "#c084fc",
  "#facc15",
  "#fb7185",
] as const;

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

interface DateTimeRange {
  start: string;
  startTime: string;
  end: string;
  endTime: string;
}

function defaultDateRange(): DateTimeRange {
  const now = new Date();
  const end = toIsoDate(now);
  const startDate = new Date(now.getTime() - 2 * 86400000);
  return {
    start: toIsoDate(startDate),
    startTime: "00:00",
    end,
    endTime: "23:59",
  };
}

function formatPktHHMM(ms: number): string {
  const pkt = new Date(ms + 5 * 3600000);
  const hh = String(pkt.getUTCHours()).padStart(2, "0");
  const mm = String(pkt.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function getRecencyColor(ageHours: number): string {
  if (ageHours <= 3) return "#fde047";
  if (ageHours <= 6) return "#ff6a32";
  if (ageHours <= 12) return "#ea580c";
  return "#dc2626";
}

function parseUtcMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function formatShortDate(isoDate: string): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return isoDate;
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function enumerateDates(start: string, end: string): string[] {
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    return [];
  }
  const days: string[] = [];
  for (let ms = startMs; ms <= endMs && days.length < 10; ms += 86400000) {
    days.push(new Date(ms).toISOString().slice(0, 10));
  }
  return days;
}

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

export function FumeWatchExperience() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const globeRef = useRef<GlobeStageHandle | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const copyRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef<HTMLSpanElement | null>(null);
  const slashRef = useRef<PersonaSlashHandle | null>(null);
  const hasMountedRef = useRef(false);

  const [phase, setPhase] = useState<HeroPhase>("orbit");
  const [viewMode, setViewMode] = useState<MapViewMode>("2d");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [selectedCityId, setSelectedCityId] = useState<string | null>(null);
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(
    null,
  );
  const [timeMode, setTimeMode] = useState<TimeMode>("active");
  // Default to active fires within the last 12 hours; user can scrub 1..24h
  const [hoursBefore, setHoursBefore] = useState<number>(12);
  const [draftRange, setDraftRange] = useState<DateTimeRange>({
    start: "",
    startTime: "00:00",
    end: "",
    endTime: "23:59",
  });
  const [appliedRange, setAppliedRange] = useState<DateTimeRange>({
    start: "",
    startTime: "00:00",
    end: "",
    endTime: "23:59",
  });
  const [referenceNowMs, setReferenceNowMs] = useState<number>(0);
  const [feedStatus, setFeedStatus] = useState<FeedStatus>("loading");
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedData, setFeedData] = useState<ViirsHotspotsPayload | null>(null);
  const [modelCache, setModelCache] = useState<
    Record<string, FireModelsResponse>
  >({});
  const [modelLoadingId, setModelLoadingId] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const modelAbortRef = useRef<AbortController | null>(null);

  const expanded = phase === "flying" || phase === "app";
  const showMapChrome = phase === "app";

  const [reloadNonce, setReloadNonce] = useState(0);

  const todayIso = useMemo(
    () => (referenceNowMs > 0 ? toIsoDate(new Date(referenceNowMs)) : ""),
    [referenceNowMs],
  );

  const buildHotspotsApiUrl = useCallback(
    (extraParams = "") => {
      if (timeMode === "range") {
        return `/api/hotspots?startDate=${encodeURIComponent(appliedRange.start)}&startTime=${encodeURIComponent(appliedRange.startTime)}&endDate=${encodeURIComponent(appliedRange.end)}&endTime=${encodeURIComponent(appliedRange.endTime)}&v=pak50m${extraParams}`;
      }
      // Fetch 2 days from FIRMS so a full 24h rolling window is always available across UTC midnight
      return `/api/hotspots?days=2&v=pak50m${extraParams}`;
    },
    [
      timeMode,
      appliedRange.start,
      appliedRange.startTime,
      appliedRange.end,
      appliedRange.endTime,
    ],
  );

  const handleSwitchTimeMode = useCallback((nextMode: TimeMode) => {
    setTimeMode(nextMode);
    setSelectedClusterId(null);
    setFeedStatus("loading");
    setFeedError(null);
  }, []);

  const handleApplyDateRange = useCallback(() => {
    let start = draftRange.start;
    let end = draftRange.end;
    let startTime = draftRange.startTime || "00:00";
    let endTime = draftRange.endTime || "23:59";
    if (!start || !end) return;

    const sMs = Date.parse(`${start}T${startTime}:00+05:00`);
    const eMs = Date.parse(`${end}T${endTime}:59+05:00`);
    if (Number.isFinite(sMs) && Number.isFinite(eMs) && sMs > eMs) {
      [start, end] = [end, start];
      [startTime, endTime] = [endTime, startTime];
    }
    // Enforce NASA FIRMS 10-day maximum span
    const startDayMs = Date.parse(`${start}T00:00:00Z`);
    const endDayMs = Date.parse(`${end}T00:00:00Z`);
    if (endDayMs - startDayMs > 9 * 86400000) {
      start = new Date(endDayMs - 9 * 86400000).toISOString().slice(0, 10);
    }
    const nextRange: DateTimeRange = { start, startTime, end, endTime };
    setDraftRange(nextRange);
    setAppliedRange(nextRange);
    setTimeMode("range");
    setSelectedClusterId(null);
    setFeedStatus("loading");
    setFeedError(null);
    setReloadNonce((n) => n + 1);
  }, [
    draftRange.start,
    draftRange.startTime,
    draftRange.end,
    draftRange.endTime,
  ]);

  const handleRefreshFeed = useCallback(() => {
    setFeedStatus("loading");
    setFeedError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  // Fetch live Pakistan-clipped VIIRS hotspots ONLY once the user opens the full map
  useEffect(() => {
    if (!expanded) return;

    const controller = new AbortController();

    fetch(buildHotspotsApiUrl(), {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        const data = (await res.json()) as ViirsHotspotsPayload & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        return data;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        // Defensive client-side polygon clip so no out-of-Pakistan point or cluster can ever render
        const clippedHotspots = (data.hotspots ?? []).filter((h) =>
          isInsidePakistan(h.lng, h.lat),
        );
        const clippedClusters = (data.clusters ?? []).filter((c) =>
          isInsidePakistan(c.lng, c.lat),
        );
        setFeedData({
          ...data,
          totalFires: clippedClusters.length,
          totalDetections: clippedHotspots.length,
          clusters: clippedClusters,
          hotspots: clippedHotspots,
        });
        setReferenceNowMs(Date.now());
        setFeedError(null);
        setFeedStatus("ready");
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setFeedError(
          err instanceof Error ? err.message : "Failed to load VIIRS hotspots",
        );
        setFeedStatus("error");
      });

    return () => controller.abort();
  }, [expanded, buildHotspotsApiUrl, reloadNonce]);

  // Every 30 minutes, automatically query the VIIRS hotspots API for new data and reload the page
  useEffect(() => {
    const id = window.setInterval(async () => {
      try {
        await fetch(buildHotspotsApiUrl(`&auto=1&t=${Date.now()}`), {
          cache: "no-store",
        });
      } catch {
        // Proceed with page reload even if pre-fetch hit a transient network hiccup
      }
      try {
        window.sessionStorage.setItem(
          AUTO_RELOAD_STORAGE_KEY,
          JSON.stringify({
            inMap: expanded,
            cityId: selectedCityId,
            timeMode,
            hoursBefore,
            start: appliedRange.start,
            startTime: appliedRange.startTime,
            end: appliedRange.end,
            endTime: appliedRange.endTime,
          }),
        );
      } catch {
        // Ignore storage quota errors
      }
      window.location.reload();
    }, AUTO_REFRESH_MS);

    return () => window.clearInterval(id);
  }, [
    buildHotspotsApiUrl,
    expanded,
    selectedCityId,
    timeMode,
    hoursBefore,
    appliedRange.start,
    appliedRange.startTime,
    appliedRange.end,
    appliedRange.endTime,
  ]);

  // Global scroll progress bar on the navbar + subtle contour drift
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        if (progressRef.current) {
          gsap.to(progressRef.current, {
            scaleX: 1,
            ease: "none",
            scrollTrigger: {
              trigger: rootRef.current,
              start: "top top",
              end: "bottom bottom",
              scrub: 0.25,
            },
          });
        }

        if (backdropRef.current) {
          gsap.fromTo(
            "[data-contour]",
            { strokeDashoffset: 1 },
            {
              strokeDashoffset: 0,
              duration: 2.1,
              stagger: 0.14,
              ease: "power2.out",
            },
          );
          gsap.to("[data-contour-layer]", {
            x: 24,
            duration: 10,
            repeat: -1,
            yoyo: true,
            ease: "sine.inOut",
          });
        }
      });

      return () => mm.revert();
    },
    { scope: rootRef },
  );

  // Firewatch 3D masked serif title reveal + smooth exit on map flight
  useGSAP(
    () => {
      const root = copyRef.current;
      if (!root) return;

      const firstRun = !hasMountedRef.current;
      hasMountedRef.current = true;

      const mm = gsap.matchMedia();

      mm.add("(prefers-reduced-motion: reduce)", () => {
        gsap.set(root, { visibility: expanded ? "hidden" : "visible" });
      });

      mm.add("(prefers-reduced-motion: no-preference)", () => {
        if (expanded) {
          gsap
            .timeline({
              defaults: { ease: "power3.in" },
              onComplete: () => {
                gsap.set(root, { visibility: "hidden" });
              },
            })
            .to("[data-title-line]", {
              yPercent: -118,
              rotateX: 54,
              skewY: -5,
              duration: 0.65,
              stagger: 0.06,
            })
            .to(
              "[data-copy-part]",
              {
                opacity: 0,
                x: -24,
                duration: 0.5,
                stagger: 0.05,
                ease: "power2.in",
              },
              0,
            );
        } else {
          gsap.set(root, { visibility: "visible" });
          gsap
            .timeline({
              delay: firstRun ? 0.12 : 0,
              onComplete: () => {
                gsap.set(["[data-title-line]", "[data-copy-part]"], {
                  clearProps: "transform",
                });
              },
            })
            .fromTo(
              "[data-title-line]",
              { yPercent: 118, rotateX: -62, skewY: 6 },
              {
                yPercent: 0,
                rotateX: 0,
                skewY: 0,
                duration: 1.1,
                stagger: 0.11,
                ease: "power4.out",
              },
            )
            .fromTo(
              "[data-copy-part]",
              { opacity: 0, x: -20 },
              {
                opacity: 1,
                x: 0,
                duration: 0.72,
                stagger: 0.09,
                ease: "power2.out",
              },
              "-=0.68",
            );
        }
      });

      return () => mm.revert();
    },
    { scope: copyRef, dependencies: [expanded] },
  );

  const launchMap = useCallback(
    async (city?: PakistanCity | null) => {
      if (phase !== "orbit") return;
      if (window.scrollY > 4) {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
      setFeedStatus("loading");
      setFeedError(null);
      slashRef.current?.trigger(
        city ? `${city.name.toUpperCase()} // AIRSHED` : "PAKISTAN // VIIRS",
      );
      setPhase("flying");
      setDrawerOpen(true);
      setSelectedCityId(city?.id ?? null);
      setSelectedClusterId(null);
      const ok = await globeRef.current?.flyToPakistan(true, city ?? null);
      setPhase(ok ? "app" : "orbit");
    },
    [phase],
  );

  // On client mount, initialize current clock/date range and restore state after a 30-min auto-reload
  const restoredAutoReloadRef = useRef(false);
  useEffect(() => {
    if (restoredAutoReloadRef.current) return;
    restoredAutoReloadRef.current = true;

    let saved: {
      inMap?: boolean;
      cityId?: string | null;
      timeMode?: TimeMode;
      hoursBefore?: number;
      start?: string;
      startTime?: string;
      end?: string;
      endTime?: string;
    } | null = null;
    try {
      const raw = window.sessionStorage.getItem(AUTO_RELOAD_STORAGE_KEY);
      if (raw) {
        window.sessionStorage.removeItem(AUTO_RELOAD_STORAGE_KEY);
        saved = JSON.parse(raw);
      }
    } catch {
      saved = null;
    }

    const timer = window.setTimeout(() => {
      setReferenceNowMs(Date.now());
      const def = defaultDateRange();
      const restoredRange: DateTimeRange = {
        start: saved?.start || def.start,
        startTime: saved?.startTime || def.startTime,
        end: saved?.end || def.end,
        endTime: saved?.endTime || def.endTime,
      };
      setDraftRange(restoredRange);
      setAppliedRange(restoredRange);

      if (saved?.timeMode === "active" || saved?.timeMode === "range") {
        setTimeMode(saved.timeMode);
      }
      if (
        typeof saved?.hoursBefore === "number" &&
        saved.hoursBefore >= 1 &&
        saved.hoursBefore <= 24
      ) {
        setHoursBefore(Math.round(saved.hoursBefore));
      }
      if (saved?.inMap) {
        const city = saved.cityId
          ? PAKISTAN_CITIES.find((c) => c.id === saved.cityId) ?? null
          : null;
        void launchMap(city);
      }
    }, 60);

    return () => window.clearTimeout(timer);
  }, [launchMap]);

  const handleExploreHotspots = useCallback(() => {
    void launchMap(null);
  }, [launchMap]);

  const handleBackToGlobe = useCallback(async () => {
    if (phase !== "app") return;
    setPhase("returning");
    setSelectedCityId(null);
    setSelectedClusterId(null);
    setViewMode("2d");
    await globeRef.current?.returnToOrbit();
    setPhase("orbit");
  }, [phase]);

  const handleSelectCity = useCallback(
    (city: PakistanCity) => {
      if (selectedCityId === city.id) {
        setSelectedCityId(null);
        setSelectedClusterId(null);
        globeRef.current?.resetPakistan(drawerOpen);
        return;
      }
      setSelectedCityId(city.id);
      setSelectedClusterId(null);
      globeRef.current?.focusCity(city, drawerOpen);
    },
    [drawerOpen, selectedCityId],
  );

  const fetchModelsForCluster = useCallback(
    async (cluster: ClusteredFire, force = false) => {
      if (!force && modelCache[cluster.id]) {
        setModelError(null);
        setModelLoadingId(null);
        return;
      }
      modelAbortRef.current?.abort();
      const controller = new AbortController();
      modelAbortRef.current = controller;

      setModelLoadingId(cluster.id);
      setModelError(null);

      try {
        const res = await fetch("/api/fire-models", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fire_event: cluster.rawFireEvent,
            context_detections: feedData?.contextDetections ?? [],
            include_hazard: true,
            include_prediction: true,
            data_source: "NRT",
          }),
          signal: controller.signal,
          cache: "no-store",
        });
        const data = (await res.json()) as FireModelsResponse & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        if (controller.signal.aborted) return;
        setModelCache((prev) => ({ ...prev, [cluster.id]: data }));
        setModelLoadingId(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setModelError(
          err instanceof Error
            ? err.message
            : "Failed to run VIIRS hazard & prediction models",
        );
        setModelLoadingId(null);
      }
    },
    [feedData, modelCache],
  );

  const handleSelectCluster = useCallback(
    (cluster: ClusteredFire) => {
      setSelectedClusterId(cluster.id);
      setDrawerOpen(true);
      globeRef.current?.focusCluster(cluster, true);
      void fetchModelsForCluster(cluster);
    },
    [fetchModelsForCluster],
  );

  const handleClearCluster = useCallback(() => {
    modelAbortRef.current?.abort();
    setSelectedClusterId(null);
    setModelLoadingId(null);
    setModelError(null);
  }, []);

  const handleResetPakistan = useCallback(() => {
    setSelectedCityId(null);
    setSelectedClusterId(null);
    globeRef.current?.resetPakistan(drawerOpen);
  }, [drawerOpen]);

  const handleToggleViewMode = useCallback(async (next: MapViewMode) => {
    setViewMode(next);
    await globeRef.current?.setViewMode(next);
  }, []);

  const handleScrollToPipeline = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      document
        .getElementById("pipeline")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [],
  );

  const allClusters = useMemo(() => feedData?.clusters ?? [], [feedData]);
  const allHotspots = useMemo(() => feedData?.hotspots ?? [], [feedData]);
  const selectedCity = useMemo(
    () => PAKISTAN_CITIES.find((c) => c.id === selectedCityId) ?? null,
    [selectedCityId],
  );

  // Filter fires & constituent hotspots by the active hours-before slider (1..24h) or selected date range
  const {
    timeFilteredClusters,
    timeFilteredHotspots,
    clusterColors,
    hotspotColors,
    rangeDateLegend,
    latestPassAgeHours,
  } = useMemo(() => {
    const cColors: Record<string, string> = {};
    const hColors: Record<string, string> = {};

    const latestMs = parseUtcMs(feedData?.latestPassUtc);
    const latestAge =
      latestMs !== null
        ? Math.max(0, (referenceNowMs - latestMs) / 3600000)
        : null;

    if (timeMode === "active") {
      const cutoffMs = referenceNowMs - hoursBefore * 3600000;

      const filteredC = allClusters.filter((c) => {
        const ms =
          parseUtcMs(c.lastDetectionUtc) ?? parseUtcMs(c.firstDetectionUtc);
        if (ms === null) return true;
        return ms >= cutoffMs;
      });
      for (const c of filteredC) {
        const ms =
          parseUtcMs(c.lastDetectionUtc) ?? parseUtcMs(c.firstDetectionUtc);
        const ageH = ms !== null ? Math.max(0, (referenceNowMs - ms) / 3600000) : 0;
        cColors[c.id] = getRecencyColor(ageH);
      }

      const filteredH = allHotspots.filter((h) => h.acquiredMs >= cutoffMs);
      for (const h of filteredH) {
        const ageH = Math.max(0, (referenceNowMs - h.acquiredMs) / 3600000);
        hColors[h.id] = getRecencyColor(ageH);
      }

      return {
        timeFilteredClusters: filteredC,
        timeFilteredHotspots: filteredH,
        clusterColors: cColors,
        hotspotColors: hColors,
        rangeDateLegend: [] as Array<{ date: string; label: string; color: string }>,
        latestPassAgeHours: latestAge,
      };
    }

    // Date/time range mode: color-code by time slice (single day) or calendar day (multi-day)
    const rangeDays = enumerateDates(appliedRange.start, appliedRange.end);
    const legend: Array<{ date: string; label: string; color: string }> = [];

    if (rangeDays.length === 1 && appliedRange.start) {
      const sMs = Date.parse(
        `${appliedRange.start}T${appliedRange.startTime || "00:00"}:00+05:00`,
      );
      const eMs = Date.parse(
        `${appliedRange.end}T${appliedRange.endTime || "23:59"}:59+05:00`,
      );
      const bucketCount = 4;
      const totalSpan = Math.max(60000, eMs - sMs);
      const sliceColors = ["#38bdf8", "#34d399", "#fde047", "#ff6a32"];
      for (let i = 0; i < bucketCount; i++) {
        const bStart = sMs + (totalSpan * i) / bucketCount;
        const bEnd = sMs + (totalSpan * (i + 1)) / bucketCount;
        legend.push({
          date: `slice-${i}`,
          label: `${formatPktHHMM(bStart)}–${formatPktHHMM(bEnd)}`,
          color: sliceColors[i],
        });
      }
      const bucketColor = (ms: number | null) => {
        if (ms === null || !Number.isFinite(sMs)) return "#ff6a32";
        const idx = Math.min(
          bucketCount - 1,
          Math.max(0, Math.floor(((ms - sMs) / totalSpan) * bucketCount)),
        );
        return sliceColors[idx];
      };
      for (const c of allClusters) {
        const ms =
          parseUtcMs(c.lastDetectionUtc) ?? parseUtcMs(c.firstDetectionUtc);
        cColors[c.id] = bucketColor(ms);
      }
      for (const h of allHotspots) {
        hColors[h.id] = bucketColor(h.acquiredMs);
      }
    } else {
      const dayColorMap = new Map<string, string>();
      rangeDays.forEach((day, idx) => {
        const color = RANGE_DATE_PALETTE[idx % RANGE_DATE_PALETTE.length];
        dayColorMap.set(day, color);
        legend.push({ date: day, label: formatShortDate(day), color });
      });

      for (const c of allClusters) {
        const ms =
          parseUtcMs(c.lastDetectionUtc) ?? parseUtcMs(c.firstDetectionUtc);
        const pktDay =
          ms !== null
            ? new Date(ms + 5 * 3600000).toISOString().slice(0, 10)
            : (c.lastDetectionUtc || c.firstDetectionUtc || "").slice(0, 10);
        cColors[c.id] = dayColorMap.get(pktDay) ?? "#ff6a32";
      }
      for (const h of allHotspots) {
        const pktDay = new Date(h.acquiredMs + 5 * 3600000)
          .toISOString()
          .slice(0, 10);
        hColors[h.id] = dayColorMap.get(pktDay) ?? "#ff6a32";
      }
    }

    return {
      timeFilteredClusters: allClusters,
      timeFilteredHotspots: allHotspots,
      clusterColors: cColors,
      hotspotColors: hColors,
      rangeDateLegend: legend,
      latestPassAgeHours: latestAge,
    };
  }, [
    allClusters,
    allHotspots,
    timeMode,
    hoursBefore,
    referenceNowMs,
    appliedRange.start,
    appliedRange.startTime,
    appliedRange.end,
    appliedRange.endTime,
    feedData?.latestPassUtc,
  ]);

  const filteredCityCounts = useMemo(() => {
    if (!feedData) return undefined;
    const counts: Record<string, number> = {};
    for (const city of PAKISTAN_CITIES) {
      counts[city.id] = 0;
    }
    for (const c of timeFilteredClusters) {
      for (const city of PAKISTAN_CITIES) {
        if (approxDistanceKm(c.lat, c.lng, city.lat, city.lng) <= 120) {
          counts[city.id] = (counts[city.id] ?? 0) + 1;
        }
      }
    }
    return counts;
  }, [feedData, timeFilteredClusters]);

  const scopedClusters = useMemo(() => {
    if (!selectedCity) return timeFilteredClusters;
    return timeFilteredClusters.filter(
      (c) =>
        approxDistanceKm(c.lat, c.lng, selectedCity.lat, selectedCity.lng) <=
        120,
    );
  }, [timeFilteredClusters, selectedCity]);

  const scopedHotspots = useMemo(() => {
    if (!selectedCity) return timeFilteredHotspots;
    return timeFilteredHotspots.filter(
      (h) =>
        approxDistanceKm(h.lat, h.lng, selectedCity.lat, selectedCity.lng) <=
        120,
    );
  }, [timeFilteredHotspots, selectedCity]);

  const topClusters = useMemo(
    () => scopedClusters.slice(0, 15),
    [scopedClusters],
  );

  const scopedPeakFrp = useMemo(() => {
    if (!scopedClusters.length) return 0;
    return scopedClusters.reduce(
      (max, c) => (c.frpSum > max ? c.frpSum : max),
      0,
    );
  }, [scopedClusters]);

  const selectedCluster = useMemo(
    () =>
      selectedClusterId
        ? (scopedClusters.find((c) => c.id === selectedClusterId) ??
          allClusters.find((c) => c.id === selectedClusterId) ??
          null)
        : null,
    [selectedClusterId, scopedClusters, allClusters],
  );

  const activeModels = selectedCluster
    ? (modelCache[selectedCluster.id] ?? null)
    : null;
  const activePredictionGeoJson = activeModels?.predictionGeoJson ?? null;

  return (
    <div ref={rootRef} className="min-h-screen bg-[#0b0b0a] text-[#f0ece5]">
      <PersonaTransitionSlash ref={slashRef} />

      <Navbar
        inMapMode={showMapChrome}
        isBusy={phase === "flying" || phase === "returning"}
        selectedCityName={selectedCity?.name ?? null}
        viewMode={viewMode}
        drawerOpen={drawerOpen}
        progressRef={progressRef}
        onExploreMap={handleExploreHotspots}
        onBackToOverview={handleBackToGlobe}
        onChangeViewMode={handleToggleViewMode}
        onToggleDrawer={() => setDrawerOpen((prev) => !prev)}
      />

      <main>
        {/* HERO — Firewatch obsidian & ember craft + live VIIRS spinning globe */}
        <section
          id="overview"
          className="fw-hero"
          data-phase={phase}
          data-expanded={expanded}
          data-drawer-open={drawerOpen}
          aria-labelledby="fumewatch-title"
        >
          <GlobeStage
            ref={globeRef}
            slotRef={slotRef}
            showLiveHotspots={expanded}
            clusters={scopedClusters}
            hotspots={scopedHotspots}
            clusterColors={clusterColors}
            hotspotColors={hotspotColors}
            predictionGeoJson={activePredictionGeoJson}
            selectedCityId={selectedCityId}
            selectedClusterId={selectedClusterId}
            onSelectCity={handleSelectCity}
            onSelectCluster={handleSelectCluster}
          />

          <div ref={backdropRef} className="fw-backdrop" aria-hidden="true">
            <svg
              data-contour-layer
              className="fw-contours"
              viewBox="0 0 1280 420"
              preserveAspectRatio="xMidYMid slice"
            >
              <g fill="none" stroke="currentColor">
                {CONTOUR_PATHS.map((d) => (
                  <path
                    key={d}
                    data-contour
                    pathLength="1"
                    strokeDasharray="1"
                    d={d}
                  />
                ))}
              </g>
            </svg>
            <div className="fw-vignette" />
          </div>

          <div className="fw-frame">
            <div className="fw-main-grid">
              <div ref={copyRef} className="fw-copy">
                <div className="fw-kicker" data-copy-part>
                  <span className="fw-kicker-slash" aria-hidden="true" />
                  <span>VIIRS Thermal Attribution</span>
                  <span className="fw-kicker-index">/ PK</span>
                </div>

                <h1 className="fw-title" id="fumewatch-title">
                  <span className="fw-title-line">
                    <span data-title-line>Which fires are</span>
                  </span>
                  <span className="fw-title-line">
                    <span data-title-line className="fw-title-italic">
                      choking
                    </span>
                  </span>
                  <span className="fw-title-line">
                    <span data-title-line className="fw-title-signal">
                      your city?
                    </span>
                  </span>
                </h1>

                <p className="fw-description" data-copy-part>
                  Live NASA FIRMS VIIRS detections, boundary-layer wind
                  transport, and ground AQI impact across Pakistan&mdash;ranked
                  fire by fire.
                </p>

                <div className="fw-actions" data-copy-part>
                  <Button
                    text={
                      phase === "flying"
                        ? "Focusing Pakistan…"
                        : "Show Hotspots"
                    }
                    onClick={handleExploreHotspots}
                    disabled={phase !== "orbit"}
                    color="#000000"
                    textColor="#ff6a32"
                    glowColor="#ff6a32"
                    rippleColor="rgba(255, 106, 50, 0.3)"
                  />

                  <a
                    href="#pipeline"
                    onClick={handleScrollToPipeline}
                    className="fw-secondary-link"
                  >
                    <span>Explore Signal Chain</span>
                    <span aria-hidden="true">&darr;</span>
                  </a>
                </div>
              </div>

              <div ref={slotRef} className="fw-globe-slot" aria-hidden="true" />
            </div>

            <footer className="fw-hero-footer">
              <span>NASA FIRMS VIIRS &middot; NASA POWER &middot; OPENAQ</span>
              <span>SCROLL TO SCRUB SIGNAL CHAIN &darr;</span>
            </footer>
          </div>

          {/* Persona 3/4/5 floating top-right live Pakistan date & phase HUD in map mode */}
          {showMapChrome && (
            <div className="fixed top-20 right-6 z-30 hidden sm:block">
              <PersonaCalendarBadge />
            </div>
          )}

          {/* Left-docked matte obsidian sidebar with Persona halftone header & hard offset */}
          <aside
            className="fw-drawer"
            data-visible={showMapChrome && drawerOpen}
            aria-hidden={!(showMapChrome && drawerOpen)}
            aria-label="Pakistan VIIRS hotspots sidebar"
          >
            {/* Header + Time Window Controls */}
            <div className="persona-halftone flex items-center justify-between border-b border-[rgba(241,226,207,0.16)] bg-[#191715] px-4 py-3">
              <span className="font-mono text-[10px] font-bold tracking-[0.16em] text-[#f0ece5] uppercase">
                {selectedCity
                  ? `${selectedCity.name} (120 KM)`
                  : "Pakistan VIIRS"}
              </span>
              <span
                className={`cut-slant-badge px-2.5 py-0.5 font-mono text-[9px] font-bold tracking-[0.14em] uppercase ${feedStatus === "ready"
                  ? "bg-[#ff6a32] text-[#0b0b0a]"
                  : feedStatus === "error"
                    ? "bg-[#8c1d18] text-[#f0ece5]"
                    : "bg-[#f0ece5] text-[#0b0b0a]"
                  }`}
              >
                {feedStatus === "ready"
                  ? "VIIRS LIVE"
                  : feedStatus === "error"
                    ? "FEED ERR"
                    : "SYNCING"}
              </span>
            </div>

            {/* Time Mode Switcher (Active 1-24H vs Date Range) + Refresh */}
            <div className="border-b border-[rgba(241,226,207,0.12)] px-4 py-2.5">
              <div className="flex items-center justify-between">
                <div
                  className="flex items-center gap-1"
                  role="group"
                  aria-label="Time filter mode"
                >
                  <button
                    type="button"
                    onClick={() => handleSwitchTimeMode("active")}
                    className={`cursor-pointer -skew-x-12 px-2.5 py-1 font-mono text-[9px] tracking-[0.14em] uppercase transition-colors ${timeMode === "active"
                      ? "bg-[#ff6a32] text-white font-bold"
                      : "text-[#8d877f] hover:text-white"
                      }`}
                  >
                    <span className="inline-block skew-x-12">Active Now</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchTimeMode("range")}
                    className={`cursor-pointer -skew-x-12 px-2.5 py-1 font-mono text-[9px] tracking-[0.14em] uppercase transition-colors ${timeMode === "range"
                      ? "bg-[#ff6a32] text-white font-bold"
                      : "text-[#8d877f] hover:text-white"
                      }`}
                  >
                    <span className="inline-block skew-x-12">Date Range</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleRefreshFeed}
                  disabled={feedStatus === "loading"}
                  className="cursor-pointer font-mono text-[9px] font-semibold tracking-[0.14em] text-[#ff7a45] uppercase transition-colors hover:text-[#ffa078] disabled:opacity-40"
                >
                  {feedStatus === "loading" ? "Loading…" : "Refresh ↻"}
                </button>
              </div>

              {timeMode === "active" ? (
                <div className="mt-2.5 space-y-2">
                  <div className="flex items-center justify-between font-mono text-[9px] tracking-[0.12em] uppercase">
                    <span className="text-[#9a9186]">Lookback Window</span>
                    <span className="font-bold text-[#fdba74]">
                      Up to {hoursBefore}h ago
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={24}
                    step={1}
                    value={hoursBefore}
                    aria-label="Show fires up to n hours before"
                    onChange={(e) => setHoursBefore(Number(e.target.value))}
                    className="h-1.5 w-full cursor-pointer appearance-none rounded-none bg-white/15 accent-[#ff6a32]"
                  />
                  <div className="flex items-center justify-between font-mono text-[8px] text-[#756d63]">
                    <span>1H</span>
                    <span>6H</span>
                    <span>12H</span>
                    <span>18H</span>
                    <span>24H</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 font-mono text-[8px] tracking-[0.1em] text-[#9a9186] uppercase">
                    {ACTIVE_RECENCY_LEGEND.map((item) => (
                      <span
                        key={item.label}
                        className="inline-flex items-center gap-1"
                      >
                        <span
                          className="inline-block h-2 w-2 rounded-full"
                          style={{ backgroundColor: item.color }}
                        />
                        {item.label}
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="mt-2.5 space-y-2">
                  <div className="space-y-1.5">
                    <div>
                      <span className="block font-mono text-[8px] tracking-[0.12em] text-[#8d877f] uppercase">
                        From (PKT)
                      </span>
                      <div className="mt-0.5 grid grid-cols-[1fr_86px] gap-1.5">
                        <input
                          type="date"
                          aria-label="Start date"
                          value={draftRange.start}
                          max={todayIso}
                          onChange={(e) =>
                            setDraftRange((prev) => ({
                              ...prev,
                              start: e.target.value,
                            }))
                          }
                          className="w-full border border-white/15 bg-black px-1.5 py-1 font-mono text-[10px] text-white outline-none focus:border-[#ff6a32]"
                        />
                        <input
                          type="time"
                          aria-label="Start time"
                          value={draftRange.startTime}
                          onChange={(e) =>
                            setDraftRange((prev) => ({
                              ...prev,
                              startTime: e.target.value,
                            }))
                          }
                          className="w-full border border-white/15 bg-black px-1.5 py-1 font-mono text-[10px] text-white outline-none focus:border-[#ff6a32]"
                        />
                      </div>
                    </div>

                    <div>
                      <span className="block font-mono text-[8px] tracking-[0.12em] text-[#8d877f] uppercase">
                        To (PKT)
                      </span>
                      <div className="mt-0.5 grid grid-cols-[1fr_86px_auto] gap-1.5">
                        <input
                          type="date"
                          aria-label="End date"
                          value={draftRange.end}
                          max={todayIso}
                          onChange={(e) =>
                            setDraftRange((prev) => ({
                              ...prev,
                              end: e.target.value,
                            }))
                          }
                          className="w-full border border-white/15 bg-black px-1.5 py-1 font-mono text-[10px] text-white outline-none focus:border-[#ff6a32]"
                        />
                        <input
                          type="time"
                          aria-label="End time"
                          value={draftRange.endTime}
                          onChange={(e) =>
                            setDraftRange((prev) => ({
                              ...prev,
                              endTime: e.target.value,
                            }))
                          }
                          className="w-full border border-white/15 bg-black px-1.5 py-1 font-mono text-[10px] text-white outline-none focus:border-[#ff6a32]"
                        />
                        <button
                          type="button"
                          onClick={handleApplyDateRange}
                          disabled={feedStatus === "loading"}
                          className="cursor-pointer border border-[#ff6a32]/70 bg-[#ff6a32]/20 px-2.5 py-1 font-mono text-[9px] font-bold tracking-[0.12em] text-white uppercase transition-colors hover:bg-[#ff6a32] disabled:opacity-40"
                        >
                          Go
                        </button>
                      </div>
                    </div>
                  </div>
                  {rangeDateLegend.length > 0 && (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-0.5 font-mono text-[8px] tracking-[0.08em] text-[#c7beb4] uppercase">
                      {rangeDateLegend.map((item) => (
                        <span
                          key={item.date}
                          className="inline-flex items-center gap-1"
                        >
                          <span
                            className="inline-block h-2 w-2 rounded-full"
                            style={{ backgroundColor: item.color }}
                          />
                          {item.label}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Real Live VIIRS Metrics — Persona angled cutout plates in Button.jsx jet-black + ember hues */}
            <div className="persona-stripe-bg grid grid-cols-2 gap-3 border-b border-white/10 px-4 py-3.5">
              <div className="-rotate-1 border border-white/15 bg-black px-3 py-2 persona-hard-shadow-sm">
                <div className="font-mono text-[8px] font-semibold tracking-[0.16em] text-[#fdba74]/80 uppercase">
                  Clustered Fires
                </div>
                <div className="mt-0.5 font-mono text-2xl font-bold tracking-tight text-[#f0ece5]">
                  {feedStatus === "ready"
                    ? scopedClusters.length.toLocaleString()
                    : "—"}
                </div>
              </div>
              <div className="rotate-1 border border-[#fb923c]/40 bg-black px-3 py-2 persona-hard-shadow-bone">
                <div className="font-mono text-[8px] font-semibold tracking-[0.16em] text-[#fb923c] uppercase">
                  Peak Fire FRP
                </div>
                <div className="mt-0.5 font-mono text-2xl font-bold tracking-tight text-[#ff6a32]">
                  {feedStatus === "ready" && scopedPeakFrp > 0
                    ? `${scopedPeakFrp.toFixed(1)}`
                    : "—"}
                  <span className="ml-1 text-[10px] font-medium text-[#fdba74]/75">
                    MW
                  </span>
                </div>
              </div>
            </div>

            {feedError && (
              <div className="border-b border-[#8c1d18] bg-[#2a1210] px-4 py-2.5 font-mono text-[10px] text-[#f4b3aa]">
                {feedError}
              </div>
            )}

            {/* Scrollable Body: Fire Model Inspector (when a fire is selected) OR Cities + Clustered Fires */}
            <div className="flex-1 overflow-y-auto px-4 py-3">
              {selectedCluster ? (
                <FireModelInspector
                  cluster={selectedCluster}
                  models={activeModels}
                  loading={modelLoadingId === selectedCluster.id}
                  error={modelError}
                  onClose={handleClearCluster}
                  onRetry={() => void fetchModelsForCluster(selectedCluster, true)}
                />
              ) : (
                <>
                  <div className="mb-1.5 flex items-center justify-between font-mono text-[9px] tracking-[0.14em] text-[#71695f] uppercase">
                    <span>Airshed Focus</span>
                    {selectedCity ? (
                      <button
                        type="button"
                        onClick={handleResetPakistan}
                        className="cursor-pointer text-[#ff7a45] underline decoration-[#ff6a32]/40 underline-offset-2"
                      >
                        All Pakistan
                      </button>
                    ) : (
                      <span>Nearby (120km)</span>
                    )}
                  </div>

                  <SidebarCityMenu
                    selectedCityId={selectedCityId}
                    cityCounts={filteredCityCounts}
                    onSelectCity={handleSelectCity}
                  />

                  {/* Top Clustered Fires */}
                  <div className="mt-5 mb-1 flex items-center justify-between border-t border-[rgba(241,226,207,0.1)] pt-4 font-mono text-[9px] tracking-[0.14em] text-[#71695f] uppercase">
                    <span>Clustered Fire Events</span>
                    <span>Total FRP</span>
                  </div>
                  <p className="mb-2 font-mono text-[8px] tracking-[0.08em] text-[#8d877f]">
                    Click any fire for Hazard Index &amp; 12–24h spread forecast
                  </p>

                  {feedStatus === "loading" && !topClusters.length ? (
                    <p className="py-4 font-mono text-[10px] text-[#8d877f]">
                      Clustering live VIIRS detections…
                    </p>
                  ) : topClusters.length === 0 ? (
                    <div className="space-y-2 py-4 font-mono text-[10px] text-[#8d877f]">
                      <p>
                        {timeMode === "active"
                          ? `No active VIIRS fires detected within the last ${hoursBefore}h.`
                          : "No clustered VIIRS fire events in this date range."}
                      </p>
                      {timeMode === "active" &&
                        latestPassAgeHours !== null &&
                        latestPassAgeHours > hoursBefore &&
                        latestPassAgeHours <= 24 && (
                          <button
                            type="button"
                            onClick={() =>
                              setHoursBefore(
                                Math.min(24, Math.ceil(latestPassAgeHours + 0.5)),
                              )
                            }
                            className="cursor-pointer border border-[#ff6a32]/50 bg-[#ff6a32]/15 px-2.5 py-1 text-[9px] font-semibold tracking-[0.1em] text-[#fdba74] uppercase transition-colors hover:bg-[#ff6a32] hover:text-white"
                          >
                            Latest pass {latestPassAgeHours.toFixed(1)}h ago &rarr;
                            Expand to{" "}
                            {Math.min(24, Math.ceil(latestPassAgeHours + 0.5))}h
                          </button>
                        )}
                    </div>
                  ) : (
                    <ul className="divide-y divide-[rgba(241,226,207,0.08)]">
                      {topClusters.map((cluster) => {
                        const isSelected = cluster.id === selectedClusterId;
                        const dotColor = clusterColors[cluster.id] ?? "#ff6a32";
                        return (
                          <li key={cluster.id}>
                            <button
                              type="button"
                              onClick={() => handleSelectCluster(cluster)}
                              className={`flex w-full cursor-pointer items-center justify-between py-2.5 text-left transition-colors ${
                                isSelected
                                  ? "text-[#ff7a45]"
                                  : "text-[#e6dfd5] hover:text-[#ff7a45]"
                              }`}
                            >
                              <div className="min-w-0 pr-2">
                                <div className="flex items-center gap-2 font-mono text-[11px]">
                                  <span
                                    className="inline-block h-2 w-2 shrink-0 rounded-full"
                                    style={{ backgroundColor: dotColor }}
                                  />
                                  <span className="truncate">
                                    {cluster.distanceKm} km{" "}
                                    {cluster.nearestCityName}
                                  </span>
                                </div>
                                <div className="mt-0.5 truncate font-mono text-[9px] text-[#8d877f]">
                                  {cluster.fireType.replace("_", "/")} &middot;{" "}
                                  {cluster.detectionCount} det &middot;{" "}
                                  {cluster.areaKm2.toFixed(2)} km&sup2;
                                  {cluster.durationHours > 0
                                    ? ` · ${cluster.durationHours}h`
                                    : ""}
                                </div>
                              </div>
                              <div className="shrink-0 text-right font-mono">
                                <div className="text-[11px] font-semibold text-[#ff6a32]">
                                  {cluster.frpSum.toFixed(1)} MW
                                </div>
                                <div className="text-[8px] tracking-wider text-[#71695f] uppercase">
                                  Inspect &rarr;
                                </div>
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[rgba(241,226,207,0.1)] bg-[#191715] px-4 py-2.5 font-mono text-[9px] tracking-[0.12em] text-[#8d877f] uppercase">
              <span>
                {timeFilteredHotspots.length
                  ? `${timeFilteredHotspots.length} VIIRS PIXELS`
                  : "VIIRS 375M ONLY"}
              </span>
              <span className="text-[#3fb68b]">AUTO-SYNC 30M</span>
            </div>
          </aside>
        </section>

        {/* SECTION 2: Apple-style Pinned Scroll-Scrubbed Plume Stage */}
        <AirshedPipelineSection />

        {/* SECTION 3: Persona-inspired Kinetic City Corridors Launcher */}
        <CityCorridorsSection
          cityCounts={feedData?.cityCounts}
          onLaunchCity={launchMap}
        />
      </main>

      <SiteFooter />
    </div>
  );
}
