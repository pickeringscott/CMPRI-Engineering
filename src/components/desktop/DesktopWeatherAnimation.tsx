"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CmpriClientSession } from "@/lib/auth/client-session";
import { isRecognizedChiefEngineer } from "@/lib/server/roles";
import { subscribeLiveWeather } from "@/lib/weather/live-weather-store";
import "./desktop-weather-animation.css";

const photo = "/backgrounds/desktop-weather/hotel.png";

function isDesktopWindow() {
  const query = new URLSearchParams(window.location.search);
  return window.self === window.top && query.get("embedded") !== "1" && !query.has("modalToken");
}

function subscribeDesktopLocation(refresh: () => void) {
  window.addEventListener("popstate", refresh);
  return () => window.removeEventListener("popstate", refresh);
}

export default function DesktopWeatherAnimation({ session }: { session: CmpriClientSession }) {
  const [signedOut, setSignedOut] = useState(false);
  const isDesktop = useSyncExternalStore(subscribeDesktopLocation, isDesktopWindow, () => false);
  const onDesktop = isDesktop && !signedOut;
  const wallpaper = useRef<HTMLDivElement>(null);
  const { hotelId, user } = session;
  const userId = user.id;
  const canEdit = isRecognizedChiefEngineer(user);

  useEffect(() => {
    if (!isDesktop) return;
    const exit = () => setSignedOut(true);
    window.addEventListener("cmpri-workspace-sign-out", exit);
    return () => window.removeEventListener("cmpri-workspace-sign-out", exit);
  }, [isDesktop]);

  useEffect(() => {
    const root = wallpaper.current;
    if (!onDesktop || !root) return;
    const desktop = root.closest("main");
    let current = true;
    let dispose: (() => void) | undefined;
    void import("@/lib/weather-animation/runtime.js").then(({ mountDesktopWeather }) => {
      if (!current) return;
      dispose = mountDesktopWeather(root, {
        userId,
        hotelId,
        canEdit,
        enableTesting: process.env.NEXT_PUBLIC_CMPRI_PREVIEW === "1",
        subscribeWeather: subscribeLiveWeather,
      });
      desktop?.setAttribute("data-cmpri-desktop-weather-active", "");
    }).catch(() => {
      // An unavailable wallpaper leaves the CMPRI desktop usable.
      if (current) root.hidden = true;
    });
    return () => {
      current = false;
      dispose?.();
      desktop?.removeAttribute("data-cmpri-desktop-weather-active");
    };
  }, [onDesktop, userId, hotelId, canEdit]);

  if (!onDesktop) return null;
  return (
    <div ref={wallpaper} data-cmpri-desktop-weather>
      <div id="seasonal-scene" className="all-on" aria-hidden="true">
        <div id="seasonal-stage">
          <canvas id="seasonal-sky" width={1920} height={628} />
          <canvas id="seasonal-rear" width={1920} height={628} />
          {/* The scene uses the exact approved transparent raster at its native size. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img id="seasonal-photo" width={1920} height={1080} alt="" src={photo} />
          <canvas id="seasonal-surfaces" width={1920} height={1080} />
          <canvas id="seasonal-front" width={1920} height={1080} />
        </div>
      </div>
      <div id="seasonal-weather-icons" role="group" aria-label="Desktop weather animation">
        <button id="seasonal-weather-playback" className="seasonal-outline-icon" type="button" aria-label="Pause weather" title="Pause weather">
          <svg viewBox="0 0 24 24" width={20} height={20} fill="none" aria-hidden="true">
            <path className="weather-icon-pause" d="M9 6v12m6-12v12" />
            <path className="weather-icon-play" d="M8 5.5 18 12 8 18.5Z" />
          </svg>
        </button>
      </div>
      <span id="seasonal-estimated" hidden>Estimated intensity</span>
      <span id="seasonal-status" className="seasonal-visually-hidden" role="status" aria-live="polite" />
    </div>
  );
}
