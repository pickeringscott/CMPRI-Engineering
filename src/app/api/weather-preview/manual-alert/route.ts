import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { getCache, type RuntimeCache } from "@vercel/functions";
import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/server/auth";
import { profileIsChiefEngineerOrSystemAdmin } from "@/lib/server/roles";
import { autoSnowIceAdvisory, cachedActiveSnowIceAdvisory, prefetchSnowIceForecast, SNOW_ICE_RETENTION_MS } from "@/lib/server/weather-snow-ice-advisory";
import { parseWeatherManualAlert, type WeatherManualAlert, type WeatherOfficialAdvisory } from "@/lib/weather/manual-alert";
import { manualWeatherAlertScope } from "@/lib/weather/manual-alert-environment";
import { latestPropertyWeatherAlertCheck, propertyWeatherAlertStatus, readPropertyWeatherAlertGap, readPropertyWeatherAlerts, type PropertyOfficialBulletin } from "@/lib/weather/property-alerts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 40;

const CACHE_NAMESPACE = "cmpri-weather-advisory-v1";
const ACTIVE_PROPERTY_ADVISORY_REFRESH_MS = 25_000;
const STABLE_OFFICIAL_REFRESH_MS = 120_000;
const ADVERSE_OFFICIAL_REFRESH_MS = 90_000;
const WARNING_OFFICIAL_REFRESH_MS = 25_000;
const OFFICIAL_ERROR_RETRY_MS = 10_000;
const OFFICIAL_PUBLISH_MAX_AGE_MS = 5_000;
const OFFICIAL_REQUEST_TIMEOUT_MS = 5_000;
const OFFICIAL_READ_GAP_MS = 65_000;
const WAIT_MS = 20_000;
const POLL_MS = 1_250;
const MAX_PAYLOAD_BYTES = 16_384;

type Published = { revision: string; publishedAt: number; alert: WeatherManualAlert };
type Presentation = { revision: string; alert: WeatherManualAlert };
type StoredAddition = { addition: string };
type OfficialReading = { checkedAt: number; coveredAt: number; activeUntil: number; known: boolean; bulletins: PropertyOfficialBulletin[] };
type OfficialStatus = "active" | "clear" | "unavailable";
type Official = { status: OfficialStatus; bulletin: Omit<WeatherOfficialAdvisory, "addition"> | null };
type Store = { cache: RuntimeCache; scope: string };
type Snapshot = { alert: WeatherManualAlert | null; official: WeatherOfficialAdvisory | null; publicationId: string | null;
  revision: string; nwsActive: boolean; nwsStatus: OfficialStatus };
const officialChecks = new Map<string, Promise<OfficialReading>>();
const LEVEL = { advisory: 1, watch: 2, warning: 3 };

function response(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" } });
}

async function access(request: NextRequest, write = false) {
  const scope = manualWeatherAlertScope();
  if (!scope) {
    return response({ error: "Weather alert delivery is unavailable on this deployment." }, 404);
  }
  if (/^Bearer\s+cmpri_mcp_/i.test(request.headers.get("authorization") ?? "")) {
    return response({ error: "Sign in to CMPRI to use Weather alerts." }, 401);
  }
  const auth = await requireUser(request);
  if (!auth) return response({ error: "Sign in to CMPRI to use Weather alerts." }, 401);
  if (write && !profileIsChiefEngineerOrSystemAdmin(auth.principal.profile)) {
    return response({ error: "Only the Chief Engineer and System Admin can publish or delete Weather alerts." }, 403);
  }
  const namespace = `${CACHE_NAMESPACE}-${scope}-${auth.principal.hotelId}`;
  return { cache: getCache({ namespace }), scope: namespace };
}

function ttl(until: number) {
  return Math.max(1, Math.ceil((until - Date.now()) / 1000));
}

async function coverOfficialGap(cache: RuntimeCache, coveredAt: number, now: number, signal: AbortSignal) {
  if (now - coveredAt <= OFFICIAL_READ_GAP_MS) return now;
  const [publication, automatic] = await Promise.all([currentPublication(cache), cachedActiveSnowIceAdvisory(cache)]);
  const targets = [
    publication ? { key: publication.revision, start: publication.publishedAt, expires: publication.alert.expires } : null,
    automatic ? { key: automatic.key, start: automatic.activatedAt, expires: automatic.expires + SNOW_ICE_RETENTION_MS } : null,
  ];
  const covered = await Promise.all(targets.map(async target => {
    if (!target || await cache.get(removalKey(target.key))) return now;
    const from = Math.max(target.start, coveredAt);
    if (now - from <= OFFICIAL_READ_GAP_MS) return now;
    const occurred = await readPropertyWeatherAlertGap(from, now, signal, OFFICIAL_REQUEST_TIMEOUT_MS);
    if (occurred) await cache.set(removalKey(target.key), true, { ttl: ttl(target.expires) });
    return occurred === null ? from : now;
  }));
  return Math.min(...covered);
}

