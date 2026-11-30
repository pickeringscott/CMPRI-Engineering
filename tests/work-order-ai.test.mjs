import assert from "node:assert/strict";
import test from "node:test";
import OpenAI from "openai";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { extractText } from "unpdf";
import * as zod from "zod";
import { loadTs } from "./helpers/load-ts.mjs";

function fixture() {
  const calls = [];
  const env = { CLOUDFLARE_ACCOUNT_ID: "fixture-account", CLOUDFLARE_API_TOKEN: "fixture-secret" };
  const settings = { authenticated: true, allowed: true, upstreamStatus: 200, badPriority: false, refuseGlmFormat: false };
  const upstream = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, headers: new Headers(init.headers), body: init.body });
    if (settings.upstreamStatus !== 200) {
      return Response.json({ errors: [{ message: "fixture-secret" }] }, { status: settings.upstreamStatus });
    }
    if (path.endsWith("/chat/completions")) {
      const body = JSON.parse(init.body);
      if (settings.refuseGlmFormat && body.response_format) {
        return Response.json({ error: { message: "JSON mode is unsupported for this model" } }, { status: 400 });
      }
      const content = body.model === "@cf/zai-org/glm-4.7-flash"
        ? JSON.stringify({ priority: settings.badPriority ? "Urgent" : "High", reason: "Active water damage." })
        : "1. Check nearby drains for visible obstructions.\n2. Confirm the replacement strainer size.";
      return Response.json({ choices: [{ message: { content } }] });
    }
    if (path.includes("whisper")) return Response.json({ success: true, result: { text: "  Water under the sink.  " } });
    return new Response(new Uint8Array([255, 251, 144, 100]), { headers: { "Content-Type": "application/octet-stream" } });
  };
  class TestOpenAI extends OpenAI {
    constructor(options) { super({ ...options, fetch: upstream }); }
  }
  const globals = { AbortSignal, TextDecoder, Uint8Array, File, Response, Headers, process: { env }, fetch: upstream };
  const workers = loadTs("src/lib/server/cloudflare-ai.ts", { "server-only": {}, openai: { default: TestOpenAI } }, globals);
  const request = loadTs("src/lib/server/work-order-ai-request.ts", {
    "server-only": {}, "next/server": { NextResponse: Response }, "./cloudflare-ai": workers,
    "./auth": { requireUserAttempt: async () => settings.authenticated ? { ok: true, mcp: false, principal: {} } : { ok: false } },
    "./access": { allows: () => settings.allowed },
  }, globals);
  const dependencies = {
    zod, unpdf: { extractText }, "@/lib/work-order-ai": loadTs("src/lib/work-order-ai.ts"),
    "@/lib/server/cloudflare-ai": workers, "@/lib/server/work-order-ai-request": request,
  };
  const send = (route, body, type) => loadTs(`src/app/api/ai/${route}/route.ts`, dependencies, globals)
    .POST(new Request(`https://cmpri.invalid/api/ai/${route}`, {
      method: "POST", body, ...(type ? { headers: { "Content-Type": type } } : {}),
    }));
  return { calls, env, settings, send, json: (route, data) => send(route, JSON.stringify(data), "application/json") };
}

test("priority sends JSON mode to GLM and rejects an invalid model decision", async () => {
  const h = fixture();
  let response = await h.json("work-order", { action: "priority", issue: "A sink is overflowing", manualText: "Reference is unnecessary for triage." });
  assert.deepEqual(await response.json(), { priority: "High", reason: "Active water damage." });
  const call = h.calls[0];
  assert.equal(call.path, "/client/v4/accounts/fixture-account/ai/v1/chat/completions");
  assert.equal(call.headers.get("authorization"), "Bearer fixture-secret");
  const body = JSON.parse(call.body);
  assert.equal(body.model, "@cf/zai-org/glm-4.7-flash");
  assert.deepEqual(body.response_format, { type: "json_object" });
  assert.deepEqual(JSON.parse(body.messages[1].content), { issue: "A sink is overflowing" });
  h.settings.badPriority = true;
  response = await h.json("work-order", { action: "priority", issue: "A sink is overflowing" });
  assert.equal(response.status, 502);
});

