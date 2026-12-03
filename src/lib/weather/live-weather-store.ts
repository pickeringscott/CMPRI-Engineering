import { normalizeAlerts, normalizeObservation, validateWeatherResource } from "./animation-observation";
import type { DashboardWeather, HourlyPrecipitation } from "./dashboard-weather";
import { browserWeatherPeers, type WeatherPeerMessage, type WeatherPeers } from "./live-weather-peers";
import { parsePublishedWeatherSnapshot, type PublishedWeatherRecord, type PublishedWeatherSnapshot } from "./weather-publication";
import { weatherRetryAt } from "./weather-retry";

export type LiveWeatherPart = "observation" | "alerts";
type WeatherResource = {
  status: "live" | "stale" | "unavailable";
  source: string | null;
  receivedAt?: string;
  sourceTimestamp?: string | null;
  data: Record<string, unknown> | null;
  error?: string | null;
  retryAt?: number;
};
export type LiveWeatherEnvelope = {
  checkedAt: string;
  resources: Partial<Record<LiveWeatherPart, WeatherResource>>;
  dashboard?: DashboardWeather | null;
  hourlyPrecipitation?: HourlyPrecipitation;
  publishedWeather?: PublishedWeatherSnapshot | null;
};
export type LiveWeatherConditions = ReturnType<typeof normalizeObservation> & {
  weights?: Partial<Record<"rain" | "snow" | "freezingRain" | "sleet" | "hail", number>>;
  snow?: number;
  snowReported?: boolean;
};
type WeatherWidgetSnapshot = { dashboard: DashboardWeather | null; conditions: LiveWeatherConditions | null };
type Listener = (part: LiveWeatherPart, payload: LiveWeatherEnvelope) => void;
type PublicationListener = (record: PublishedWeatherRecord | null) => void;

const PARTS = ["observation", "alerts"] as const;
const MINUTE = 60_000;
const ENDPOINT = {
  observation: "/api/weather-preview?part=dashboard",
  alerts: "/api/weather-preview?part=alerts",
};
const CADENCE = {
  stable: { observation: 10 * MINUTE, alerts: 2 * MINUTE },
  adverse: { observation: 5 * MINUTE, alerts: 90_000 },
  warning: { observation: 3 * MINUTE, alerts: MINUTE },
};
const NWS_SOURCES = {
  observation: "https://api.weather.gov/stations/KCMI/observations/latest",
  alerts: "https://api.weather.gov/alerts/active?point=40.138080,-88.251416",
};
const SHARED_STORE = Symbol.for("cmpri.live-weather.v2");
export const EMPTY_WEATHER_WIDGET_SNAPSHOT: WeatherWidgetSnapshot = { dashboard: null, conditions: null };

type Stream = {
  latest: LiveWeatherEnvelope | null;
  lastLive: LiveWeatherEnvelope | null;
  startedAt: number | null;
  inFlight: boolean;
  controller: AbortController | null;
  failures: number;
  retryAt: number;
};

function newStream(): Stream {
  return { latest: null, lastLive: null, startedAt: null, inFlight: false, controller: null, failures: 0, retryAt: 0 };
}

function currentObservation(payload: LiveWeatherEnvelope | null, now: number) {
  if (!payload) return null;
  try { return validateWeatherResource("observation", payload, now).data as LiveWeatherConditions; }
  catch { return null; }
}

export function liveWeatherCadence(observation: LiveWeatherEnvelope | null, alerts: LiveWeatherEnvelope | null, now: number) {
  const conditions = currentObservation(observation, now);
  const source = alerts?.resources.alerts;
  const official = normalizeAlerts(source?.data?.features, source?.source, now);
  const tier = official.alertList.some(alert => /\bwarning$/i.test(alert.event)) ? "warning" :
    official.alertList.length || conditions?.fog || conditions?.lightning || conditions?.intensity ? "adverse" : "stable";
  return { ...CADENCE[tier], tier, nextChange: official.nextChange };
}

function retryDelay(part: LiveWeatherPart, failures: number) {
  if (!failures) return 0;
  const min = part === "observation" ? 3 * MINUTE : MINUTE;
  const max = part === "observation" ? 60 * MINUTE : 10 * MINUTE;
  return Math.min(max, min * 2 ** Math.min(10, failures - 1));
}

function failedResource(part: LiveWeatherPart, previous: WeatherResource | undefined, error: string, at: string): WeatherResource {
  if (previous?.data) return { ...previous, status: "stale", error };
  return { source: NWS_SOURCES[part], data: null, status: "unavailable", receivedAt: at, error };
}

function watchForeground(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  window.addEventListener("pageshow", listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
    window.removeEventListener("pageshow", listener);
  };
}

