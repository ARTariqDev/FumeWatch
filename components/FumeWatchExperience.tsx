"use client";

import "./hero.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { ClusteredFire, ViirsHotspotsPayload } from "@/lib/firms-viirs";
import { isInsidePakistan } from "@/lib/pakistan-geo";
import Button from "./Button";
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

const CONTOUR_PATHS = Array.from({ length: 5 }, (_, index) => {
  const y = 30 * index;
  return `M-60 ${160 + y} C70 ${110 + y} 105 ${225 + y} 224 ${180 + y} S365 ${88 + y} 498 ${144 + y} 615 ${215 + y} 744 ${160 + y} 872 ${84 + y} 1015 ${148 + y} 1134 ${232 + y} 1280 ${156 + y}`;
});

const DAY_WINDOWS = [
  { days: 1, label: "24H" },
  { days: 2, label: "48H" },
  { days: 5, label: "5D" },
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
  const [dayRange, setDayRange] = useState<number>(2);
  const [feedStatus, setFeedStatus] = useState<FeedStatus>("loading");
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedData, setFeedData] = useState<ViirsHotspotsPayload | null>(null);

  const expanded = phase === "flying" || phase === "app";
  const showMapChrome = phase === "app";

  const [reloadNonce, setReloadNonce] = useState(0);

  const handleChangeDayRange = useCallback((days: number) => {
    setFeedStatus("loading");
    setFeedError(null);
    setDayRange(days);
  }, []);

  const handleRefreshFeed = useCallback(() => {
    setFeedStatus("loading");
    setFeedError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  // Fetch live Pakistan-clipped VIIRS hotspots ONLY once the user opens the full map
  useEffect(() => {
    if (!expanded) return;

    const controller = new AbortController();

    fetch(`/api/hotspots?days=${dayRange}&v=pak50m`, {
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
  }, [expanded, dayRange, reloadNonce]);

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
      setSelectedCityId(city.id);
      setSelectedClusterId(null);
      globeRef.current?.focusCity(city, drawerOpen);
    },
    [drawerOpen],
  );

  const handleSelectCluster = useCallback(
    (cluster: ClusteredFire) => {
      setSelectedClusterId(cluster.id);
      globeRef.current?.focusCluster(cluster, drawerOpen);
    },
    [drawerOpen],
  );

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

  const scopedClusters = useMemo(() => {
    if (!selectedCity) return allClusters;
    return allClusters.filter(
      (c) =>
        approxDistanceKm(c.lat, c.lng, selectedCity.lat, selectedCity.lng) <=
        120,
    );
  }, [allClusters, selectedCity]);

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
            clusters={allClusters}
            hotspots={allHotspots}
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
                className={`cut-slant-badge px-2.5 py-0.5 font-mono text-[9px] font-bold tracking-[0.14em] uppercase ${
                  feedStatus === "ready"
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

            {/* Day Window Switcher + Refresh */}
            <div className="flex items-center justify-between border-b border-[rgba(241,226,207,0.12)] px-4 py-2">
              <div
                className="flex items-center gap-1"
                role="group"
                aria-label="Detection window"
              >
                {DAY_WINDOWS.map((win) => (
                  <button
                    key={win.days}
                    type="button"
                    onClick={() => handleChangeDayRange(win.days)}
                    className={`cursor-pointer -skew-x-12 px-2.5 py-1 font-mono text-[9px] tracking-[0.14em] uppercase transition-colors ${
                      dayRange === win.days
                        ? "bg-[#f0ece5] text-[#0b0b0a] font-bold"
                        : "text-[#8d877f] hover:text-[#f0ece5]"
                    }`}
                  >
                    <span className="inline-block skew-x-12">{win.label}</span>
                  </button>
                ))}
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

            {/* Scrollable Body: Monitored Cities + Top Live VIIRS Detections */}
            <div className="flex-1 overflow-y-auto px-4 py-3">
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
                cityCounts={feedData?.cityCounts}
                onSelectCity={handleSelectCity}
              />

              {/* Top Clustered Fires */}
              <div className="mt-5 mb-2 flex items-center justify-between border-t border-[rgba(241,226,207,0.1)] pt-4 font-mono text-[9px] tracking-[0.14em] text-[#71695f] uppercase">
                <span>Clustered Fire Events</span>
                <span>Total FRP</span>
              </div>

              {feedStatus === "loading" && !topClusters.length ? (
                <p className="py-4 font-mono text-[10px] text-[#8d877f]">
                  Clustering live VIIRS detections…
                </p>
              ) : topClusters.length === 0 ? (
                <p className="py-4 font-mono text-[10px] text-[#8d877f]">
                  No clustered VIIRS fire events in this window.
                </p>
              ) : (
                <ul className="divide-y divide-[rgba(241,226,207,0.08)]">
                  {topClusters.map((cluster) => {
                    const isSelected = cluster.id === selectedClusterId;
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
                              <span className="font-semibold text-[#fdba74]">
                                #{cluster.fireNumber}
                              </span>
                              <span className="truncate">
                                {cluster.distanceKm} km {cluster.nearestCityName}
                              </span>
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[9px] text-[#8d877f]">
                              {cluster.detectionCount} det &middot;{" "}
                              {cluster.passCount} pass &middot;{" "}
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
                              Peak {cluster.peakFrp.toFixed(0)}
                            </div>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[rgba(241,226,207,0.1)] bg-[#191715] px-4 py-2.5 font-mono text-[9px] tracking-[0.12em] text-[#8d877f] uppercase">
              <span>
                {feedData?.totalDetections
                  ? `${feedData.totalDetections} VIIRS PIXELS`
                  : "VIIRS 375M ONLY"}
              </span>
              <span className="text-[#3fb68b]">
                {feedData?.trackerSource === "fire-watch-api"
                  ? "TRACKER API"
                  : "1.5KM / 36H CLUSTER"}
              </span>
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
