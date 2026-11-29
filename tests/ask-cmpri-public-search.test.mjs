import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const document = loadTs("src/lib/server/ask-cmpri-public-document.ts", { "server-only": {} }, { URL, AbortSignal });
const direct = "https://docs.vendorco.com/manuals/PZE09.pdf?revision=2";
const source = (url, title = "Equipment manual", description) => ({ url, title, description });

function fixture(settings = {}) {
  const calls = [];
  const search = loadTs("src/lib/server/ask-cmpri-public-search.ts", {
    "server-only": {}, "./ask-cmpri-public-document": document,
  }, {
    URL, AbortSignal, process: { env: { BRAVE_SEARCH_API_KEY: settings.key === undefined ? "fixture-key" : settings.key } },
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (settings.error) throw settings.error;
      return Response.json({ web: { results: settings.sources || [source(direct)] } });
    },
  });
  return { search: (input, signal = new AbortController().signal) => search.searchAskVendorDocuments(input, signal), calls };
}

test("generic native manufacturers and full model identifiers use only the public identity in the search query", async () => {
  const f = fixture();
  for (const [manufacturer, model] of [["Friedrich", "PZE09K3SB"], ["UniMac", "UW 65/S"], ["Dormakaba", "790"], ["Unlisted Maker & Co.", "123456789012345678901234567890123456789"]]) {
    const items = await f.search({ manufacturer, model, question: "Guest Jane room 212", serial: "PRIVATE-SERIAL", notes: "Private property note", location: "Pool", guest: { name: "Jane" } });
    const call = f.calls.at(-1);
    assert.equal(call.url.searchParams.get("q"), `${manufacturer} ${model} official manufacturer owner or service manual PDF`);
    assert.doesNotMatch(String(call.url), /Jane|PRIVATE-SERIAL|Private.property.note|Pool/);
    assert.equal(call.url.hostname, "api.search.brave.com");
    assert.equal(call.options.redirect, "error");
    assert.equal(items[0].href, direct);
  }
});

test("public source validation rejects credentials, local addresses and non-HTTPS URLs", async () => {
  const unsafe = ["http://vendorco.com/manual.pdf", "https://user:secret@vendorco.com/manual.pdf", "https://localhost/manual.pdf",
    "https://127.0.0.1/manual.pdf", "file:///etc/passwd", "https://vendorco.com/manual.pdf?api_key=private", "https://vendorco.com:8443/manual.pdf"];
  const f = fixture({ sources: [...unsafe.map(url => source(url)), source(direct, "Original manual", "Search-result excerpt")] });
  const items = await f.search({ manufacturer: "UniMac", model: "UW65" });
  assert.deepEqual(Array.from(items, item => item.href), [direct]);
  assert.equal(items[0].text, "Search-result excerpt");
  assert.equal(f.calls.length, 1);
});

test("vendor restrictions accept the exact host and its subdomains", async () => {
  const f = fixture({ sources: [source("https://vendorco.com/manual.pdf"), source(direct),
    source("https://evilvendorco.com/manual.pdf"), source("https://vendorco.com.evil.com/manual.pdf")] });
  const items = await f.search({ manufacturer: "Dormakaba", model: "790", vendorDomain: "https://vendorco.com/support" });
  assert.deepEqual(Array.from(items, item => item.href), ["https://vendorco.com/manual.pdf", direct]);
  assert.equal(f.calls[0].url.searchParams.get("q"), "Dormakaba 790 official manufacturer owner or service manual PDF site:vendorco.com");
  await assert.rejects(f.search({ manufacturer: "Dormakaba", model: "790", vendorDomain: "localhost" }), /public HTTPS/);
  assert.equal(f.calls.length, 1);
});

test("no sources produce no fallback links, while provider errors and cancellation remain errors", async () => {
  const empty = fixture({ sources: [] });
  assert.equal((await empty.search({ manufacturer: "Whirlpool", model: "WFW5620HW" })).length, 0);
  const failed = fixture({ error: Error("Search provider failed") });
  await assert.rejects(failed.search({ manufacturer: "UniMac", model: "UW65" }), /Search provider failed/);
  const cancelled = fixture();
  const controller = new AbortController(); controller.abort(Error("Cancelled"));
  await assert.rejects(cancelled.search({ manufacturer: "UniMac", model: "UW65" }, controller.signal), /Cancelled/);
  assert.equal(cancelled.calls.length, 0);
  const missingKey = fixture({ key: null });
  await assert.rejects(missingKey.search({ manufacturer: "UniMac", model: "UW65" }), /BRAVE_SEARCH_API_KEY/);
  assert.equal(missingKey.calls.length, 0);
});
