"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import WeatherManualAlertPresentation from "@/components/desktop/WeatherManualAlertPresentation";
import { createClient, getValidSession } from "@/lib/supabase/client";
import { armWeatherWarningSound, playWeatherWarningSound } from "@/lib/weather-warning-sound";
import { useDesktopWeatherViewport } from "@/lib/ui/use-desktop-weather-viewport";
import { parseWeatherManualAlert, type WeatherManualAlert, type WeatherOfficialAdvisory } from "@/lib/weather/manual-alert";
import styles from "./weather-manual-alert-provider.module.css";

type BulletinSnapshot = { alert: WeatherManualAlert | null; official: WeatherOfficialAdvisory | null; revision: string; publicationId: string | null; nwsActive: boolean };
type AdvisoryMutation = WeatherManualAlert | { kind: "nws-addition"; key: string; addition: string } | { kind: "remove-wallpaper" };
type BulletinHosts = { bulletinHost: HTMLElement | null; wallpaperHost: HTMLElement | null };
type ManualAlertContext = {
  enabled: boolean;
  alert: WeatherManualAlert | null;
  official: WeatherOfficialAdvisory | null;
  preview: WeatherManualAlert | null;
  showPreview: (alert: WeatherManualAlert) => void;
  showOfficialPreview: (key: string, addition: string) => void;
  clearPreview: () => void;
  publish: (alert: WeatherManualAlert) => Promise<void>;
  publishOfficial: (key: string, addition: string) => Promise<void>;
  deleteAlert: () => Promise<void>;
  removeWallpaper: () => Promise<void>;
  registerHosts: (hosts: BulletinHosts) => () => void;
};

const ALERT_ENDPOINT = "/api/weather-preview/manual-alert";
const EMPTY: BulletinSnapshot = { alert: null, official: null, revision: "", publicationId: null, nwsActive: false };
const EMPTY_HOSTS: BulletinHosts = { bulletinHost: null, wallpaperHost: null };
const unavailable = () => { throw new Error("Manual weather alerts are unavailable."); };
const ManualAlerts = createContext<ManualAlertContext>({
  enabled: false, alert: null, official: null, preview: null, showPreview: unavailable, showOfficialPreview: unavailable,
  clearPreview: () => {}, publish: async () => unavailable(), publishOfficial: async () => unavailable(),
  deleteAlert: async () => unavailable(), removeWallpaper: async () => unavailable(), registerHosts: () => () => {},
});

function parseOfficial(value: unknown): WeatherOfficialAdvisory | null {
  if (!value || typeof value !== "object") return null;
  const { key, text, expires, severity, addition } = value as Partial<WeatherOfficialAdvisory>;
  if (!key || typeof key !== "string" || typeof text !== "string" || !text.trim() || typeof addition !== "string"
    || typeof expires !== "number" || !Number.isFinite(new Date(expires).getTime()) || expires <= Date.now()
    || (severity !== "advisory" && severity !== "watch" && severity !== "warning")) return null;
  return { key, text, expires, severity, addition };
}

function officialBanner(official: WeatherOfficialAdvisory, addition = official.addition): WeatherManualAlert {
  const { text, expires, severity } = official;
  return { severity, expires, custom: true, override: false, attention: false, color: "#302600", textColor: "#ffe36c",
    text: addition ? `${text}\n\nProperty instructions: ${addition}` : text };
}

async function bulletinResponse(response: Response): Promise<BulletinSnapshot> {
  const value = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof value?.error === "string" ? value.error : "Shared weather alerts are unavailable.");
  }
  if (typeof value?.revision !== "string" || value.revision.length > 200) {
    throw new Error("The weather alert response could not be read.");
  }
  const publicationId = typeof value.publicationId === "string" && value.publicationId.length <= 100 ? value.publicationId : null;
  return { alert: parseWeatherManualAlert(value.alert), official: parseOfficial(value.official),
    revision: value.revision, publicationId, nwsActive: value.nwsActive === true };
}

export function useWeatherManualAlert() {
  return useContext(ManualAlerts);
}

export function useWeatherManualAlertHosts(bulletinHost: HTMLElement | null, wallpaperHost: HTMLElement | null) {
  const { registerHosts } = useWeatherManualAlert();
  useEffect(() => {
    if (bulletinHost) return registerHosts({ bulletinHost, wallpaperHost });
  }, [bulletinHost, wallpaperHost, registerHosts]);
}

