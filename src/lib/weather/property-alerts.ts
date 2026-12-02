import { getCache } from "@vercel/functions";
import type { WeatherOfficialAdvisory } from "./manual-alert";
import { manualWeatherAlertScope } from "./manual-alert-environment";
import { weatherRetryAt } from "./weather-retry";

export const NWS_WEATHER_API = "https://api.weather.gov";
const PROPERTY_WEATHER_POINT = "40.138080,-88.251416";
const ALERT_SOURCE = `${NWS_WEATHER_API}/alerts/active?point=${PROPERTY_WEATHER_POINT}`;
const NWS_ARCHIVE_MS = 7 * 86_400_000;
const ACTIVE_POINT_READ = Symbol.for("cmpri.official-weather-point.v1");
const CACHE_KEY = "residence-inn-champaign";
type AlertReading = {
  status: "live" | "unavailable";
  source: string;
  receivedAt: string;
  sourceTimestamp: null;
  data: Record<string, unknown> | null;
  error: string | null;
  retryAt?: number;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

async function readAlertCollection(source: string, signal: AbortSignal, timeout: number): Promise<AlertReading> {
  let retryAt: number | null = null;
  try {
    const response = await fetch(source, {
      headers: { Accept: "application/geo+json", "User-Agent": "CMPRIWeatherPreview/1.0 (https://cmpri-engineering.com)" },
      cache: "no-store", credentials: "omit", redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
    if (!response.ok) {
      retryAt = weatherRetryAt(response.headers.get("Retry-After"));
      throw new Error("NWS returned HTTP " + response.status + (response.status >= 300 && response.status < 400 ? "; redirects are not followed." : "."));
    }
    if (response.url) {
      const returned = new URL(response.url), requested = new URL(source);
      if (returned.origin !== requested.origin || returned.pathname !== requested.pathname || returned.username || returned.password
        || returned.hash || returned.searchParams.toString() !== requested.searchParams.toString()) {
        throw new Error("NWS returned an unverified response URL.");
      }
    }
    const data = record(await response.json());
    if (!data || !Array.isArray(data.features)) throw new Error("NWS returned no verifiable feature collection.");
    return { status: "live" as const, source, receivedAt: new Date(Date.now()).toISOString(), sourceTimestamp: null, data, error: null };
  } catch (error) {
    return { status: "unavailable" as const, source, receivedAt: new Date(Date.now()).toISOString(),
      sourceTimestamp: null, data: null, ...(retryAt === null ? {} : { retryAt }),
      error: error instanceof Error ? error.message : "The official NWS request was unavailable." };
  }
}

type ActivePointRead = { value?: AlertReading; pending?: { result: Promise<AlertReading>; deadline: number } };

function activePointRead() {
  const runtime = globalThis as typeof globalThis & { [ACTIVE_POINT_READ]?: ActivePointRead };
  return runtime[ACTIVE_POINT_READ] ??= {};
}

export function latestPropertyWeatherAlertCheck() {
  return Date.parse(activePointRead().value?.receivedAt ?? "");
}

function sharedPointCache() {
  const scope = manualWeatherAlertScope();
  if (!scope) return null;
  try { return getCache({ namespace: `cmpri-official-point-v1-${scope}` }); }
  catch { return null; }
}

function remotePointReading(value: unknown): AlertReading | null {
  const reading = record(value);
  if (!reading || reading.source !== ALERT_SOURCE || !Number.isFinite(Date.parse(String(reading.receivedAt)))) return null;
  if (reading.status === "live" && Array.isArray(record(reading.data)?.features)) return value as AlertReading;
  if (reading.status === "unavailable" && reading.data === null) return value as AlertReading;
  return null;
}

function reusable(reading: AlertReading | undefined, now: number, maxAge: number) {
  if (!reading) return false;
  const age = now - Date.parse(reading.receivedAt);
  const freshness = reading.status === "live" ? maxAge : Math.min(10_000, maxAge);
  return (age >= 0 && age < freshness) || (reading.retryAt ?? 0) > now;
}

function unavailableActivePoint(error: string): AlertReading {
  return { status: "unavailable", source: ALERT_SOURCE, data: null, sourceTimestamp: null,
    receivedAt: new Date(Date.now()).toISOString(), error };
}

export async function readPropertyWeatherAlerts(signal: AbortSignal, timeout = 12_000, maxAge = 45_000) {
  if (signal.aborted) return unavailableActivePoint("The official weather check was canceled.");
  const entry = activePointRead();
  const cache = sharedPointCache();
  if (!entry.pending && cache && !reusable(entry.value, Date.now(), maxAge)) {
    const remote = remotePointReading(await cache.get(CACHE_KEY).catch(() => null));
    if (remote && (!entry.value || Date.parse(remote.receivedAt) > Date.parse(entry.value.receivedAt))) entry.value = remote;
  }
  if (signal.aborted) return unavailableActivePoint("The official weather check was canceled.");
  const now = Date.now();
  if (entry.value && reusable(entry.value, now, maxAge)) return entry.value;
  entry.pending ??= { result: readAlertCollection(ALERT_SOURCE, AbortSignal.any([]), timeout).then(async value => {
    entry.value = value;
    const retrySeconds = Math.ceil(((value.retryAt ?? 0) - Date.now()) / 1000);
    await cache?.set(CACHE_KEY, value, { ttl: Math.max(125, retrySeconds) }).catch(() => {});
    return value;
  }).finally(() => { entry.pending = undefined; }), deadline: now + timeout };
  const pending = entry.pending;
  if (pending.deadline <= now + timeout) return pending.result;

  // A write may join a longer dashboard read, but it keeps its shorter deadline.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  return new Promise<AlertReading>(resolve => {
    const stop = () => resolve(unavailableActivePoint("The official weather check timed out."));
    deadline.addEventListener("abort", stop, { once: true });
    void pending.result.then(value => {
      deadline.removeEventListener("abort", stop);
      resolve(value);
    });
  });
}

function alertId(value: unknown): string {
  if (typeof value !== "string") return "";
  const id = value.split("/alerts/").at(-1) ?? "";
  try { return decodeURIComponent(id); } catch { return id; }
}

function alertTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function actual(properties: Record<string, unknown> | null) {
  return Boolean(properties && (properties.status == null || properties.status === "Actual"));
}

function isCancellation(properties: Record<string, unknown> | null) {
  return String(properties?.messageType).toLowerCase() === "cancel";
}

function referencedIds(references: unknown) {
  const items = Array.isArray(references) ? references : typeof references === "string" ? references.split(/\s+/) : [];
  return items.flatMap(item => typeof item === "string" ? item.split(/[,\s]+/) : [record(item)?.identifier, record(item)?.id])
    .map(alertId).filter(Boolean);
}

function identities(feature: Record<string, unknown> | null, properties: Record<string, unknown>) {
  return [feature?.id, properties.id, properties["@id"]].map(alertId).filter(Boolean);
}

function endTimes(properties: Record<string, unknown>) {
  return [alertTime(properties.expires), alertTime(properties.ends)].filter(time => time !== null);
}

/** A positive result lasts until the last verified active bulletin ends. */
export type PropertyOfficialBulletin = {
  id: string;
  issued: number;
  expires: number;
  event: string;
  text: string;
  severity: WeatherOfficialAdvisory["severity"];
};

function originalText(value: unknown) {
  return typeof value === "string" && value.trim() ? value : "";
}

export function propertyWeatherAlertStatus(data: unknown, now: number): { known: boolean; activeUntil: number; bulletins: PropertyOfficialBulletin[] } {
  const features = record(data)?.features;
  if (!Array.isArray(features)) return { known: false, activeUntil: 0, bulletins: [] };
  const canceled = new Set<string>();
  for (const feature of features) {
    const properties = record(record(feature)?.properties);
    if (actual(properties) && isCancellation(properties)) referencedIds(properties?.references).forEach(id => canceled.add(id));
  }

  let known = true;
  let activeUntil = 0;
  const bulletins = new Map<string, PropertyOfficialBulletin>();
  for (const entry of features) {
    const feature = record(entry);
    const properties = record(feature?.properties);
    if (!properties) { known = false; continue; }
    if (isCancellation(properties) || !actual(properties) || identities(feature, properties).some(id => canceled.has(id))) continue;
    const effective = alertTime(properties.effective);
    if (effective !== null && effective > now) continue;
    const times = endTimes(properties);
    if (!times.length) { known = false; continue; }
    const expires = Math.min(...times);
    if (expires <= now) continue;
    activeUntil = Math.max(expires, activeUntil);
    const event = originalText(properties.event);
    const level = /\b(advisory|watch|warning)$/i.exec(event.trim())?.[1].toLowerCase();
    if (level !== "advisory" && level !== "watch" && level !== "warning") continue;
    const issued = alertTime(properties.sent) ?? effective ?? 0;
    const description = originalText(properties.description) || originalText(properties.headline) || event;
    const instruction = originalText(properties.instruction);
    const text = instruction ? `${description}\n\n${instruction}` : description;
    const id = identities(feature, properties)[0] ?? `${event}:${issued}:${expires}`;
    const prior = bulletins.get(id);
    if (!prior || prior.issued <= issued) bulletins.set(id, { id, issued, expires, event, text, severity: level });
  }
  return { known: known || activeUntil > now, activeUntil, bulletins: [...bulletins.values()] };
}

/** Replay the bounded point archive after a gap in live reads. Null means the gap could not be verified. */
export async function readPropertyWeatherAlertGap(from: number, until: number, signal: AbortSignal, timeout: number): Promise<boolean | null> {
  const start = Math.max(from, until - NWS_ARCHIVE_MS + 60_000);
  const parameters = new URLSearchParams({ point: PROPERTY_WEATHER_POINT, start: new Date(start).toISOString(),
    end: new Date(until).toISOString(), status: "actual", limit: "200" });
  const { data } = await readAlertCollection(`${NWS_WEATHER_API}/alerts?${parameters}`, signal, timeout);
  if (!Array.isArray(data?.features)) return null;
  const canceled = new Map<string, number>();
  for (const entry of data.features) {
    const properties = record(record(entry)?.properties);
    if (!actual(properties) || !isCancellation(properties)) continue;
    const time = alertTime(properties?.sent) ?? alertTime(properties?.effective);
    if (time !== null) for (const id of referencedIds(properties?.references)) canceled.set(id, Math.min(canceled.get(id) ?? Infinity, time));
  }
  let complete = !record(data.pagination)?.next && start === from;
  for (const entry of data.features) {
    const feature = record(entry), properties = record(feature?.properties);
    if (!properties) { complete = false; continue; }
    if (!actual(properties) || isCancellation(properties)) continue;
    const begins = alertTime(properties.effective) ?? alertTime(properties.sent);
    const ends = endTimes(properties);
    if (begins === null || !ends.length) { complete = false; continue; }
    const end = Math.min(...ends, ...identities(feature, properties).map(id => canceled.get(id) ?? Infinity));
    if (Math.max(begins, from) < Math.min(end, until)) return true;
  }
  return complete ? false : null;
}
