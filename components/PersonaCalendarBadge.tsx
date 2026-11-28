"use client";

import { useSyncExternalStore } from "react";

interface PakistanClockSnapshot {
  month: string;
  day: string;
  weekday: string;
  phase: string;
}

const emptySubscribe = () => () => {};
const SERVER_FALLBACK: PakistanClockSnapshot = {
  month: "--",
  day: "--",
  weekday: "---",
  phase: "PKT",
};

let cachedKey = "";
let cachedSnapshot: PakistanClockSnapshot = SERVER_FALLBACK;

function getPakistanClockSnapshot(): PakistanClockSnapshot {
  const now = new Date();
  const minuteKey = Math.floor(now.getTime() / 60000).toString();
  if (minuteKey === cachedKey) return cachedSnapshot;

  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Karachi",
      month: "numeric",
      day: "numeric",
      weekday: "short",
      hour: "numeric",
      hour12: false,
    }).formatToParts(now);

    const get = (type: string) =>
      parts.find((p) => p.type === type)?.value ?? "";
    const hour = Number(get("hour")) || 0;
    const phase =
      hour >= 5 && hour < 12
        ? "MORNING"
        : hour >= 12 && hour < 17
          ? "AFTERNOON"
          : hour >= 17 && hour < 21
            ? "EVENING"
            : "NIGHT";

    cachedKey = minuteKey;
    cachedSnapshot = {
      month: get("month"),
      day: get("day"),
      weekday: get("weekday").toUpperCase(),
      phase,
    };
  } catch {
    cachedSnapshot = SERVER_FALLBACK;
  }

  return cachedSnapshot;
}

export function PersonaCalendarBadge({
  compact = false,
}: {
  compact?: boolean;
}) {
  const clock = useSyncExternalStore(
    emptySubscribe,
    getPakistanClockSnapshot,
    () => SERVER_FALLBACK,
  );

  if (compact) {
    return (
      <div
        className="hidden items-center gap-2.5 lg:flex"
        aria-label="Current Pakistan date and time of day"
      >
        <div className="relative -rotate-2 border border-white/15 bg-black px-2.5 py-0.5 font-mono text-[11px] font-semibold tracking-tight text-[#ff6a32] persona-hard-shadow-sm">
          <span>{clock.month}</span>
          <span className="mx-0.5 text-[#fdba74]">/</span>
          <span>{clock.day}</span>
        </div>
        <div className="flex flex-col leading-none">
          <span className="font-mono text-[9px] font-semibold tracking-[0.16em] text-[#fb923c] uppercase">
            {clock.weekday} &middot; PKT
          </span>
          <span className="mt-0.5 font-mono text-[8px] tracking-[0.18em] text-[#8d877f] uppercase">
            {clock.phase}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      className="pointer-events-none select-none"
      aria-label="Current Pakistan date and time of day"
    >
      <div className="relative inline-flex items-stretch">
        {/* Button-hue crimson-ember halftone backing */}
        <div
          aria-hidden="true"
          className="persona-halftone-ember absolute -inset-2 -rotate-3 opacity-85"
        />

        {/* Jet-black tilted date stamp with crimson-ember offset */}
        <div className="relative z-10 flex items-center gap-3 border border-white/18 bg-black px-3.5 py-2 -rotate-2 persona-hard-shadow">
          <div className="font-display text-3xl leading-none tracking-tight text-[#fdba74]">
            <span>{clock.month}</span>
            <span className="mx-0.5 text-[#ff6a32]">/</span>
            <span>{clock.day}</span>
          </div>

          <div className="h-7 w-[1.5px] -skew-x-12 bg-[#7f1d1d]" />

          <div className="flex flex-col justify-center">
            <span className="cut-slant-badge persona-ember-gradient inline-block px-2 py-0.5 font-mono text-[9px] font-bold tracking-[0.16em] text-black uppercase">
              {clock.weekday}
            </span>
            <span className="mt-1 font-mono text-[9px] font-medium tracking-[0.18em] text-[#fb923c] uppercase">
              {clock.phase} &middot; PKT
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