async function currentOfficial({ cache, scope }: Store, publishing = false, prefetch = false): Promise<Official> {
  const previous = await cache.get("nws") as OfficialReading | null;
  if (prefetch && !previous) {
    // On a cold read there is no known NWS takeover. Warm the forecast without
    // waiting for the active-alert feed or generating an alert before precedence is resolved.
    void Promise.all([currentPublication(cache), cachedActiveSnowIceAdvisory(cache)])
      .then(([manual, automatic]) => manual || automatic ? undefined : prefetchSnowIceForecast(cache, scope)).catch(() => {});
  }
  const now = Date.now();
  const active = previous?.activeUntil && previous.activeUntil > now;
  let maxAge = publishing ? OFFICIAL_PUBLISH_MAX_AGE_MS : !previous?.known ? OFFICIAL_ERROR_RETRY_MS :
    active ? previous.bulletins?.some(bulletin => bulletin.severity === "warning" && bulletin.expires > now)
      ? WARNING_OFFICIAL_REFRESH_MS : ADVERSE_OFFICIAL_REFRESH_MS : STABLE_OFFICIAL_REFRESH_MS;
  if (!publishing && maxAge > ACTIVE_PROPERTY_ADVISORY_REFRESH_MS && previous && now - previous.checkedAt >= ACTIVE_PROPERTY_ADVISORY_REFRESH_MS) {
    // Give an existing property notice the same fast official takeover protection.
    const [manual, automatic] = await Promise.all([currentPublication(cache), cachedActiveSnowIceAdvisory(cache)]);
    if (manual || automatic) maxAge = ACTIVE_PROPERTY_ADVISORY_REFRESH_MS;
  }
  if (active === false) maxAge = Math.min(maxAge, OFFICIAL_PUBLISH_MAX_AGE_MS);
  const fresh = previous && Array.isArray(previous.bulletins) && now - previous.checkedAt < maxAge
    && (!previous.activeUntil || previous.activeUntil > now)
    && !(latestPropertyWeatherAlertCheck() > previous.checkedAt);
  if (fresh) return officialSnapshot(previous);
  let pending = officialChecks.get(scope);
  if (!pending) {
    pending = (async () => {
      // Share the request across readers. A single disconnected browser must not cancel it.
      const signal = new AbortController().signal;
      const result = await readPropertyWeatherAlerts(signal, OFFICIAL_REQUEST_TIMEOUT_MS, maxAge);
      const checkedAt = Date.parse(result.receivedAt);
      const observed = propertyWeatherAlertStatus(result.data, Date.now());
      const latest = await cache.get("nws") as OfficialReading | null;
      if (latest && latest.checkedAt > checkedAt) return latest;
      const coveredAt = (latest ?? previous)?.coveredAt ?? 0;
      const reading: OfficialReading = {
        checkedAt,
        known: observed.known,
        activeUntil: observed.known ? observed.activeUntil : (latest ?? previous)?.activeUntil ?? 0,
        coveredAt: !observed.known ? coveredAt : observed.activeUntil ? now : await coverOfficialGap(cache, coveredAt, now, signal),
        bulletins: observed.known ? observed.bulletins : (latest ?? previous)?.bulletins ?? [],
      };
      // Retain the last verified active end time during a later source outage.
      await cache.set("nws", reading, { ttl: Math.max(120, ttl(reading.activeUntil)) });
      return reading;
    })().finally(() => officialChecks.delete(scope));
    officialChecks.set(scope, pending);
  }
  return officialSnapshot(await pending);
}

function hash(value: string, length: number) {
  return createHash("sha256").update(value).digest("hex").slice(0, length);
}

function officialSnapshot(reading: OfficialReading): Official {
  const now = Date.now();
  if (reading.activeUntil <= now) return { status: reading.known && !reading.activeUntil ? "clear" : "unavailable", bulletin: null };
  const active = (reading.bulletins ?? []).filter(bulletin => bulletin.expires > now);
  active.sort((a, b) => LEVEL[b.severity] - LEVEL[a.severity] || a.issued - b.issued || a.id.localeCompare(b.id));
  if (!active.length) return { status: "active", bulletin: null };
  return { status: "active", bulletin: {
    key: `nws-${hash(JSON.stringify(active), 32)}`, text: active.map(bulletin => bulletin.text).join("\n\n"),
    expires: Math.max(...active.map(bulletin => bulletin.expires)), severity: active[0].severity,
  } };
}

