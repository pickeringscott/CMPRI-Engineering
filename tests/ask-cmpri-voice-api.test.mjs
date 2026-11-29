import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const roles = loadTs("src/lib/server/roles.ts");
const workOrder = loadTs("src/lib/work-order-ai.ts");
const recording = Uint8Array.from([26, 69, 223, 163]);

function fixture() {
  const calls = [];
  const env = { CLOUDFLARE_ACCOUNT_ID: "fixture-account", CLOUDFLARE_API_TOKEN: "fixture-secret" };
  const settings = {
    auth: { ok: true, mcp: false, principal: { profile: { role: "chief_engineer" } } },
    status: 200,
    reply: { success: true, result: { text: "  Inspect room 101.  " } },
  };
  const auth = { requireUserAttempt: async () => settings.auth };
  const globals = { AbortSignal, TextDecoder, Uint8Array, process: { env } };
  const workers = loadTs("src/lib/server/cloudflare-ai.ts", { "server-only": {}, openai: {} }, {
    ...globals, fetch: async (url, options) => {
      calls.push({ url, options });
      return Response.json(settings.reply, { status: settings.status });
    },
  });
  const request = loadTs("src/lib/server/work-order-ai-request.ts", {
    "server-only": {}, "next/server": { NextResponse: Response },
    "./auth": auth, "./access": {}, "./cloudflare-ai": workers,
  }, globals);
  const route = loadTs("src/app/api/ask-cmpri/voice/route.ts", {
    "@/lib/server/auth": auth, "@/lib/server/roles": roles, "@/lib/server/cloudflare-ai": workers,
    "@/lib/server/work-order-ai-request": request, "@/lib/work-order-ai": workOrder,
  }, globals);
  return {
    calls, settings, env,
    send: (body = recording, headers = { "Content-Type": "application/octet-stream" }) => route.POST(
      new Request("https://cmpri.test/api/ask-cmpri/voice", { method: "POST", body, headers }),
    ),
  };
}

test("voice transcription requires a signed-in Chief Engineer with app authentication", async () => {
  const h = fixture();
  h.settings.auth = { ok: false, reason: "profile-inactive" };
  const response = await h.send();
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  h.settings.auth = { ok: true, mcp: true };
  assert.equal((await h.send()).status, 401);
  h.settings.auth = { ok: true, mcp: false, principal: { profile: { role: "system_admin" } } };
  assert.equal((await h.send()).status, 403);
  assert.equal(h.calls.length, 0);
});

test("voice encodes the original recording for Whisper Turbo and returns the transcript privately", async () => {
  const h = fixture();
  const response = await h.send(recording, { "Content-Type": "audio/webm; codecs=opus" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { text: "Inspect room 101." });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, "https://api.cloudflare.com/client/v4/accounts/fixture-account/ai/run/@cf/openai/whisper-large-v3-turbo");
  assert.equal(h.calls[0].options.headers.Authorization, "Bearer fixture-secret");
  assert.equal(h.calls[0].options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(h.calls[0].options.body), { audio: Buffer.from(recording).toString("base64") });
});

test("voice accepts the model's direct transcription response, including silence", async () => {
  const h = fixture();
  h.settings.reply = { text: "  " };
  const response = await h.send();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: "" });
});

test("voice sends the selected language to Whisper and rejects unsupported languages", async () => {
  const h = fixture();
  for (const language of ["en", "es"]) {
    const response = await h.send(recording, { "Content-Type": "application/octet-stream", "X-CMPRI-Voice-Language": language });
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(h.calls.at(-1).options.body), { audio: Buffer.from(recording).toString("base64"), language, vad_filter: true });
  }
  const response = await h.send(recording, { "Content-Type": "application/octet-stream", "X-CMPRI-Voice-Language": "fr" });
  assert.equal(response.status, 400);
  assert.equal(h.calls.length, 2);
});

test("a wrong-language Whisper report does not become a voice question", async () => {
  const h = fixture();
  h.settings.reply = { success: true, result: { text: "Obrigado.", transcription_info: { language: "pt", language_probability: 0.99 } } };
  const response = await h.send(recording, { "Content-Type": "application/octet-stream", "X-CMPRI-Voice-Language": "en" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: "" });
});

test("voice rejects non-audio, empty, and oversized requests before calling Workers AI", async () => {
  const h = fixture();
  assert.equal((await h.send("{}", { "Content-Type": "application/json" })).status, 415);
  assert.equal((await h.send(new Uint8Array())).status, 400);
  assert.equal((await h.send(recording, {
    "Content-Type": "application/octet-stream", "Content-Length": String(workOrder.AI_UPLOAD_LIMIT + 1),
  })).status, 413);
  assert.equal((await h.send(new Uint8Array(workOrder.AI_UPLOAD_LIMIT + 1))).status, 413);
  assert.equal(h.calls.length, 0);
});

test("voice returns safe error responses for missing credentials, quota, and invalid provider output", async () => {
  const h = fixture();
  delete h.env.CLOUDFLARE_API_TOKEN;
  assert.equal((await h.send()).status, 503);
  assert.equal(h.calls.length, 0);
  h.env.CLOUDFLARE_API_TOKEN = "fixture-secret";
  h.settings.status = 429;
  h.settings.reply = { errors: [{ message: "Upstream diagnostics contain fixture-secret" }] };
  const response = await h.send();
  assert.equal(response.status, 429);
  assert.doesNotMatch(await response.text(), /fixture-secret|Upstream diagnostics/);
  h.settings.status = 200;
  h.settings.reply = { success: true, result: { text: {} } };
  assert.equal((await h.send()).status, 502);
  h.settings.reply = { success: false, result: { text: "Do not return this." } };
  assert.equal((await h.send()).status, 502);
});
