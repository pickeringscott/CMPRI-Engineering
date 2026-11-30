import assert from "node:assert/strict";
import test from "node:test";
import * as zod from "zod";
import { loadTs } from "./helpers/load-ts.mjs";

const asset = { manufacturer: "Fixture Manufacturer", model_number: "AB-200", model_family: null, serial_number: "PRIVATE-1234" };
const config = { CLOUDFLARE_ACCOUNT_ID: "fixture-account", CLOUDFLARE_API_TOKEN: "fixture-token", CLOUDFLARE_AI_SEARCH_INSTANCE: "public-documents" };
const chunk = (key, source_url) => ({ item: { key, metadata: { source_url } }, text: "Do not copy index snippets into the answer" });

function fixture(reply, env = config) {
  const calls = [];
  const { searchAskCloudflareManuals, searchAskCloudflareEquipment } = loadTs("src/lib/server/ask-cmpri-cloudflare-search.ts", { "server-only": {}, zod }, {
    URL, AbortSignal, Error, process: { env }, fetch: async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return reply();
    },
  });
  return { calls, search: input => searchAskCloudflareManuals(input, new AbortController().signal),
    equipment: input => searchAskCloudflareEquipment(input, new AbortController().signal) };
}

test("Cloudflare search uses one keyword request and returns unique usable public source links", async () => {
  const manual = "https://manufacturer.com/manual.pdf";
  const support = "https://manufacturer.com/support";
  const h = fixture(() => Response.json({ success: true, result: { chunks: [
    chunk(manual), chunk(manual + "#page=2"), chunk("index/internal-key.md", support), chunk("index/private-key.md"),
    chunk("http://manufacturer.com/insecure.pdf"), chunk("https://192.168.0.4/private"), chunk("https://manufacturer.com/?api_key=private"), {},
  ] } }));
  const results = await h.search(asset);
  assert.equal(h.calls.length, 1);
  const [call] = h.calls;
  assert.equal(call.url, "https://api.cloudflare.com/client/v4/accounts/fixture-account/ai-search/namespaces/default/instances/public-documents/search");
  assert.equal(call.options.method, "POST");
  assert.equal(call.options.redirect, "error");
  assert.equal(call.options.headers.Authorization, "Bearer fixture-token");
  assert.deepEqual(call.body, { query: "Fixture Manufacturer AB-200", ai_search_options: {
    query_rewrite: { enabled: false }, reranking: { enabled: false }, retrieval: { retrieval_type: "keyword", keyword_match_mode: "and", max_num_results: 8 },
  } });
  assert.deepEqual(Array.from(results, item => item.href), [manual, support]);
  assert.ok(results.every(item => item.sourceType === "web" && !item.text));
});

test("configuration and public identity problems stop before any network request", async () => {
  const h = fixture(() => assert.fail("Unexpected provider request"));
  await assert.rejects(h.search({ ...asset, model_number: asset.serial_number }), /public manufacturer and model/);
  await assert.rejects(h.search({ ...asset, manufacturer: "Room 101" }), /public manufacturer and model/);
  const missing = fixture(() => assert.fail("Unexpected provider request"), { ...config, CLOUDFLARE_API_TOKEN: "" });
  await assert.rejects(missing.search(asset), /CLOUDFLARE_API_TOKEN/);
  const invalid = fixture(() => assert.fail("Unexpected provider request"), { ...config, CLOUDFLARE_AI_SEARCH_INSTANCE: "../other" });
  await assert.rejects(invalid.search(asset), /configuration is invalid/);
});

test("indexed diagnostic lookup limits the query to public equipment fields and respects the vendor domain", async () => {
  const h = fixture(() => Response.json({ success: true, result: { chunks: [
    chunk("https://manufacturer.com/support/e37"), chunk("https://support.manufacturer.com/e37"),
    chunk("https://unrelated-manufacturer.com/e37"),
  ] } }));
  const input = { manufacturer: "Fixture Manufacturer", model: "AB-200", errorCode: "E37", vendorDomain: "manufacturer.com" };
  const results = await h.equipment(input);
  assert.deepEqual(h.calls.map(call => call.body.query), ["Fixture Manufacturer AB-200 E37"]);
  assert.deepEqual(Array.from(results, item => item.href), ["https://manufacturer.com/support/e37", "https://support.manufacturer.com/e37"]);
  await assert.rejects(h.equipment({ ...input, errorCode: "Guest 37" }), /public equipment identifiers/);
  assert.equal(h.calls.length, 1);
});

test("provider limits stop the lookup without retry or fallback", async () => {
  for (const status of [402, 429]) {
    const h = fixture(() => new Response("limited", { status }));
    await assert.rejects(h.search(asset), /stopped document search/);
    assert.equal(h.calls.length, 1);
  }
});

test("malformed results surface an error distinct from an empty index result", async () => {
  const invalid = fixture(() => Response.json({ success: false, errors: [{ message: "Provider diagnostics" }] }));
  await assert.rejects(invalid.search(asset), /unreadable document search result/);
  const empty = fixture(() => Response.json({ success: true, result: { chunks: [] } }));
  assert.equal((await empty.search(asset)).length, 0);
});
