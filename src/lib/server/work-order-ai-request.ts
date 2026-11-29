import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { requireUserAttempt } from "./auth";
import { profileAllows } from "./roles";
import { WorkersAiError, workersStatusError } from "./cloudflare-ai";

export async function authorizeWorkOrderAi(request: NextRequest) {
  const auth = await requireUserAttempt(request);
  if (!auth.ok || auth.mcp) throw new WorkersAiError("Sign in to use work-order AI.", 401);
  const profile = auth.principal.profile;
  if (!profileAllows(profile, "submit") && !profileAllows(profile, "edit_tickets") && !profileAllows(profile, "review_tickets")) {
    throw new WorkersAiError("Your account cannot use work-order AI.", 403);
  }
}

export function aiJson(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function aiError(error: unknown) {
  const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : undefined;
  const failure = error instanceof WorkersAiError ? error : workersStatusError(status);
  return aiJson({ error: failure.message }, failure.status);
}

export async function boundedBody(request: NextRequest, limit: number) {
  if (Number(request.headers.get("content-length")) > limit) throw new WorkersAiError("The request is too large.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new WorkersAiError("A request body is required.", 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new WorkersAiError("The request is too large.", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data.buffer;
}

export async function readAiJson(request: NextRequest, limit: number): Promise<unknown> {
  const body = await boundedBody(request, limit);
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new WorkersAiError("Send a valid JSON request.", 400);
  }
}
