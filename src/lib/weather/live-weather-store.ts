import { normalizeAlerts, normalizeObservation, validateWeatherResource } from "./animation-observation";
import type { DashboardWeather } from "./dashboard-weather";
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
};
export type LiveWeatherConditions = ReturnType<typeof normalizeObservation> & {
  weights?: Partial<Record<"rain" | "snow" | "freezingRain" | "sleet" | "hail", number>>;
  snow?: number;
  snowReported?: boolean;
};
type WeatherWidgetSnapshot = { dashboard: DashboardWeather | null; conditions: LiveWeatherConditions | null };
type Listener = (part: LiveWeatherPart, payload: LiveWeatherEnvelope) => void;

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
const SHARED_STORE = Symbol.for("cmpri.live-weather.v1");
export const EMPTY_WEATHER_WIDGET_SNAPSHOT: WeatherWidgetSnapshot = { dashboard: null, conditions: null };

type Stream = {
  latest: LiveWeatherEnvelope | null;
  lastLive: LiveWeatherEnvelope | null;
  startedAt: number | null;
  inFlight: boolean;
  failures: number;
  retryAt: number;
};

function newStream(): Stream {
  return { latest: null, lastLive: null, startedAt: null, inFlight: false, failures: 0, retryAt: 0 };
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
} = {}) {
  const streams = { observation: newStream(), alerts: newStream() };
  const listeners = new Set<Listener>();
  let widget = EMPTY_WEATHER_WIDGET_SNAPSHOT;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopWatching: (() => void) | null = null;

  async function read(part: LiveWeatherPart, stream: Stream, startedAt: number) {
    stream.inFlight = true;
    stream.startedAt = startedAt;
    let response: Response | null = null;
    let payload: LiveWeatherEnvelope | null = null;
    let conditions: LiveWeatherConditions | null = null;
    try {
      response = await request(ENDPOINT[part], { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(32_000) });
      if (!response.ok) throw new Error(`Weather request returned HTTP ${response.status}.`);
      payload = await response.json() as LiveWeatherEnvelope;
      const validated = validateWeatherResource(part, payload, now());
      if (part === "observation") conditions = validated.data as LiveWeatherConditions;
      stream.lastLive = payload;
      stream.latest = payload;
      stream.failures = 0;
      stream.retryAt = 0;
    } catch (failure) {
      const error = failure instanceof Error ? failure.message : "The official weather resource is unavailable.";
      const timestamp = now();
      const retryAt = payload?.resources?.[part]?.retryAt;
      stream.failures++;
      stream.retryAt = Math.max(weatherRetryAt(response?.headers.get("Retry-After") ?? null, timestamp) ?? 0,
        typeof retryAt === "number" && Number.isFinite(retryAt) ? retryAt : 0);
      const checkedAt = typeof payload?.checkedAt === "string" ? payload.checkedAt : new Date(timestamp).toISOString();
      stream.latest = { ...payload, checkedAt, resources: { [part]: failedResource(part, stream.lastLive?.resources[part], error, checkedAt) } };
    } finally {
      stream.inFlight = false;
      if (part === "observation") widget = { dashboard: payload && "dashboard" in payload ? payload.dashboard ?? null : widget.dashboard, conditions };
      refresh();
    }
    const latest = stream.latest;
    if (latest) for (const listener of listeners) listener(part, latest);
  }

  function clearTimer() {
    if (timer !== null) cancel(timer);
    timer = null;
  }

  function refresh(requested = false) {
    clearTimer();
    if (!listeners.size) return;
    const time = now();
    const cadence = liveWeatherCadence(streams.observation.lastLive, streams.alerts.lastLive, time);
    let next = cadence.nextChange + 20;
    for (const part of PARTS) {
      const stream = streams[part];
      if (stream.inFlight) continue;
      const delay = Math.max(cadence[part], retryDelay(part, stream.failures));
      const due = stream.startedAt === null || requested && !stream.failures
        ? time : Math.max(stream.startedAt + delay, stream.retryAt);
      if (due <= time) void read(part, stream, time);
      else next = Math.min(next, due);
    }
    if (Number.isFinite(next)) timer = schedule(() => refresh(), Math.min(2_147_483_647, Math.max(20, next - time)));
  }

  function replay(listener: Listener) {
    for (const part of PARTS) {
      const { latest, lastLive } = streams[part];
      if (lastLive && lastLive !== latest) listener(part, lastLive);
      if (latest) listener(part, latest);
    }
  }

  return {
    getWidget: () => widget,
    replay,
    refresh: () => refresh(true),
    subscribe(listener: Listener) {
      listeners.add(listener);
      replay(listener);
      if (!stopWatching) stopWatching = watch(() => refresh());
      refresh();
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        clearTimer();
        stopWatching?.();
        stopWatching = null;
      };
    },
  };
}

function browserStore() {
  // A lazy desktop window can be loaded by a different webpack runtime.
  // Attach the scheduler to the workspace Window shared by both runtimes.
  const browser = window as Window & { [SHARED_STORE]?: ReturnType<typeof createLiveWeatherStore> };
  return browser[SHARED_STORE] ??= createLiveWeatherStore();
}

export function subscribeLiveWeather(listener: Listener) {
  return browserStore().subscribe(listener);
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
