import { NextRequest } from "next/server";
import { fetchPakistanViirsHotspots } from "@/lib/firms-viirs";

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const daysParam = sp.get("days");
  const startDate = sp.get("startDate");
  const endDate = sp.get("endDate");
  const startTime = sp.get("startTime");
  const endTime = sp.get("endTime");
  const parsedDays = daysParam ? Number(daysParam) : 2;
  const days = Number.isFinite(parsedDays) ? parsedDays : 2;

  try {
    const payload = await fetchPakistanViirsHotspots({
      days,
      startDate,
      endDate,
      startTime,
      endTime,
    });
    return Response.json(payload, {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "VIIRS hotspot feed unavailable";
    console.error("VIIRS hotspots API error:", message);
    return Response.json({ error: message }, { status: 502 });
  }
}