function removalKey(revision: string) { return `removed:${revision}`; }
function editionKey(revision: string) { return `edition:${revision}`; }
function additionKey(key: string) { return `addition:${key}`; }

async function removePublished(cache: RuntimeCache, publication: Published) {
  // Only invalidate the revision we observed. A later publication can race this operation.
  await cache.set(removalKey(publication.revision), true, { ttl: ttl(publication.alert.expires) });
}

async function currentPublication(cache: RuntimeCache): Promise<Published | null> {
  const publication = await cache.get("published") as Published | null;
  return publication && parseWeatherManualAlert(publication.alert) && !await cache.get(removalKey(publication.revision)) ? publication : null;
}

async function snowIcePublication({ cache, scope }: Store): Promise<Published | null> {
  const alert = await autoSnowIceAdvisory(cache, scope);
  if (!alert || await cache.get(removalKey(alert.sourceKey))) return null;
  return { revision: alert.sourceKey, publishedAt: Date.now(), alert };
}

async function presentation(cache: RuntimeCache, publication: Published) {
  const saved = await cache.get(editionKey(publication.revision)) as Presentation | null;
  if (!saved) return { revision: "", alert: publication.alert };
  return { revision: saved.revision, alert: { ...saved.alert, expires: publication.alert.expires } };
}

async function snapshot(store: Store, { status: nwsStatus, bulletin }: Official): Promise<Snapshot> {
  const { cache } = store;
  const publication = await currentPublication(cache);
  if (nwsStatus === "active") {
    const automatic = await cachedActiveSnowIceAdvisory(cache);
    await Promise.all([
      publication ? removePublished(cache, publication) : undefined,
      automatic ? revokeSnowIce(cache, automatic.key, automatic.expires) : undefined,
    ]);
    const saved = bulletin ? await cache.get(additionKey(bulletin.key)) as StoredAddition | null : null;
    const official = bulletin ? { ...bulletin, addition: saved?.addition ?? "" } : null;
    const revision = official ? `none:active:${official.key}:${hash(official.addition, 16)}` : "none:active";
    return { alert: null, official, publicationId: null, revision, nwsStatus, nwsActive: true };
  }
  const current = publication ?? await snowIcePublication(store);
  const edition = current ? await presentation(cache, current) : null;
  const publicationId = current?.revision ?? null;
  const revision = [publicationId ?? "none", nwsStatus, edition?.revision,
    edition?.alert.source === "snow-ice" ? hash(JSON.stringify(edition.alert), 12) : ""].filter(Boolean).join(":");
  return { alert: edition?.alert ?? null, official: null, publicationId, revision, nwsStatus, nwsActive: false };
}

async function revokeSnowIce(cache: RuntimeCache, key: string, expires: number) {
  const marker = removalKey(key);
  if (!await cache.get(marker)) await cache.set(marker, true, { ttl: ttl(expires + SNOW_ICE_RETENTION_MS) });
}

function unavailable() {
  return response({ error: "Weather alert delivery is temporarily unavailable." }, 503);
}

export async function GET(request: NextRequest) {
  const store = await access(request);
  if (store instanceof Response) return store;
  const since = new URL(request.url).searchParams.get("revision");
  if (since !== null && !/^[A-Za-z0-9:-]{1,100}$/.test(since)) return response({ error: "Invalid Weather alert revision." }, 400);
  const deadline = Date.now() + WAIT_MS;
  try {
    for (;;) {
      const state = await snapshot(store, await currentOfficial(store, false, true));
      if (since !== state.revision || Date.now() >= deadline) return response(state);
      await delay(Math.min(POLL_MS, deadline - Date.now()), undefined, { signal: request.signal });
    }
  } catch { return request.signal.aborted ? new Response(null, { status: 499, headers: { "Cache-Control": "no-store" } }) : unavailable(); }
}

async function readInput(request: NextRequest): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  try {
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        const input: unknown = JSON.parse(body + decoder.decode());
        return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
      }
      bytes += value.byteLength;
      if (bytes > MAX_PAYLOAD_BYTES) { await reader.cancel(); return null; }
      body += decoder.decode(value, { stream: true });
    }
  } catch { return null; }
  finally { reader.releaseLock(); }
}

