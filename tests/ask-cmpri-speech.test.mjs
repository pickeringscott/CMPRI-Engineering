import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { loadTs } from "./helpers/load-ts.mjs";

const roles = loadTs("src/lib/server/roles.ts");
const voices = loadTs("src/lib/ask-cmpri/voices.ts");
const wav = Buffer.alloc(46);
wav.write("RIFF"); wav.writeUInt32LE(38, 4); wav.write("WAVE", 8); wav.write("fmt ", 12);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write("data", 36); wav.writeUInt32LE(2, 40);

function speechFixture() {
  const calls = [];
  const env = { CLOUDFLARE_ACCOUNT_ID: "fixture-account", CLOUDFLARE_API_TOKEN: "fixture-server-key" };
  const settings = { auth: { ok: true, mcp: false, principal: { profile: { role: "chief_engineer" } } }, status: 200, format: "audio/mpeg" };
  const auth = { requireUserAttempt: async () => settings.auth };
  const workers = loadTs("src/lib/server/cloudflare-ai.ts", { "server-only": {}, openai: {} }, {
    process: { env }, Response, AbortSignal,
    fetch: async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return new Response(settings.status === 200 ? wav : "fixture-server-key", {
        status: settings.status, headers: { "content-type": settings.format },
      });
    },
  });
  const request = loadTs("src/lib/server/work-order-ai-request.ts", {
    "server-only": {}, "next/server": { NextResponse: Response },
    "./auth": auth, "./access": {}, "./cloudflare-ai": workers,
  }, { TextDecoder, Uint8Array });
  const route = loadTs("src/app/api/ask-cmpri/speech/route.ts", {
    zod: { z }, "@/lib/server/auth": auth, "@/lib/server/roles": roles, "@/lib/ask-cmpri/voices": voices,
    "@/lib/server/cloudflare-ai": workers, "@/lib/server/work-order-ai-request": request,
  }, { Response, AbortSignal });
  return { settings, calls, env, send: body => route.POST(new Request("https://cmpri.test/api/ask-cmpri/speech", { method: "POST", body: JSON.stringify(body) })) };
}

test("speech authenticates before making any provider request and validates the text limit", async () => {
  const h = speechFixture();
  h.settings.auth = { ok: false };
  assert.equal((await h.send({ text: "Reply" })).status, 401);
  h.settings.auth = { ok: true, mcp: true };
  assert.equal((await h.send({ text: "Reply" })).status, 401);
  h.settings.auth = { ok: true, mcp: false, principal: { profile: { role: "system_admin" } } };
  assert.equal((await h.send({ text: "Reply" })).status, 403);
  h.settings.auth.principal.profile.role = "chief_engineer";
  assert.equal((await h.send({ text: "x".repeat(2001) })).status, 400);
  assert.equal(h.calls.length, 0);
});

test("Spanish speech sends the selected Aura 2 voice and returns private audio", async () => {
  const h = speechFixture();
  const response = await h.send({ text: "Quedan cuatro PMs.", language: "es", speaker: "selena" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "audio/mpeg");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), wav);
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].url, /fixture-account\/ai\/run\/@cf\/deepgram\/aura-2-es$/);
  assert.equal(h.calls[0].options.headers.Authorization, "Bearer fixture-server-key");
  assert.deepEqual(h.calls[0].body, { text: "Quedan cuatro PMs.", encoding: "mp3", speaker: "selena" });
});

test("speech accepts the default speaker and rejects speakers outside the selected language", async () => {
  const h = speechFixture();
  assert.equal((await h.send({ text: "Reply" })).status, 200);
  assert.match(h.calls[0].url, /fixture-account\/ai\/run\/@cf\/deepgram\/aura-2-en$/);
  assert.deepEqual(h.calls[0].body, { text: "Reply", encoding: "mp3" });
  assert.equal((await h.send({ text: "Reply", speaker: "apollo" })).status, 200);
  assert.equal(h.calls[1].body.speaker, "apollo");
  assert.equal((await h.send({ text: "Reply", speaker: "selena" })).status, 400);
  assert.equal((await h.send({ text: "Respuesta", language: "es", speaker: "apollo" })).status, 400);
  assert.equal((await h.send({ text: "Reply", speaker: "unlisted" })).status, 400);
  assert.equal(h.calls.length, 2);
});

test("speech failures remain explicit without exposing upstream data", async () => {
  const h = speechFixture();
  delete h.env.CLOUDFLARE_API_TOKEN;
  assert.equal((await h.send({ text: "Reply" })).status, 503);
  assert.equal(h.calls.length, 0);
  h.env.CLOUDFLARE_API_TOKEN = "fixture-server-key";
  h.settings.status = 403;
  const response = await h.send({ text: "Reply" });
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /fixture-server-key/);
  h.settings.status = 200;
  h.settings.format = "application/json";
  assert.equal((await h.send({ text: "Reply" })).status, 502);
});

test("identical ready greetings share one synthesis per language and speaker", async () => {
  const h = speechFixture();
  const en = voices.ASK_VOICE_READY_TEXT.en, es = voices.ASK_VOICE_READY_TEXT.es;
  const replies = await Promise.all([h.send({ text: en }), h.send({ text: en, speaker: "luna" })]);
  for (const response of replies) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), wav);
  }
  assert.equal(h.calls.length, 1);
  assert.equal((await h.send({ text: en })).status, 200);
  assert.equal(h.calls.length, 1);
  assert.equal((await h.send({ text: en, speaker: "apollo" })).status, 200);
  assert.equal((await h.send({ text: es, language: "es", speaker: "celeste" })).status, 200);
  assert.deepEqual(h.calls.map(call => [call.body.text, call.body.speaker]), [[en, "luna"], [en, "apollo"], [es, "celeste"]]);
  h.settings.auth = { ok: false };
  assert.equal((await h.send({ text: en })).status, 401);
  assert.equal(h.calls.length, 3);
});

test("greeting synthesis can retry a failure and other speech remains uncached", async () => {
  const h = speechFixture();
  const ready = voices.ASK_VOICE_READY_TEXT.en;
  h.settings.status = 429;
  assert.equal((await h.send({ text: ready })).status, 429);
  h.settings.status = 200;
  assert.equal((await h.send({ text: ready })).status, 200);
  assert.equal((await h.send({ text: ready })).status, 200);
  const answer = "The work order is still open.";
  assert.equal((await h.send({ text: answer })).status, 200);
  assert.equal((await h.send({ text: answer })).status, 200);
  assert.deepEqual(h.calls.map(call => call.body.text), [ready, ready, answer, answer]);
});
