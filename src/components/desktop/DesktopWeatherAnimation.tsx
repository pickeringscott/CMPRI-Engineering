"use client";

import { useEffect, useRef, useState } from "react";
import type { CmpriClientSession } from "@/lib/auth/client-session";
import { isRecognizedChiefEngineer } from "@/lib/server/roles";
import { useTopLevelDesktop } from "@/lib/ui/use-top-level-desktop";
import { subscribeLiveWeather, subscribePublishedWeather } from "@/lib/weather/live-weather-store";
import { publishWeatherOverride, removeWeatherOverride } from "@/lib/weather/weather-publication-client";
import { WEATHER_SCENE_HTML } from "@/lib/weather-animation/scene-markup.js";
import "../../../public/backgrounds/desktop-weather/scene.css";
import "./desktop-weather-animation.css";

const sceneMarkup = { __html: WEATHER_SCENE_HTML };

export default function DesktopWeatherAnimation({ session }: { session: CmpriClientSession }) {
  const [signedOut, setSignedOut] = useState(false);
  const isDesktop = useTopLevelDesktop();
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
    desktop?.setAttribute("data-cmpri-desktop-weather-active", "");
    delete root.dataset.animationUnavailable;
    let current = true;
    let dispose: (() => void) | undefined;
    void Promise.all([
      import("@/lib/weather-animation/runtime.js"),
      canEdit ? import("@/lib/weather-animation/controls.js").catch(() => null) : null,
    ]).then(([{ mountDesktopWeather }, editor]) => {
      if (!current) return;
      dispose = mountDesktopWeather(root, {
        userId,
        hotelId,
        canEdit,
        enableTesting: process.env.NEXT_PUBLIC_CMPRI_PREVIEW === "1",
        subscribeWeather: subscribeLiveWeather,
        subscribePublishedWeather,
        createControls: editor?.createWeatherControls,
        publishWeather: canEdit ? publishWeatherOverride : undefined,
        removeWeather: canEdit ? removeWeatherOverride : undefined,
        getWidgetCanvas: () => desktop?.querySelector<HTMLCanvasElement>(
          '[data-cmpri-weather-widget]:not([data-expanded="true"]) [data-cmpri-desktop-weather-mirror]'
        ) ?? null,
      });
    }).catch(() => {
      // Keep the still photograph if the animation cannot start.
      if (current) root.dataset.animationUnavailable = "true";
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
      <div className="cmpri-weather-visuals" dangerouslySetInnerHTML={sceneMarkup} />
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
