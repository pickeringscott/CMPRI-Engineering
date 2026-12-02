import { mountDesktopWeather } from "../../lib/weather-animation/runtime.js";
import { subscribeLiveWeather, subscribePublishedWeather } from "../../lib/weather/live-weather-store";

const scene = document.querySelector<HTMLElement>("#employment-weather");
const officialAlert = document.querySelector<HTMLElement>("#employment-weather-alert");
if (scene) {
  try {
    const dispose = mountDesktopWeather(scene, {
      canEdit: false,
      enableTesting: false,
      subscribeWeather: subscribeLiveWeather,
      subscribePublishedWeather,
      onOfficialAlert(event: string) {
        if (!officialAlert) return;
        const message = event ? `National Weather Service · ${event}` : "";
        if (officialAlert.textContent !== message) officialAlert.textContent = message;
        officialAlert.hidden = !event;
      },
    });
    window.addEventListener("pagehide", event => {
      if (!event.persisted) dispose();
    });
  } catch {
    // The public application and its still photo remain usable without Canvas.
  }
}
