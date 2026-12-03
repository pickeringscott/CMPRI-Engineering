import type { RoomRank } from "@/lib/ticket-room-ranking";

export const HISTORY_TIMES = { day: "Day", week: "Week", month: "Month", year: "Year" } as const;
export type HistoryTime = keyof typeof HISTORY_TIMES;
export const HISTORY_RANKS = ["A", "B", "C", "Unknown"] as const;
export type HistoryCounts = Record<(typeof HISTORY_RANKS)[number], number>;
export type HistoryPeriod = { start: string; end: string; hasHistory: boolean; counts?: HistoryCounts | null };
export type RankSegment = { start: string; end: string; rank: RoomRank | null };
export type HistoryPayload = {
  room: string;
  time: HistoryTime;
  timeZone: string;
  olderCursor: string | null;
  periods: HistoryPeriod[];
  segments?: RankSegment[];
};

export const RANK_HEIGHTS: Record<RoomRank, number> = { A: 12.5, B: 50, C: 87.5 };

type TimelineSegment = { start: number; end: number; left: number; width: number; rank: RoomRank | null; fromRank: RoomRank | null };

/** Plot only the times covered by saved segments, leaving unsampled time blank. */
export function rankTimeline(segments: RankSegment[], start: string, end: string): TimelineSegment[] {
  const first = Date.parse(start), last = Date.parse(end), duration = last - first;
  if (!Number.isFinite(duration) || duration <= 0) return [];

  const result: TimelineSegment[] = [];
  const add = (from: number, to: number, rank: RoomRank | null) => {
    const previous = result.at(-1);
    result.push({ start: from, end: to, left: (from - first) / duration * 100, width: (to - from) / duration * 100,
      rank, fromRank: previous?.end === from ? previous.rank : null });
  };

  let cursor = first;
  const ordered = segments.map(segment => ({ start: Date.parse(segment.start), end: Date.parse(segment.end), rank: segment.rank }))
    .filter(segment => Number.isFinite(segment.start) && Number.isFinite(segment.end))
    .sort((a, b) => a.start - b.start);
  for (const segment of ordered) {
    const from = Math.max(cursor, segment.start);
    const to = Math.min(last, segment.end);
    if (from >= to) continue;
    if (from > cursor) add(cursor, from, null);
    add(from, to, segment.rank);
    cursor = to;
  }
  if (cursor < last) add(cursor, last, null);
  return result;
}

export function roomCountAxis(periods: HistoryPeriod[]) {
  const maximum = Math.max(1, ...periods.map(({ counts }) => counts
    ? HISTORY_RANKS.reduce((sum, rank) => sum + counts[rank], 0) : 0));
  const roughStep = maximum / 4;
  const base = 10 ** Math.max(0, Math.floor(Math.log10(roughStep)));
  const step = [1, 2, 5, 10].map(factor => factor * base).find(value => value >= roughStep) ?? base;
  const axisMax = Math.ceil(maximum / step) * step;
  return { maximum: axisMax, ticks: Array.from({ length: axisMax / step + 1 }, (_, index) => index * step) };
}
