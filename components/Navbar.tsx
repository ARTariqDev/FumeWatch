"use client";

import type { MapViewMode } from "./GlobeStage";

interface NavbarProps {
  inMapMode: boolean;
  isBusy: boolean;
  selectedCityName: string | null;
  viewMode: MapViewMode;
  drawerOpen: boolean;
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
    <header className="fixed inset-x-0 top-0 z-40 border-b border-[#353D3A] bg-[#1A1E1D]">
      <div className="hazard-tape" aria-hidden="true" />

      <div className="mx-auto flex h-[61px] w-full max-w-[1280px] items-center justify-between gap-4 px-6 sm:px-10">
        {/* Left: Brand mark */}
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
          className="inline-flex items-center gap-2.5 text-[#EBECE8] no-underline"
        >
          <span
            aria-hidden="true"
            className="inline-grid h-7 w-7 place-items-center rounded-[2px] border border-[#353D3A] bg-[#222726] text-[#FF6A32]"
          >
            <svg viewBox="0 0 24 24" fill="none" width="14" height="14">
              <path
                d="M13.2 2.4c.7 4.2-3.8 5.6-2.1 9.6 1-1.4 2.3-2.3 3.6-2.8 3.6 3.1 4.9 5.7 4.1 8.9-.7 3.1-3.4 5.1-7 5.1s-6.8-2.3-6.8-5.9c0-3.1 1.4-5.4 4.1-7.7-.1 3 .5 4.2 1.8 4.8-2-4.8 2.5-7.3 2.3-12Z"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className="font-mono text-[12px] font-semibold tracking-[0.14em] text-[#EBECE8] uppercase">
            FumeWatch
          </span>
        </a>

        {/* Center: Navigation links OR map context */}
        {!inMapMode ? (
          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-8 md:flex"
          >
            <a
              href="#overview"
              onClick={scrollTo("overview")}
              className="text-[13px] font-medium text-[#9AA39F] transition-colors hover:text-[#EBECE8]"
            >
              Overview
            </a>
            <a
              href="#how-it-works"
              onClick={scrollTo("how-it-works")}
              className="text-[13px] font-medium text-[#9AA39F] transition-colors hover:text-[#EBECE8]"
            >
              Methodology
            </a>
            <a
              href="#sources"
              onClick={scrollTo("sources")}
              className="text-[13px] font-medium text-[#9AA39F] transition-colors hover:text-[#EBECE8]"
            >
              Data sources
            </a>
          </nav>
        ) : (
          <div className="hidden items-center gap-2.5 sm:flex">
            <span className="font-mono text-[11px] tracking-[0.12em] text-[#9AA39F] uppercase">
              Pakistan Airshed
            </span>
            {selectedCityName && (
              <>
                <span aria-hidden="true" className="text-[#49534F]">
                  /
                </span>
                <span className="font-mono text-[11px] font-semibold tracking-[0.12em] text-[#FF6A32] uppercase">
                  {selectedCityName}
                </span>
              </>
            )}
          </div>
        )}

        {/* Right: Crisp hairline controls */}
        {!inMapMode ? (
          <div className="flex items-center gap-4">
            <a
              href="#how-it-works"
              onClick={scrollTo("how-it-works")}
              className="text-[12px] font-medium text-[#9AA39F] transition-colors hover:text-[#EBECE8] md:hidden"
            >
              Methodology
            </a>
            <button
              type="button"
              disabled={isBusy}
              onClick={onExploreMap}
              className="inline-flex cursor-pointer items-center gap-2 rounded-[2px] border border-[#49534F] bg-[#222726] px-3.5 py-1.5 font-mono text-[11px] font-medium tracking-[0.12em] text-[#EBECE8] uppercase transition-colors hover:border-[#FF6A32] hover:text-[#FF6A32] disabled:opacity-50"
            >
              <span>{isBusy ? "Focusing…" : "Open map"}</span>
              <span aria-hidden="true">&rarr;</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <div
              className="inline-flex overflow-hidden rounded-[2px] border border-[#353D3A] bg-[#222726]"
              role="group"
              aria-label="Map angle"
            >
              <button
                type="button"
                onClick={() => onChangeViewMode("2d")}
                className={`cursor-pointer px-2.5 py-1.5 font-mono text-[10px] font-medium tracking-[0.12em] uppercase transition-colors ${
                  viewMode === "2d"
                    ? "bg-[#EBECE8] text-[#161918]"
                    : "text-[#9AA39F] hover:text-[#EBECE8]"
                }`}
              >
                2D
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode("3d")}
                className={`cursor-pointer border-l border-[#353D3A] px-2.5 py-1.5 font-mono text-[10px] font-medium tracking-[0.12em] uppercase transition-colors ${
                  viewMode === "3d"
                    ? "bg-[#EBECE8] text-[#161918]"
                    : "text-[#9AA39F] hover:text-[#EBECE8]"
                }`}
              >
                3D
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleDrawer}
              className="cursor-pointer rounded-[2px] border border-[#353D3A] bg-[#222726] px-3 py-1.5 font-mono text-[10px] font-medium tracking-[0.12em] text-[#EBECE8] uppercase transition-colors hover:border-[#FF6A32]"
            >
              {drawerOpen ? "Hide sidebar" : "Cities"}
            </button>

            <button
              type="button"
              onClick={onBackToOverview}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[2px] border border-[#FF6A32] bg-[#141716] px-3 py-1.5 font-mono text-[10px] font-medium tracking-[0.12em] text-[#FF6A32] uppercase transition-colors hover:bg-[#FF6A32] hover:text-[#141716]"
            >
              <span aria-hidden="true">&larr;</span>
              <span>Overview</span>
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
