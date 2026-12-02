import { OAUTH_PENDING_KEY } from "@/lib/supabase/client";

const changeEvent = "cmpri-google-weather-pause";

export function notifyGoogleWeatherPause() {
  window.dispatchEvent(new Event(changeEvent));
}

export function subscribeGoogleWeatherPause(listener: (paused: boolean) => void) {
  function update() {
    let paused = false;
    try { paused = sessionStorage.getItem(OAUTH_PENDING_KEY) === "true"; } catch { /* Storage is optional. */ }
    listener(paused);
  }
  window.addEventListener(changeEvent, update);
  window.addEventListener("pageshow", update);
  update();
  return () => {
    window.removeEventListener(changeEvent, update);
    window.removeEventListener("pageshow", update);
  };
}
