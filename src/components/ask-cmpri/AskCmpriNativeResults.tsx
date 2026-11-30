import type { ReactNode } from "react";
import PoolLogHistoryTable, { type PoolLogHistoryEntry } from "@/components/PoolLogHistoryTable";
import WorkOrderListRow, { type DesktopWorkOrder } from "@/components/desktop/WorkOrderListRow";
import { useUiLanguage } from "@/components/UiLanguageProvider";
import { useTimeFormat } from "@/components/TimeFormatProvider";
import { HOTEL_TIME_ZONE } from "@/lib/constants";
import { askScreenFactLabel, askScreenKey, askScreenView, type AskScreenView } from "@/lib/ask-cmpri/source-screen-views";
import type { AskLanguage, AskRecordReference, AskResultFact as Fact, AskResultItem } from "@/lib/ask-cmpri/types";
import { timeFormatOptions } from "@/lib/ui/time-format";
import { workOrderNumber } from "@/lib/work-order-reference.js";
import { PART_STATUSES } from "@/lib/work-order-parts";

function factMap(item: AskResultItem) {
  return new Map((item.facts || []).map(({ label, value }) => [askScreenKey(label), value]));
}

function readWorkOrder(item: AskResultItem) {
  const facts = factMap(item);
  const status = facts.get("room_status") || facts.get("room_availability");
  const partsStatus = PART_STATUSES.find(value => value === facts.get("parts_status"));
  const sourceRoom = item.source === "CMPRI · Work orders"
    ? item.title.match(/^(?:(?:Room|Habitación)\s+)?([^·]+)\s*·\s*WO#\d+$/i)?.[1]?.trim() : undefined;
  const order: DesktopWorkOrder = {
    id: item.record?.id || item.id,
    display_id: workOrderNumber(facts.get("display_id") || facts.get("work_order") || item.record?.label || item.title),
    room: facts.get("room") || sourceRoom,
    room_status: status === "Available" ? "VR" : status,
    status: facts.get("status") || facts.get("ticket_status"),
    issue: item.text || facts.get("reported_issue") || facts.get("issue"),
    priority: facts.get("priority"),
    parts_status: partsStatus,
    checkout_date: facts.get("checkout_date"),
    checkout_time: facts.get("checkout_time"),
    guest_name: facts.get("guest_name"),
    loyalty_tier: facts.get("loyalty_tier"),
    guest_group_badge: groupBadge(facts.get("guest_group_badge")),
    incoming_reserved: facts.get("incoming_reserved") === "true",
    incoming_loyalty_tier: facts.get("incoming_loyalty_tier"),
    incoming_group_badge: groupBadge(facts.get("incoming_group_badge")),
    import_source: facts.get("import_source"),
    import_external_id: facts.get("import_external_id"),
  };
  const consumed = new Set(["id", "display_id", "work_order", "room", "room_status", "room_availability", "status", "ticket_status", "issue", "reported_issue", "priority", "parts_status", "checkout_date", "checkout_time", "guest_name", "loyalty_tier", "guest_group_badge", "incoming_reserved", "incoming_loyalty_tier", "incoming_group_badge", "import_source", "import_external_id"]);
  return { order, extra: (item.facts || []).filter(fact => !consumed.has(askScreenKey(fact.label))) };
}

function groupBadge(value: string | undefined) {
  return value === "big-ten" || value === "railway-cn" || value === "flyover-studios" ? value : undefined;
}

const poolFields = new Set(["id", "log_date", "ph_am", "ph_pm", "sanitizer_band_am", "sanitizer_band_pm", "sanitizer_am", "sanitizer_pm",
  "sample_location_am", "sample_location_pm", "flow_rate_gpm", "temperature_f", "main_drain_visible", "filter_backwashed", "requires_attention",
  "closure_condition", "closure_reason", "remarks", "completed_by_initials", "updated_at"]);

function readPoolLog(item: AskResultItem): PoolLogHistoryEntry {
  const facts = factMap(item);
  return { ...Object.fromEntries([...facts].filter(([key]) => poolFields.has(key)).map(([key, value]) =>
    [key, ["main_drain_visible", "filter_backwashed", "requires_attention", "closure_condition"].includes(key)
      ? value === "true" ? true : value === "false" ? false : undefined : value])), id: item.id };
}

function orderedFacts(facts: readonly Fact[], view: AskScreenView) {
  const positions = new Map(view.fields?.map(([key], index) => [key, index]));
  return [...facts].sort((a, b) =>
    (positions.get(askScreenKey(a.label)) ?? Infinity) - (positions.get(askScreenKey(b.label)) ?? Infinity));
}

function displayFacts(item: AskResultItem, view: AskScreenView): Fact[] {
  const facts = (item.facts || []).filter(({ label, value }) => value && !["id", "hotel_id"].includes(askScreenKey(label)));
  if (view.layout === "table" && view.fields?.some(([key]) => key === "description") && item.text && !factMap(item).has("description")) {
    facts.push({ label: "description", value: item.text });
  }
  if (view.title === "Parts Catalog" || view.title === "Pool Pump Room") {
    const read = factMap(item);
    const onHand = read.get("quantity_on_hand"), reserved = read.get("quantity_reserved");
    if (onHand && reserved && !read.has("available") && Number.isFinite(Number(onHand)) && Number.isFinite(Number(reserved))) {
      facts.push({ label: "available", value: String(Number(onHand) - Number(reserved)) });
    }
    const unit = read.get("unit_of_measure");
    if (unit) return orderedFacts(facts.filter(fact => askScreenKey(fact.label) !== "unit_of_measure").map(fact =>
      ["quantity_on_hand", "quantity_reserved", "available"].includes(askScreenKey(fact.label)) ? { ...fact, value: `${fact.value} ${unit}` } : fact), view);
  }
  return orderedFacts(facts, view);
}

type Presentation = { view: AskScreenView; language?: AskLanguage };

function NativeFacts({ facts, view, language }: Presentation & { facts: readonly Fact[] }) {
  const { t } = useUiLanguage(language);
  return facts.length ? <dl className="ask-native-facts">
    {facts.map((fact, index) => <div key={index}>
      <dt>{t(askScreenFactLabel(view, fact.label))}</dt>
      <dd><NativeValue fact={fact} view={view} language={language} /></dd>
    </div>)}
  </dl> : null;
}

function NativeValue({ fact: { value, label, kind }, view, language }: Presentation & { fact: Fact }) {
  const { t, locale } = useUiLanguage(language);
  const timeFormat = useTimeFormat();
  const key = askScreenKey(label);
  if ((kind === "boolean" || key === "active" || view.title === "Pool Status" && key === "closed") && (value === "true" || value === "false")) {
    if (view.title === "Pool Status" && key === "closed") return t(value === "true" ? "Closed" : "Open");
    if (key === "active") return t(value === "true" ? "Active" : "Inactive");
    return t(value === "true" ? "Yes" : "No");
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && /(?:_at|_date)$/.test(key)) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return <time dateTime={value}>{date.toLocaleString(locale, { timeZone: HOTEL_TIME_ZONE, ...timeFormatOptions(timeFormat) })}</time>;
  }
  let structured: unknown;
  if (kind === "structured") {
    try { structured = JSON.parse(value); } catch { /* Keep a bounded excerpt for truncated source data. */ }
  }
  if (structured && typeof structured === "object") return <StructuredFacts value={structured} view={view} language={language} />;
  if (key === "content" && view.title === "Notepad") {
    return value.replace(/<\/(?:p|div|li)>|<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  }
  return /(?:^|_)(?:status|priority)$/.test(key) ? t(value) : value;
}

function StructuredFacts({ value, view, language }: Presentation & { value: unknown }) {
  if (Array.isArray(value)) return value.length ? <ul className="ask-native-values">
    {value.map((entry, index) => <li key={index}><StructuredFacts value={entry} view={view} language={language} /></li>)}
  </ul> : "—";
  if (value && typeof value === "object") {
    const facts = Object.entries(value).filter(([key]) => !["id", "hotel_id"].includes(key))
      .map(([label, entry]): Fact => ({ label, value: typeof entry === "string" ? entry : JSON.stringify(entry) || "—",
        ...(typeof entry === "boolean" ? { kind: "boolean" } : entry && typeof entry === "object" ? { kind: "structured" } : {}) }));
    return <NativeFacts facts={orderedFacts(facts, view)} view={view} language={language} />;
  }
  return value == null ? "—" : String(value);
}

type Open = (record: AskRecordReference) => void;
type ItemLinks = (item: AskResultItem) => ReactNode;
type Group = { view: AskScreenView; items: AskResultItem[] };
type Sections = Group | { items: AskResultItem[] } | { joined: AskResultItem };

function NativeGroup({ group, summary, language, openRecord, renderLinks }: {
  group: Group; summary: string; language?: AskLanguage; openRecord: Open; renderLinks: ItemLinks;
}) {
  const { view, items } = group;
  const { t } = useUiLanguage(language);
  const title = t(view.title);
  const rows = items.map(item => ({ item, facts: displayFacts(item, view) }));
  return <section className="ask-native-section" data-native-layout={view.layout} aria-label={title}>
    <h4>{title}</h4>
    {view.layout === "work-orders" ? <ul className="cmpri-work-order-list ask-native-work-orders">
      {items.map(item => {
        const { order, extra } = readWorkOrder(item);
        return <li key={item.id}>
          <WorkOrderListRow order={order} language={language} showMissingFields={false}
            onClick={item.record ? () => openRecord(item.record!) : undefined} />
          <NativeFacts facts={orderedFacts(extra.filter(({ value }) => value), view)} view={view} language={language} />
          {renderLinks({ ...item, record: undefined, links: item.links?.filter(link => link.kind !== item.record?.kind || link.id !== item.record?.id) })}
        </li>;
      })}
    </ul> : view.layout === "pool-log" ? <>
      <PoolLogHistoryTable entries={items.map(readPoolLog)} caption={title} language={language} />
      {items.map(item => {
        const extra = (item.facts || []).filter(({ label, value }) => value && !poolFields.has(askScreenKey(label)));
        return extra.length ? <div key={item.id}><NativeFacts facts={extra} view={view} language={language} /></div> : null;
      })}
      {renderLinks(items[0])}
    </> : view.layout === "table" ? <NativeTable rows={rows} view={view} language={language} renderLinks={renderLinks} /> :
      <ul className="ask-native-records">{rows.map(({ item, facts }) => <li key={item.id}>
        <h5>{item.title}</h5>
        {item.text?.trim() && item.text.trim() !== summary && <p className="ask-hit-copy">{item.text}</p>}
        <NativeFacts facts={facts} view={view} language={language} />
        {renderLinks(item)}
      </li>)}</ul>}
  </section>;
}

function NativeTable({ rows, view, language, renderLinks }: Presentation & {
  rows: { item: AskResultItem; facts: Fact[] }[]; renderLinks: ItemLinks;
}) {
  const { t } = useUiLanguage(language);
  const columns = orderedFacts([...new Map(rows.flatMap(({ facts }) => facts.map(fact => [askScreenKey(fact.label), fact] as const))).values()], view);
  const title = t(view.title);
  return <div className="ask-result-table-scroll" role="region" aria-label={title} tabIndex={0}>
    <table className="ask-result-table">
      <caption className="sr-only">{title}</caption>
      <thead><tr>{columns.length ? columns.map(({ label }) => <th key={label} scope="col">{t(askScreenFactLabel(view, label))}</th>) : <th scope="col">{t("Record")}</th>}</tr></thead>
      <tbody>{rows.map(({ item, facts }) => {
        const values = new Map(facts.map(fact => [askScreenKey(fact.label), fact]));
        const description = !values.has("description") && item.text ? <p className="ask-hit-copy">{item.text}</p> : null;
        return <tr key={item.id}>{columns.length ? columns.map(({ label }, index) => {
          const value = <NativeValue fact={values.get(askScreenKey(label)) || { label, value: "—" }} view={view} language={language} />;
          return index === 0 ? <th key={label} scope="row">{value}{description}{renderLinks(item)}</th> : <td key={label}>{value}</td>;
        }) : <th scope="row">{item.title}{description}{renderLinks(item)}</th>}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export function AskCmpriNativeResults({ items, summary, language, openRecord, renderLinks, renderFallback }: {
  items: readonly AskResultItem[]; summary: string; language?: AskLanguage; openRecord: Open; renderLinks: ItemLinks;
  renderFallback: (item: AskResultItem) => ReactNode;
}) {
  const sections: Sections[] = [];
  const groups = new Map<AskScreenView | undefined, Group | { items: AskResultItem[] }>();
  for (const item of items) {
    if (item.joinedRecords?.some(askScreenView)) {
      groups.clear();
      sections.push({ joined: item });
      continue;
    }
    const view = askScreenView(item);
    const group = groups.get(view);
    if (group) group.items.push(item);
    else {
      const section = view ? { view, items: [item] } : { items: [item] };
      groups.set(view, section);
      sections.push(section);
    }
  }
  return <>{sections.map((section, index) => {
    if ("joined" in section) {
      const item = section.joined;
      const records = item.joinedRecords || [];
      const shownLinks = new Set(records.flatMap(record => [record.record, ...record.links || []]).map(link => link && `${link.kind}:${link.id}`));
      return <div key={item.id} className="ask-native-join">
        <AskCmpriNativeResults items={records} summary={summary} language={language} openRecord={openRecord} renderLinks={renderLinks} renderFallback={renderFallback} />
        {renderLinks({ ...item, record: item.record && !shownLinks.has(`${item.record.kind}:${item.record.id}`) ? item.record : undefined,
          links: item.links?.filter(link => !shownLinks.has(`${link.kind}:${link.id}`)) })}
      </div>;
    }
    return "view" in section
      ? <NativeGroup key={index} group={section} summary={summary} language={language} openRecord={openRecord} renderLinks={renderLinks} />
      : <ul key={index} className="ask-result-list">{section.items.map(renderFallback)}</ul>;
  })}</>;
}
