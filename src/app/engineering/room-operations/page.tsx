"use client";
import { useUiLanguage } from "@/components/UiLanguageProvider";
import { useTimeFormat } from "@/components/TimeFormatProvider";
import { formatWallTime, timeFormatOptions } from "@/lib/ui/time-format";
import type { TimeFormat } from "@/lib/profile-preferences";
import LoyaltyBadge from "@/components/LoyaltyBadge";

import { canOpenRoomOperations } from "@/lib/dashboard/menu-access";
import { nextGuestDisplayChange, projectGuestRoom, type GuestRoom, type GuestReport, type GuestReportKind } from "@/lib/room-guest-reports";
import { checkoutDeadlinePassed, roomAfterScheduledCheckout, type RoomCheckoutRecord } from "@/lib/room-operations-reports";
import { useEffect, useMemo, useRef, useState } from "react";
import ModalDashboardLink from "@/components/ModalDashboardLink";
import GuestReportsImport, { type GuestReportsImportHandle } from "./GuestReportsImport";
import RoomOpsUploadControl from "./RoomOpsUploadControl";
import uploadStyles from "./GuestReportsImport.module.css";
import { useRouter } from "next/navigation";
import { hasCapability, loadCmpriSession, type CmpriClientSession } from "@/lib/auth/client-session";
import { HOTEL_TIME_ZONE } from "@/lib/constants";
import { currentRoomGroupBadges } from "@/lib/room-group-badges";
import GuestGroupBadge from "@/components/GuestGroupBadge";
import { acceptedRoomOps, cachedRoomOps, importedRoomOps, readAcceptedRoomOps, refreshRoomOpsFromDrive, rememberRoomOps, type AcceptedSnapshot } from "./accepted-room-ops";

type RoomOperation = {
  company?: string; group_name?: string; incoming_company?: string;
  room: string;
  checkout_date: string | null;
  checkout_time: string | null;
  room_status: string | null;
  arrival_date: string | null;
  arrival_time: string | null;
  move_from: string | null;
  move_to: string | null;
  guest_name: string | null;
  loyalty_tier?:string|null;
  incoming_loyalty_tier?:string|null;
  room_type: string | null;
  guest_code: string | null;
  guest_arrival_date: string | null;
  stay_nights: number | null;
  reserved: boolean | null;
  imported_at: string | null;
  report_date: string | null;
  source_report_date: string | null;
  source_uploaded_at: string | null;
  checkout_source_report_date: string | null;
  checkout_source_uploaded_at: string | null;
  incoming_name: string | null;
  incoming_type: string | null;
  incoming_code: string | null;
  incoming_block_indicator: string | null;
  incoming_reserved: boolean | null;
};

type Summary = {
  departures: number;
  reserved: number;
  vacantReady: number;
  vacantDirty: number;
};

function hotelDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: HOTEL_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function displayRooms(snapshot: AcceptedSnapshot | null, now: Date, today: string): RoomOperation[] {
  if (!snapshot) return [];
  const source = snapshot.rows as (RoomOperation & GuestRoom)[];
  if (snapshot.guestProjection) {
    const reports = source.find(row => row.guest_report_bundle)?.guest_report_bundle as Partial<Record<GuestReportKind, GuestReport>> | undefined;
    return source.map(row => projectGuestRoom(row, now, HOTEL_TIME_ZONE, reports)).sort(naturalRoomCompare);
  }
  const scheduled = new Set(snapshot.scheduledCheckouts);
  return source.map(row => snapshot.requestedDate === today && scheduled.has(row.room) && row.checkout_date && row.checkout_time
    && checkoutDeadlinePassed(row.checkout_date, row.checkout_time, now, HOTEL_TIME_ZONE)
    ? roomAfterScheduledCheckout(row as RoomOperation & RoomCheckoutRecord) : row).sort(naturalRoomCompare);
}

