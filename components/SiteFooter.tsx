const SOURCES = [
  { name: "NASA FIRMS", detail: "Active fire detections (VIIRS & MODIS)" },
  { name: "NASA POWER", detail: "Boundary-layer wind & meteorology" },
  { name: "OpenAQ", detail: "Ground air-quality monitoring stations" },
] as const;

export function SiteFooter() {
  return (
    <footer
      id="sources"
      className="scroll-mt-16 border-t border-[#353D3A] bg-[#222726] py-16"
    >
      <div className="mx-auto flex w-full max-w-[1280px] flex-col justify-between gap-10 px-6 sm:px-10 md:flex-row md:items-start">
        <div className="max-w-lg">
          <p className="font-mono text-[12px] font-semibold tracking-[0.14em] text-[#EBECE8] uppercase">
            FumeWatch
          </p>
          <p className="mt-3 text-[13px] leading-relaxed text-[#9AA39F]">
            Attribution scores and smoke trajectories are modeled scientific
            estimates derived from satellite detections, wind fields, and
            ambient air-quality readings. They are informational estimates, not
            accusations against any specific farm or facility.
          </p>
        </div>

        <div>
          <p className="font-mono text-[10px] font-medium tracking-[0.14em] text-[#737C78] uppercase">
            Data Sources
          </p>
          <ul className="mt-3 space-y-2.5">
            {SOURCES.map((source) => (
              <li
                key={source.name}
                className="flex flex-wrap items-baseline gap-x-2.5 text-[13px]"
              >
                <span className="font-mono text-[12px] font-semibold text-[#EBECE8]">
                  {source.name}
                </span>
                <span className="text-[#9AA39F]">&mdash; {source.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </footer>
  );
}
