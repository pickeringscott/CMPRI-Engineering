import "server-only";
import { randomUUID } from "node:crypto";
import { getCache } from "@vercel/functions";
import { manualWeatherAlertScope } from "../weather/manual-alert-environment";
import { parsePublishedWeatherSnapshot, type PublishedWeatherRecord, type PublishedWeatherSnapshot } from "../weather/weather-publication";

const CACHE_KEY = "residence-inn-champaign-animation";
const RETENTION_SECONDS = 300; // Keep removals and expirations visible to clients with requests already in flight.
const writes = new Map<string, Promise<PublishedWeatherSnapshot>>();

function cacheFor(scope: string) {
  return getCache({ namespace: `cmpri-weather-animation-v1-${scope}` });
}

export async function readPublishedWeather(): Promise<PublishedWeatherSnapshot | null> {
  const scope = manualWeatherAlertScope();
  if (!scope) return null;
  const value = await cacheFor(scope).get(CACHE_KEY);
  if (value == null) return null;
  const snapshot = parsePublishedWeatherSnapshot(value);
  if (!snapshot) throw new Error("The shared weather publication could not be read.");
  return snapshot;
}

export async function writePublishedWeather(record: PublishedWeatherRecord | null): Promise<PublishedWeatherSnapshot> {
  const scope = manualWeatherAlertScope();
  if (!scope) throw new Error("Shared weather publishing is unavailable on this environment.");
  const prior = writes.get(scope);
  const write = Promise.resolve(prior).catch(() => {}).then(async () => {
    const cache = cacheFor(scope);
    const now = Date.now();
    const current = parsePublishedWeatherSnapshot(await cache.get(CACHE_KEY), now);
    const updatedAt = Math.max(now, (current?.updatedAt ?? 0) + 1);
    const snapshot = parsePublishedWeatherSnapshot({ updatedAt, revision: randomUUID(), record }, now);
    if (!snapshot || (record && !snapshot.record)) throw new Error("The weather publication expired before it was saved.");
    const ttl = RETENTION_SECONDS + Math.max(0, Math.ceil(((record?.expiresAt ?? now) - now) / 1000));
    await cache.set(CACHE_KEY, snapshot, { ttl });
    return snapshot;
  });
  writes.set(scope, write);
  try {
    return await write;
  } finally {
    if (writes.get(scope) === write) writes.delete(scope);
  }
}
