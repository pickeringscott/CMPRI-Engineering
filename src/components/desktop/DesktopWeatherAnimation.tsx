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
      {canEdit && <div id="seasonal-weather-icons" />}
      <span id="seasonal-estimated" className="seasonal-weather-estimate" hidden>Estimated intensity</span>
      <span id="seasonal-status" className="seasonal-visually-hidden" role="status" aria-live="polite" />
    </div>
  );
}
