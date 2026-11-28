"use client";

import { useRef, useState } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(useGSAP, ScrollTrigger);

const CHAPTERS = [
  {
    index: "01",
    tag: "DETECT",
    title: "Orbital infrared locks onto heat.",
    copy: "VIIRS 375m thermal passes from NOAA-20 and Suomi-NPP sweep the Indus Basin, separating active open fires from ambient ground heat.",
    source: "NASA FIRMS · VIIRS 375M",
  },
  {
    index: "02",
    tag: "TRANSPORT",
    title: "Wind turns burns into plumes.",
    copy: "Boundary-layer wind vectors trace how smoke drifts downwind across Punjab plains toward dense urban corridors.",
    source: "NASA POWER · 10M & 50M WIND FIELDS",
  },
  {
    index: "03",
    tag: "ATTRIBUTE",
    title: "Ranked fire by fire, not guesswork.",
    copy: "Plume alignment, distance decay, and radiative power combine with OpenAQ stations to attribute each city's smog burden.",
    source: "OPENAQ · GROUND AQI ATTRIBUTION",
  },
] as const;

const HOTSPOTS = [
  { id: "h1", x: 162, y: 122, r: 5.5, label: "31.78°N" },
  { id: "h2", x: 210, y: 94, r: 4.5, label: "32.04°N" },
  { id: "h3", x: 186, y: 186, r: 4.2, label: "31.46°N" },
  { id: "h4", x: 128, y: 232, r: 3.8, label: "30.81°N" },
  { id: "h5", x: 244, y: 138, r: 3.6, label: "31.61°N" },
];

