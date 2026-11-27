"use client";

import { useRef } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(useGSAP, ScrollTrigger);

const STEPS = [
  {
    index: "01",
    title: "Detect",
    source: "NASA FIRMS · VIIRS & MODIS",
    accent: "#FF6A32",
    description:
      "Active thermal anomalies locate open fires across the Indus Basin along with fire radiative power and detection confidence.",
  },
  {
    index: "02",
    title: "Transport",
    source: "NASA POWER · Boundary-layer Wind",
    accent: "#7F939C",
    description:
      "Regional wind vectors trace how smoke plumes drift downwind from burn clusters toward urban airsheds.",
  },
  {
    index: "03",
    title: "Attribute",
    source: "OpenAQ · Ground Monitors",
    accent: "#E2A63C",
    description:
      "Distance, plume alignment, and fire intensity are weighed against ground AQI stations to rank each fire's estimated share of smog.",
  },
] as const;

export function MethodologySection() {
  const sectionRef = useRef<HTMLElement | null>(null);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();

      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap
          .timeline({
            defaults: { ease: "power3.out" },
            scrollTrigger: {
              trigger: sectionRef.current,
              start: "top 78%",
              once: true,
            },
          })
          .from("[data-method-intro]", {
            opacity: 0,
            y: 18,
            duration: 0.65,
            stagger: 0.08,
          })
          .from(
            "[data-method-row]",
            {
              opacity: 0,
              y: 20,
              duration: 0.62,
              stagger: 0.12,
            },
            "-=0.38",
          );
      });

      return () => mm.revert();
    },
    { scope: sectionRef },
  );

  return (
    <section
      ref={sectionRef}
      id="how-it-works"
      aria-labelledby="methodology-heading"
      className="scroll-mt-16 border-t border-[#353D3A] bg-[#1A1E1D] py-24 sm:py-32"
    >
      <div className="mx-auto w-full max-w-[1280px] px-6 sm:px-10">
        <div className="grid grid-cols-1 gap-14 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-5">
            <div
              data-method-intro
              className="hazard-tape-subtle mb-5"
              aria-hidden="true"
            />
            <p
              data-method-intro
              className="font-mono text-[11px] font-medium tracking-[0.14em] text-[#9AA39F] uppercase"
            >
              Methodology
            </p>
            <h2
              data-method-intro
              id="methodology-heading"
              className="mt-3 font-display text-4xl font-bold leading-[1.04] tracking-[-0.025em] text-[#EBECE8] sm:text-5xl"
            >
              From orbital heat to{" "}
              <span className="italic font-semibold text-[#FF6A32]">
                street-level air.
              </span>
            </h2>
            <p
              data-method-intro
              className="mt-5 max-w-md text-[15px] leading-relaxed text-[#9AA39F]"
            >
              FumeWatch links upwind fire detections to downwind urban haze in
              three inspectable steps—no black-box index, no unverified claims.
            </p>
          </div>

          <ol className="divide-y divide-[#353D3A] border-y border-[#49534F] lg:col-span-7">
            {STEPS.map((step) => (
              <li
                key={step.index}
                data-method-row
                className="grid grid-cols-1 gap-4 py-8 sm:grid-cols-12 sm:items-baseline"
              >
                <div className="flex items-baseline gap-4 sm:col-span-4">
                  <span
                    className="font-mono text-sm font-semibold"
                    style={{ color: step.accent }}
                  >
                    {step.index}
                  </span>
                  <h3 className="font-display text-[28px] font-bold text-[#EBECE8]">
                    {step.title}
                  </h3>
                </div>

                <div className="sm:col-span-8">
                  <p className="text-[15px] leading-relaxed text-[#9AA39F]">
                    {step.description}
                  </p>
                  <p className="mt-3 font-mono text-[10px] font-medium tracking-[0.12em] text-[#EBECE8] uppercase">
                    {step.source}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