test("priority reports rejected JSON mode without submitting a second model request", async () => {
  const h = fixture();
  h.settings.refuseGlmFormat = true;
  const response = await h.json("work-order", { action: "priority", issue: "A sink is overflowing" });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /rejected JSON mode/);
  assert.equal(h.calls.length, 1);
});

test("troubleshooting uses Llama and clips the uploaded reference without splitting a surrogate pair", async () => {
  const h = fixture();
  const response = await h.json("work-order", { action: "troubleshoot", issue: "Drain stopped", equipment: "Kitchen sink", manualText: "x".repeat(11999) + "😀extra" });
  assert.match((await response.json()).guide, /^1\..+\n2\./);
  const body = JSON.parse(h.calls[0].body);
  assert.equal(body.model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  const prompt = JSON.parse(body.messages[1].content);
  assert.equal(prompt.equipment, "Kitchen sink");
  assert.equal(prompt.manualText, "x".repeat(11999));
});

test("transcription encodes the recording for Whisper Turbo and speech returns an audio response", async () => {
  const h = fixture();
  const audio = new Uint8Array([26, 69, 223, 163]);
  const response = await h.send("transcribe", audio, "application/octet-stream");
  assert.deepEqual(await response.json(), { text: "Water under the sink." });
  assert.match(h.calls[0].path, /@cf\/openai\/whisper-large-v3-turbo$/);
  assert.equal(h.calls[0].headers.get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(h.calls[0].body), { audio: Buffer.from(audio).toString("base64") });
  const speech = await h.json("speak", { text: "Check the sink." });
  assert.equal(speech.headers.get("content-type"), "audio/mpeg");
  assert.equal(speech.headers.get("cache-control"), "private, no-store");
  assert.match(h.calls[1].path, /@cf\/deepgram\/aura-2-en$/);
  assert.deepEqual(JSON.parse(h.calls[1].body), { text: "Check the sink.", encoding: "mp3" });
  assert.equal((await speech.arrayBuffer()).byteLength, 4);
});

test("manual parsing extracts actual PDF and UTF-8 text locally and rejects unsupported uploads", async () => {
  const h = fixture();
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  page.drawText("Verify the drain valve", { font: await pdf.embedFont(StandardFonts.Helvetica), x: 50, y: 500 });
  const upload = async (filename, content) => {
    const form = new FormData();
    form.append("file", new File([content], filename));
    return h.send("parse-file", form);
  };
  const manual = await upload("maint.pdf", await pdf.save());
  assert.deepEqual(await manual.json(), { filename: "maint.pdf", text: "Verify the drain valve" });
  for (const extension of ["txt", "md", "csv"]) {
    const filename = "reference." + extension;
    const data = await upload(filename, "Válvula,19 mm");
    assert.deepEqual(await data.json(), { filename, text: "Válvula,19 mm" });
  }
  assert.equal((await upload("bad.pdf", "not a PDF")).status, 422);
  assert.equal((await upload("bad.docx", "unsupported")).status, 415);
  const largeText = "x".repeat(4_100_000);
  assert.equal((await (await upload("larger-reference.txt", largeText)).json()).text.length, largeText.length);
  assert.equal((await upload("too-large.txt", "x".repeat(4_500_000))).status, 413);
  assert.equal(h.calls.length, 0);
});

test("work-order AI enforces authorization and redacts upstream error details", async () => {
  const h = fixture();
  const send = () => h.json("speak", { text: "Check the sink." });
  h.settings.authenticated = false;
  assert.equal((await send()).status, 401);
  h.settings.authenticated = true;
  h.settings.allowed = false;
  assert.equal((await send()).status, 403);
  h.settings.allowed = true;
  delete h.env.CLOUDFLARE_ACCOUNT_ID;
  const missing = await send();
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /CLOUDFLARE_ACCOUNT_ID/);
  assert.equal(h.calls.length, 0);
  h.env.CLOUDFLARE_ACCOUNT_ID = "fixture-account";
  h.settings.upstreamStatus = 429;
  const quota = await send();
  assert.equal(quota.status, 429);
  assert.doesNotMatch(await quota.text(), /fixture-secret/);
});
