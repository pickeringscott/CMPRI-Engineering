import type { NextRequest } from "next/server";
import { AI_UPLOAD_LIMIT } from "@/lib/work-order-ai";
import { transcribeWithWorkers } from "@/lib/server/cloudflare-ai";
import { aiError, aiJson, authorizeWorkOrderAi, boundedBody } from "@/lib/server/work-order-ai-request";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: NextRequest) {
  try {
    await authorizeWorkOrderAi(request);
    const audio = await boundedBody(request, AI_UPLOAD_LIMIT);
    if (!audio.byteLength) return aiJson({ error: "Record some audio first." }, 400);
    return aiJson({ text: await transcribeWithWorkers(audio, request.signal) });
  } catch (error) { return aiError(error); }
}
