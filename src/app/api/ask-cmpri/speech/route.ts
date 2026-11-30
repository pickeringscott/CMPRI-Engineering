import type { NextRequest } from "next/server";
import { z } from "zod";
import { ASK_VOICE_READY_TEXT, askCloudflareVoice, isAskCloudflareVoice, type AskCloudflareVoiceLanguage, type AskCloudflareVoice } from "@/lib/ask-cmpri/voices";
import { speakWithWorkers, workersStatusError } from "@/lib/server/cloudflare-ai";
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

// A warm instance can reuse only the fixed public greetings for the allowed speakers.
const readyAudio = new Map<string, Promise<{ bytes: ArrayBuffer; contentType: string }>>();

async function speakReadyGreeting(language: AskCloudflareVoiceLanguage, speaker: AskCloudflareVoice, signal: AbortSignal) {
  signal.throwIfAborted();
  const key = `${language}:${speaker}`;
  let pending = readyAudio.get(key);
  if (!pending) {
    // The shared synthesis has its own deadline so one hang-up cannot abort it for another call.
    pending = speakWithWorkers(ASK_VOICE_READY_TEXT[language], AbortSignal.timeout(25_000), language, speaker).then(async response => {
      const bytes = await response.arrayBuffer();
      if (!bytes.byteLength || bytes.byteLength > 256 * 1024) throw workersStatusError();
      return { bytes, contentType: response.headers.get("Content-Type") || "audio/mpeg" };
    }).catch(error => {
      readyAudio.delete(key);
      throw error;
    });
    readyAudio.set(key, pending);
  }
  const { bytes, contentType } = await pending;
  signal.throwIfAborted();
  return new Response(bytes, { headers: { "Content-Type": contentType, "Cache-Control": "private, no-store" } });
}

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
    if (text === ASK_VOICE_READY_TEXT[language]) return await speakReadyGreeting(language, askCloudflareVoice(speaker, language), request.signal);
    return await speakWithWorkers(text, request.signal, language, speaker);
  } catch (error) { return aiError(error); }
}
