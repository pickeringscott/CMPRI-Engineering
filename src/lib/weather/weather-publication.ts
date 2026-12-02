const PRECIPITATION_KINDS = ["rain", "snow", "freezingRain", "sleet", "hail", "thunderstorm"] as const;
const WEATHER_KINDS = [...PRECIPITATION_KINDS, "clear", "fog", "mix"] as const;
const DAY = 24 * 60 * 60 * 1000;
const CLOCK_SKEW = 60_000;
const EXPIRATION_TOLERANCE = 10_000;

type PrecipitationKind = typeof PRECIPITATION_KINDS[number];
type WeatherKind = typeof WEATHER_KINDS[number];
type Weather = {
  kind: WeatherKind;
  intensity: number;
  mix: number;
  snow: number;
  fog: number;
  lightning: number;
  tornado: boolean;
  boards: boolean;
  clouds: number;
  weights?: Partial<Record<PrecipitationKind, number>>;
};

export type PublishedWeatherRecord = {
  weather: Weather;
  setAt: number;
  expiresAt: number;
  surfaceStart: { snow: number; ice: number; snowGoal: number | null };
};

export type PublishedWeatherSnapshot = {
  updatedAt: number;
  revision: string;
  record: PublishedWeatherRecord | null;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function unit(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function timestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function readWeather(value: unknown): Weather | null {
  const source = record(value);
  if (!source) return null;
  const { kind, intensity, mix, snow, fog, lightning, tornado, boards, clouds } = source;
  if (!WEATHER_KINDS.includes(kind as WeatherKind) || !unit(intensity) || !unit(mix) || !unit(snow) || !unit(fog)
    || !unit(lightning) || typeof tornado !== "boolean" || typeof boards !== "boolean" || !unit(clouds)) return null;

  const weather: Weather = { kind: kind as WeatherKind, intensity, mix, snow, fog, lightning, tornado, boards: tornado && boards, clouds };
  if (source.weights != null) {
    const candidate = record(source.weights);
    if (!candidate) return null;
    const weights: Weather["weights"] = {};
    for (const type of PRECIPITATION_KINDS) {
      const amount = candidate[type];
      if (amount === undefined) continue;
      if (!unit(amount)) return null;
      weights[type] = amount;
    }
    if (Object.keys(weights).length) weather.weights = weights;
  }
  return weather;
}

function readRecord(value: unknown, setAt: number, expiresAt: number): PublishedWeatherRecord | null {
  const source = record(value);
  const weather = readWeather(source?.weather);
  const surface = record(source?.surfaceStart);
  if (!weather || !surface) return null;
  const { snow, ice, snowGoal = null } = surface;
  if (!unit(snow) || !unit(ice) || (snowGoal !== null && !unit(snowGoal))) return null;
  return { weather, setAt, expiresAt, surfaceStart: { snow, ice, snowGoal } };
}

/** Convert the editor's full scene data to the public visual fields using the server clock. */
export function parseWeatherPublicationInput(input: unknown, now = Date.now()): PublishedWeatherRecord | null {
  const expiresAt = record(input)?.expiresAt;
  if (!timestamp(expiresAt) || expiresAt < now + 60_000 - EXPIRATION_TOLERANCE || expiresAt > now + DAY + EXPIRATION_TOLERANCE) return null;
  return readRecord(input, now, Math.min(expiresAt, now + DAY));
}

/** Validate and project all reads, including cached writes and cross-context observations. */
export function parsePublishedWeatherSnapshot(input: unknown, now = Date.now()): PublishedWeatherSnapshot | null {
  const value = record(input);
  if (!value) return null;
  const { updatedAt, revision } = value;
  if (!timestamp(updatedAt) || updatedAt > now + CLOCK_SKEW || typeof revision !== "string"
    || !/^[A-Za-z0-9_-]{1,100}$/.test(revision)) return null;
  if (value.record === null) return { updatedAt, revision, record: null };

  const candidate = record(value.record);
  const setAt = candidate?.setAt;
  const expiresAt = candidate?.expiresAt;
  if (!timestamp(setAt) || !timestamp(expiresAt) || setAt > updatedAt || expiresAt <= setAt || expiresAt > setAt + DAY) return null;
  const published = readRecord(candidate, setAt, expiresAt);
  if (!published) return null;
  return { updatedAt, revision, record: expiresAt <= now ? null : published };
}