function PreviewManualAlerts({ children }: { children: ReactNode }) {
  const desktop = useDesktopWeatherViewport();
  const [owner, setOwner] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState(EMPTY);
  const [preview, setPreview] = useState<WeatherManualAlert | null>(null);
  const [hosts, setHosts] = useState(EMPTY_HOSTS);
  const [fallbackBulletin, setFallbackBulletin] = useState<HTMLDivElement | null>(null);
  const [fallbackWallpaper, setFallbackWallpaper] = useState<HTMLDivElement | null>(null);
  const ownerRef = useRef<string | null>(null);
  const revision = useRef("");
  const publication = useRef<string | null>(null);
  const previewRevision = useRef(0);
  const previewOfficialKey = useRef<string | null>(null);
  const currentRead = useRef<AbortController | null>(null);
  const sound = useRef<{ id: string; owner: string } | null>(null);

  const playSound = useCallback(async () => {
    const pending = sound.current;
    if (!pending || pending.owner !== ownerRef.current) return;
    const storageKey = `cmpri:weather-alert-sound:${pending.owner}`;
    try {
      if (window.sessionStorage.getItem(storageKey) === pending.id) {
        if (sound.current === pending) sound.current = null;
        return;
      }
    } catch { /* The in-memory sound helper still deduplicates playback. */ }
    const result = await playWeatherWarningSound(`manual-weather:${pending.id}`);
    if (sound.current !== pending || !["played", "duplicate"].includes(result)) return;
    sound.current = null;
    try { window.sessionStorage.setItem(storageKey, pending.id); } catch { /* Playback still succeeded. */ }
  }, []);

  const update = useCallback((next: BulletinSnapshot, account: string, keepPreview = false) => {
    if (ownerRef.current !== account) return;
    if (next.alert && next.publicationId && next.publicationId !== publication.current) {
      sound.current = { id: next.publicationId, owner: account };
      void playSound();
      if (!keepPreview) setPreview(null);
    } else if (!next.alert) {
      sound.current = null;
    }
    revision.current = next.revision;
    publication.current = next.publicationId;
    setSnapshot(current => current.revision === next.revision && current.nwsActive === next.nwsActive
      && Boolean(current.alert) === Boolean(next.alert) ? current : next);
    if ((next.nwsActive || previewOfficialKey.current) && (!previewOfficialKey.current || previewOfficialKey.current !== next.official?.key)) {
      previewOfficialKey.current = null;
      setPreview(null);
    }
  }, [playSound]);

  useEffect(() => {
    if (window !== window.top) return;
    let active = true;
    const setAccount = (id: string | null) => {
      if (!active || ownerRef.current === id) return;
      currentRead.current?.abort();
      ownerRef.current = id;
      revision.current = "";
      publication.current = null;
      sound.current = null;
      previewOfficialKey.current = null;
      setSnapshot(EMPTY);
      setPreview(null);
      setOwner(id);
    };
    const { data: auth } = createClient().auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") setAccount(null);
      else setAccount(session?.user.id ?? null);
    });
    const signOut = () => setAccount(null);
    const unlock = () => {
      if (ownerRef.current) void armWeatherWarningSound().then(ready => { if (ready) void playSound(); });
    };
    document.addEventListener("pointerdown", unlock, true);
    document.addEventListener("keydown", unlock, true);
    window.addEventListener("cmpri-workspace-sign-out", signOut);
    return () => {
      active = false;
      auth.subscription.unsubscribe();
      document.removeEventListener("pointerdown", unlock, true);
      document.removeEventListener("keydown", unlock, true);
      window.removeEventListener("cmpri-workspace-sign-out", signOut);
    };
  }, [playSound]);

  useEffect(() => {
    if (!owner) return;
    let stopped = false;
    let retry: number | undefined;
    async function read() {
      if (stopped) return;
      const request = new AbortController();
      currentRead.current = request;
      let delay = 300;
      try {
        const session = await getValidSession();
        if (stopped || request.signal.aborted || session?.user.id !== owner) return;
        const query = revision.current ? `?revision=${encodeURIComponent(revision.current)}` : "";
        const response = await fetch(ALERT_ENDPOINT + query, {
          headers: { Authorization: `Bearer ${session.access_token}` }, cache: "no-store", signal: request.signal,
        });
        if (response.status === 401 || response.status === 403) {
          if (!request.signal.aborted) update(EMPTY, owner);
          delay = 8000;
          return;
        }
        const next = await bulletinResponse(response);
        if (!request.signal.aborted) update(next, owner);
      } catch {
        if (!request.signal.aborted) delay = 4000;
      } finally {
        if (currentRead.current === request) currentRead.current = null;
        if (!stopped) retry = window.setTimeout(() => { void read(); }, delay);
      }
    }
    const wake = () => {
      if (document.hidden) return;
      if (currentRead.current) currentRead.current.abort();
      else {
        window.clearTimeout(retry);
        void read();
      }
    };
    void read();
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopped = true;
      window.clearTimeout(retry);
      currentRead.current?.abort();
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [owner, update]);

  const expireAt = Math.min(snapshot.alert?.expires ?? Infinity, snapshot.official?.expires ?? Infinity, preview?.expires ?? Infinity);
  useEffect(() => {
    if (!Number.isFinite(expireAt)) return;
    const timer = window.setTimeout(() => {
      const now = Date.now();
      setPreview(current => current && current.expires <= now ? null : current);
      setSnapshot(current => {
        const alert = current.alert && current.alert.expires > now ? current.alert : null;
        const official = current.official && current.official.expires > now ? current.official : null;
        if (alert === current.alert && official === current.official) return current;
        if (!alert) sound.current = null;
        return { ...current, alert, official };
      });
    }, Math.min(Math.max(1, expireAt - Date.now() + 5), 2 ** 31 - 1));
    return () => window.clearTimeout(timer);
  }, [expireAt]);

  const mutate = useCallback(async (method: "POST" | "DELETE", payload?: AdvisoryMutation) => {
    const privateRevision = previewRevision.current;
    const session = await getValidSession();
    if (!session || ownerRef.current !== session.user.id) throw new Error("Sign in to manage the shared weather alert.");
    const response = await fetch(ALERT_ENDPOINT, {
      method, cache: "no-store", headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const next = await bulletinResponse(response);
    if (ownerRef.current !== session.user.id) return;
    currentRead.current?.abort();
    const newerPreview = previewRevision.current !== privateRevision;
    update(next, session.user.id, newerPreview);
    if (!newerPreview) { previewOfficialKey.current = null; setPreview(null); }
  }, [update]);

  const registerHosts = useCallback((registered: BulletinHosts) => {
    setHosts(registered);
    return () => setHosts(current => current === registered ? EMPTY_HOSTS : current);
  }, []);
  const showPreview = useCallback((next: WeatherManualAlert) => {
    if (!ownerRef.current) throw new Error("Sign in to preview a weather alert.");
    if (snapshot.nwsActive) throw new Error("An official NWS alert is active.");
    previewOfficialKey.current = null;
    previewRevision.current++;
    setPreview(next);
  }, [snapshot.nwsActive]);
  const showOfficialPreview = useCallback((key: string, addition: string) => {
    if (!ownerRef.current) throw new Error("Sign in to preview a weather alert.");
    if (snapshot.official?.key !== key || snapshot.official.expires <= Date.now()) throw new Error("The NWS alert changed. Review the current bulletin.");
    previewOfficialKey.current = key;
    previewRevision.current++;
    setPreview(officialBanner(snapshot.official, addition));
  }, [snapshot.official]);
  const removeWallpaper = useCallback(async () => {
    if (!ownerRef.current) throw new Error("Sign in to remove radar wallpaper.");
    if (snapshot.alert?.override) await mutate("POST", { kind: "remove-wallpaper" });
    else setPreview(current => current?.override ? { ...current, override: false } : current);
  }, [snapshot.alert?.override, mutate]);
  const context = useMemo<ManualAlertContext>(() => ({
    enabled: true, alert: snapshot.alert, official: snapshot.official, preview, showPreview, showOfficialPreview,
    clearPreview: () => { previewOfficialKey.current = null; setPreview(null); },
    publish: next => mutate("POST", next), publishOfficial: (key, addition) => mutate("POST", { kind: "nws-addition", key, addition }),
    deleteAlert: () => mutate("DELETE"), removeWallpaper, registerHosts,
  }), [snapshot.alert, snapshot.official, preview, showPreview, showOfficialPreview, mutate, removeWallpaper, registerHosts]);
  const active = preview ?? (snapshot.official ? officialBanner(snapshot.official) : snapshot.nwsActive ? null : snapshot.alert);
  return <ManualAlerts.Provider value={context}>
    {active && !hosts.bulletinHost ? <div ref={setFallbackBulletin} className="sticky top-0 z-[200] shrink-0" /> : null}
    {desktop && active?.override && !hosts.wallpaperHost ? <div ref={setFallbackWallpaper} className={styles.wallpaperHost} /> : null}
    {children}
    <WeatherManualAlertPresentation alert={active} scope={preview ? "preview" : "publish"}
      bulletinHost={hosts.bulletinHost ?? fallbackBulletin} wallpaperHost={desktop ? hosts.wallpaperHost ?? fallbackWallpaper : null} />
  </ManualAlerts.Provider>;
}

export default function WeatherManualAlertProvider({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  return enabled ? <PreviewManualAlerts>{children}</PreviewManualAlerts> : children;
}
