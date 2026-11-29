import type { NextRequest } from "next/server";
import { z } from "zod";
import { speakWithWorkers } from "@/lib/server/cloudflare-ai";
import { aiError, aiJson, authorizeWorkOrderAi, readAiJson } from "@/lib/server/work-order-ai-request";

export const runtime = "nodejs";
export const maxDuration = 30;

const inputSchema = z.object({ text: z.string().trim().min(1).max(2_000), language: z.enum(["en", "es"]).default("en") });

export async function POST(request: NextRequest) {
  try {
    await authorizeWorkOrderAi(request);
    const input = inputSchema.safeParse(await readAiJson(request, 16_000));
    if (!input.success) return aiJson({ error: "Send 1–2,000 characters to read aloud." }, 400);
    return await speakWithWorkers(input.data.text, request.signal, input.data.language);
  } catch (error) { return aiError(error); }
}
