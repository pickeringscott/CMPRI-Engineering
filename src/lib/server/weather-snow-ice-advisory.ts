import type { RuntimeCache } from "@vercel/functions";
import type { WeatherManualAlert } from "@/lib/weather/manual-alert";
import { readPropertySnowIceForecast, type SnowIceForecast } from "@/lib/weather/property-snow-ice";

const GRID_REFRESH_MS = 5 * 60_000;
const GRID_ERROR_RETRY_MS = 30_000;
const GRID_TIMEOUT_MS = 6_000;
export const SNOW_ICE_RETENTION_MS = 24 * 3_600_000;

type Reading = { checkedAt: number; known: boolean; forecast: SnowIceForecast | null };
type Event = { key: string; start: number; end: number; activatedAt: number };
type ActiveEvent = WeatherManualAlert & { source: "snow-ice"; sourceKey: string };
type ActiveIdentity = { key: string; activatedAt: number; expires: number };
const pendingReads = new Map<string, Promise<Reading>>();

export async function prefetchSnowIceForecast(cache: RuntimeCache, scope: string) {
  const previous = await cache.get("snow-ice-grid") as Reading | null;
  const now = Date.now();
  const maxAge = previous?.known ? GRID_REFRESH_MS : GRID_ERROR_RETRY_MS;
  if (previous && now - previous.checkedAt < maxAge) return previous;
  let pending = pendingReads.get(scope);
  if (!pending) {
    pending = (async () => {
      const forecast = await readPropertySnowIceForecast(now, AbortSignal.timeout(GRID_TIMEOUT_MS));
      const latest = await cache.get("snow-ice-grid") as Reading | null;
      if (latest && latest.checkedAt > now) return latest;
      const retained = forecast ?? latest?.forecast ?? previous?.forecast ?? null;
      const reading: Reading = { checkedAt: now, known: forecast !== null, forecast: retained };
      await cache.set("snow-ice-grid", reading, { ttl: Math.max(60, Math.ceil(((retained?.validUntil ?? now) - now) / 1000)) });
      return reading;
    })().finally(() => pendingReads.delete(scope));
    pendingReads.set(scope, pending);
  }
  return pending;
}

function advisory(snow: boolean, ice: boolean) {
  const accumulation = snow && ice ? "Snow and ice are" : snow ? "Snow accumulation is" : "Ice accumulation is";
  return `${accumulation} forecast for the property. Use caution on sidewalks, parking areas, and entrances.`;
}

export async function autoSnowIceAdvisory(cache: RuntimeCache, scope: string): Promise<ActiveEvent | null> {
  const { forecast, checkedAt } = await prefetchSnowIceForecast(cache, scope);
  const now = Date.now();
  if (!forecast || forecast.validUntil <= now) return null;
  const intervals = forecast.intervals.filter(interval => interval.end > now);
  if (!intervals.length) return null;

  // Forecast updates may shift the endpoints of the same weather event. Keep its
  // existing identity for any overlapping interval, including one already dismissed.
  const stored = await cache.get("snow-ice-events") as Event[] | null;
  const events = (stored ?? []).filter(event => event.end + SNOW_ICE_RETENTION_MS > now).map(event => ({ ...event }));
  const used = new Set<string>();
  const active = intervals.map((interval) => {
    const { start, end } = interval;
    const matches = events.filter(event => !used.has(event.key) && event.start < end && start < event.end);
    matches.sort((a, b) => Math.min(b.end, end) - Math.max(b.start, start) - (Math.min(a.end, end) - Math.max(a.start, start)));
    const prior = matches[0];
    const key = prior?.key ?? `snow-ice:${start}:${end}`;
    used.add(key);
    if (prior) {
      prior.start = Math.min(prior.start, start);
      prior.end = Math.max(prior.end, end);
    } else {
      events.push({ key, start, end, activatedAt: checkedAt });
    }
    return { ...interval, key, activatedAt: prior?.activatedAt ?? checkedAt };
  });
  // A cache implementation may return a shared object reference in local mode.
  if (active.some(interval => !stored?.some(event => event.key === interval.key && event.start <= interval.start && event.end >= interval.end))) {
    const expires = events.reduce((maximum, event) => Math.max(maximum, event.end + SNOW_ICE_RETENTION_MS), now);
    await cache.set("snow-ice-events", events, { ttl: Math.max(1, Math.ceil((expires - now) / 1000)) });
  }

  // Dismissing the nearest event leaves it dismissed until that event window ends.
  // Display the next distinct event only once it is the nearest forecast interval.
  const current = active[0];
  const expires = Math.min(current.end, current.activatedAt + SNOW_ICE_RETENTION_MS);
  if (expires <= now) return null;
  const previous = await cache.get("snow-ice-active") as ActiveIdentity | null;
  if (previous?.key !== current.key || previous.expires !== expires) {
    const identity: ActiveIdentity = { key: current.key, activatedAt: current.activatedAt, expires };
    await cache.set("snow-ice-active", identity, { ttl: Math.max(1, Math.ceil((expires - now) / 1000)) });
  }
  return { severity: "advisory", custom: true, text: advisory(current.snow, current.ice), override: false,
    attention: false, color: "#302600", textColor: "#ffe36c", expires, source: "snow-ice", sourceKey: current.key };
}

export async function cachedActiveSnowIceAdvisory(cache: RuntimeCache) {
  const identity = await cache.get("snow-ice-active") as ActiveIdentity | null;
  return identity && identity.expires > Date.now() ? identity : null;
}
