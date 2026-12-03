"use client";

import { useSyncExternalStore } from "react";

function readDesktopLocation() {
  const query = new URLSearchParams(window.location.search);
  return window.self === window.top && query.get("embedded") !== "1" && !query.has("modalToken");
}

function subscribeDesktopLocation(refresh: () => void) {
  window.addEventListener("popstate", refresh);
  return () => window.removeEventListener("popstate", refresh);
}

function readServerLocation() {
  return false;
}

export function useTopLevelDesktop() {
  return useSyncExternalStore(subscribeDesktopLocation, readDesktopLocation, readServerLocation);
}
