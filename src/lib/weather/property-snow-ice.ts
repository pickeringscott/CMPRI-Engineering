import { NWS_WEATHER_API } from "./property-alerts";

export const NWS_PROPERTY_FORECAST_POINT = "40.1381,-88.2514";
const HOUR = 3_600_000;
const FORECAST_AGE = 6 * HOUR;
const DAY = 24 * HOUR;
const SUPPORTED_ACCUMULATION_UNITS = new Set(["mm", "cm", "m", "in", "inch", "inches"]);

export type SnowIceInterval = { start: number; end: number; snow: boolean; ice: boolean };
export type SnowIceForecast = { validUntil: number; intervals: SnowIceInterval[] };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function time(value: unknown) {
  return typeof value === "string" ? Date.parse(value) : NaN;
}

function interval(value: unknown) {
  if (typeof value !== "string") return null;
  const parts = value.split("/");
  if (parts.length !== 2) return null;
  const [from, until] = parts;
  const start = time(from);
  const duration = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(until);
  const [weeks, days, hours, minutes, seconds] = duration?.slice(1).map(value => Number(value ?? 0)) ?? [];
  const end = duration ? start + ((weeks * 7 + days) * 24 + hours) * HOUR + minutes * 60_000 + seconds * 1000 : time(until);
  return Number.isFinite(start) && Number.isFinite(new Date(end).getTime()) && end > start ? { start, end } : null;
}

/** Keep the published validity intervals and reject amounts from absent or unknown units. */
export function propertySnowIceForecast(data: unknown, now: number): SnowIceForecast | null {
  const properties = record(record(data)?.properties);
  const issued = time(properties?.updateTime || properties?.updated || properties?.generatedAt);
  if (!Number.isFinite(issued) || issued > now + 5 * 60_000 || now - issued >= FORECAST_AGE) return null;
  const positives: SnowIceInterval[] = [];
  for (const [field, snow] of [["snowfallAmount", true], ["iceAccumulation", false]] as const) {
    const series = record(properties?.[field]);
    const unit = typeof series?.uom === "string" ? series.uom.split(":").at(-1)?.toLowerCase() : undefined;
    if (!unit || !SUPPORTED_ACCUMULATION_UNITS.has(unit) || !Array.isArray(series?.values)) continue;
    for (const entry of series.values) {
      const row = record(entry);
      const amount = row?.value;
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) continue;
      const range = interval(row?.validTime);
      if (range && range.start < now + DAY && range.end > now) positives.push({ ...range, snow, ice: !snow });
    }
  }
  const intervals: SnowIceInterval[] = [];
  for (const positive of positives.sort((a, b) => a.start - b.start || a.end - b.end)) {
    const prior = intervals.at(-1);
    if (!prior || prior.end < positive.start) intervals.push(positive);
    else {
      prior.end = Math.max(prior.end, positive.end);
      prior.snow ||= positive.snow;
      prior.ice ||= positive.ice;
    }
  }
  return { validUntil: issued + FORECAST_AGE, intervals };
}

async function readProperties(url: URL, signal: AbortSignal) {
  const response = await fetch(url.href, {
    headers: { Accept: "application/geo+json", "User-Agent": "CMPRIWeatherPreview/1.0 (https://cmpri-engineering.com)" },
    cache: "no-store", credentials: "omit", redirect: "manual", signal,
  });
  if (!response.ok || (response.url && response.url !== url.href)) return null;
  return record(await response.json());
}

export async function readPropertySnowIceForecast(now: number, signal: AbortSignal): Promise<SnowIceForecast | null> {
  try {
    const point = await readProperties(new URL(`${NWS_WEATHER_API}/points/${NWS_PROPERTY_FORECAST_POINT}`), signal);
    const source = record(point?.properties)?.forecastGridData;
    if (typeof source !== "string") return null;
    const url = new URL(source);
    if (url.origin !== NWS_WEATHER_API || url.username || url.password || url.search || url.hash
      || !/^\/gridpoints\/[A-Z]{3}\/\d{1,4},\d{1,4}$/.test(url.pathname)) return null;
    return propertySnowIceForecast(await readProperties(url, signal), now);
  } catch { return null; }
}
