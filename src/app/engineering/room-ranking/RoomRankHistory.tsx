"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { useUiLanguage } from "@/components/UiLanguageProvider";
import { authorizationHeaders } from "@/lib/auth/client-session";
import type { RankedRoom } from "@/lib/ticket-room-ranking";
import { HISTORY_RANKS, HISTORY_TIMES, RANK_HEIGHTS, rankTimeline, roomCountAxis, type HistoryPayload, type HistoryTime } from "./rank-history-chart";
import styles from "./room-rank-history.module.css";

const REQUEST_TIMEOUT_MS = 15_000;

type HistoryResult = { selection: string; payload: HistoryPayload } | { selection: string; error: true };

function HistoryChart({ payload }: { payload: HistoryPayload }) {
  const { t, locale } = useUiLanguage();
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const plot = scroll.current;
    if (plot) plot.scrollLeft = plot.scrollWidth - plot.clientWidth;
  }, [payload]);

  const { periods, segments, room, time, timeZone } = payload;
  if (!periods.length) return <p className={styles.message}>{t("No saved rank history.")}</p>;

  const all = room === "all";
  const first = periods[0].start, last = periods[periods.length - 1].end;
  const timeline = all ? [] : rankTimeline(segments ?? [], first, last);
  const axis = all ? roomCountAxis(periods) : null;
  const ticks = axis
    ? axis.ticks.map(value => ({ label: String(value), top: 100 - value / axis.maximum * 100 }))
    : Object.entries(RANK_HEIGHTS).map(([label, top]) => ({ label, top }));
  const missing = all ? periods.some(period => !period.hasHistory || !period.counts) : timeline.some(segment => segment.rank === null);
  const saved = all ? periods.some(period => period.hasHistory && period.counts) : timeline.some(segment => segment.rank !== null);
  const tickDate = new Intl.DateTimeFormat(locale, { timeZone, ...(time === "year" ? { year: "numeric" }
    : time === "month" ? { month: "short", year: "2-digit" } : { month: "short", day: "numeric" }) });
  const exactDate = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "medium", timeStyle: "short" });
  const rangeStart = Date.parse(first), rangeDuration = Date.parse(last) - rangeStart;
  const barStride = 100 / periods.length;
  const periodPosition = (index: number) => all ? (index + .5) * barStride
    : ((Date.parse(periods[index].start) + Date.parse(periods[index].end)) / 2 - rangeStart) / rangeDuration * 100;
  const countDescriptions = periods.map(period => {
    const end = t("Through {date}", { date: exactDate.format(Date.parse(period.end) - 1) });
    const summary = period.counts ? t("A {a}, B {b}, C {c}, Unknown {unknown}", {
      a: period.counts.A, b: period.counts.B, c: period.counts.C, unknown: period.counts.Unknown,
    }) : "";
    return [end, summary, period.hasHistory ? "" : t("No saved rank history")].filter(Boolean).join(" · ");
  });
  const timelineDescriptions = timeline.map(segment => t("{start} – {end} · {rank}", {
    start: exactDate.format(segment.start), end: exactDate.format(segment.end), rank: segment.rank ?? t("No saved rank history"),
  }));

  return <figure className={styles.chart}>
    {(all || missing) && <figcaption className={styles.legend}>
      {all && HISTORY_RANKS.map(rank => <span key={rank}><i className={styles[rank]} />{rank === "Unknown" ? t(rank) : rank}</span>)}
      {missing && <span><i className={styles.missing} />{t("No saved rank history")}</span>}
    </figcaption>}
    {!saved && <p className={styles.message}>{t("No saved rank history for this range.")}</p>}
    <div className={styles.chartFrame}>
      <div className={styles.axis} aria-hidden="true">
        {ticks.map(tick => <span key={tick.label} style={{ top: `${tick.top}%` }}>{tick.label}</span>)}
      </div>
      <div ref={scroll} className={styles.scroll} tabIndex={0} role="region" aria-label={t(all ? "Room counts at period end" : "Room rank over time")}>
        <div className={styles.chartContent} style={{ minWidth: `${Math.max(240, periods.length * 43)}px` }} aria-hidden="true">
          <div className={styles.plot}>
            {ticks.map(tick => <div key={tick.label} className={styles.gridLine} style={{ top: tick.top === 100 ? "calc(100% - 1px)" : `${tick.top}%` }} />)}
            {axis ? periods.map((period, index) => {
              const counts = period.counts;
              return <div className={styles.barColumn} key={period.start} title={countDescriptions[index]}
                style={{ left: `${index * barStride}%`, width: `${barStride}%` }}>
                {counts ? HISTORY_RANKS.map(rank => counts[rank] > 0 && <span key={rank}
                  className={`${styles[rank]}${period.hasHistory ? "" : ` ${styles.noHistory}`}`} style={{ height: `${counts[rank] / axis.maximum * 100}%` }} />)
                  : <span className={`${styles.missing} ${styles.missingBar}`} />}
              </div>;
            }) : timeline.map((segment, index) => {
              const { left, width, rank, fromRank } = segment;
              return <Fragment key={segment.start}>
                <div className={`${styles.segment} ${rank ? styles[rank] : styles.missing}`}
                  title={timelineDescriptions[index]} style={{ left: `${left}%`, width: `${width}%`, top: rank ? `${RANK_HEIGHTS[rank]}%` : 0 }} />
                {rank && fromRank && rank !== fromRank && <span className={`${styles.step} ${styles[rank]}`} style={{
                  left: `${left}%`, top: `${Math.min(RANK_HEIGHTS[rank], RANK_HEIGHTS[fromRank])}%`,
                  height: `${Math.abs(RANK_HEIGHTS[rank] - RANK_HEIGHTS[fromRank])}%`,
                }} />}
              </Fragment>;
            })}
          </div>
          <div className={styles.periods}>
            {periods.map((period, index) => <time key={period.start} dateTime={period.start}
              style={{ left: `${periodPosition(index)}%` }}>{tickDate.format(Date.parse(period.start))}</time>)}
          </div>
        </div>
        <ul className={styles.assistive}>
          {(all ? countDescriptions : timelineDescriptions).map((description, index) => <li key={index}>{description}</li>)}
        </ul>
      </div>
    </div>
  </figure>;
}

