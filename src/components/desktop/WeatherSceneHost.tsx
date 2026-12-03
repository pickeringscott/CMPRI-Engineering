"use client";

import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useDesktopWeatherViewport } from "@/lib/ui/use-desktop-weather-viewport";
import { useTopLevelDesktop } from "@/lib/ui/use-top-level-desktop";
import { subscribeLiveWeather, subscribePublishedWeather } from "@/lib/weather/live-weather-store";
import type { mountDesktopWeather } from "@/lib/weather-animation/runtime.js";
import { WEATHER_SCENE_HTML } from "@/lib/weather-animation/scene-markup.js";
import { subscribeGoogleWeatherPause } from "@/lib/weather/google-weather-pause";
import "../../../public/backgrounds/desktop-weather/scene.css";
import "./desktop-weather-animation.css";

const sceneMarkup = { __html: WEATHER_SCENE_HTML };
const sceneRoutes = new Set(["/", "/engineering", "/front-desk", "/technician"]);

type WeatherInstance = ReturnType<typeof mountDesktopWeather>;
type DesktopOptions = Parameters<WeatherInstance["attachDesktop"]>[1];
type DesktopRegistration = {
  root: HTMLElement;
  options: DesktopOptions;
  disconnect?: () => void;
};
type RegisterDesktop = (root: HTMLElement, options: DesktopOptions) => () => void;
const DesktopScene = createContext<RegisterDesktop | null>(null);

export function useDesktopWeatherRegistration() {
  return useContext(DesktopScene);
}

export default function WeatherSceneHost({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const topLevel = useTopLevelDesktop();
  const desktopViewport = useDesktopWeatherViewport();
  const visible = topLevel && desktopViewport && sceneRoutes.has(pathname);
  const scene = useRef<HTMLDivElement>(null);
  const instance = useRef<WeatherInstance>(null);
  const registration = useRef<DesktopRegistration>(null);

  const register = useCallback<RegisterDesktop>((root, options) => {
    registration.current?.disconnect?.();
    const next: DesktopRegistration = { root, options, disconnect: instance.current?.attachDesktop(root, options) };
    registration.current = next;
    return () => {
      if (registration.current !== next) return;
      next.disconnect?.();
      registration.current = null;
    };
  }, []);

  useEffect(() => {
    const root = scene.current;
    if (!visible || !root) return;
    let current = true;
    void import("@/lib/weather-animation/runtime.js").then(({ mountDesktopWeather: mount }) => {
      if (!current) return;
      const mounted = mount(root, {
        subscribeWeather: subscribeLiveWeather,
        subscribePublishedWeather,
        subscribeWeatherPause: subscribeGoogleWeatherPause,
      });
      instance.current = mounted;
      const desktop = registration.current;
      if (desktop) desktop.disconnect = mounted.attachDesktop(desktop.root, desktop.options);
    }).catch(() => {
      if (current) root.dataset.animationUnavailable = "true";
    });
    return () => {
      current = false;
      const desktop = registration.current;
      if (desktop) {
        desktop.disconnect?.();
        desktop.disconnect = undefined;
      }
      instance.current?.();
      instance.current = null;
    };
  }, [visible]);

  return <DesktopScene.Provider value={register}>
    {visible && <div ref={scene} data-cmpri-weather-scene>
      <div className="cmpri-weather-visuals" dangerouslySetInnerHTML={sceneMarkup} />
      <span id="cmpri-public-weather-estimate" className="seasonal-weather-estimate" hidden>Estimated intensity</span>
    </div>}
    {children}
  </DesktopScene.Provider>;
}
