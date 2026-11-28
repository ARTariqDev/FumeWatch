"use client";

import { useRef } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { PAKISTAN_CITIES, type PakistanCity } from "./GlobeStage";

gsap.registerPlugin(useGSAP, ScrollTrigger);

interface CityCorridorsSectionProps {
  cityCounts?: Record<string, number>;
  onLaunchCity: (city: PakistanCity) => void;
}

export function CityCorridorsSection({
  cityCounts,
  onLaunchCity,
}: CityCorridorsSectionProps) {
  const sectionRef = useRef<HTMLElement | null>(null);

  const { contextSafe } = useGSAP(
    () => {
      const mm = gsap.matchMedia();

      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.from("[data-city-row]", {
          opacity: 0,
          x: -24,
          duration: 0.6,
          stagger: 0.07,
          ease: "power3.out",
          scrollTrigger: {
            trigger: sectionRef.current,
            start: "top 78%",
            once: true,
          },
        });
      });

      return () => mm.revert();
    },
    { scope: sectionRef },
  );

  const handleEnter = contextSafe((el: HTMLButtonElement) => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const lead = el.querySelector("[data-row-lead]");
    const slash = el.querySelector("[data-row-slash]");
    const name = el.querySelector("[data-row-name]");
    const badge = el.querySelector("[data-row-badge]");
    const arrow = el.querySelector("[data-row-arrow]");

    gsap.to(lead, {
      scaleX: 1,
      duration: 0.24,
      ease: "power3.out",
      overwrite: "auto",
    });
    gsap.to(slash, {
      scaleX: 1,
      duration: 0.34,
      delay: 0.04,
      ease: "power3.out",
      overwrite: "auto",
    });
    gsap.to(name, {
      x: 16,
      skewX: -8,
      scale: 1.03,
      color: "#0b0b0a",
      duration: 0.26,
      ease: "back.out(2)",
      overwrite: "auto",
    });
    gsap.to(badge, {
      backgroundColor: "#0b0b0a",
      color: "#ff6a32",
      rotation: -5,
      duration: 0.2,
      overwrite: "auto",
    });
    gsap.to(arrow, {
      x: 8,
      color: "#0b0b0a",
      duration: 0.22,
      ease: "power2.out",
      overwrite: "auto",
    });
  });

  const handleLeave = contextSafe((el: HTMLButtonElement) => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const lead = el.querySelector("[data-row-lead]");
    const slash = el.querySelector("[data-row-slash]");
    const name = el.querySelector("[data-row-name]");
    const badge = el.querySelector("[data-row-badge]");
    const arrow = el.querySelector("[data-row-arrow]");

    gsap.to(slash, {
      scaleX: 0,
      duration: 0.24,
      ease: "power3.inOut",
      overwrite: "auto",
    });
    gsap.to(lead, {
      scaleX: 0,
      duration: 0.3,
      delay: 0.03,
      ease: "power3.inOut",
      overwrite: "auto",
    });
    gsap.to(name, {
      x: 0,
      skewX: 0,
      scale: 1,
      color: "#f0ece5",
      duration: 0.24,
      ease: "power2.inOut",
      overwrite: "auto",
    });
    gsap.to(badge, {
      backgroundColor: "#191715",
      color: "#ff6a32",
      rotation: 0,
      duration: 0.22,
      overwrite: "auto",
    });
    gsap.to(arrow, {
      x: 0,
      color: "#ff6a32",
      duration: 0.22,
      ease: "power2.inOut",
      overwrite: "auto",
    });
  });

  return (
    <section
      ref={sectionRef}
      id="airsheds"
      aria-labelledby="airsheds-heading"
      className="border-t border-[rgba(241,226,207,0.12)] bg-[#0b0b0a] py-24 sm:py-32"
    >
      <div className="mx-auto w-full max-w-[1380px] px-6 sm:px-12">
        <div className="mb-12 flex flex-col justify-between gap-6 md:flex-row md:items-end">
          <div>
            <p className="font-mono text-[10px] tracking-[0.2em] text-[#ff6a32] uppercase">
              Direct Airshed Jump &middot; Click any corridor
            </p>
            <h2
              id="airsheds-heading"
              className="mt-3 font-display text-4xl leading-none tracking-[-0.02em] text-[#f0ece5] sm:text-6xl"
            >
              Six cities under{" "}
              <span className="italic text-[#ff7745]">watch.</span>
            </h2>
          </div>

          <p className="max-w-sm text-[14px] leading-relaxed text-[#9a9186]">
            Select any airshed to launch directly from orbital view into its
            upwind burn corridor on the live Mapbox globe.
          </p>
        </div>

        <ul className="divide-y divide-[rgba(241,226,207,0.12)] border-y border-[rgba(241,226,207,0.18)]">
          {PAKISTAN_CITIES.map((city) => (
            <li key={city.id} data-city-row>
              <button
                type="button"
                onClick={() => onLaunchCity(city)}
                onPointerEnter={(e) => handleEnter(e.currentTarget)}
                onPointerLeave={(e) => handleLeave(e.currentTarget)}
                onFocus={(e) => handleEnter(e.currentTarget)}
                onBlur={(e) => handleLeave(e.currentTarget)}
                className="group relative flex w-full cursor-pointer flex-col justify-between gap-3 overflow-hidden px-3 py-6 text-left sm:flex-row sm:items-center sm:px-5 sm:py-7"
              >
                {/* Button-hue two-tone Persona slash (peach-ember #fdba74 lead -> crimson-ember jagged) */}
                <span
                  data-row-lead
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-0 origin-left scale-x-0 bg-[#fdba74]"
                  style={{
                    clipPath: "polygon(0 0, 100% 0, 98.5% 100%, 0 100%)",
                  }}
                />
                <span
                  data-row-slash
                  aria-hidden="true"
                  className="persona-jagged persona-ember-gradient pointer-events-none absolute inset-0 z-0 origin-left scale-x-0"
                />

                <div className="relative z-10 flex items-center gap-5">
                  <span
                    data-row-badge
                    className="cut-slant-badge inline-block bg-[#191715] px-2.5 py-1 font-mono text-[11px] font-semibold tracking-[0.14em] text-[#ff6a32]"
                  >
                    {city.code}
                  </span>
                  <span
                    data-row-name
                    className="inline-block font-display text-4xl leading-none text-[#f0ece5] sm:text-5xl"
                  >
                    {city.name}
                  </span>
                </div>

                <div className="relative z-10 flex flex-wrap items-center gap-4 sm:gap-8">
                  <span className="font-mono text-[10px] tracking-[0.12em] text-[#9a9186] uppercase transition-colors group-hover:text-[#0b0b0a]/80">
                    {city.corridor}
                  </span>
                  <span className="hidden font-mono text-[10px] tracking-[0.1em] text-[#756d63] transition-colors group-hover:text-[#0b0b0a]/70 md:inline">
                    {cityCounts && cityCounts[city.id] !== undefined
                      ? `${cityCounts[city.id]} VIIRS HOTSPOTS`
                      : `${city.lat.toFixed(2)}°N ${city.lng.toFixed(2)}°E`}
                  </span>
                  <span
                    data-row-arrow
                    className="font-mono text-[11px] font-semibold tracking-[0.14em] text-[#ff6a32] uppercase"
                  >
                    Inspect &nearr;
                  </span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
