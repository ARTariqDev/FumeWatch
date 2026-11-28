import { NextRequest } from "next/server";
import type { BackendFireEvent, ContextDetection } from "@/lib/fire-tracker";
import { runViirsFireModels } from "@/lib/fire-models";

export async function POST(request: NextRequest) {
  let body: {
    fire_event?: BackendFireEvent;
    context_detections?: ContextDetection[];
    include_hazard?: boolean;
    include_prediction?: boolean;
    data_source?: string;
  };

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body?.fire_event?.fire) {
    return Response.json(
      { error: "fire_event with fire summary is required" },
      { status: 400 },
    );
  }

  try {
    const result = await runViirsFireModels(
      body.fire_event,
      Array.isArray(body.context_detections) ? body.context_detections : [],
      {
        includeHazard: body.include_hazard ?? true,
        includePrediction: body.include_prediction ?? true,
        dataSource: body.data_source || "NRT",
      },
    );

    return Response.json(result, {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Fire model service unavailable";
    console.error("POST /api/fire-models error:", message);
    return Response.json({ error: message }, { status: 502 });
  }
}
