import { HOTEL_TIME_ZONE } from "@/lib/constants";
import { hotelDateAt } from "@/lib/room-operations-reports";
import type { RoomRank } from "@/lib/ticket-room-ranking";

export const RANK_HISTORY_PERIODS = { day: 30, week: 13, month: 12, year: 5 } as const;
export type RankHistoryTime = keyof typeof RANK_HISTORY_PERIODS;
export type HistoryRoom = { id: string; room_number: string | null; created_at: string; updated_at: string };
export type RankNotice = { notification_key: string; message: string; recorded_at: string };
type Change = { room: string; before: RoomRank; rank: RoomRank; at: number; recordedAt: string };
type Span = { start: number; end: number; rank: RoomRank | null };
const noticeKey = /^room-rank-change:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const noticeMessage = /^Room (.{1,80}) rank changed: ([ABC]) → ([ABC])\.$/;
const hotelWallClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: HOTEL_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function localMidnight(calendar: Date) {
  const target = calendar.getTime();
  let instant = target;
  for (let pass = 0; pass < 3; pass++) {
    const parts = Object.fromEntries(hotelWallClock.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
    const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const correction = target - local;
    if (!correction) return instant;
    instant += correction;
  }
  return instant;
}

function periodsFor(time: RankHistoryTime, end: number) {
  const date = new Date(`${hotelDateAt(new Date(end - 1), HOTEL_TIME_ZONE)}T00:00:00Z`);
  if (time === "week") date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  if (time === "month" || time === "year") date.setUTCDate(1);
  if (time === "year") date.setUTCMonth(0);
  const boundary = (offset: number) => {
    const calendar = new Date(date);
    if (time === "day" || time === "week") calendar.setUTCDate(calendar.getUTCDate() + offset * (time === "week" ? 7 : 1));
    if (time === "month") calendar.setUTCMonth(calendar.getUTCMonth() + offset);
    if (time === "year") calendar.setUTCFullYear(calendar.getUTCFullYear() + offset);
    return localMidnight(calendar);
  };
  return Array.from({ length: RANK_HISTORY_PERIODS[time] }, (_, index) => {
    const offset = index - RANK_HISTORY_PERIODS[time] + 1;
    return { start: boundary(offset), end: Math.min(boundary(offset + 1), end) };
  }).filter(period => period.start < period.end);
}

/** The database records one immutable notice per recipient for each rank change. */
function recordedChanges(notices: RankNotice[]) {
  const unique = new Map<string, Change | null>();
  for (const notice of notices) {
    const key = notice.notification_key;
    const match = notice.message.match(noticeMessage);
    const at = Date.parse(notice.recorded_at);
    if (!noticeKey.test(key) || !match || !Number.isFinite(at) || match[2] === match[3]) continue;
    const change = { room: match[1], before: match[2] as RoomRank, rank: match[3] as RoomRank, at, recordedAt: notice.recorded_at };
    const existing = unique.get(key);
    if (existing === null) continue;
    if (existing && (existing.room !== change.room || existing.before !== change.before || existing.rank !== change.rank)) {
      unique.set(key, null);
    } else if (!existing || change.at < existing.at || (change.at === existing.at && change.recordedAt < existing.recordedAt)) {
      unique.set(key, change);
    }
  }
  return [...unique.values()].filter((change): change is Change => change !== null)
    .sort((a, b) => a.at - b.at || a.recordedAt.localeCompare(b.recordedAt));
}

function spansBetween(changes: Change[], start: number, end: number): Span[] {
  const spans: Span[] = [];
  function append(from: number, to: number, rank: RoomRank | null) {
    const left = Math.max(start, from), right = Math.min(end, to);
    if (left >= right) return;
    const previous = spans.at(-1);
    if (previous && previous.rank === rank && previous.end === left) previous.end = right;
    else spans.push({ start: left, end: right, rank });
  }
  append(start, changes[0]?.at ?? end, null);
  changes.forEach((change, index) => {
    const next = changes[index + 1];
    // If the next recorded previous grade does not match, an intervening change is missing.
    append(change.at, next?.at ?? end, next && change.rank !== next.before ? null : change.rank);
  });
  return spans;
}

export function roomRankHistory(rooms: HistoryRoom[], notices: RankNotice[], room: string, time: RankHistoryTime, now = new Date(), before?: number) {
  const end = before ?? now.getTime();
  const periods = periodsFor(time, end);
  const start = periods[0]?.start ?? end;
  const uniqueNumbers = new Map<string, HistoryRoom | null>();
  for (const item of rooms) if (item.room_number) {
    uniqueNumbers.set(item.room_number, uniqueNumbers.has(item.room_number) ? null : item);
  }
  const byId = new Map<string, Change[]>();
  for (const change of recordedChanges(notices)) {
    const item = uniqueNumbers.get(change.room);
    if (!item || change.at > now.getTime()) continue;
    // Legacy notices carry a room number, not an ID. An inventory edit is an
    // identity boundary: do not attribute earlier notices to a possibly reused label.
    const identitySince = Math.max(Date.parse(item.created_at), Date.parse(item.updated_at));
    if (!Number.isFinite(identitySince) || change.at < identitySince) continue;
    const changes = byId.get(item.id) ?? [];
    changes.push(change);
    byId.set(item.id, changes);
  }
  const selected = room === "all" ? rooms : rooms.filter(item => item.id === room);
  const timelines = selected.map(item => spansBetween(byId.get(item.id) ?? [], start, end));
  const olderCursor = selected.some(item => (byId.get(item.id)?.[0]?.at ?? start) < start) ? new Date(start).toISOString() : null;
  const asIso = ({ start, end }: { start: number; end: number }) => ({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
  const resultPeriods = periods.map(period => {
    const instant = period.end - 1;
    const counts = { A: 0, B: 0, C: 0, Unknown: 0 };
    for (const spans of timelines) {
      const rank = spans.find(span => span.start <= instant && instant < span.end)?.rank;
      counts[rank ?? "Unknown"]++;
    }
    const hasHistory = counts.A + counts.B + counts.C > 0;
    return { ...asIso(period), hasHistory, ...(room === "all" ? { counts } : {}) };
  });
  return { room, time, timeZone: HOTEL_TIME_ZONE, asOf: now.toISOString(), olderCursor, periods: resultPeriods,
    ...(room === "all" ? {} : { segments: (timelines[0] || []).map(span => ({ ...asIso(span), rank: span.rank })) }) };
}