export function AirshedPipelineSection() {
  const sectionRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [activeStage, setActiveStage] = useState(0);

  useGSAP(
    () => {
      const section = sectionRef.current;
      const stage = stageRef.current;
      if (!section || !stage) return;

      const mm = gsap.matchMedia();

      // Desktop pinned Apple-style scroll-scrubbed choreography
      mm.add(
        "(min-width: 960px) and (prefers-reduced-motion: no-preference)",
        () => {
          // Initial states before scrub begins
          gsap.set("[data-swath]", { xPercent: -120, opacity: 0.9 });
          gsap.set("[data-hotspot]", { scale: 0, transformOrigin: "center" });
          gsap.set("[data-hotspot-ring]", {
            scale: 0.3,
            opacity: 0,
            transformOrigin: "center",
          });
          gsap.set("[data-plume-path]", { strokeDashoffset: 1 });
          gsap.set("[data-plume-cone]", { opacity: 0, scale: 0.85, transformOrigin: "left center" });
          gsap.set("[data-city-lock]", { opacity: 0.25, scale: 0.88, transformOrigin: "center" });
          gsap.set("[data-attr-card]", { opacity: 0, y: 20 });
          gsap.set("[data-attr-bar]", { scaleX: 0, transformOrigin: "left center" });

          const tl = gsap.timeline({
            defaults: { ease: "none" },
            scrollTrigger: {
              trigger: section,
              start: "top top",
              end: "+=2100",
              pin: stage,
              scrub: 0.75,
              anticipatePin: 1,
              onUpdate: (self) => {
                const p = self.progress;
                const next = p < 0.34 ? 0 : p < 0.68 ? 1 : 2;
                setActiveStage((prev) => (prev === next ? prev : next));
              },
            },
          });

          // Stage 01: Satellite swath sweeps across basin & lights up thermal fires
          tl.addLabel("detect", 0)
            .to("[data-swath]", { xPercent: 140, duration: 1.0 }, "detect")
            .to(
              "[data-hotspot]",
              { scale: 1, stagger: 0.08, duration: 0.35, ease: "back.out(2)" },
              "detect+=0.18",
            )
            .to(
              "[data-hotspot-ring]",
              { scale: 1.35, opacity: 0.55, stagger: 0.08, duration: 0.45 },
              "detect+=0.24",
            )
            .to(
              "[data-stage-progress]",
              { scaleY: 0.33, duration: 0.9 },
              "detect",
            );

          // Stage 02: Boundary-layer wind vectors & smoke cones draw downwind
          tl.addLabel("transport", 1.05)
            .to(
              "[data-plume-path]",
              { strokeDashoffset: 0, stagger: 0.1, duration: 0.85 },
              "transport",
            )
            .to(
              "[data-plume-cone]",
              { opacity: 1, scale: 1, stagger: 0.1, duration: 0.7 },
              "transport+=0.15",
            )
            .to(
              "[data-city-lock]",
              { opacity: 1, scale: 1, duration: 0.55, ease: "power2.out" },
              "transport+=0.45",
            )
            .to(
              "[data-stage-progress]",
              { scaleY: 0.67, duration: 0.9 },
              "transport",
            );

          // Stage 03: Attribution telemetry bars lock onto downwind airshed
          tl.addLabel("attribute", 2.05)
            .to(
              "[data-attr-card]",
              { opacity: 1, y: 0, stagger: 0.12, duration: 0.65, ease: "power2.out" },
              "attribute",
            )
            .to(
              "[data-attr-bar]",
              { scaleX: 1, stagger: 0.1, duration: 0.6, ease: "power2.out" },
              "attribute+=0.2",
            )
            .to(
              "[data-stage-progress]",
              { scaleY: 1, duration: 0.8 },
              "attribute",
            );
        },
      );

      // Mobile / reduced motion: clean unpinned entrance reveal
      mm.add(
        "(max-width: 959px), (prefers-reduced-motion: reduce)",
        () => {
          gsap.set("[data-swath]", { opacity: 0 });
          gsap.set("[data-plume-path]", { strokeDashoffset: 0 });
          gsap.set("[data-attr-bar]", { scaleX: 1 });
        },
      );

      return () => mm.revert();
    },
    { scope: sectionRef },
  );

  const current = CHAPTERS[activeStage];

  return (
    <section
      ref={sectionRef}
      id="pipeline"
      aria-labelledby="pipeline-heading"
      className="relative border-t border-[rgba(241,226,207,0.12)] bg-[#0b0b0a]"
    >
      <div
        ref={stageRef}
        className="flex min-h-svh w-full items-center py-20 lg:py-0"
      >
        <div className="mx-auto w-full max-w-[1380px] px-6 sm:px-12">
          {/* Header strip */}
          <div className="mb-10 flex flex-wrap items-end justify-between gap-4 border-b border-[rgba(241,226,207,0.1)] pb-6">
            <div>
              <p className="font-mono text-[10px] tracking-[0.2em] text-[#ff6a32] uppercase">
                Signal Chain &middot; Scroll to scrub
              </p>
              <h2
                id="pipeline-heading"
                className="mt-2 font-display text-4xl leading-none tracking-[-0.02em] text-[#f0ece5] sm:text-5xl"
              >
                How smoke becomes{" "}
                <span className="italic text-[#ff7745]">attributable.</span>
              </h2>
            </div>

            <div className="flex items-center gap-3 font-mono text-[10px] tracking-[0.16em] text-[#8d877f] uppercase">
              <span className="-rotate-2 border border-white/15 bg-black px-3 py-1 font-bold text-[#ff6a32] persona-hard-shadow-sm">
                {current.index} {"//"} {current.tag}
              </span>
              <span className="hidden sm:inline">{current.source}</span>
            </div>
          </div>

          <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
            {/* Left: Persona-inspired skewed chapter rail + narrative */}
            <div className="relative pl-6 lg:col-span-5">
              {/* Vertical progress track */}
              <div
                aria-hidden="true"
                className="absolute top-1 bottom-1 left-0 w-[2px] bg-[rgba(241,226,207,0.12)]"
              >
                <span
                  data-stage-progress
                  className="block h-full w-full origin-top scale-y-[0.33] bg-[#ff6a32]"
                />
              </div>

              <div className="space-y-6">
                {CHAPTERS.map((chapter, idx) => {
                  const isActive = idx === activeStage;
                  return (
                    <div
                      key={chapter.index}
                      onClick={() => setActiveStage(idx)}
                      className={`cursor-pointer border-b border-[rgba(241,226,207,0.08)] pb-5 transition-opacity duration-300 last:border-b-0 ${
                        isActive ? "opacity-100" : "opacity-45 hover:opacity-75"
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <span
                          className={`cut-slant-badge inline-block px-2 py-0.5 font-mono text-[10px] font-semibold tracking-[0.14em] transition-colors ${
                            isActive
                              ? "bg-[#ff6a32] text-[#0b0b0a]"
                              : "bg-[#1a1816] text-[#9a9186]"
                          }`}
                        >
                          {chapter.index}
                        </span>
                        <span className="font-mono text-[10px] tracking-[0.18em] text-[#c9c0b5] uppercase">
                          {chapter.tag}
                        </span>
                      </div>

                      <h3 className="mt-2.5 font-display text-[30px] leading-[1.06] text-[#f0ece5]">
                        {chapter.title}
                      </h3>
                      <p className="mt-2 text-[14px] leading-relaxed text-[#9a9186]">
                        {chapter.copy}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right: Scroll-scrubbed Indus Basin Orbital Radar & Plume Stage */}
            <div className="lg:col-span-7">
              <div className="relative overflow-hidden border border-white/15 bg-black persona-hard-shadow">
                {/* Top technical bar */}
                <div className="persona-halftone flex items-center justify-between border-b border-white/10 bg-[#0a0808] px-4 py-2.5 font-mono text-[9px] tracking-[0.16em] text-[#fb923c] uppercase">
                  <span>INDUS BASIN TELEMETRY STAGE</span>
                  <span className="text-[#ff7a45]">
                    {current.index} · {current.tag}
                  </span>
                </div>

                {/* Animated SVG stage */}
                <div className="relative aspect-[16/10] w-full overflow-hidden bg-[#0e0d0c]">
                  {/* Satellite orbital sweep beam */}
                  <div
                    data-swath
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 z-10 w-1/3 -skew-x-12 bg-gradient-to-r from-transparent via-[#ff6a32]/20 to-transparent"
                  >
                    <div className="h-full w-[1.5px] bg-[#ff6a32]/75 ml-auto" />
                  </div>

                  <svg
                    viewBox="0 0 640 400"
                    className="h-full w-full"
                    role="img"
                    aria-label="Scroll-driven diagram showing satellite fire detection, wind plume transport, and city smog attribution across Punjab"
                  >
                    <defs>
                      <radialGradient id="ember-halo" cx="50%" cy="50%" r="50%">
                        <stop offset="0%" stopColor="#ff6a32" stopOpacity="0.6" />
                        <stop offset="100%" stopColor="#ff6a32" stopOpacity="0" />
                      </radialGradient>
                      <linearGradient id="plume-grad" x1="0%" y1="0%" x2="100%" y2="0%">
                        <stop offset="0%" stopColor="#ff6a32" stopOpacity="0.34" />
                        <stop offset="100%" stopColor="#f2b544" stopOpacity="0.06" />
                      </linearGradient>
                    </defs>

                    {/* Precision graticule */}
                    <g stroke="rgba(241,226,207,0.06)" strokeWidth="0.8">
                      <line x1="0" y1="80" x2="640" y2="80" />
                      <line x1="0" y1="160" x2="640" y2="160" />
                      <line x1="0" y1="240" x2="640" y2="240" />
                      <line x1="0" y1="320" x2="640" y2="320" />
                      <line x1="128" y1="0" x2="128" y2="400" />
                      <line x1="256" y1="0" x2="256" y2="400" />
                      <line x1="384" y1="0" x2="384" y2="400" />
                      <line x1="512" y1="0" x2="512" y2="400" />
                    </g>

                    {/* River basin contour lines */}
                    <path
                      d="M 28 340 Q 175 268 320 205 T 612 72"
                      fill="none"
                      stroke="rgba(241,226,207,0.14)"
                      strokeWidth="1.2"
                      strokeDasharray="4 6"
                    />
                    <path
                      d="M 10 248 Q 160 176 305 130 T 580 28"
                      fill="none"
                      stroke="rgba(241,226,207,0.09)"
                      strokeWidth="1"
                    />

                    {/* Stage 02: Smoke dispersion cones */}
                    <path
                      data-plume-cone
                      d="M 162 122 L 456 176 L 440 236 L 154 146 Z"
                      fill="url(#plume-grad)"
                    />
                    <path
                      data-plume-cone
                      d="M 210 94 L 460 170 L 444 210 L 198 114 Z"
                      fill="url(#plume-grad)"
                    />
                    <path
                      data-plume-cone
                      d="M 186 186 L 450 200 L 438 238 L 178 206 Z"
                      fill="url(#plume-grad)"
                    />

                    {/* Stage 02: Wind transport vector trajectories */}
                    <path
                      data-plume-path
                      pathLength="1"
                      strokeDasharray="1"
                      d="M 162 122 Q 305 144 446 196"
                      fill="none"
                      stroke="#f2b544"
                      strokeWidth="1.8"
                    />
                    <path
                      data-plume-path
                      pathLength="1"
                      strokeDasharray="1"
                      d="M 210 94 Q 332 128 448 188"
                      fill="none"
                      stroke="#ff7a45"
                      strokeWidth="1.6"
                    />
                    <path
                      data-plume-path
                      pathLength="1"
                      strokeDasharray="1"
                      d="M 186 186 Q 312 198 442 204"
                      fill="none"
                      stroke="#f2b544"
                      strokeWidth="1.4"
                    />
                    <path
                      data-plume-path
                      pathLength="1"
                      strokeDasharray="1"
                      d="M 128 232 Q 280 232 440 212"
                      fill="none"
                      stroke="rgba(242,181,68,0.65)"
                      strokeWidth="1.2"
                    />

                    {/* Stage 01: Thermal fire hotspots */}
                    {HOTSPOTS.map((spot) => (
                      <g key={spot.id}>
                        <circle
                          data-hotspot-ring
                          cx={spot.x}
                          cy={spot.y}
                          r={spot.r * 4.2}
                          fill="url(#ember-halo)"
                        />
                        <circle
                          data-hotspot-ring
                          cx={spot.x}
                          cy={spot.y}
                          r={spot.r * 2.5}
                          fill="none"
                          stroke="#ff6a32"
                          strokeWidth="0.9"
                          strokeOpacity="0.65"
                        />
                        <circle
                          data-hotspot
                          cx={spot.x}
                          cy={spot.y}
                          r={spot.r}
                          fill="#ff6a32"
                        />
                        <circle
                          data-hotspot
                          cx={spot.x}
                          cy={spot.y}
                          r={2}
                          fill="#f0ece5"
                        />
                        <text
                          data-hotspot
                          x={spot.x - 18}
                          y={spot.y - 14}
                          fill="#c9c0b5"
                          fontSize="8.5"
                          fontFamily="var(--font-mono-code), monospace"
                        >
                          {spot.label}
                        </text>
                      </g>
                    ))}

                    {/* Downwind target airshed lock: Lahore */}
                    <g data-city-lock transform="translate(460, 200)">
                      <polygon
                        points="0,-24 21,-12 21,12 0,24 -21,12 -21,-12"
                        fill="rgba(255,106,50,0.12)"
                        stroke="#ff6a32"
                        strokeWidth="1.4"
                      />
                      <circle cx="0" cy="0" r="4" fill="#f0ece5" />
                      <text
                        x="30"
                        y="-4"
                        fill="#f0ece5"
                        fontSize="11"
                        fontWeight="600"
                        fontFamily="var(--font-mono-code), monospace"
                        letterSpacing="0.14em"
                      >
                        LAHORE
                      </text>
                      <text
                        x="30"
                        y="11"
                        fill="#ff7a45"
                        fontSize="9"
                        fontFamily="var(--font-mono-code), monospace"
                        letterSpacing="0.1em"
                      >
                        DOWNWIND AIRSHED
                      </text>
                    </g>

                    {/* Clean reference node */}
                    <g transform="translate(445, 76)">
                      <circle
                        cx="0"
                        cy="0"
                        r="8"
                        fill="rgba(63,182,139,0.16)"
                        stroke="#3fb68b"
                        strokeWidth="1"
                      />
                      <circle cx="0" cy="0" r="2.5" fill="#3fb68b" />
                      <text
                        x="14"
                        y="3"
                        fill="#8d877f"
                        fontSize="8.5"
                        fontFamily="var(--font-mono-code), monospace"
                      >
                        ISLAMABAD · UPWIND
                      </text>
                    </g>
                  </svg>

                  {/* Stage 03: Persona-cut floating attribution telemetry bar at bottom */}
                  <div className="pointer-events-none absolute right-4 bottom-4 left-4 grid grid-cols-3 gap-2.5">
                    {[
                      { label: "SHEIKHUPURA NW", pct: "w-[74%]", tag: "PRIMARY PLUME" },
                      { label: "HAFIZABAD PLAIN", pct: "w-[52%]", tag: "SECONDARY" },
                      { label: "NANKANA EAST", pct: "w-[36%]", tag: "CONTRIB" },
                    ].map((row) => (
                      <div
                        key={row.label}
                        data-attr-card
                        className="border border-[rgba(241,226,207,0.16)] bg-[#0b0b0a]/92 px-3 py-2"
                      >
                        <div className="flex items-center justify-between font-mono text-[8px] tracking-[0.12em] text-[#9a9186]">
                          <span className="truncate">{row.label}</span>
                        </div>
                        <div className="mt-1.5 h-[3px] w-full bg-[rgba(241,226,207,0.12)]">
                          <div
                            data-attr-bar
                            className={`h-full ${row.pct} bg-[#ff6a32]`}
                          />
                        </div>
                        <div className="mt-1 font-mono text-[8px] tracking-[0.1em] text-[#ff7a45]">
                          {row.tag}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