async function savePresentation(cache: RuntimeCache, publicationId: string, alert: WeatherManualAlert) {
  const expires = alert.expires + (alert.source === "snow-ice" ? SNOW_ICE_RETENTION_MS : 0);
  await cache.set(editionKey(publicationId), { revision: hash(randomUUID(), 16), alert } satisfies Presentation, { ttl: ttl(expires) });
}

function invalidAlert() {
  return response({ error: "Provide a valid banner or radar wallpaper and a future expiration." }, 400);
}

async function saveNwsAddition(store: Store, input: Record<string, unknown>) {
  if (typeof input.key !== "string" || !/^nws-[a-f0-9]{32}$/.test(input.key)
    || typeof input.addition !== "string" || input.addition.length > 2000) {
    return response({ error: "Provide a valid NWS bulletin and property text no longer than 2000 characters." }, 400);
  }
  const official = await currentOfficial(store, true);
  if (official.bulletin?.key !== input.key || official.bulletin.expires <= Date.now()) {
    return response({ ...await snapshot(store, official), error: "The official NWS bulletin changed. Review the current bulletin before adding property text." }, 409);
  }
  await store.cache.set(additionKey(input.key), { addition: input.addition } satisfies StoredAddition, { ttl: ttl(official.bulletin.expires) });
  return response(await snapshot(store, await currentOfficial(store)));
}

async function removeWallpaper(store: Store) {
  const official = await currentOfficial(store);
  const state = await snapshot(store, official);
  if (!state.alert?.override || !state.publicationId) return response(state);
  await savePresentation(store.cache, state.publicationId, { ...state.alert, override: false });
  return response(await snapshot(store, official));
}

async function updateSnowIce(store: Store, input: Record<string, unknown>, official: Official) {
  const state = await snapshot(store, official);
  const { alert: active, publicationId } = state;
  if (active?.source !== "snow-ice" || input.sourceKey !== active.sourceKey || !publicationId) {
    return response({ ...state, error: "The Snow & Ice forecast changed. Review the current advisory before editing it." }, 409);
  }
  const alert = parseWeatherManualAlert({ ...input, expires: active.expires, source: active.source, sourceKey: active.sourceKey });
  if (!alert || (!alert.custom && !alert.override)) return invalidAlert();
  await savePresentation(store.cache, publicationId, alert);
  return response(await snapshot(store, await currentOfficial(store)));
}

export async function POST(request: NextRequest) {
  const store = await access(request, true);
  if (store instanceof Response) return store;
  const input = await readInput(request);
  if (!input) return invalidAlert();
  try {
    if (input.kind === "nws-addition") return await saveNwsAddition(store, input);
    if (input.kind === "remove-wallpaper") return await removeWallpaper(store);
    if (input.kind !== undefined) return invalidAlert();

    const snowIce = input.source === "snow-ice";
    const alert = snowIce ? null : parseWeatherManualAlert(input);
    if (!snowIce && (!alert || (!alert.custom && !alert.override))) return invalidAlert();
    const official = await currentOfficial(store, true);
    if (official.status === "active") {
      const state = await snapshot(store, official);
      return response({ ...state, error: "An active NWS alert takes precedence over Property Advisory." }, 409);
    }
    if (official.status === "unavailable") return response({ error: "NWS alert status could not be verified. Try publishing again when it is available." }, 503);
    if (snowIce) return await updateSnowIce(store, input, official);
    if (!alert || alert.expires <= Date.now()) return response({ error: "Choose a future expiration." }, 400);
    const publication: Published = { revision: randomUUID(), publishedAt: Date.now(), alert };
    await store.cache.set("published", publication, { ttl: ttl(alert.expires) });
    const state = await snapshot(store, await currentOfficial(store));
    return state.nwsActive ? response({ ...state, error: "An active NWS alert takes precedence over Property Advisory." }, 409) : response(state);
  } catch { return unavailable(); }
}

export async function DELETE(request: NextRequest) {
  const store = await access(request, true);
  if (store instanceof Response) return store;
  const { cache } = store;
  try {
    const official = await currentOfficial(store, true);
    if (official.status === "active") {
      if (official.bulletin) await cache.delete(additionKey(official.bulletin.key));
      return response(await snapshot(store, official));
    }
    const publication = await currentPublication(cache);
    if (publication) await removePublished(cache, publication);
    else {
      const automatic = await snowIcePublication(store);
      if (automatic) await revokeSnowIce(cache, automatic.revision, automatic.alert.expires);
    }
    return response(await snapshot(store, official));
  } catch { return unavailable(); }
}
