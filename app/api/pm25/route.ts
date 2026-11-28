import { NextRequest } from "next/server";
import type {
  BackendFireEvent,
  Pm25ContextDetection,
} from "@/lib/fire-tracker";
import { predictPm25ForViirsFire } from "@/lib/fire-models";

export async function POST(request: NextRequest) {
  let body: {
    fire_event?: BackendFireEvent;
    context_detections?: Pm25ContextDetection[];
    time_utc?: string | null;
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
    const result = await predictPm25ForViirsFire(
      body.fire_event,
      Array.isArray(body.context_detections) ? body.context_detections : [],
      body.time_utc ?? null,
    );

    return Response.json(result, {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "PM2.5 prediction service unavailable";
    console.error("POST /api/pm25 error:", message);
    return Response.json({ error: message }, { status: 502 });
  }
}
