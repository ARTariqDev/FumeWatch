"use client";

import { useRef } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { PAKISTAN_CITIES, type PakistanCity } from "./GlobeStage";

gsap.registerPlugin(useGSAP);

interface SidebarCityMenuProps {
  selectedCityId: string | null;
  cityCounts?: Record<string, number>;
  onSelectCity: (city: PakistanCity) => void;
}

export function SidebarCityMenu({
  selectedCityId,
  cityCounts,
  onSelectCity,
}: SidebarCityMenuProps) {
  const listRef = useRef<HTMLUListElement | null>(null);

  const { contextSafe } = useGSAP(
    () => {
      const list = listRef.current;
      if (!list) return;
      const buttons = list.querySelectorAll<HTMLButtonElement>("[data-sb-row]");
      buttons.forEach((el) => {
        const isSelected = el.dataset.cityId === selectedCityId;
        const lead = el.querySelector("[data-sb-lead]");
        const slash = el.querySelector("[data-sb-slash]");
        const name = el.querySelector("[data-sb-name]");
        const badge = el.querySelector("[data-sb-badge]");
        const meta = el.querySelector("[data-sb-meta]");

        gsap.to(lead, {
          scaleX: isSelected ? 1 : 0,
          duration: 0.22,
          ease: "power3.out",
          overwrite: "auto",
        });
        gsap.to(slash, {
          scaleX: isSelected ? 1 : 0,
          duration: 0.26,
          delay: isSelected ? 0.03 : 0,
          ease: "power3.out",
          overwrite: "auto",
        });
        gsap.to(name, {
          x: isSelected ? 8 : 0,
          skewX: isSelected ? -8 : 0,
          scale: isSelected ? 1.04 : 1,
          color: isSelected ? "#0b0b0a" : "#e6dfd5",
          duration: 0.22,
          ease: isSelected ? "back.out(2.2)" : "power2.out",
          overwrite: "auto",
        });
        gsap.to(badge, {
          backgroundColor: isSelected ? "#0b0b0a" : "#1c1a17",
          color: "#ff6a32",
          rotation: isSelected ? -4 : 0,
          duration: 0.2,
          overwrite: "auto",
        });
        gsap.to(meta, {
          color: isSelected ? "#0b0b0a" : "#9a9186",
          duration: 0.18,
          overwrite: "auto",
        });
      });
    },
    { scope: listRef, dependencies: [selectedCityId] },
  );

  const animateRow = contextSafe((el: HTMLButtonElement, active: boolean) => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const lead = el.querySelector("[data-sb-lead]");
    const slash = el.querySelector("[data-sb-slash]");
    const name = el.querySelector("[data-sb-name]");
    const badge = el.querySelector("[data-sb-badge]");
    const meta = el.querySelector("[data-sb-meta]");

    gsap.to(lead, {
      scaleX: active ? 1 : 0,
      duration: active ? 0.2 : 0.24,
      ease: active ? "power3.out" : "power2.inOut",
      overwrite: "auto",
    });
    gsap.to(slash, {
      scaleX: active ? 1 : 0,
      duration: active ? 0.26 : 0.2,
      delay: active ? 0.035 : 0,
      ease: active ? "power3.out" : "power2.inOut",
      overwrite: "auto",
    });
    gsap.to(name, {
      x: active ? 8 : 0,
      skewX: active ? -8 : 0,
      scale: active ? 1.04 : 1,
      color: active ? "#0b0b0a" : "#e6dfd5",
      duration: 0.22,
      ease: active ? "back.out(2.2)" : "power2.out",
      overwrite: "auto",
    });
    gsap.to(badge, {
      backgroundColor: active ? "#0b0b0a" : "#1c1a17",
      color: "#ff6a32",
      rotation: active ? -4 : 0,
      duration: 0.2,
      overwrite: "auto",
    });
    gsap.to(meta, {
      color: active ? "#0b0b0a" : "#9a9186",
      duration: 0.18,
      overwrite: "auto",
    });
  });

  return (
    <ul
      ref={listRef}
      className="divide-y divide-[rgba(241,226,207,0.08)] border-y border-[rgba(241,226,207,0.14)]"
    >
      {PAKISTAN_CITIES.map((city) => {
        const isSelected = city.id === selectedCityId;
        const count = cityCounts?.[city.id];

        return (
          <li key={city.id}>
            <button
              type="button"
              data-sb-row
              data-city-id={city.id}
              onClick={() => onSelectCity(city)}
              onPointerEnter={(e) => {
                if (!isSelected) animateRow(e.currentTarget, true);
              }}
              onPointerLeave={(e) => {
                if (!isSelected) animateRow(e.currentTarget, false);
              }}
              onFocus={(e) => {
                if (!isSelected) animateRow(e.currentTarget, true);
              }}
              onBlur={(e) => {
                if (!isSelected) animateRow(e.currentTarget, false);
              }}
              className="relative flex w-full cursor-pointer items-center justify-between overflow-hidden px-2.5 py-2 text-left"
            >
              {/* Button-hue two-tone Persona slash (peach-ember #fdba74 lead -> crimson-ember gradient jagged) */}
              <span
                data-sb-lead
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-0 origin-left bg-[#fdba74]"
                style={{
                  clipPath: "polygon(0 0, 100% 0, 97% 100%, 0 100%)",
                  transform: isSelected ? "scaleX(1)" : "scaleX(0)",
                }}
              />
              <span
                data-sb-slash
                aria-hidden="true"
                className="persona-jagged persona-ember-gradient pointer-events-none absolute inset-0 z-0 origin-left"
                style={{
                  transform: isSelected ? "scaleX(1)" : "scaleX(0)",
                }}
              />

              <span className="relative z-10 flex items-center gap-2.5">
                <span
                  data-sb-badge
                  className="cut-slant-badge inline-block px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-[0.12em]"
                  style={{
                    backgroundColor: isSelected ? "#0b0b0a" : "#1c1a17",
                    color: "#ff6a32",
                  }}
                >
                  {city.code}
                </span>
                <span
                  data-sb-name
                  className="inline-block font-display text-[22px] leading-none"
                  style={{
                    color: isSelected ? "#0b0b0a" : "#e6dfd5",
                    transform: isSelected
                      ? "translateX(8px) skewX(-8deg)"
                      : "none",
                  }}
                >
                  {city.name}
                </span>
              </span>

              <span
                data-sb-meta
                className="relative z-10 font-mono text-[9px] font-semibold tracking-[0.1em] uppercase"
                style={{
                  color: isSelected ? "#0b0b0a" : "#9a9186",
                }}
              >
                {count !== undefined ? `${count} fires` : "—"}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
