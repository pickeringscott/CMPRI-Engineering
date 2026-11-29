import type { NextRequest } from "next/server";
import { requireUserAttempt } from "@/lib/server/auth";
import { transcribeWithWorkers } from "@/lib/server/cloudflare-ai";
import { isRecognizedChiefEngineer } from "@/lib/server/roles";
import { aiError, aiJson, boundedBody } from "@/lib/server/work-order-ai-request";
import { AI_UPLOAD_LIMIT } from "@/lib/work-order-ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: NextRequest) {
  const auth = await requireUserAttempt(request);
  if (!auth.ok || auth.mcp) return aiJson({ error: "Sign in to use Ask CMPRI." }, 401);
  if (!isRecognizedChiefEngineer(auth.principal.profile)) {
    return aiJson({ error: "Ask CMPRI is available only to the Chief Engineer." }, 403);
  }

  try {
    const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (contentType !== "application/octet-stream" && !contentType?.startsWith("audio/")) {
      return aiJson({ error: "Send an audio recording." }, 415);
    }
    const language = request.headers.get("X-CMPRI-Voice-Language") ?? undefined;
    if (language !== undefined && language !== "en" && language !== "es") {
      return aiJson({ error: "Choose English or Spanish for voice transcription." }, 400);
    }
    const audio = await boundedBody(request, AI_UPLOAD_LIMIT);
    if (!audio.byteLength) return aiJson({ error: "Record some audio first." }, 400);
    return aiJson({ text: await transcribeWithWorkers(audio, request.signal, language) });
  } catch (error) {
    return aiError(error);
  }
}
