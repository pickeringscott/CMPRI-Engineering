import type { NextRequest } from "next/server";
import { HOTEL_ID } from "@/lib/constants";
import { requireUserAttempt } from "@/lib/server/auth";
import { isRecognizedChiefEngineer } from "@/lib/server/roles";
import { writePublishedWeather } from "@/lib/server/weather-publication";
import { parseWeatherPublicationInput } from "@/lib/weather/weather-publication";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 4096;

function reply(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function authorize(request: NextRequest) {
  let sameOrigin = false;
  try {
    const origin = request.headers.get("Origin");
    sameOrigin = Boolean(origin && new URL(origin).origin === new URL(request.url).origin);
  } catch { /* Malformed origins cannot authorize a write. */ }
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (!sameOrigin || (fetchSite !== null && fetchSite !== "same-origin")) {
    return reply({ error: "Use the CMPRI workspace to change the published weather." }, 403);
  }

  const auth = await requireUserAttempt(request);
  if (!auth.ok || auth.mcp) return reply({ error: "Sign in to CMPRI to change the published weather." }, 401);
  if (auth.principal.hotelId !== HOTEL_ID || !isRecognizedChiefEngineer(auth.principal.profile)) {
    return reply({ error: "Only the Chief Engineer can change the published weather." }, 403);
  }
  return null;
}

async function readBody(request: Request): Promise<unknown> {
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json") || !request.body) return null;
  const reader = request.body.getReader();
  try {
    const decoder = new TextDecoder();
    let body = "", size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(body + decoder.decode());
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
  } catch { return null; }
  finally { reader.releaseLock(); }
}

export async function POST(request: NextRequest) {
  const denied = await authorize(request);
  if (denied) return denied;
  const record = parseWeatherPublicationInput(await readBody(request));
  if (!record) return reply({ error: "Check the weather settings and select a future expiration." }, 400);
  try {
    return reply({ publishedWeather: await writePublishedWeather(record) });
  } catch {
    return reply({ error: "The shared weather could not be published. Try again." }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  const denied = await authorize(request);
  if (denied) return denied;
  try {
    return reply({ publishedWeather: await writePublishedWeather(null) });
  } catch {
    return reply({ error: "The shared weather could not be removed. Try again." }, 503);
  }
}
