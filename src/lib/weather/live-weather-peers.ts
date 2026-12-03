import type { LiveWeatherEnvelope, LiveWeatherPart } from "./live-weather-store";

export type WeatherPeerMessage =
  | { type: "replay" }
  | { type: "refresh" }
  | { type: "publication-changed" }
  | { type: "weather"; part: LiveWeatherPart; payload: LiveWeatherEnvelope; startedAt: number };

type Handlers = { lead: (value: boolean) => void; receive: (message: WeatherPeerMessage) => void };
export type WeatherPeers = { connect: (handlers: Handlers) => () => void; send: (message: WeatherPeerMessage) => void };
const GROUP = "cmpri.property-weather.v2";

/** The lock owner runs the existing weather timer. Other documents share its verified responses. */
export function browserWeatherPeers(browser: Window & typeof globalThis): WeatherPeers | undefined {
  const locks = browser.navigator?.locks;
  if (typeof browser.BroadcastChannel !== "function" || !locks || typeof locks.request !== "function") return;
  let channel: BroadcastChannel | null = null;
  return {
    send(message) { channel?.postMessage(message); },
    connect(handlers) {
      let active = true;
      let controller: AbortController | null = null;
      let release: (() => void) | null = null;
      let connected = false;

      function leave() {
        if (!connected) return;
        connected = false;
        handlers.lead(false);
        controller?.abort();
        controller = null;
        release?.();
        release = null;
        channel?.close();
        channel = null;
      }

      function join() {
        if (!active || connected) return;
        connected = true;
        try {
          channel = new browser.BroadcastChannel(GROUP);
          channel.onmessage = event => {
            const message = event.data;
            if (message?.type === "weather") {
              if ((message.part !== "observation" && message.part !== "alerts") || !Number.isFinite(message.startedAt) ||
                typeof message.payload?.checkedAt !== "string" || !message.payload?.resources?.[message.part]) return;
            } else if (message?.type !== "publication-changed" && message?.type !== "replay" && message?.type !== "refresh") return;
            handlers.receive(message);
          };
          const ticket = new AbortController();
          controller = ticket;
          void locks.request(GROUP, { signal: ticket.signal }, async () => {
            if (ticket.signal.aborted) return;
            await new Promise<void>(resolve => {
              release = resolve;
              handlers.lead(true);
            });
          }).catch(() => {
            if (!ticket.signal.aborted) handlers.lead(true);
          });
          channel.postMessage({ type: "replay" });
        } catch { handlers.lead(true); }
      }

      browser.addEventListener("pagehide", leave);
      browser.addEventListener("pageshow", join);
      browser.document.addEventListener("freeze", leave);
      browser.document.addEventListener("resume", join);
      join();
      return () => {
        active = false;
        browser.removeEventListener("pagehide", leave);
        browser.removeEventListener("pageshow", join);
        browser.document.removeEventListener("freeze", leave);
        browser.document.removeEventListener("resume", join);
        leave();
      };
    },
  };
}