function previousHotelDate() {
  return new Date(new Date(`${hotelDate()}T12:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
}

function naturalRoomCompare(a: RoomOperation, b: RoomOperation) {
  return a.room.localeCompare(b.room, undefined, { numeric: true, sensitivity: "base" });
}

function roomStatusClass(status: string | null) {
  const value = String(status || "").trim().toLowerCase();
  if (value.includes("vacant ready") || value === "vr") return "border-green-400/45 bg-green-950/35 text-green-200";
  if (value.includes("vacant dirty") || value === "vd") return "border-amber-400/45 bg-amber-950/35 text-amber-200";
  return "border-slate-600 bg-slate-900 text-slate-300";
}

function isOutOfOrder(status: string | null) {
  const value = String(status || "").trim().toLowerCase();
  return value === "ooo" || value.includes("out of order") || value.includes("out-of-order");
}

function displayDate(value: string | null, locale = "en-US") {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "—";
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(parsed.getTime())
    ? "—"
    : new Intl.DateTimeFormat(locale, { timeZone: HOTEL_TIME_ZONE, month: "short", day: "numeric" }).format(parsed);
}

function displayCheckoutTime(value: string | null, timeFormat: TimeFormat, locale: string) {
  const minutes = value?.replace(/^(\d{1,2}:\d{2}):[0-5]\d(?=\s*(?:[ap]\.?\s*m\.?)?$)/i, "$1");
  return formatWallTime(minutes || "11:00", timeFormat, locale);
}

function displayHotelTimestamp(value: string | null, locale: string, timeFormat: TimeFormat) {
  if (!value) return "Unavailable";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(locale, {
      timeZone: HOTEL_TIME_ZONE,
      dateStyle: "medium",
      timeStyle: "short",
      ...timeFormatOptions(timeFormat),
    }).format(parsed);
}

function daysUntilCheckout(value: string | null, today = hotelDate()) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const checkoutDate = new Date(`${value}T00:00:00Z`);
  const todayDate = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(checkoutDate.getTime()) || Number.isNaN(todayDate.getTime())) return null;
  return Math.round((checkoutDate.getTime() - todayDate.getTime()) / 86_400_000);
}

function checkoutLabel(row: Pick<RoomOperation, "checkout_date" | "checkout_time">, today = hotelDate(), locale = "en-US", timeFormat: TimeFormat = "12h") {
  if (!row.checkout_date) return "";
  const days = daysUntilCheckout(row.checkout_date, today);
  const time = displayCheckoutTime(row.checkout_time, timeFormat, locale);
  if (days === 0) return `Checkout today · ${time}`;
  if (days === 1) return `Checkout tomorrow · ${time}`;
  if (days !== null && days < 0) return `Overdue · ${displayDate(row.checkout_date, locale)} · ${time}`;
  return `${displayDate(row.checkout_date, locale)} · ${time}`;
}

function checkoutClass(days: number | null) {
  const pill = "rounded-full border px-2 py-0.5 text-xs font-semibold";
  if (days === 0) return `${pill} border-green-400/45 bg-green-950/35 text-green-200`;
  if (days === 1) return `${pill} border-yellow-400/45 bg-yellow-950/35 text-yellow-200`;
  if (days !== null && days < 0) return `${pill} border-red-400/45 bg-red-950/35 text-red-200`;
  return "text-xs text-slate-400";
}

function summaryFor(rows: RoomOperation[]): Summary {
  return rows.reduce<Summary>((summary, row) => {
    if (row.checkout_date) summary.departures += 1;
    if (row.reserved) summary.reserved += 1;
    const status = String(row.room_status || "").trim().toLowerCase();
    if (status.includes("vacant ready") || status === "vr") summary.vacantReady += 1;
    if (status.includes("vacant dirty") || status === "vd") summary.vacantDirty += 1;
    return summary;
  }, { departures: 0, reserved: 0, vacantReady: 0, vacantDirty: 0 });
}

function RoomIdentity({ row }: { row: RoomOperation }) {
  const { t } = useUiLanguage();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-lg font-black text-white">{t("Room")}{" "}{row.room}</span>
    </div>
  );
}

function CheckoutPill({ row, today }: { row: RoomOperation; today: string }) {
  const { t, tt, locale } = useUiLanguage();
  const timeFormat = useTimeFormat();
  const label = checkoutLabel(row, today, locale, timeFormat);
  if (!label) return null;
  const carriedOver = Boolean(row.checkout_source_report_date && row.checkout_source_report_date < today);
  const provenance = [
    t("Source report date: {date}.", { date: row.checkout_source_report_date || t("Unavailable") }),
    t("Uploaded: {date} (America/Chicago).", { date: displayHotelTimestamp(row.checkout_source_uploaded_at, locale, timeFormat) }),
    ...(carriedOver ? [t("Carried-over data.")] : []),
  ].join(" ");
  return (
    <details className="group relative">
      <summary
        className={`${checkoutClass(daysUntilCheckout(row.checkout_date, today))} cursor-help list-none`}
        aria-label={t("{label}. {provenance} Activate for details.", { label: t(label), provenance: provenance })}
        title={tt(provenance)}
      >
        {t(label)}{carriedOver ? t(" · Carried-over data") : ""}
      </summary>
      <div
        role="tooltip"
        className="absolute left-0 top-full z-20 mt-1 hidden w-64 rounded-lg border border-slate-600 bg-slate-900 p-2 text-xs font-normal text-slate-200 shadow-xl group-hover:block group-focus-within:block group-open:block"
      >
        <div>{t("Source report date:")}{" "}{row.checkout_source_report_date || t("Unavailable")}</div>
        <div>{t("Uploaded:")}{" "}{displayHotelTimestamp(row.checkout_source_uploaded_at, locale, timeFormat)}{" "}{t("(America/Chicago)")}</div>
        {carriedOver ? <div className="mt-1 font-semibold text-amber-200">{t("Carried-over data")}</div> : null}
      </div>
    </details>
  );
}

function MovePill({ row }: { row: RoomOperation }) {
  const { t } = useUiLanguage();
  if (!row.move_from && !row.move_to) return null;
  return (
    <span className="rounded-full border border-red-400/60 bg-red-950/70 px-2 py-0.5 text-xs font-bold text-red-100">{t("Move from")}{" "}{row.move_from || "—"}{row.move_to ? t(" → {value0}", { value0: row.move_to }) : ""}
    </span>
  );
}

function RoomDetails({ row, today }: { row: RoomOperation; today: string }) {
  const { t, locale } = useUiLanguage();
  const timeFormat = useTimeFormat();
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <RoomIdentity row={row} />
        {row.room_status ? isOutOfOrder(row.room_status)
          ? <span className="rounded-full border border-red-400/45 bg-red-950/35 px-2 py-0.5 text-xs font-semibold text-red-200">{t(row.room_status)}</span>
          : <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${roomStatusClass(row.room_status)}`}>{t(row.room_status)}</span> : null}
        {row.reserved ? <span className="rounded-full border border-fuchsia-400/45 bg-fuchsia-950/35 px-2 py-0.5 text-xs font-semibold text-fuchsia-200">{t("Reserved")}</span> : null}
        <CheckoutPill row={row} today={today} />
        <MovePill row={row} />
      </div>
      {row.guest_name ? <div data-room-ops-guest className="mt-1 flex flex-wrap items-center gap-1 break-words text-sm font-normal text-slate-100"><span>{row.guest_name}</span><GuestGroupBadge badge={currentRoomGroupBadges(row).guest_group_badge} className="inline-block h-[1em] w-auto max-w-[2em] shrink-0 object-contain"/><LoyaltyBadge tier={row.loyalty_tier}/></div> : null}
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-400">
        {row.stay_nights ? <span>{t("LOS:")}{" "}{row.stay_nights}{" "}{t("nights")}</span> : null}
      </div>
      {row.incoming_name || row.incoming_type || row.incoming_code || row.arrival_date || row.arrival_time || row.incoming_block_indicator ? (
        <div className="mt-1 text-sm text-sky-200">{t("Incoming:")}{" "}{row.incoming_loyalty_tier&&<LoyaltyBadge tier={row.incoming_loyalty_tier}/>} {row.incoming_name || t("Name unavailable")} <GuestGroupBadge badge={currentRoomGroupBadges(row).incoming_group_badge} className="inline-block h-[1em] w-auto max-w-[2em] object-contain"/>
          {row.incoming_type ? t(" · {value0}", { value0: row.incoming_type }) : ""}
          {row.incoming_code ? t(" · {value0}", { value0: row.incoming_code }) : ""}
          {row.arrival_date ? t(" · {value0}", { value0: displayDate(row.arrival_date, locale) }) : ""}
          {row.arrival_time ? t(" {value0}", { value0: displayCheckoutTime(row.arrival_time, timeFormat, locale) }) : ""}
          {row.incoming_block_indicator ? t(" · {value0}", { value0: row.incoming_block_indicator }) : ""}
        </div>
      ) : null}
    </div>
  );
}

