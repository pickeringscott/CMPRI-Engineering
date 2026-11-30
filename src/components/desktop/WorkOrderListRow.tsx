"use client";

import { useUiLanguage } from "@/components/UiLanguageProvider";
import { useTimeFormat } from "@/components/TimeFormatProvider";
import { formatWorkOrder } from "@/lib/work-order-reference.js";
import type { TimeFormat } from "@/lib/profile-preferences";
import type { UiLanguage } from "@/lib/i18n/ui";
import { formatWallTime } from "@/lib/ui/time-format";
import PartsStatusPill from "@/components/PartsStatusPill";
import type { PartStatus } from "@/lib/work-order-parts";
import WorkOrderImportPill from "@/components/WorkOrderImportPill";
import GuestGroupBadge from "@/components/GuestGroupBadge";
import type { RoomGroupBadge } from "@/lib/room-group-badges";
import LoyaltyBadge from "@/components/LoyaltyBadge";
import type { MouseEvent } from "react";
import { normalizeKpiStatus } from "@/lib/dashboard/kpi-filters";
import { roomStatusBadge } from "@/lib/room-availability";
import { normalizePrintedTime } from "@/lib/room-operations-reports";
import { HOTEL_TIME_ZONE } from "@/lib/constants";

export type DesktopWorkOrder = Record<string, unknown> & {
  id: string;
  display_id?: string | null;
  import_source?: string | null;
  import_external_id?: string | null;
  room?: string | null;
  room_status?: string | null;
  checkout_date?: string | null;
  checkout_time?: string | null;
  cn_room?: boolean | null;
  guest_group_badge?: RoomGroupBadge | null;
  incoming_group_badge?: RoomGroupBadge | null;
  loyalty_tier?: string|null;
  guest_name?: string|null;
  incoming_loyalty_tier?: string|null;
  incoming_reserved?: boolean;
  room_next_transition_at?: number|null;
  asset_name?: string | null;
  category?: string | null;
  issue?: string | null;
  priority?: string | null;
  parts_status?: PartStatus | null;
  technician_name?: string | null;
  status?: string | null;
  due_by?: string | null;
  created_at?: string | null;
};

export function priorityClass(priority?: string | null) {
  const value = String(priority || "").toLowerCase();
  if (value === "urgent" || value === "high") return "border-red-400/40 bg-red-950/40 text-red-200";
  if (value === "medium") return "border-yellow-400/40 bg-yellow-950/35 text-yellow-200";
  return "border-slate-600 bg-slate-800 text-slate-300";
}

export function statusClass(status?: string | null) {
  const value = normalizeKpiStatus(status).toLowerCase();
  if (value === "pending verification" || value === "in review") return "border-purple-400/50 bg-purple-950/45 text-purple-200";
  if (value === "open") return "border-blue-400/40 bg-blue-950/35 text-blue-200";
  if (value === "in progress") return "border-orange-400/40 bg-orange-950/35 text-orange-200";
  if (value === "completed") return "border-green-400/40 bg-green-950/35 text-green-200";
  if (value === "will not do") return "border-red-400/40 bg-red-950/35 text-red-200";
  return "border-slate-600 bg-slate-800 text-slate-300";
}

function hotelDate() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: HOTEL_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function checkoutDays(value: string, today = hotelDate()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const checkout = new Date(`${value}T00:00:00Z`);
  const current = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(checkout.getTime()) || Number.isNaN(current.getTime())) return null;
  return Math.round((checkout.getTime() - current.getTime()) / 86_400_000);
}

export function checkoutLabel(date?: string | null, time?: string | null, locale = "en-US") {
  if (!date) return null;
  const days = checkoutDays(date);
  const parsed = new Date(`${date.slice(0, 10)}T12:00:00`);
  const displayDate = Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString(locale, { month: "short", day: "numeric" });
  const when = time ? ` · ${time}` : "";
  if (days === 0) return { label: `Checkout today${when}`, className: "border-green-400/45 bg-green-950/35 text-green-200" };
  if (days === 1) return { label: `Checkout tomorrow${when}`, className: "border-blue-400/45 bg-blue-950/35 text-blue-200" };
  if (days !== null && days < 0) return { label: `Overdue · ${displayDate}${when}`, className: "border-red-400/45 bg-red-950/35 text-red-200" };
  return { label: `${displayDate}${when}`, className: "border-transparent bg-transparent text-slate-400" };
}

