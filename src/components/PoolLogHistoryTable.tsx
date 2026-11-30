"use client";

import { useUiLanguage } from "@/components/UiLanguageProvider";
import { useTimeFormat } from "@/components/TimeFormatProvider";
import type { UiLanguage } from "@/lib/i18n/ui";
import { bromineBands, sampleLocationLabel } from "@/lib/pool-log";
import { timeFormatOptions } from "@/lib/ui/time-format";

export type PoolLogHistoryEntry = Record<string, unknown> & {
  id: string;
  log_date?: string;
  updated_at?: string;
};

export default function PoolLogHistoryTable({ entries, caption, language }: {
  entries: readonly PoolLogHistoryEntry[];
  caption?: string;
  language?: UiLanguage;
}) {
  const { t, locale } = useUiLanguage(language);
  const timeFormat = useTimeFormat();

  return (
    <div className="mt-3 overflow-x-auto" role={caption ? "region" : undefined} aria-label={caption} tabIndex={caption ? 0 : undefined}>
      <table className="w-full min-w-[1550px] border-collapse text-sm">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead><tr>{["Date", "AM pH", "AM bromine", "PM pH", "PM bromine", "Sample location", "Flow rate (GPM)", "Water temp (°F)", "Main drain visible", "Filter backwashed", "Attention needed", "Closure / reason", "Remarks", "Recorded by", "Last updated"].map((heading) => <th key={heading} scope="col" className="border border-slate-700 p-2 text-left print:border-black">{t(heading)}</th>)}</tr></thead>
        <tbody>{entries.map((entry) => {
          const bandLabel = (period: "am" | "pm") => {
            const band = entry[`sanitizer_band_${period}`];
            return bromineBands.find(([value]) => value === band)?.[1] ?? entry[`sanitizer_${period}`] ?? "—";
          };
          const amLocation = entry.sample_location_am;
          const pmLocation = entry.sample_location_pm;
          const location = amLocation === pmLocation
            ? t(sampleLocationLabel(amLocation || pmLocation))
            : `AM: ${t(sampleLocationLabel(amLocation))}; PM: ${t(sampleLocationLabel(pmLocation))}`;
          const closure = entry.closure_condition === true
            ? `${t("Closed")}: ${entry.closure_reason || t("Reason not recorded")}`
            : entry.closure_condition === false ? t("Open") : t("Not recorded");
          return <tr key={entry.id}>
            <td className="border border-slate-700 p-2 print:border-black">{entry.log_date ?? "—"}</td>
            <td className="border border-slate-700 p-2 print:border-black">{String(entry.ph_am ?? "—")}</td>
            <td className="border border-slate-700 p-2 print:border-black">{String(bandLabel("am"))}</td>
            <td className="border border-slate-700 p-2 print:border-black">{String(entry.ph_pm ?? "—")}</td>
            <td className="border border-slate-700 p-2 print:border-black">{String(bandLabel("pm"))}</td>
            <td className="border border-slate-700 p-2 print:border-black">{t(location)}</td>
            <td className="border border-slate-700 p-2 print:border-black">{String(entry.flow_rate_gpm ?? "—")}</td>
            <td className="border border-slate-700 p-2 print:border-black">{String(entry.temperature_f ?? "—")}</td>
            <td className="border border-slate-700 p-2 print:border-black">{entry.main_drain_visible === true ? t("Yes") : entry.main_drain_visible === false ? t("No") : t("Not recorded")}</td>
            <td className="border border-slate-700 p-2 print:border-black">{entry.filter_backwashed === true ? t("Yes") : entry.filter_backwashed === false ? t("No") : t("Not recorded")}</td>
            <td className="border border-slate-700 p-2 print:border-black">{entry.requires_attention === true ? t("Yes") : entry.requires_attention === false ? t("No") : t("Not recorded")}</td>
            <td className="border border-slate-700 p-2 print:border-black">{closure}</td>
            <td className="whitespace-pre-wrap border border-slate-700 p-2 print:border-black">{String(entry.remarks || "—")}</td>
            <td className="border border-slate-700 p-2 print:border-black">{String(entry.completed_by_initials || "—")}</td>
            <td className="border border-slate-700 p-2 print:border-black">{entry.updated_at ? new Date(String(entry.updated_at)).toLocaleString(locale, { timeZone: "America/Chicago", ...timeFormatOptions(timeFormat) }) : "—"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  );
}
