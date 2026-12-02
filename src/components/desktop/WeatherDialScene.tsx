"use client";

import { useEffect, useRef } from "react";
import type { DashboardWeather } from "@/lib/weather/dashboard-weather";
import { mountDialScene } from "@/lib/weather/dial-scene-renderer";
import type { LiveWeatherConditions } from "@/lib/weather/live-weather-store";

const LATITUDE = 40.138080;
const LONGITUDE = -88.251416;
const DAY = 86_400_000;
const MINUTE = 60_000;
const CENTRAL = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago", year: "numeric", month: "numeric", day: "numeric",
  hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23",
});

type Astronomy = typeof import("astronomy-engine");
type Scene = ReturnType<Parameters<typeof mountDialScene>[1]>;

function centralParts(time: number) {
  return Object.fromEntries(CENTRAL.formatToParts(time).map(({ type, value }) => [type, Number(value)]));
}

function centralMidnight(wallTime: number) {
  let time = wallTime;
  // Resolve midnight's own offset on the days when daylight saving time changes.
  for (let i = 0; i < 3; i++) {
    const { year, month, day, hour, minute, second } = centralParts(time);
    const difference = wallTime - Date.UTC(year, month - 1, day, hour, minute, second);
    time += difference;
    if (!difference) break;
  }
  return time;
}

function localDay(time: number, astronomy: Astronomy | null) {
  const { year, month, day } = centralParts(time);
  const wallTime = Date.UTC(year, month - 1, day);
  const dayOfYear = (wallTime - Date.UTC(year, 0, 1)) / DAY;
  const grow = Math.min(1, Math.max(0, (dayOfYear - 83) / 60));
  const shed = Math.min(1, Math.max(0, (311 - dayOfYear) / 43));
  const start = centralMidnight(wallTime);
  const end = centralMidnight(wallTime + DAY);
  const observer = astronomy && new astronomy.Observer(LATITUDE, LONGITUDE, 0);
  const crossing = (direction: number) => astronomy && observer
    ? astronomy.SearchRiseSet(astronomy.Body.Sun, observer, direction, new Date(start), (end - start) / DAY)?.date.getTime() ?? null
    : null;
  return {
    start, end, observer, sunrise: crossing(1), sunset: crossing(-1), leafCover: Math.min(grow, shed),
    season: month >= 12 || month < 3 ? "winter" : month < 6 ? "spring" : month < 9 ? "summer" : "autumn",
  };
}

function classify(data: DashboardWeather | null, conditions: LiveWeatherConditions | null) {
  const amounts = conditions?.weights;
  const thunder = (conditions?.lightning ?? 0) > .02;
  const precipitation = conditions?.intensity ?? 0;
  const snow = (amounts?.snow ?? 0) > 0;
  const rain = (amounts?.rain ?? 0) > 0 || (amounts?.freezingRain ?? 0) > 0;
  const frozen = (amounts?.sleet ?? 0) > 0 || (amounts?.hail ?? 0) > 0;
  const fog = conditions?.fog ?? 0;
  const speed = data?.wind ?? 0;
  const severe = thunder || speed >= 35 || precipitation > .7 || fog > .75 || frozen || (amounts?.freezingRain ?? 0) > 0;
  const limited = rain || snow || fog > .1 || speed >= 20;
  const foraging = severe ? "shelter" : limited ? "brief" : "roam";
  return { thunder, snow: snow || frozen, rain, fog, foraging, cloudCover: conditions?.clouds ?? null, precipitation } as const;
}

export default function WeatherDialScene({ data, conditions }: { data: DashboardWeather | null; conditions: LiveWeatherConditions | null }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const currentData = useRef({ data, conditions });
  const refreshScene = useRef<(() => void) | null>(null);

  useEffect(() => {
    currentData.current = { data, conditions };
    refreshScene.current?.();
  }, [data, conditions]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let astronomy: Astronomy | null = null;
    let day: ReturnType<typeof localDay> | null = null;
    let minute = -1;
    let sunAltitude: number | null = null;
    let moonAltitude = -10;
    let lastObservedSnow = -Infinity;
    let disposed = false;
    let animation: ReturnType<typeof mountDialScene> | null = null;
    let weather: ReturnType<typeof classify> | null = null;
    let weatherData: typeof currentData.current | null = null;

    function readScene(): Scene {
      const now = Date.now();
      const current = currentData.current;
      const { data, conditions } = current;
      if (!weather || weatherData !== current) {
        weatherData = current;
        weather = classify(data, conditions);
        if ((conditions?.weights?.snow ?? 0) > 0) {
          const stamp = Date.parse(data?.observationTime ?? "");
          if (Number.isFinite(stamp) && stamp <= now) lastObservedSnow = Math.max(lastObservedSnow, stamp);
        }
      }
      if (!day || now < day.start || now >= day.end) day = localDay(now, astronomy);
      const currentMinute = Math.floor(now / MINUTE);
      if (astronomy && day.observer && currentMinute !== minute) {
        const date = new Date(now);
        const observer = day.observer;
        const engine = astronomy;
        const altitude = (body: Astronomy["Body"]["Sun" | "Moon"]) => {
          const equator = engine.Equator(body, date, observer, true, true);
          return engine.Horizon(date, observer, equator.ra, equator.dec).altitude;
        };
        sunAltitude = altitude(engine.Body.Sun);
        moonAltitude = altitude(engine.Body.Moon);
        minute = currentMinute;
      }
      const isDay = day.sunrise !== null && day.sunset !== null
        ? now >= day.sunrise && now < day.sunset : data?.isDaytime ?? true;
      const freezing = (data?.current ?? 32) <= 34;
      const age = now - lastObservedSnow;
      const freshSnow = age >= 0 && age < (freezing ? 6 * 60 : 30) * MINUTE;
      const snowCover = conditions?.snowReported ? (conditions.snow ?? 0) >= .028 : freezing && freshSnow;
      return { ...weather, time: now, isDay, season: day.season, leafCover: day.leafCover,
        sunAltitude: sunAltitude ?? (isDay ? 22 : -16), moonAltitude,
        moonPhase: data?.moonAngle == null ? null : data.moonAngle / 360,
        snowCover, treeSnow: freshSnow && snowCover,
      };
    }

    const start = (engine: Astronomy | null) => {
      if (disposed) return;
      astronomy = engine;
      animation = mountDialScene(canvas, readScene);
      refreshScene.current = animation.wake;
    };
    void import("astronomy-engine").then(start, () => start(null));

    function refresh() {
      if (!document.hidden) animation?.wake();
    }

    refresh();
    const timer = window.setInterval(refresh, MINUTE);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      refreshScene.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      animation?.dispose();
    };
  }, []);

  return <canvas ref={canvasRef} width={225} height={225} aria-hidden="true" data-cmpri-weather-scene=""
    style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />;
}