export default function RoomRankHistory({ rooms }: { rooms: Pick<RankedRoom, "id" | "number">[] }) {
  const { t } = useUiLanguage();
  const [open, setOpen] = useState(false);
  const [room, setRoom] = useState("all");
  const [time, setTime] = useState<HistoryTime>("day");
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<HistoryResult>();
  const selectedRoom = room === "all" || rooms.some(option => option.id === room) ? room : "all";
  const before = cursors.at(-1) ?? null;
  const selection = JSON.stringify([selectedRoom, time, before, retry]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    async function load() {
      try {
        const query = new URLSearchParams({ room: selectedRoom, time });
        if (before) query.set("before", before);
        const response = await fetch(`/api/room-ranker/history?${query}`, {
          headers: await authorizationHeaders(), cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("Rank history request failed");
        const payload: HistoryPayload = await response.json();
        if (payload.room !== selectedRoom || payload.time !== time || !Array.isArray(payload.periods)) throw new Error("Invalid rank history");
        if (active) setResult({ selection, payload });
      } catch {
        if (active) setResult({ selection, error: true });
      } finally { window.clearTimeout(timeout); }
    }
    void load();
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [open, selectedRoom, time, before, selection]);

  const current = result?.selection === selection ? result : undefined;
  const olderCursor = current && "payload" in current ? current.payload.olderCursor : null;
  return <details className={styles.history} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t("Room Rank Over Time")}</summary>
    {open && <div className={styles.content}>
      <div className={styles.filters}>
        <label>{t("Room")}<select value={selectedRoom} onChange={event => { setRoom(event.target.value); setCursors([null]); }}>
          <option value="all">{t("All Rooms")}</option>
          {rooms.map(option => <option key={option.id} value={option.id}>{option.number}</option>)}
        </select></label>
        <label>{t("Time", { context: "Room Rank History" })}<select value={time} onChange={event => { setTime(event.target.value as HistoryTime); setCursors([null]); }}>
          {Object.entries(HISTORY_TIMES).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
        </select></label>
        {(olderCursor || before) && <div className={styles.navigation} role="group" aria-label={t("History periods")}>
          <button type="button" disabled={!olderCursor}
            onClick={() => { if (olderCursor) setCursors(previous => [...previous, olderCursor]); }}>{t("Older")}</button>
          <button type="button" disabled={!before}
            onClick={() => setCursors(previous => previous.length > 1 ? previous.slice(0, -1) : previous)}>{t("Newer")}</button>
        </div>}
      </div>
      {!current ? <p className={styles.message} role="status">{t("Loading rank history…")}</p>
        : "error" in current ? <div className={styles.failure} role="alert">
          <span>{t("Rank history could not be loaded.")}</span>
          <button type="button" onClick={() => setRetry(value => value + 1)}>{t("Retry")}</button>
        </div> : <HistoryChart payload={current.payload} />}
    </div>}
  </details>;
}
