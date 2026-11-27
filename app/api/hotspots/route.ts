import { NextRequest } from "next/server";
import { fetchPakistanViirsHotspots } from "@/lib/firms-viirs";

export async function GET(request: NextRequest) {
  const daysParam = request.nextUrl.searchParams.get("days");
  const parsedDays = daysParam ? Number(daysParam) : 2;
  const days = Number.isFinite(parsedDays) ? parsedDays : 2;

  try {
    const payload = await fetchPakistanViirsHotspots(days);
    return Response.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "VIIRS hotspot feed unavailable";
    console.error("VIIRS hotspots API error:", message);
    return Response.json({ error: message }, { status: 502 });
  }
}
