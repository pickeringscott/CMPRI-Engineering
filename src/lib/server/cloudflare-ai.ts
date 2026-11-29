import "server-only";
import OpenAI from "openai";
import type { AskLanguage } from "@/lib/ask-cmpri/types";
import type { AskCloudflareVoice } from "@/lib/ask-cmpri/voices";

export const PRIORITY_MODEL = "@cf/zai-org/glm-4.7-flash";
export const TROUBLESHOOT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
export const TRANSCRIBE_MODEL = "@cf/openai/whisper-large-v3-turbo";
export const ENGLISH_SPEECH_MODEL = "@cf/deepgram/aura-2-en";

export class WorkersAiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function cloudflareConfig() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiKey = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !apiKey) return null;
  return { apiKey, baseURL: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai` };
}

function requireCloudflareConfig() {
  const config = cloudflareConfig();
  if (!config) throw new WorkersAiError("Workers AI is unavailable. Configure CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on the server.", 503);
  return config;
}

export function workersChat() {
  const { apiKey, baseURL } = requireCloudflareConfig();
  return new OpenAI({ apiKey, baseURL: baseURL + "/v1", timeout: 25_000, maxRetries: 0 });
}

export function workersStatusError(status?: number) {
  if (status === 429) return new WorkersAiError("Workers AI usage limit reached. Try again later.", 429);
  if (status === 401 || status === 403) return new WorkersAiError("Workers AI credentials were rejected. Ask an administrator to check the server configuration.", 503);
  return new WorkersAiError("Workers AI could not complete this request. Try again later.", 502);
}

export async function runWorkersModel(model: string, body: BodyInit, contentType: string, signal: AbortSignal) {
  const { apiKey, baseURL } = requireCloudflareConfig();
  const response = await fetch(baseURL + "/run/" + model, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": contentType },
    body, cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw workersStatusError(response.status);
  }
  return response;
}

export async function speakWithWorkers(text: string, signal: AbortSignal, language = "en", speaker?: AskCloudflareVoice) {
  const model = language === "es" ? "@cf/deepgram/aura-2-es" : ENGLISH_SPEECH_MODEL;
  const response = await runWorkersModel(model, JSON.stringify({ text, encoding: "mp3", speaker }), "application/json", signal);
  const contentType = response.headers.get("content-type")?.split(";")[0];
  if (!response.body || (!contentType?.startsWith("audio/") && contentType !== "application/octet-stream")) {
    throw workersStatusError();
  }
  return new Response(response.body, { headers: { "Content-Type": contentType === "application/octet-stream" ? "audio/mpeg" : contentType, "Cache-Control": "private, no-store" } });
}

export async function transcribeWithWorkers(audio: ArrayBuffer, signal: AbortSignal, language?: AskLanguage) {
  // Whisper Turbo's JSON input has a base64-encoded audio field.
  const body = JSON.stringify({ audio: Buffer.from(audio).toString("base64"), ...(language ? { language, vad_filter: true } : {}) });
  const response = await runWorkersModel(TRANSCRIBE_MODEL, body, "application/json", signal);
  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || ("success" in data && data.success === false)) throw workersStatusError();
  const result = "result" in data ? data.result : data;
  if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string") throw workersStatusError();
  if (language && "transcription_info" in result) {
    const info = result.transcription_info;
    const detected = info && typeof info === "object" && "language" in info && typeof info.language === "string"
      ? info.language.toLowerCase().split("-")[0] : "";
    if (/^[a-z]{2}$/.test(detected) && detected !== language) return "";
  }
  return result.text.trim();
}
