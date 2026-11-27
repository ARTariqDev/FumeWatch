"use client";

import "./hero.css";
import { useCallback, useRef, useState } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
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
import { SiteFooter } from "./SiteFooter";

gsap.registerPlugin(useGSAP, ScrollTrigger);

type HeroPhase = "orbit" | "flying" | "app" | "returning";

const CONTOUR_PATHS = Array.from({ length: 5 }, (_, index) => {
  const y = 30 * index;
  return `M-60 ${160 + y} C70 ${110 + y} 105 ${225 + y} 224 ${180 + y} S365 ${88 + y} 498 ${144 + y} 615 ${215 + y} 744 ${160 + y} 872 ${84 + y} 1015 ${148 + y} 1134 ${232 + y} 1280 ${156 + y}`;
});

const AQI_BANDS = [
  { label: "Good", color: "#3FB68B" },
  { label: "Amber", color: "#F2B544" },
  { label: "Ember", color: "#FF6A32" },
  { label: "Severe", color: "#E04224" },
  { label: "Hazard", color: "#8C1D18" },
] as const;

export function FumeWatchExperience() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const globeRef = useRef<GlobeStageHandle | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const copyRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef<HTMLSpanElement | null>(null);
  const hasMountedRef = useRef(false);

  const [phase, setPhase] = useState<HeroPhase>("orbit");
  const [viewMode, setViewMode] = useState<MapViewMode>("2d");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [selectedCityId, setSelectedCityId] = useState<string | null>(null);
  const [orbitLng, setOrbitLng] = useState(66);

  const expanded = phase === "flying" || phase === "app";
  const showMapChrome = phase === "app";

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
      setPhase("flying");
      setDrawerOpen(true);
      setSelectedCityId(city?.id ?? null);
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
    setViewMode("2d");
    await globeRef.current?.returnToOrbit();
    setPhase("orbit");
  }, [phase]);

  const handleSelectCity = useCallback(
    (city: PakistanCity) => {
      setSelectedCityId(city.id);
      globeRef.current?.focusCity(city, drawerOpen);
    },
    [drawerOpen],
  );

  const handleResetPakistan = useCallback(() => {
    setSelectedCityId(null);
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

  const selectedCity = PAKISTAN_CITIES.find((c) => c.id === selectedCityId);
  const formattedLng = `${Math.abs(orbitLng).toFixed(1)}°${orbitLng >= 0 ? "E" : "W"}`;

  return (
    <div ref={rootRef} className="min-h-screen bg-[#0b0b0a] text-[#f0ece5]">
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
        {/* HERO — Firewatch obsidian & ember craft + spinning globe */}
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
            selectedCityId={selectedCityId}
            onSelectCity={handleSelectCity}
            onOrbitLngChange={setOrbitLng}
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
                  <span>Thermal Attribution</span>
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
                  Satellite fire detections, boundary-layer wind transport, and
                  ground AQI impact across Pakistan&mdash;ranked fire by fire.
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

              <div ref={slotRef} className="fw-globe-slot">
                {/* Live orbital coordinate telemetry plate */}
                <div className="fw-telemetry-plate cut-corner-tr">
                  <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#ff6a32]" />
                  <div>
                    <div className="text-[8px] tracking-[0.16em] text-[#8d877f] uppercase">
                      ORBITAL TRACK
                    </div>
                    <div className="mt-0.5 text-[11px] tracking-[0.12em] text-[#f0ece5]">
                      18.0&deg;N &middot; {formattedLng}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <footer className="fw-hero-footer">
              <span>NASA FIRMS &middot; NASA POWER &middot; OPENAQ</span>
              <span>SCROLL TO SCRUB SIGNAL CHAIN &darr;</span>
            </footer>
          </div>

          {/* Left-docked matte obsidian sidebar in map mode */}
          <aside
            className="fw-drawer cut-corner-br"
            data-visible={showMapChrome && drawerOpen}
            aria-hidden={!(showMapChrome && drawerOpen)}
            aria-label="Pakistan airshed attribution sidebar"
          >
            <div className="flex items-center justify-between border-b border-[rgba(241,226,207,0.12)] bg-[#191715] px-4 py-3">
              <span className="font-mono text-[10px] font-semibold tracking-[0.16em] text-[#f0ece5] uppercase">
                {selectedCity
                  ? `${selectedCity.name} Airshed`
                  : "Pakistan Airshed"}
              </span>
              <span className="cut-slant-badge bg-[#ff6a32]/15 px-2 py-0.5 font-mono text-[9px] tracking-[0.14em] text-[#ff7a45] uppercase">
                Standby
              </span>
            </div>

            <div className="grid grid-cols-2 divide-x divide-[rgba(241,226,207,0.1)] border-b border-[rgba(241,226,207,0.1)]">
              <div className="px-4 py-3.5">
                <div className="font-mono text-[9px] tracking-[0.14em] text-[#8d877f] uppercase">
                  City AQI
                </div>
                <div className="mt-1 font-mono text-2xl font-medium tracking-tight text-[#f0ece5]">
                  &mdash;
                </div>
              </div>
              <div className="px-4 py-3.5">
                <div className="font-mono text-[9px] tracking-[0.14em] text-[#8d877f] uppercase">
                  Top Fire Share
                </div>
                <div className="mt-1 font-mono text-2xl font-medium tracking-tight text-[#f0ece5]">
                  &mdash; %
                </div>
              </div>
            </div>

            <div className="border-b border-[rgba(241,226,207,0.1)] px-4 py-3">
              <div className="flex items-center justify-between font-mono text-[9px] tracking-[0.12em] text-[#8d877f] uppercase">
                <span>AQI Hazard Scale</span>
                <span>Clean &rarr; Severe</span>
              </div>
              <div className="mt-2 grid grid-cols-5 gap-1" aria-hidden="true">
                {AQI_BANDS.map((band) => (
                  <span
                    key={band.label}
                    className="block h-1.5"
                    style={{ backgroundColor: band.color }}
                  />
                ))}
              </div>
            </div>

            <div className="border-b border-[rgba(241,226,207,0.1)] px-4 py-3.5">
              <h2 className="font-display text-[28px] leading-tight text-[#f0ece5]">
                {selectedCity ? selectedCity.name : "Select an airshed"}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#9a9186]">
                {selectedCity
                  ? `${selectedCity.corridor}. Live FIRMS hotspots and upwind plumes will populate once telemetry connects.`
                  : "Pick a monitored city below or click a point on the map to inspect its upwind burn corridor."}
              </p>
              {selectedCity && (
                <button
                  type="button"
                  onClick={handleResetPakistan}
                  className="mt-2.5 cursor-pointer font-mono text-[10px] tracking-[0.14em] text-[#ff7a45] uppercase underline decoration-[#ff6a32]/40 underline-offset-4 hover:text-[#ff9c70]"
                >
                  Reset to Pakistan
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-2.5">
              <div className="mb-1.5 flex items-center justify-between font-mono text-[9px] tracking-[0.14em] text-[#71695f] uppercase">
                <span>Monitored Cities</span>
                <span>Coords</span>
              </div>

              <ul className="divide-y divide-[rgba(241,226,207,0.08)]">
                {PAKISTAN_CITIES.map((city) => {
                  const active = city.id === selectedCityId;
                  return (
                    <li key={city.id}>
                      <button
                        type="button"
                        onClick={() => handleSelectCity(city)}
                        className={`flex w-full cursor-pointer items-center justify-between py-2.5 text-left transition-colors ${
                          active
                            ? "font-semibold text-[#ff7a45]"
                            : "text-[#d9d2c7] hover:text-[#ff7a45]"
                        }`}
                      >
                        <span className="flex items-center gap-2.5 text-[13px]">
                          <span className="font-mono text-[9px] text-[#71695f]">
                            {city.code}
                          </span>
                          <span>{city.name}</span>
                        </span>
                        <span className="font-mono text-[10px] text-[#8d877f]">
                          {city.lat.toFixed(2)}&deg;N {city.lng.toFixed(2)}&deg;E
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="flex items-center justify-between border-t border-[rgba(241,226,207,0.1)] bg-[#191715] px-4 py-2.5 font-mono text-[9px] tracking-[0.14em] text-[#8d877f] uppercase">
              <span>FIRMS &middot; POWER &middot; OPENAQ</span>
              <span className="text-[#3fb68b]">Ready</span>
            </div>
          </aside>
        </section>

        {/* SECTION 2: Apple-style Pinned Scroll-Scrubbed Plume Stage */}
        <AirshedPipelineSection />

        {/* SECTION 3: Persona-inspired Kinetic City Corridors Launcher */}
        <CityCorridorsSection onLaunchCity={launchMap} />
      </main>

      <SiteFooter />
    </div>
  );
}
