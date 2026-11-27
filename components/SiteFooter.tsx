const SOURCES = [
  { name: "NASA FIRMS", detail: "Active fire detections (VIIRS & MODIS)" },
  { name: "NASA POWER", detail: "Boundary-layer wind & meteorology" },
  { name: "OpenAQ", detail: "Ground air-quality monitoring stations" },
] as const;

export function SiteFooter() {
  return (
    <footer
      id="sources"
      className="border-t border-[rgba(241,226,207,0.12)] bg-[#11100f] py-16"
    >
      <div className="mx-auto flex w-full max-w-[1380px] flex-col justify-between gap-10 px-6 sm:px-12 md:flex-row md:items-start">
        <div className="max-w-lg">
          <p className="font-sans text-[13px] font-bold tracking-[0.2em] text-[#f0ece5]">
            FUMEWATCH
          </p>
          <p className="mt-3 text-[13px] leading-relaxed text-[#8d877f]">
            Attribution scores and smoke trajectories are modeled scientific
            estimates derived from satellite detections, wind fields, and
            ambient air-quality readings. They are informational estimates, not
            accusations against any specific farm or facility.
          </p>
        </div>

        <div>
          <p className="font-mono text-[10px] tracking-[0.16em] text-[#71695f] uppercase">
            Data Sources
          </p>
          <ul className="mt-3 space-y-2.5">
            {SOURCES.map((source) => (
              <li
                key={source.name}
                className="flex flex-wrap items-baseline gap-x-2.5 text-[13px]"
              >
                <span className="font-mono text-[12px] font-medium text-[#f0ece5]">
                  {source.name}
                </span>
                <span className="text-[#8d877f]">&mdash; {source.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </footer>
  );
}
