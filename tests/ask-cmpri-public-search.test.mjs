import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const document = loadTs("src/lib/server/ask-cmpri-public-document.ts", { "server-only": {} }, { URL, AbortSignal });
const equipment = { manufacturer: "Friedrich", model: "PZE09K3SB" };

function fixture(env = {}, index = () => assert.fail("Unexpected index request")) {
  const search = loadTs("src/lib/server/ask-cmpri-public-search.ts", {
    "server-only": {}, "./ask-cmpri-public-document": document,
    "./ask-cmpri-cloudflare-search": { searchAskCloudflareEquipment: index },
  }, {
    process: { env },
    fetch: () => assert.fail("Public search must not call an external provider"),
  });
  return search;
}

test("public vendor and equipment search explicitly report that live discovery is unavailable", async () => {
  const search = fixture();
  const signal = new AbortController().signal;
  const unavailable = { message: "Live public web search is unavailable." };
  await assert.rejects(search.searchAskVendorDocuments(equipment, signal), unavailable);
  await assert.rejects(search.searchAskEquipmentSources({ ...equipment, intent: "manufacturer" }, signal), unavailable);
  await assert.rejects(search.searchAskEquipmentSources({ ...equipment, intent: "error-code", errorCode: "E37" }, signal), unavailable);
  await assert.rejects(search.searchAskVendorDocuments({ ...equipment, vendorDomain: "https://vendorco.com/support" }, signal), unavailable);
});

test("the configured index handles public equipment references and keeps manual lookup on its internal-first path", async () => {
  const calls = [];
  const sources = [{ title: "Manufacturer support", href: "https://vendorco.com/support" }];
  const search = fixture({ CLOUDFLARE_AI_SEARCH_INSTANCE: "public-fixture" }, async input => { calls.push(input); return sources; });
  const signal = new AbortController().signal;
  assert.equal(await search.searchAskEquipmentSources({ ...equipment, intent: "error-code", errorCode: "E37", vendorDomain: "https://vendorco.com/support" }, signal), sources);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ ...equipment, errorCode: "E37", vendorDomain: "vendorco.com" }]);
  await assert.rejects(search.searchAskVendorDocuments(equipment, signal), /unavailable/);
  assert.equal(calls.length, 1);
});

test("invalid public identity and vendor restrictions still stop with their validation errors", async () => {
  const search = fixture();
  const signal = new AbortController().signal;
  await assert.rejects(search.searchAskVendorDocuments({ ...equipment, manufacturer: "" }, signal), /equipment manufacturer is required/);
  await assert.rejects(search.searchAskVendorDocuments({ ...equipment, model: "Private\nroom" }, signal), /equipment model is required/);
  await assert.rejects(search.searchAskEquipmentSources({ ...equipment, intent: "error-code" }, signal), /equipment error code is required/);
  await assert.rejects(search.searchAskVendorDocuments({ ...equipment, vendorDomain: "localhost" }, signal), /public HTTPS/);
});

test("cancellation stops public discovery before validation", async () => {
  const search = fixture();
  const controller = new AbortController();
  const failure = Error("Cancelled");
  controller.abort(failure);
  await assert.rejects(search.searchAskVendorDocuments({ manufacturer: "", model: "" }, controller.signal), failure);
});