export function createLiveWeatherStore({
  now = Date.now,
  request = (url: string, init: RequestInit) => fetch(url, init),
  schedule = (callback: () => void, delay: number) => setTimeout(callback, delay),
  cancel = clearTimeout,
  watch = watchForeground,
  peers = undefined as WeatherPeers | undefined,
} = {}) {
  const streams = { observation: newStream(), alerts: newStream() };
  const listeners = new Set<Listener>();
  const publicationListeners = new Set<PublicationListener>();
  let widget = EMPTY_WEATHER_WIDGET_SNAPSHOT;
  let publication: PublishedWeatherSnapshot | null = null;
  let forcePublicationRead = false;
  let leading = !peers;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopWatching: (() => void) | null = null;
  let disconnectPeers: (() => void) | null = null;

  function expirePublication() {
    if (!publication?.record || publication.record.expiresAt > now()) return;
    publication = { ...publication, record: null };
    for (const listener of publicationListeners) listener(null);
  }

  function acceptPublication(input: unknown) {
    const next = parsePublishedWeatherSnapshot(input, now());
    if (!next || publication && next.updatedAt < publication.updatedAt ||
      publication?.revision === next.revision && Boolean(publication.record) === Boolean(next.record)) return;
    const visibleChange = next.record !== null || publication?.record != null;
    publication = next;
    if (visibleChange) for (const listener of publicationListeners) listener(next.record);
  }

  function acceptWeather(part: LiveWeatherPart, payload: LiveWeatherEnvelope, conditions: LiveWeatherConditions | null) {
    if (part === "observation") widget = {
      dashboard: "dashboard" in payload ? payload.dashboard ?? null : widget.dashboard,
      conditions,
    };
    else if ("publishedWeather" in payload) acceptPublication(payload.publishedWeather);
    for (const listener of listeners) listener(part, payload);
  }

  async function read(part: LiveWeatherPart, stream: Stream, startedAt: number) {
    stream.inFlight = true;
    stream.startedAt = startedAt;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    stream.controller = controller;
    let response: Response | null = null;
    let payload: LiveWeatherEnvelope | null = null;
    let conditions: LiveWeatherConditions | null = null;
    try {
      const deadline = AbortSignal.timeout(32_000);
      const signal = controller ? AbortSignal.any([controller.signal, deadline]) : deadline;
      response = await request(ENDPOINT[part], { cache: "no-store", credentials: "same-origin", signal });
      if (!response.ok) throw new Error(`Weather request returned HTTP ${response.status}.`);
      payload = await response.json() as LiveWeatherEnvelope;
      if (controller?.signal.aborted) return;
      const validated = validateWeatherResource(part, payload, now());
      if (part === "observation") conditions = validated.data as LiveWeatherConditions;
      stream.lastLive = payload;
      stream.latest = payload;
      stream.failures = 0;
      stream.retryAt = 0;
    } catch (failure) {
      if (controller?.signal.aborted) return;
      const error = failure instanceof Error ? failure.message : "The official weather resource is unavailable.";
      const timestamp = now();
      const retryAt = payload?.resources?.[part]?.retryAt;
      stream.failures++;
      stream.retryAt = Math.max(weatherRetryAt(response?.headers.get("Retry-After") ?? null, timestamp) ?? 0,
        typeof retryAt === "number" && Number.isFinite(retryAt) ? retryAt : 0);
      const checkedAt = typeof payload?.checkedAt === "string" ? payload.checkedAt : new Date(timestamp).toISOString();
      const failed = failedResource(part, stream.lastLive?.resources[part], error, checkedAt);
      stream.latest = { ...payload, checkedAt, resources: { [part]: stream.retryAt > timestamp ? { ...failed, retryAt: stream.retryAt } : failed } };
    } finally {
      stream.inFlight = false;
      stream.controller = null;
      if (controller?.signal.aborted) stream.startedAt = null;
      if (!controller?.signal.aborted && stream.latest) {
        acceptWeather(part, stream.latest, conditions);
        peers?.send({ type: "weather", part, payload: stream.latest, startedAt });
      }
      refresh();
    }
  }

  function clearTimer() {
    if (timer !== null) cancel(timer);
    timer = null;
  }

  function refresh(requested = false) {
    clearTimer();
    if (!listeners.size && !publicationListeners.size) return;
    expirePublication();
    const time = now();
    const expiry = publication?.record?.expiresAt ?? Infinity;
    if (!leading) {
      if (Number.isFinite(expiry)) timer = schedule(() => refresh(), Math.max(20, expiry-time+20));
      return;
    }
    const cadence = liveWeatherCadence(streams.observation.lastLive, streams.alerts.lastLive, time);
    let next = Math.min(cadence.nextChange, expiry) + 20;
    for (const part of PARTS) {
      const stream = streams[part];
      if (stream.inFlight) continue;
      const delay = Math.max(cadence[part], retryDelay(part, stream.failures));
      const publicationRequested = part === "alerts" && forcePublicationRead;
      const due = stream.startedAt === null || requested && !stream.failures
        ? time : publicationRequested ? Math.max(time, stream.retryAt) : Math.max(stream.startedAt + delay, stream.retryAt);
      if (due <= time) {
        if (part === "alerts") forcePublicationRead = false;
        void read(part, stream, time);
      }
      else next = Math.min(next, due);
    }
    if (Number.isFinite(next)) timer = schedule(() => refresh(), Math.min(2_147_483_647, Math.max(20, next - time)));
  }

  function receivePeer(message: WeatherPeerMessage) {
    if (message.type === "refresh") {
      if (leading) refresh(true);
      return;
    }
    if (message.type === "publication-changed") {
      if (leading) {
        forcePublicationRead = true;
        refresh();
      }
      return;
    }
    if (message.type === "replay") {
      if (!leading) return;
      replay((part, payload) => {
        const startedAt = streams[part].startedAt;
        if (startedAt !== null) peers?.send({ type: "weather", part, payload, startedAt });
      });
      return;
    }
    if (leading) return;
    const { part, payload, startedAt } = message;
    const stream = streams[part];
    const incomingAt = Date.parse(payload.checkedAt);
    const priorAt = Date.parse(stream.latest?.checkedAt ?? "");
    if (!Number.isFinite(incomingAt)) return;
    if (Number.isFinite(priorAt) && incomingAt <= priorAt) {
      if (part === "alerts" && "publishedWeather" in payload) {
        acceptPublication(payload.publishedWeather);
        refresh();
      }
      return;
    }
    stream.startedAt = startedAt;
    stream.latest = payload;
    let conditions: LiveWeatherConditions | null = null;
    try {
      const validated = validateWeatherResource(part, payload, now());
      if (part === "observation") conditions = validated.data as LiveWeatherConditions;
      stream.lastLive = payload;
      stream.failures = 0;
      stream.retryAt = 0;
    } catch {
      stream.failures++;
      const retryAt = payload.resources[part]?.retryAt;
      stream.retryAt = typeof retryAt === "number" && Number.isFinite(retryAt) ? retryAt : stream.retryAt;
    }
    acceptWeather(part, payload, conditions);
    if (part === "alerts") forcePublicationRead = false;
    refresh();
  }

  function replay(listener: Listener) {
    for (const part of PARTS) {
      const { latest, lastLive } = streams[part];
      if (lastLive && lastLive !== latest) listener(part, lastLive);
      if (latest) listener(part, latest);
    }
  }

  function start() {
    if (stopWatching) return;
    stopWatching = watch(() => refresh());
    disconnectPeers = peers?.connect({
      lead(value) {
        leading = value;
        if (!value) for (const stream of Object.values(streams)) stream.controller?.abort();
        refresh();
      },
      receive: receivePeer,
    }) ?? null;
    refresh();
  }

  function stopIfUnused() {
    if (listeners.size || publicationListeners.size) return;
    clearTimer();
    disconnectPeers?.();
    disconnectPeers = null;
    stopWatching?.();
    stopWatching = null;
  }

  return {
    getWidget: () => widget,
    replay,
    refresh() {
      if (!leading) peers?.send({ type: "refresh" });
      refresh(true);
    },
    subscribe(listener: Listener) {
      listeners.add(listener);
      replay(listener);
      start();
      return () => {
        listeners.delete(listener);
        stopIfUnused();
      };
    },
    subscribePublication(listener: PublicationListener) {
      expirePublication();
      publicationListeners.add(listener);
      listener(publication?.record ?? null);
      start();
      return () => {
        publicationListeners.delete(listener);
        stopIfUnused();
      };
    },
    updatePublication(snapshot: PublishedWeatherSnapshot) {
      acceptPublication(snapshot);
      if (peers && (listeners.size || publicationListeners.size)) {
        // The peers recheck the authoritative resource instead of trusting a
        // browser message as proof that a publication succeeded.
        peers.send({ type: "publication-changed" });
        forcePublicationRead = true;
      }
      refresh();
    },
  };
}

function browserStore() {
  // A lazy desktop window can be loaded by a different webpack runtime.
  // Attach the scheduler to the workspace Window shared by both runtimes.
  const browser = window as Window & typeof globalThis & { [SHARED_STORE]?: ReturnType<typeof createLiveWeatherStore> };
  return browser[SHARED_STORE] ??= createLiveWeatherStore({ peers: browserWeatherPeers(browser) });
}

export function subscribeLiveWeather(listener: Listener) {
  return browserStore().subscribe(listener);
}

export function subscribePublishedWeather(listener: PublicationListener) {
  return browserStore().subscribePublication(listener);
}

export function updatePublishedWeather(snapshot: PublishedWeatherSnapshot) {
  browserStore().updatePublication(snapshot);
}

export function replayLiveWeather(listener: Listener) {
  browserStore().replay(listener);
}

export function refreshLiveWeather() {
  browserStore().refresh();
}

export function subscribeDashboardWeather(change: () => void) {
  return subscribeLiveWeather(part => { if (part === "observation") change(); });
}

export const getDashboardWeather = () => browserStore().getWidget();
