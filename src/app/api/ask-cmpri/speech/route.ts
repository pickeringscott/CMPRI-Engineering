import type { NextRequest } from "next/server";
import { z } from "zod";
import { isAskCloudflareVoice } from "@/lib/ask-cmpri/voices";
import { speakWithWorkers } from "@/lib/server/cloudflare-ai";
import { aiError, aiJson, readAiJson } from "@/lib/server/work-order-ai-request";
import { requireUserAttempt } from "@/lib/server/auth";
import { isRecognizedChiefEngineer } from "@/lib/server/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const inputSchema = z.object({
  text: z.string().trim().min(1).max(2_000),
  speaker: z.string().max(30).optional(),
  language: z.enum(["en", "es"]).default("en"),
}).strict();

export async function POST(request: NextRequest) {
  const auth = await requireUserAttempt(request);
  if (!auth.ok || auth.mcp) return aiJson({ error: "Sign in to use Ask CMPRI." }, 401);
  if (!isRecognizedChiefEngineer(auth.principal.profile)) return aiJson({ error: "Ask CMPRI is available only to the Chief Engineer." }, 403);
  try {
    const input = inputSchema.safeParse(await readAiJson(request, 16_000));
    if (!input.success) return aiJson({ error: "Send 1–2,000 characters to read aloud." }, 400);
    const { text, language, speaker } = input.data;
    if (speaker !== undefined && !isAskCloudflareVoice(speaker, language)) {
      return aiJson({ error: "Choose a voice for the selected language." }, 400);
    }
    return await speakWithWorkers(text, request.signal, language, speaker);
  } catch (error) { return aiError(error); }
}