export default function RoomOperationsPage() {
  const { t, locale } = useUiLanguage();
  const router = useRouter();
  const [session, setSession] = useState<CmpriClientSession | null>(null);
  const [date, setDate] = useState(() => hotelDate());
  const [now, setNow] = useState(() => new Date());
  const today = hotelDate(now);
  const [snapshot, setSnapshot] = useState<AcceptedSnapshot | null>(null);
  const snapshotInfo = snapshot?.requestedDate === date ? snapshot : null;
  const rows = useMemo(() => displayRooms(snapshotInfo, now, today), [snapshotInfo, now, today]);
  const [query, setQuery] = useState("");
  const [loadError, setLoadError] = useState<{ date: string; message: string } | null>(null);
  const message = loadError?.date === date ? loadError.message : "";
  const loading = !snapshotInfo && !message;
  const [activeSummary, setActiveSummary] = useState<keyof Summary | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const guestImportRef = useRef<GuestReportsImportHandle>(null);
  const [guestImportBusy, setGuestImportBusy] = useState(false);

  useEffect(() => {
    if (!snapshotInfo) return;
    const candidates = snapshotInfo.guestProjection ? snapshotInfo.rows : rows;
    const next = nextGuestDisplayChange(candidates as GuestRoom[], new Date(), HOTEL_TIME_ZONE);
    const timer = window.setTimeout(() => {
      const current = new Date();
      const day = hotelDate(current);
      if (day !== today) setDate(selected => selected === today ? day : selected);
      setNow(current);
    }, Math.max(1, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [snapshotInfo, rows, today]);

  useEffect(() => {
    let active = true;
    void loadCmpriSession().then((current) => {
      if (!active) return;
      if (!canOpenRoomOperations(current.user)) {
        router.replace(current.landing);
        return;
      }
      setSession(current);
    }).catch(() => {
      if (active) router.replace("/");
    });
    return () => { active = false; };
  }, [router]);

  useEffect(() => {
    if (!session) return;
    const cache = acceptedRoomOps(session);
    const controller = new AbortController();
    const lookup = () => cachedRoomOps(cache, date, hotelDate());
    const cached = lookup();
    const refreshing = cache.refreshing;

    async function load() {
      if (cached) return cached;
      if (refreshing) await refreshing.catch(() => undefined);
      if (controller.signal.aborted) return;
      return lookup() ?? readAcceptedRoomOps(date, controller.signal);
    }

    const accept = (stored: AcceptedSnapshot | undefined) => {
      if (!stored || controller.signal.aborted) return;
      // An explicitly refreshed result takes precedence over an older read already in flight.
      const accepted = lookup() ?? stored;
      if (!rememberRoomOps(cache, accepted)) return;
      setSnapshot(accepted);
      setLoadError(null);
    };
    void load().then(accept, (error: unknown) => {
      if (controller.signal.aborted) return;
      setLoadError({ date, message: error instanceof Error ? error.message : "Unable to load daily room operations." });
    });
    if (cached && refreshing) {
      void refreshing.then(({ snapshot }) => { if (snapshot) accept(lookup()); }, () => undefined);
    }
    return () => controller.abort();
  }, [date, session]);

  function showAccepted(snapshot: AcceptedSnapshot) {
    setSnapshot(snapshot);
    setDate(snapshot.requestedDate);
    setNow(new Date());
    setLoadError(null);
  }

  function handleImportCommitted(importedDate: string, importedRows: GuestRoom[]) {
    if (!session) return;
    const accepted = importedRoomOps(importedDate, importedRows);
    if (rememberRoomOps(acceptedRoomOps(session), accepted)) showAccepted(accepted);
  }

  async function refreshFromDrive() {
    if (!session) throw Error("Sign in again to continue.");
    const result = await refreshRoomOpsFromDrive(acceptedRoomOps(session));
    if (result.snapshot) showAccepted(result.snapshot);
    return result.notice;
  }

  const summary = useMemo(() => summaryFor(rows), [rows]);
  const summaryCards: Array<[keyof Summary, string, number]> = [
    ["departures", "Departures", summary.departures],
    ["reserved", "Reserved", summary.reserved],
    ["vacantReady", "Vacant Ready", summary.vacantReady],
    ["vacantDirty", "Vacant Dirty", summary.vacantDirty],
  ];
  const summaryRows = useMemo(() => {
    if (!activeSummary) return [];
    return rows.filter((row) => {
      const status = String(row.room_status || "").trim().toLowerCase();
      if (activeSummary === "departures") return !!row.checkout_date;
      if (activeSummary === "reserved") return row.reserved === true;
      if (activeSummary === "vacantReady") return status.includes("vacant ready") || status === "vr";
      if (activeSummary === "vacantDirty") return status.includes("vacant dirty") || status === "vd";
      return false;
    });
  }, [activeSummary, rows]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((row) => [
      row.room,
      row.guest_name,
      row.room_status,
      row.room_type,
      row.guest_code,
      row.move_from,
      row.move_to,
    ].some((value) => String(value || "").toLowerCase().includes(needle)));
  }, [query, rows]);

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-5 text-slate-100 sm:px-6">
      <div className="mx-auto w-full space-y-4">
        <header className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 shadow-xl sm:flex-row sm:items-center sm:justify-between">
          <div data-cmpri-page-heading className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <ModalDashboardLink className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm font-semibold text-slate-200 hover:bg-slate-800">{t("Dashboard")}</ModalDashboardLink>
              <h1 className="text-xl font-black tracking-tight">{t("Daily Room Operations")}</h1>
            </div>
            <p className="mt-2 text-sm text-slate-400">{t("The latest accepted report stays available until a newer verified report replaces it. Guest stays expire at their recorded dates and times without another upload. Scheduled checkout is not physical checkout confirmation.")}</p>
          </div>
          <div className="flex flex-wrap items-end gap-2 sm:shrink-0 sm:flex-nowrap">
            <label className={uploadStyles.dateControl}>{t("Report Date")}<input type="date" min={previousHotelDate()} max={today} value={date} onChange={(event) => { if (event.target.value) setDate(event.target.value); }} className="mt-1 block rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100" />
            </label>
            {hasCapability(session, "edit_tickets") ? (
              <RoomOpsUploadControl open={importOpen} busy={guestImportBusy}
                onDrive={()=>{setImportOpen(false);guestImportRef.current?.fetchDrive();}}
                onFile={()=>{setImportOpen(true);guestImportRef.current?.chooseFiles();}}
                onToggle={()=>setImportOpen(open=>!open)}/>
            ) : null}
          </div>
        </header>

        {hasCapability(session, "edit_tickets") ? (
          <GuestReportsImport ref={guestImportRef} open={importOpen} date={date} onDateChange={setDate} onCommitted={handleImportCommitted} onBusyChange={setGuestImportBusy} onRefreshDrive={refreshFromDrive}/>
        ) : null}

        <section className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {summaryCards.map(([key, label, value]) => (
            <button key={key} type="button" onClick={() => setActiveSummary(key)} className="rounded-xl border border-slate-800 bg-slate-900/65 p-3 text-left hover:border-slate-600">
              <div className="cmpri-modal-kpi-value text-2xl font-black text-white">{value}</div>
              <div className="text-xs font-semibold text-slate-400">{t(label)}</div>
            </button>
          ))}
        </section>

        {snapshotInfo?.sourceDate ? (
          <p role="status" className="rounded-xl border border-amber-400/35 bg-amber-950/20 px-4 py-3 text-sm text-amber-100">{t("Showing")}{" "}{snapshotInfo.sourceType === "legacy" ? t("legacy room data") : t("room data")}{" "}{t("from")}{" "}{displayDate(snapshotInfo.sourceDate, locale)}
            {snapshotInfo.carriedOver ? t(" for selected date {value0} (carried over)", { value0: displayDate(snapshotInfo.requestedDate, locale) }) : ""}
            {snapshotInfo.provenance ? t(". {value0}", { value0: snapshotInfo.provenance }) : ""}
          </p>
        ) : snapshotInfo ? (
          <p role="status" className="rounded-xl border border-slate-700 bg-slate-900/60 px-4 py-3 text-sm text-slate-300">{t("No accepted or preserved room snapshot is available on or before")}{" "}{displayDate(snapshotInfo.requestedDate, locale)}.
          </p>
        ) : null}

        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm font-bold text-slate-200">{loading ? t("Loading…") : t("{value0} of {value1} rooms", { value0: filtered.length, value1: rows.length })}</div>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("Search room, guest, status, type or code")}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 sm:max-w-md"
            />
          </div>

          {message ? <div className="mb-3 rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-sm text-red-200">{t(message)}</div> : null}
          {!loading && !message && rows.length === 0 ? <div className="rounded-xl border border-dashed border-slate-700 p-8 text-center text-sm text-slate-400">{t("No room-operations snapshot is saved for")}{" "}{date}.</div> : null}

          <div className="space-y-2">
            {filtered.map((row) => (
              <article key={row.room} className="rounded-xl border border-slate-800 bg-slate-950/55 p-3">
                <RoomDetails row={row} today={today} />
              </article>
            ))}
          </div>
        </section>

        {activeSummary && (
          <div className="cmpri-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/80">
            <section role="dialog" aria-modal="true" aria-labelledby="room-summary-title" className="cmpri-modal-shell overflow-y-auto border border-slate-700 bg-slate-950 shadow-2xl">
              <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-400">{t("Daily Room Operations")}</p>
                  <h2 id="room-summary-title" className="mt-1 text-2xl font-bold">{t(summaryCards.find(([key]) => key === activeSummary)?.[1] || "Rooms")} ({summaryRows.length})</h2>
                </div>
                <button type="button" onClick={() => setActiveSummary(null)} className="rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-800">{t("Close")}</button>
              </div>
              <div className="mt-4 space-y-2">
                {summaryRows.length ? summaryRows.map((row) => (
                  <article key={row.room} className="rounded-xl border border-slate-800 bg-slate-900 p-3">
                    <RoomDetails row={row} today={today} />
                  </article>
                )) : <p className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-sm text-slate-400">{t("No rooms match this KPI.")}</p>}
              </div>
            </section>
          </div>
        )}
      </div>
    </main>
  );
}
