"use client";

import { useSyncExternalStore } from "react";

export const DESKTOP_WEATHER_QUERY = "(min-width: 701px)";

function subscribeToViewport(change: () => void) {
  const viewport = window.matchMedia(DESKTOP_WEATHER_QUERY);
  viewport.addEventListener("change", change);
  return () => viewport.removeEventListener("change", change);
}

function readViewport() {
  return window.matchMedia(DESKTOP_WEATHER_QUERY).matches;
}

export function useDesktopWeatherViewport() {
  return useSyncExternalStore(subscribeToViewport, readViewport, () => false);
}
