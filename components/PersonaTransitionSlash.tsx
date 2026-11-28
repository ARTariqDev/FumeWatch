"use client";

import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import gsap from "gsap";

export interface PersonaSlashHandle {
  trigger: (label?: string) => void;
}

export const PersonaTransitionSlash = forwardRef<PersonaSlashHandle>(
  function PersonaTransitionSlash(_, ref) {
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const [stamp, setStamp] = useState("PAKISTAN // VIIRS");

    useImperativeHandle(ref, () => ({
      trigger(label = "PAKISTAN // VIIRS") {
        const el = overlayRef.current;
        if (!el) return;
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          return;
        }

        setStamp(label);
        const pick = gsap.utils.selector(el);
        gsap.killTweensOf(pick("[data-slash-band], [data-slash-stamp]"));

        const tl = gsap.timeline({
          onStart: () => {
            gsap.set(el, { visibility: "visible" });
          },
          onComplete: () => {
            gsap.set(el, { visibility: "hidden" });
          },
        });

        // Fast Persona 5 multi-shard diagonal wipe (0.58s total, never blocks interaction)
        tl.fromTo(
          pick("[data-slash-band='bone']"),
          { xPercent: -125 },
          { xPercent: 125, duration: 0.44, ease: "power3.inOut" },
          0,
        )
          .fromTo(
            pick("[data-slash-band='ember']"),
            { xPercent: -130 },
            { xPercent: 125, duration: 0.48, ease: "power3.inOut" },
            0.04,
          )
          .fromTo(
            pick("[data-slash-band='obsidian']"),
            { xPercent: -135 },
            { xPercent: 125, duration: 0.5, ease: "power3.inOut" },
            0.08,
          )
          .fromTo(
            pick("[data-slash-stamp]"),
            { opacity: 0, x: -44, skewX: -18, scale: 0.92 },
            {
              opacity: 1,
              x: 0,
              skewX: -12,
              scale: 1,
              duration: 0.16,
              ease: "power3.out",
            },
            0.12,
          )
          .to(
            pick("[data-slash-stamp]"),
            { opacity: 0, x: 48, duration: 0.18, ease: "power2.in" },
            0.34,
          );
      },
    }));

    return (
      <div
        ref={overlayRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-50 overflow-hidden"
        style={{ visibility: "hidden" }}
      >
        <div
          data-slash-band="bone"
          className="absolute -inset-y-12 -left-1/4 w-[150%] -skew-x-18 bg-[#fdba74]"
        />
        <div
          data-slash-band="ember"
          className="persona-ember-gradient absolute -inset-y-12 -left-1/4 w-[150%] -skew-x-18"
        />
        <div
          data-slash-band="obsidian"
          className="persona-halftone absolute -inset-y-12 -left-1/4 w-[150%] -skew-x-18 bg-black"
        />
        <div className="absolute inset-0 flex items-center justify-center">
          <div
            data-slash-stamp
            className="border border-white/20 bg-black px-6 py-3 font-mono text-sm font-bold tracking-[0.26em] text-[#ff6a32] uppercase persona-hard-shadow sm:text-base"
          >
            {stamp}
          </div>
        </div>
      </div>
    );
  },
);
