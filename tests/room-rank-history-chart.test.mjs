import assert from "node:assert/strict";
import { test } from "node:test";
import { rankTimeline, roomCountAxis } from "../src/app/engineering/room-ranking/rank-history-chart.ts";

test("rank timeline retains recorded change times and never bridges an unknown gap", () => {
  const time = hour => `2026-11-15T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const timeline = rankTimeline([
    { start: time(10), end: time(13), rank: "B" },
    { start: time(13), end: time(16), rank: "C" },
    { start: time(18), end: time(21), rank: "A" },
  ], time(8), time(20));

  assert.deepEqual(timeline.map(({ start, end, rank, fromRank }) => [start, end, rank, fromRank]), [
    [Date.parse(time(8)), Date.parse(time(10)), null, null],
    [Date.parse(time(10)), Date.parse(time(13)), "B", null],
    [Date.parse(time(13)), Date.parse(time(16)), "C", "B"],
    [Date.parse(time(16)), Date.parse(time(18)), null, "C"],
    [Date.parse(time(18)), Date.parse(time(20)), "A", null],
  ]);
  assert.equal(timeline[2].left, 5 / 12 * 100);
  assert.equal(timeline[2].width, 25);
});

test("all-room chart scales by period-end totals including all-Unknown periods", () => {
  const counts = roomCountAxis([
    { hasHistory: true, counts: { A: 5, B: 10, C: 2, Unknown: 4 } },
    { hasHistory: false, counts: { A: 0, B: 0, C: 0, Unknown: 25 } },
    { hasHistory: false },
  ]);
  assert.equal(counts.maximum, 30);
  assert.deepEqual(counts.ticks, [0, 10, 20, 30]);
});
