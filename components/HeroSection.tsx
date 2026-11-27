"use client";

import "./hero.css";
import { useCallback, useRef, useState } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import Button from "./Button";
import {
  GlobeStage,
  PAKISTAN_CITIES,
  type GlobeStageHandle,
  type MapViewMode,
  type PakistanCity,
} from "./GlobeStage";
import { Navbar } from "./Navbar";

gsap.registerPlugin(useGSAP);

type HeroPhase = "orbit" | "flying" | "app" | "returning";

const AQI_BANDS = [
  { label: "Good", color: "#3CA37A" },
  { label: "Amber", color: "#E2A63C" },
  { label: "Signal", color: "#FF6A32" },
  { label: "Severe", color: "#C94619" },
  { label: "Hazard", color: "#9E2A22" },
] as const;

export function HeroSection() {
  const globeRef = useRef<GlobeStageHandle | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const copyRef = useRef<HTMLDivElement | null>(null);
  const hasMountedRef = useRef(false);

  const [phase, setPhase] = useState<HeroPhase>("orbit");
  const [viewMode, setViewMode] = useState<MapViewMode>("2d");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [selectedCityId, setSelectedCityId] = useState<string | null>(null);

  const expanded = phase === "flying" || phase === "app";
  const showMapChrome = phase === "app";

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
              yPercent: -112,
              duration: 0.55,
              stagger: 0.06,
            })
            .to(
              "[data-copy-part]",
              {
                opacity: 0,
                y: -12,
                duration: 0.42,
                stagger: 0.05,
                ease: "power2.in",
              },
              0,
            );
        } else {
          gsap.set(root, { visibility: "visible" });
          gsap
            .timeline({
              delay: firstRun ? 0.08 : 0,
              defaults: { ease: "power3.out" },
              onComplete: () => {
                gsap.set(["[data-title-line]", "[data-copy-part]"], {
                  clearProps: "transform",
                });
              },
            })
            .fromTo(
              "[data-title-line]",
              { yPercent: 108 },
              {
                yPercent: 0,
                duration: 0.92,
                stagger: 0.1,
                ease: "power4.out",
              },
            )
            .fromTo(
              "[data-copy-part]",
              { opacity: 0, y: 14 },
              {
                opacity: 1,
                y: 0,
                duration: 0.65,
                stagger: 0.08,
              },
              "-=0.56",
            );
        }
      });

      return () => mm.revert();
    },
    { scope: copyRef, dependencies: [expanded] },
  );

  const handleExploreHotspots = useCallback(async () => {
    if (phase !== "orbit") return;
    if (window.scrollY > 4) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    setPhase("flying");
    setDrawerOpen(true);
    setSelectedCityId(null);
    const ok = await globeRef.current?.flyToPakistan(true);
    setPhase(ok ? "app" : "orbit");
  }, [phase]);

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

  const handleScrollToMethodology = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      document
        .getElementById("how-it-works")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [],
  );

  const selectedCity = PAKISTAN_CITIES.find((c) => c.id === selectedCityId);

  return (
    <>
      <Navbar
        inMapMode={showMapChrome}
        isBusy={phase === "flying" || phase === "returning"}
        selectedCityName={selectedCity?.name ?? null}
        viewMode={viewMode}
        drawerOpen={drawerOpen}
        onExploreMap={handleExploreHotspots}
        onBackToOverview={handleBackToGlobe}
        onChangeViewMode={handleToggleViewMode}
        onToggleDrawer={() => setDrawerOpen((prev) => !prev)}
      />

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
        />
        <div className="fw-paper-scrim" aria-hidden="true" />

        <div className="fw-frame">
          <div className="fw-main-grid">
            <div ref={copyRef} className="fw-copy">
              <div className="fw-kicker" data-copy-part>
                <span className="fw-kicker-rule" aria-hidden="true" />
                <span>Pakistan Airshed · Field Report</span>
              </div>

              <h1 className="fw-title" id="fumewatch-title">
                <span className="fw-title-line">
                  <span data-title-line>Which fires are</span>
                </span>
                <span className="fw-title-line">
                  <span data-title-line className="fw-title-italic">
                    choking your city?
                  </span>
                </span>
              </h1>

              <p className="fw-description" data-copy-part>
                Satellite fire detections paired with boundary-layer wind
                transport and ground AQI&mdash;ranked fire by fire across
                Pakistan.
              </p>

              <div className="fw-actions" data-copy-part>
                <Button
                  text={
                    phase === "flying" ? "Focusing Pakistan…" : "Show Hotspots"
                  }
                  onClick={handleExploreHotspots}
                  disabled={phase !== "orbit"}
                  color="#121514"
                  textColor="#ff6a32"
                  glowColor="#ff6a32"
                  rippleColor="rgba(255, 106, 50, 0.3)"
                />

                <a
                  href="#how-it-works"
                  onClick={handleScrollToMethodology}
                  className="fw-secondary-link"
                >
                  <span>How it works</span>
                  <span aria-hidden="true">&darr;</span>
                </a>
              </div>
            </div>

            <div ref={slotRef} className="fw-globe-slot" aria-hidden="true" />
          </div>

          <footer className="fw-hero-footer">
            <span>NASA FIRMS &middot; NASA POWER &middot; OPENAQ</span>
            <span>Scroll for methodology</span>
          </footer>
        </div>

        {/* Left-docked matte field-report sidebar */}
        <aside
          className="fw-drawer"
          data-visible={showMapChrome && drawerOpen}
          aria-hidden={!(showMapChrome && drawerOpen)}
          aria-label="Pakistan airshed attribution sidebar"
        >
          <div className="flex items-center justify-between border-b border-[#353D3A] bg-[#282E2C] px-4 py-3">
            <span className="font-mono text-[10px] font-medium tracking-[0.14em] text-[#EBECE8] uppercase">
              {selectedCity
                ? `${selectedCity.name} Airshed`
                : "Pakistan Airshed"}
            </span>
            <span className="font-mono text-[10px] tracking-[0.12em] text-[#9AA39F] uppercase">
              Standby
            </span>
          </div>

          <div className="grid grid-cols-2 divide-x divide-[#353D3A] border-b border-[#353D3A]">
            <div className="px-4 py-3.5">
              <div className="font-mono text-[9px] tracking-[0.14em] text-[#9AA39F] uppercase">
                City AQI
              </div>
              <div className="mt-1 font-mono text-2xl font-semibold tracking-tight text-[#EBECE8]">
                &mdash;
              </div>
            </div>
            <div className="px-4 py-3.5">
              <div className="font-mono text-[9px] tracking-[0.14em] text-[#9AA39F] uppercase">
                Top Fire Share
              </div>
              <div className="mt-1 font-mono text-2xl font-semibold tracking-tight text-[#EBECE8]">
                &mdash; %
              </div>
            </div>
          </div>

          <div className="border-b border-[#353D3A] px-4 py-3">
            <div className="flex items-center justify-between font-mono text-[9px] tracking-[0.12em] text-[#9AA39F] uppercase">
              <span>AQI Hazard Scale</span>
              <span>Clean &rarr; Hazardous</span>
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

          <div className="border-b border-[#353D3A] px-4 py-3.5">
            <h2 className="font-display text-[22px] font-bold leading-tight text-[#EBECE8]">
              {selectedCity ? selectedCity.name : "Select an airshed"}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#9AA39F]">
              {selectedCity
                ? `Focused on ${selectedCity.name}, ${selectedCity.province}. Live FIRMS hotspots and upwind plumes will populate once telemetry is wired.`
                : "Select a city below or click a signal marker on the map to inspect its upwind burn corridor."}
            </p>
            {selectedCity && (
              <button
                type="button"
                onClick={handleResetPakistan}
                className="mt-2.5 cursor-pointer font-mono text-[10px] font-medium tracking-[0.12em] text-[#FF6A32] uppercase underline decoration-[#FF6A32]/40 underline-offset-4 hover:text-[#FF8A5B]"
              >
                Reset to Pakistan
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-2.5">
            <div className="mb-1.5 flex items-center justify-between font-mono text-[9px] tracking-[0.12em] text-[#737C78] uppercase">
              <span>Monitored Cities</span>
              <span>Coordinates</span>
            </div>

            <ul className="divide-y divide-[#353D3A]/80">
              {PAKISTAN_CITIES.map((city) => {
                const active = city.id === selectedCityId;
                return (
                  <li key={city.id}>
                    <button
                      type="button"
                      onClick={() => handleSelectCity(city)}
                      className={`flex w-full cursor-pointer items-center justify-between py-2.5 text-left transition-colors ${
                        active
                          ? "font-semibold text-[#FF6A32]"
                          : "text-[#EBECE8] hover:text-[#FF6A32]"
                      }`}
                    >
                      <span className="flex items-center gap-2.5 text-[13px]">
                        <span
                          aria-hidden="true"
                          className={`inline-block h-2 w-2 rounded-[1px] ${
                            active ? "bg-[#FF6A32]" : "bg-[#7F939C]"
                          }`}
                        />
                        <span>{city.name}</span>
                      </span>
                      <span className="font-mono text-[10px] text-[#9AA39F]">
                        {city.lat.toFixed(2)}&deg;N {city.lng.toFixed(2)}&deg;E
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="flex items-center justify-between border-t border-[#353D3A] bg-[#282E2C] px-4 py-2.5 font-mono text-[10px] tracking-[0.12em] text-[#9AA39F] uppercase">
            <span>FIRMS &middot; POWER &middot; OPENAQ</span>
            <span className="text-[#3CA37A]">Ready</span>
          </div>
        </aside>
      </section>
    </>
  );
}
