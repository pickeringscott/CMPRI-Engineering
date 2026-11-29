import assert from "node:assert/strict";
import test from "node:test";
import * as zod from "zod";
import * as roomAvailability from "../src/lib/room-availability.ts";
import * as workOrderReferences from "../src/lib/work-order-reference.js";
import { loadTs } from "./helpers/load-ts.mjs";

const question = "Show me available rooms with urgent work orders.";
const userId = "20000000-0000-4000-8000-000000000001";
const hotelId = "20000000-0000-4000-8000-000000000002";
const otherHotel = "20000000-0000-4000-8000-000000000003";
const bearer = "Bearer fixture-chief-session";
const orderId = number => `30000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const roles = loadTs("src/lib/server/roles.ts");
const access = loadTs("src/lib/server/access.ts", { "./roles": roles });
const reader = loadTs("src/lib/server/work-order-reader.ts", { "./roles": roles, "./access": access });
const readPolicy = loadTs("src/lib/work-order-read-policy.ts");
class NativeRequest extends Request { get nextUrl() { return new URL(this.url); } }
const next = { NextRequest: NativeRequest, NextResponse: { json: Response.json } };

function ticket(number, room, { priority = "Urgent", status = "Open", hotel = hotelId } = {}) {
  return { id: orderId(number), hotel_id: hotel, display_id: String(number), room, issue: `Fixture issue ${number}`, priority, status };
}
const fixtureRows = [
  ticket(1, "Room 101"),
  ticket(2, "101", { status: "In Progress" }),
  ticket(3, "102"),
  ticket(4, "103"),
  ticket(5, "104"),
  ticket(6, "105", { status: "Closed" }),
  ticket(7, "105", { status: "Pending Verification" }),
  ticket(8, "105", { status: "Completed" }),
  ticket(9, "105", { hotel: otherHotel }),
  ...Array.from({ length: 100 }, (_, index) => ticket(100 + index, "106", { priority: "High" })),
  ticket(10, "107", { status: "Done" }),
];
const hotelStatuses = new Map([
  ["101", "Vacant Ready"],
  ["102", "Vacant Dirty"],
  ["103", "Out of Order"],
  ["105", "Vacant Ready"],
  ["106", "VR"],
  ["107", "vr"],
]);
function fixture() {
  const state = { role: "Chief Engineer", failPage: -1, nativeAuthorized: true };
  const reads = [];
  const admin = {
    async rpc(name, params) {
      assert.equal(name, "cmpri_work_order_dashboard_counts");
      assert.equal(params.p_hotel, hotelId);
      return { data: {}, error: null };
    },
    from(table) {
      assert.equal(table, "work_orders");
      let rows = fixtureRows.slice(), from = 0, through = 99;
      const query = {
        select() { return query; },
        eq(field, value) { rows = rows.filter(row => row[field] === value); return query; },
        in(field, values) { rows = rows.filter(row => values.includes(row[field])); return query; },
        order() { return query; },
        range(start, end) { from = start; through = end; return query; },
        then(resolve, reject) {
          reads.push([from, through]);
          const result = state.failPage === from / 100
            ? { error: new Error("Fixture page unavailable") }
            : { data: rows.slice(from, through + 1), count: rows.length, error: null };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return query;
    },
  };
  const origin = "https://cmpri-fixture.test";
  const authenticate = request => request.headers.get("authorization") === bearer ? {
    principal: {
      identity: { id: userId }, hotelId,
      profile: { id: userId, role: state.role, active: true },
      membership: { user_id: userId, hotel_id: hotelId, role: "owner", active: true },
      permissions: [],
    },
    admin,
  } : null;
  const auth = {
    requireUserAttempt: async request => {
      const authenticated = authenticate(request);
      return authenticated ? { ...authenticated, ok: true, mcp: false } : { ok: false };
    },
    requireUser: async request => state.nativeAuthorized ? authenticate(request) : null,
  };
  const workOrders = loadTs("src/app/api/work-orders/route.ts", {
    "next/server": next, "@/lib/constants": { HOTEL_ID: hotelId },
    "@/lib/server/access": access, "@/lib/server/roles": roles, "@/lib/server/auth": auth,
    "@/lib/server/work-order-reader": reader, "@/lib/work-order-read-policy": readPolicy,
    "@/lib/server/room-availability": {
      loadCurrentRoomStatuses: async () => ({ statuses: hotelStatuses, operations: new Map() }),
      currentRoomStatus: (statuses, room) => statuses.get(roomAvailability.roomKey(room)) ?? null,
      currentRoomOperation: () => null,
    },
    ...Object.fromEntries([
      "@/lib/work-order-sort", "@/lib/work-order-search", "@/lib/cmpri-location-groups", "@/lib/server/request-auth",
      "@/lib/server/supabase-admin", "@/lib/integrations/spreadsheet-input", "@/lib/work-order-attribution",
      "@/lib/work-order-duplicates", "@/lib/work-order-suggestions", "@/lib/equipment-selection", "@/lib/work-order-categories",
    ].map(name => [name, {}])),
  });
  const catalog = loadTs("src/lib/server/ask-cmpri-native-catalog.ts", {
    "server-only": {},
    "@/lib/ai/cmpri-operation-guidance": loadTs("src/lib/ai/cmpri-operation-guidance.ts"),
    "@/app/api/work-orders/route": workOrders,
  });
  const native = loadTs("src/lib/server/ask-cmpri-native.ts", {
    "next/server": next, "server-only": {}, zod, "./ask-cmpri-native-catalog": catalog,
    "@/lib/server/manual-preview": { manualPreviewReadOnly: () => true },
    "@/lib/staff-note-media": { STAFF_FILE_BUCKET: "fixture" },
  }, { URL, Headers, Error });
  const available = loadTs("src/lib/server/ask-cmpri-available-urgent.ts", {
    "server-only": {}, zod, "@/lib/room-availability": roomAvailability,
    "@/lib/work-order-reference.js": workOrderReferences, "./ask-cmpri-native": native,
  });
  const ask = loadTs("src/app/api/ask-cmpri/route.ts", {
    "next/server": next, zod, "@/lib/work-order-attribution": {},
    "@/lib/server/auth": auth, "@/lib/server/roles": roles,
    "@/lib/server/ask-cmpri-data": { askContextSchema: zod.z.object({}).passthrough() },
    "@/lib/server/ask-cmpri-model": { askWorkersConfig: () => assert.fail("This read must not call the model.") },
    "@/lib/server/ask-cmpri-actions": { askPhotoSchema: zod.z.object({}) },
    "@/lib/server/ask-cmpri-error": {},
    "@/lib/server/ask-cmpri-available-urgent": available,
  }, { TextDecoder, AbortSignal, process: { env: { SUPABASE_SERVICE_ROLE_KEY: "fixture-only" } } });

  const askRequest = (authorization = bearer) => new NativeRequest(origin + "/api/ask-cmpri", {
    method: "POST",
    headers: { Authorization: authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ question, language: "en", voice: true }),
  });
  async function manual() {
    const results = [];
    for (let page = 0; ; page++) {
      const response = await workOrders.GET(new NativeRequest(origin + `/api/work-orders?page=${page}&filter=priority&sort=default&q=`, { headers: { Authorization: bearer } }));
      assert.equal(response.status, 200);
      const payload = await response.json();
      results.push(...payload.work_orders.filter(row => row.priority === "Urgent" && roomAvailability.roomStatusBadge(row.room_status)?.available));
      if ((page + 1) * payload.page_size >= payload.total) return results;
    }
  }
  return { reads, state, native, askRequest, ask: (authorization) => ask.POST(askRequest(authorization)), manual };
}

test("available rooms with urgent work orders matches the manual priority list across all pages", async t => {
  const f = fixture();
  const malformed = await f.native.runAskNativeRequest(f.askRequest(), { operation: "work_orders.list", parameters: { filter: "priority" } });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.error, "Unknown CMPRI record parameter.");
  assert.deepEqual(f.reads, [], "malformed tool arguments never reach the work-order query");

  const manual = await f.manual();
  const response = await f.ask();
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.match(result.summary, /2 available rooms have 3 urgent work orders/);
  assert.match(result.summary, /Availability was not reported for 1 room/);
  assert.deepEqual(result.items.map(item => item.record.id), [orderId(1), orderId(2), orderId(10)]);
  assert.deepEqual(result.items.map(item => item.record.id), manual.map(order => order.id));
  assert.ok(result.items.every(item => item.record.kind === "order"));
  assert.ok(result.context.contextProof);
  assert.deepEqual(f.reads, [[0, 99], [100, 199], [0, 99], [100, 199]]);

  const medians = {};
  for (const [label, run] of [["manual", () => f.manual()], ["Ask", async () => (await f.ask()).json()]]) {
    const samples = [];
    for (let trial = 0; trial < 20; trial++) {
      const start = performance.now();
      await run();
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    medians[label] = ((samples[9] + samples[10]) / 2).toFixed(2);
  }
  t.diagnostic(`Fixture only, warmed handler and JSON load with two pages, 20 trials. Manual median ${medians.manual} ms, Ask median ${medians.Ask} ms. Excludes browser interactions, network, database transport, and model planning.`);
});

test("the Ask search keeps authentication and rejects a failed later page without claiming no matches", async () => {
  const f = fixture();
  assert.equal((await f.ask("")).status, 401);
  f.state.role = "Engineer";
  assert.equal((await f.ask()).status, 403);
  assert.deepEqual(f.reads, []);
  f.state.role = "Chief Engineer";
  f.state.nativeAuthorized = false;
  assert.equal((await f.ask()).status, 401);
  assert.deepEqual(f.reads, []);
  f.state.nativeAuthorized = true;
  f.state.failPage = 1;
  const failed = await f.ask();
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "The work-order list could not be loaded." });
});
