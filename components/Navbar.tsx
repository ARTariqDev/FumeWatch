"use client";

import type { MapViewMode } from "./GlobeStage";
import { PersonaCalendarBadge } from "./PersonaCalendarBadge";

interface NavbarProps {
  inMapMode: boolean;
  isBusy: boolean;
  selectedCityName: string | null;
  viewMode: MapViewMode;
  drawerOpen: boolean;
  progressRef: React.RefObject<HTMLSpanElement | null>;
  onExploreMap: () => void;
  onBackToOverview: () => void;
  onChangeViewMode: (mode: MapViewMode) => void;
  onToggleDrawer: () => void;
}

export function Navbar({
  inMapMode,
  isBusy,
  selectedCityName,
  viewMode,
  drawerOpen,
  progressRef,
  onExploreMap,
  onBackToOverview,
  onChangeViewMode,
  onToggleDrawer,
}: NavbarProps) {
  const scrollTo = (id: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    if (inMapMode) return;
    document
      .getElementById(id)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <header className="fixed inset-x-0 top-0 z-40 h-16 border-b border-[rgba(241,226,207,0.14)] bg-[#0b0b0a]/95">
      <div className="mx-auto flex h-full w-full max-w-[1380px] items-center justify-between gap-4 px-6 sm:px-12">
        {/* Brand + Persona live PK date stamp */}
        <div className="flex items-center gap-5">
          <a
            href="#overview"
            onClick={(e) => {
              if (inMapMode) {
                e.preventDefault();
                onBackToOverview();
              } else {
                scrollTo("overview")(e);
              }
            }}
            className="group inline-flex items-center gap-3 text-[#f0ece5] no-underline"
          >
            <span
              aria-hidden="true"
              className="inline-grid h-7 w-7 place-items-center text-[#ff6a32] transition-transform duration-200 group-hover:-rotate-6 group-hover:scale-110"
            >
              <svg viewBox="0 0 32 36" fill="none" width="20" height="22">
                <path
                  d="M17.8 2.5c1.1 6.4-5.8 8.3-3.1 14.2 1.5-2.2 3.3-3.5 5.3-4.1 5.4 4.5 7.3 8.4 6.2 13.1-1 4.6-5.1 7.8-10.4 7.8S5.7 29.7 5.7 24.3c0-4.6 2.1-8 6.1-11.4-.2 4.5.7 6.3 2.7 7.1C11.5 12.8 18.3 9.2 17.8 2.5Z"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="font-sans text-[13px] font-bold tracking-[0.2em] text-[#f0ece5]">
              FUMEWATCH
            </span>
          </a>

          {!inMapMode && <PersonaCalendarBadge compact />}
        </div>

        {/* Center Nav with Persona 5 skewed parallelogram hover snap */}
        {!inMapMode ? (
          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-3 md:flex"
          >
            {[
              { id: "overview", idx: "01", label: "Orbit" },
              { id: "pipeline", idx: "02", label: "Signal Chain" },
              { id: "airsheds", idx: "03", label: "Airsheds" },
              { id: "sources", idx: "04", label: "Sources" },
            ].map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                onClick={scrollTo(item.id)}
                className="group relative inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-[10px] tracking-[0.14em] text-[#b5aca0] uppercase transition-colors hover:text-[#0b0b0a]"
              >
                <span
                  aria-hidden="true"
                  className="persona-ember-gradient pointer-events-none absolute inset-0 -z-10 -skew-x-12 scale-x-0 origin-left transition-transform duration-200 ease-out group-hover:scale-x-100"
                />
                <span className="text-[#fb923c] transition-colors group-hover:text-black font-semibold">
                  {item.idx}
                </span>
                <span className="font-medium">{item.label}</span>
              </a>
            ))}
          </nav>
        ) : (
          <div className="hidden items-center gap-3 sm:flex">
            <span className="cut-slant-badge bg-[#ff6a32] px-2.5 py-0.5 font-mono text-[9px] font-bold tracking-[0.16em] text-[#0b0b0a] uppercase">
              LIVE VIIRS
            </span>
            <span className="font-mono text-[10px] tracking-[0.16em] text-[#c4bcb1] uppercase">
              Pakistan Airshed
            </span>
            {selectedCityName && (
              <>
                <span aria-hidden="true" className="text-[#5e5850]">
                  /
                </span>
                <span className="cut-slant-badge bg-[#f0ece5] px-2 py-0.5 font-mono text-[9px] font-bold tracking-[0.14em] text-[#0b0b0a] uppercase">
                  {selectedCityName}
                </span>
              </>
            )}
          </div>
        )}

        {/* Right Controls */}
        {!inMapMode ? (
          <button
            type="button"
            disabled={isBusy}
            onClick={onExploreMap}
            className="inline-flex cursor-pointer items-center gap-2 -skew-x-10 border border-white/15 bg-black px-4 py-1.5 font-mono text-[10px] font-semibold tracking-[0.16em] text-[#ff6a32] uppercase persona-hard-shadow-sm transition-colors hover:border-[#fb923c] hover:bg-[#ea580c] hover:text-black disabled:opacity-50"
          >
            <span className="inline-flex skew-x-10 items-center gap-2">
              <span>{isBusy ? "Focusing…" : "Open Map"}</span>
              <span aria-hidden="true">&rarr;</span>
            </span>
          </button>
        ) : (
          <div className="flex items-center gap-2.5">
            <div
              className="inline-flex -skew-x-10 border border-[rgba(241,226,207,0.2)] bg-[#141311]"
              role="group"
              aria-label="Map angle"
            >
              <button
                type="button"
                onClick={() => onChangeViewMode("2d")}
                className={`cursor-pointer px-2.5 py-1.5 font-mono text-[10px] tracking-[0.14em] uppercase transition-colors ${
                  viewMode === "2d"
                    ? "bg-[#f0ece5] text-[#0b0b0a] font-bold"
                    : "text-[#9a9186] hover:text-[#f0ece5]"
                }`}
              >
                <span className="inline-block skew-x-10">2D</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode("3d")}
                className={`cursor-pointer border-l border-[rgba(241,226,207,0.16)] px-2.5 py-1.5 font-mono text-[10px] tracking-[0.14em] uppercase transition-colors ${
                  viewMode === "3d"
                    ? "bg-[#f0ece5] text-[#0b0b0a] font-bold"
                    : "text-[#9a9186] hover:text-[#f0ece5]"
                }`}
              >
                <span className="inline-block skew-x-10">3D</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleDrawer}
              className="cursor-pointer -skew-x-10 border border-[rgba(241,226,207,0.2)] bg-[#141311] px-3 py-1.5 font-mono text-[10px] tracking-[0.14em] text-[#f0ece5] uppercase transition-colors hover:border-[#ff6a32]"
            >
              <span className="inline-block skew-x-10">
                {drawerOpen ? "Hide sidebar" : "Airsheds"}
              </span>
            </button>

            <button
              type="button"
              onClick={onBackToOverview}
              className="inline-flex cursor-pointer items-center gap-1.5 -skew-x-10 border border-white/20 bg-black px-3.5 py-1.5 font-mono text-[10px] font-bold tracking-[0.14em] text-[#ff6a32] uppercase persona-hard-shadow-sm transition-colors hover:border-[#fb923c] hover:bg-[#ea580c] hover:text-black"
            >
              <span className="inline-flex skew-x-10 items-center gap-1.5">
                <span aria-hidden="true">&larr;</span>
                <span>Orbit</span>
              </span>
            </button>
          </div>
        )}
      </div>

      {/* GSAP ScrollTrigger ember telemetry progress rail */}
      <span
        ref={progressRef}
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 left-0 block h-[2px] w-full origin-left scale-x-0 bg-[#ff6a32]"
      />
    </header>
  );
}