export function listCheckoutLabel(date?: string | null, time?: string | null, roomStatus?: string | null, today = hotelDate(), locale = "en-US", timeFormat: TimeFormat = "12h") {
  if (!date) return null;
  const parsed = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || parsed.toISOString().slice(0, 10) !== date) return null;
  const displayDate = parsed.toLocaleDateString(locale, { month: "short", day: "numeric", timeZone: "UTC" });
  const normalized = normalizePrintedTime(time || "") || "11:00:00";
  const clock = formatWallTime(normalized.slice(0, 5), timeFormat, locale);
  const displayTime = timeFormat === "12h" && locale === "en-US"
    ? clock.replace(/\s+(AM|PM)$/u, (_, period) => period === "AM" ? " a.m." : " p.m.")
    : clock;
  return {
    label: `C/O ${displayDate}${date === today ? ` · ${displayTime}` : ""}`,
    className: roomStatusBadge(roomStatus)?.className || "border-slate-600 bg-slate-900 text-slate-300",
  };
}

export function priorityLabel(priority?: string | null) {
  const value = String(priority || "").trim();
  const normalized = value.toLowerCase();
  if (normalized === "urgent") return "Urgent Priority";
  if (normalized === "high") return "High Priority";
  if (normalized === "medium") return "Medium Priority";
  if (normalized === "low" || normalized === "normal") return "Normal Priority";
  return value;
}

const rowClass = "flex w-full min-w-0 items-center gap-x-[0.5em] rounded-md border border-slate-700 bg-slate-900 px-[0.6em] py-[0.28em] text-left";

export default function WorkOrderListRow({ order, language, onClick, showMissingFields = true }: {
  order: DesktopWorkOrder;
  language?: UiLanguage;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  showMissingFields?: boolean;
}) {
  const { t, locale } = useUiLanguage(language);
  const timeFormat = useTimeFormat();
  const occupancy = roomStatusBadge(order.room_status);
  const checkout = listCheckoutLabel(order.checkout_date, order.checkout_time, order.room_status, undefined, locale, timeFormat);
  const isDraft = order.is_draft === true;
  const action = t(isDraft ? "Review draft" : "Open work order");
  const label = showMissingFields || (order.room && order.issue)
    ? t("{value0} for {value1}: {value2}", { value0: String(action), value1: String(order.room || t("No location")), value2: String(order.issue || t("No issue description")) })
    : [action, order.display_id && formatWorkOrder(order.display_id), order.room, order.issue].filter(Boolean).join(" · ");

  const content = (
    <div className="preview-row-content">
      <div className="work-order-ticket-line" data-preview-pills>
        {!isDraft && order.display_id && <span className="preview-wo-number">{formatWorkOrder(order.display_id)}</span>}
        {(showMissingFields || order.status) && <span className={`work-order-pill ${statusClass(order.status)}`}>{t(normalizeKpiStatus(order.status))}</span>}
        {!isDraft && order.priority && <span className={`work-order-pill ${priorityClass(order.priority)}`}>{t(priorityLabel(order.priority))}</span>}
        {!isDraft && <PartsStatusPill status={order.parts_status} />}
        {!isDraft && <WorkOrderImportPill order={order} />}
      </div>
      {(showMissingFields || order.room || occupancy || checkout) && <div className="work-order-room-line">
        {(showMissingFields || order.room) && <span className="preview-room">{order.room || t("No location")}</span>}
        {occupancy && <span data-preview-room-status className={`work-order-pill ${occupancy.className}`}>{t(occupancy.label)}</span>}
        {checkout && <span data-work-order-checkout className={`work-order-pill ${checkout.className}`}>{checkout.label.replace(/^C\/O /, t("Check-out") + " ")}</span>}
      </div>}
      {!isDraft && (order.guest_name || order.loyalty_tier || order.guest_group_badge) && <div className="work-order-guest-line">
        {order.guest_name && <span>{order.guest_name}</span>}
        <GuestGroupBadge badge={order.guest_group_badge} className="preview-group-badge" />
        <LoyaltyBadge tier={order.loyalty_tier} />
      </div>}
      {(showMissingFields || order.issue) && <span className="block break-words text-[0.92em] leading-tight text-white">{order.issue || t("No issue description")}</span>}
      {isDraft && <span className="block text-[0.78em] font-semibold leading-tight text-amber-200">{t("Draft — awaiting Chief Engineer approval")}{order.potential_duplicate === true ? t(" · Possible duplicate — review") : ""}</span>}
      <div data-room-occupancy className="preview-incoming">
        {!isDraft && order.incoming_reserved && <>
          <GuestGroupBadge badge={order.incoming_group_badge} className="preview-group-badge" />
          <LoyaltyBadge tier={order.incoming_loyalty_tier} />
          <span className="reserved-pill">{t("Reserved")}</span>
        </>}
      </div>
    </div>
  );

  return onClick ? (
    <button
      data-preview-status={order.status}
      type="button"
      onClick={onClick}
      aria-label={label}
      className={rowClass + " transition-colors hover:border-slate-500 hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-400"}
    >
      {content}
    </button>
  ) : <div data-preview-status={order.status} className={rowClass}>{content}</div>;
}
