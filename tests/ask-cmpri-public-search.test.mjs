import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const document = loadTs("src/lib/server/ask-cmpri-public-document.ts", { "server-only": {} }, { URL, AbortSignal });
const equipment = { manufacturer: "Friedrich", model: "PZE09K3SB" };

function fixture() {
  const search = loadTs("src/lib/server/ask-cmpri-public-search.ts", {
    "server-only": {}, "./ask-cmpri-public-document": document,
  }, {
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
