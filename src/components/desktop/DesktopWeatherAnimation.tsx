"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { CmpriClientSession } from "@/lib/auth/client-session";
import { isRecognizedChiefEngineer } from "@/lib/server/roles";
import { useTopLevelDesktop } from "@/lib/ui/use-top-level-desktop";
import { publishWeatherOverride, removeWeatherOverride } from "@/lib/weather/weather-publication-client";
import { useDesktopWeatherRegistration } from "./WeatherSceneHost";

export default function DesktopWeatherAnimation({ session }: { session: CmpriClientSession }) {
  const [signedOut, setSignedOut] = useState(false);
  const isDesktop = useTopLevelDesktop();
  const onDesktop = isDesktop && !signedOut;
  const wallpaper = useRef<HTMLDivElement>(null);
  const register = useDesktopWeatherRegistration();
  const { hotelId, user } = session;
  const canEdit = isRecognizedChiefEngineer(user);

  useLayoutEffect(() => {
    const root = wallpaper.current;
    if (!onDesktop || !root || !register) return;
    const desktop = root.closest("main");
    desktop?.setAttribute("data-cmpri-desktop-weather-active", "");
    let current = true;
    let disconnect: (() => void) | undefined;
    function exit() {
      current = false;
      disconnect?.();
      disconnect = undefined;
      setSignedOut(true);
    }
    window.addEventListener("cmpri-workspace-sign-out", exit);
    const connect = (createControls?: typeof import("@/lib/weather-animation/controls.js").createWeatherControls) => {
      if (!current) return;
      disconnect = register(root, {
        hotelId,
        canEdit,
        enableTesting: process.env.NEXT_PUBLIC_CMPRI_PREVIEW === "1",
        createControls,
        publishWeather: canEdit ? publishWeatherOverride : undefined,
        removeWeather: canEdit ? removeWeatherOverride : undefined,
        getWidgetCanvas: () => desktop?.querySelector<HTMLCanvasElement>(
          '[data-cmpri-weather-widget]:not([data-expanded="true"]) [data-cmpri-weather-effects]'
        ) ?? null,
      });
    };
    if (canEdit) {
      void import("@/lib/weather-animation/controls.js").then(editor => connect(editor.createWeatherControls), () => connect());
    } else connect();
    return () => {
      current = false;
      disconnect?.();
      window.removeEventListener("cmpri-workspace-sign-out", exit);
      desktop?.removeAttribute("data-cmpri-desktop-weather-active");
    };
  }, [onDesktop, user.id, hotelId, canEdit, register]);

  if (!onDesktop) return null;
  return (
    <div ref={wallpaper} data-cmpri-desktop-weather>
      <div id="seasonal-weather-icons" role="group" aria-label="Desktop weather animation">
        <button id="seasonal-weather-playback" className="seasonal-outline-icon" type="button" aria-label="Pause weather" title="Pause weather">
          <svg viewBox="0 0 24 24" width={20} height={20} fill="none" aria-hidden="true">
            <path className="weather-icon-pause" d="M9 6v12m6-12v12" />
            <path className="weather-icon-play" d="M8 5.5 18 12 8 18.5Z" />
          </svg>
        </button>
      </div>
      <span id="seasonal-estimated" className="seasonal-weather-estimate" hidden>Estimated intensity</span>
      <span id="seasonal-status" className="seasonal-visually-hidden" role="status" aria-live="polite" />
    </div>
  );
}
