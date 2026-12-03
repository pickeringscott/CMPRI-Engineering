import { authorizationHeaders, type CmpriClientSession } from "@/lib/auth/client-session";
import { readImportResponse } from "@/lib/import-response";

export type AcceptedSnapshot = {
  requestedDate: string;
  sourceDate: string | null;
  sourceType: string | null;
  carriedOver: boolean;
  provenance: string | null;
  rows: unknown[];
  guestProjection: boolean;
  scheduledCheckouts: string[];
};

type DriveRefresh = { snapshot?: AcceptedSnapshot; notice: string };
type AcceptedReports = {
  scope: string;
  host: Window;
  snapshots: Map<string, AcceptedSnapshot>;
  refreshing?: Promise<DriveRefresh>;
};
type Desktop = Window & { __cmpriAcceptedRoomOps?: AcceptedReports };

/** Keep authenticated room data only in the desktop's memory, outside its removable iframe. */
export function acceptedRoomOps(session: CmpriClientSession): AcceptedReports {
  let host = window as Desktop;
  try {
    while (host.parent !== host && host.parent.location.origin === window.location.origin) host = host.parent as Desktop;
  } catch { /* The highest same-origin window owns the cache. */ }
  const scope = JSON.stringify([session.user.id, session.hotelId, session.user.role, [...(session.user.secondary_roles || [])].sort(), [...session.capabilities].sort()]);
  if (host.__cmpriAcceptedRoomOps?.scope !== scope) {
    if (!host.__cmpriAcceptedRoomOps) host.addEventListener("cmpri-workspace-sign-out", () => {
      host.__cmpriAcceptedRoomOps?.snapshots.clear();
      delete host.__cmpriAcceptedRoomOps;
    }, { once: true });
    host.__cmpriAcceptedRoomOps?.snapshots.clear();
    host.__cmpriAcceptedRoomOps = { scope, host, snapshots: new Map() };
  }
  return host.__cmpriAcceptedRoomOps;
}

export function cachedRoomOps(cache: AcceptedReports, date: string, today: string) {
  const cached = cache.snapshots.get(date);
  if (cached || date !== today) return cached;
  // At midnight the last known accepted report still covers the new day until replaced.
  const previous = [...cache.snapshots.values()].filter(snapshot => snapshot.requestedDate < date)
    .sort((a, b) => (b.sourceDate || "").localeCompare(a.sourceDate || ""))[0];
  if (!previous) return undefined;
  if (!previous.sourceDate) return { ...previous, requestedDate: date };
  return { ...previous, requestedDate: date, carriedOver: true, provenance: previous.sourceType === "legacy"
    ? previous.provenance : `Carried over from the accepted report dated ${previous.sourceDate}.` };
}

export function rememberRoomOps(cache: AcceptedReports, snapshot: AcceptedSnapshot) {
  if ((cache.host as Desktop).__cmpriAcceptedRoomOps !== cache) return false;
  cache.snapshots.set(snapshot.requestedDate, snapshot);
  const dates = [...cache.snapshots.keys()].sort();
  for (const date of dates.slice(0, Math.max(0, dates.length - 2))) cache.snapshots.delete(date);
  return true;
}

export function importedRoomOps(date: string, rows: unknown[]): AcceptedSnapshot {
  return { requestedDate: date, sourceDate: date, sourceType: "file", carriedOver: false,
    provenance: `Accepted room report dated ${date}.`, rows, guestProjection: true, scheduledCheckouts: [] };
}

export async function readAcceptedRoomOps(date: string, signal: AbortSignal) {
  const response = await fetch(`/api/room-operations?date=${encodeURIComponent(date)}&projection=client`, {
    headers: await authorizationHeaders(), cache: "no-store", signal,
  });
  const payload = await response.json().catch(() => ({})) as {
    error?: string; rows?: unknown[]; source_date?: string | null; source_type?: string | null;
    carried_over?: boolean; provenance?: string | null; guest_projection?: boolean; scheduled_checkouts?: string[];
  };
  if (!response.ok) throw new Error(payload.error || "Unable to load daily room operations.");
  return { requestedDate: date, sourceDate: payload.source_date || null, sourceType: payload.source_type || null,
    carriedOver: payload.carried_over === true, provenance: payload.provenance || null, rows: payload.rows || [],
    guestProjection: payload.guest_projection === true, scheduledCheckouts: payload.scheduled_checkouts || [] } satisfies AcceptedSnapshot;
}

export function refreshRoomOpsFromDrive(cache: AcceptedReports) {
  cache.refreshing ??= (async () => {
    const headers = await authorizationHeaders();
    const desktopFetch: typeof fetch = (input, init) => {
      if ((cache.host as Desktop).__cmpriAcceptedRoomOps !== cache) throw Error("Sign in again to continue.");
      return cache.host.fetch(input, init);
    };
    const response = await desktopFetch("/api/room-operations/guest-reports/drive", {
      headers, method: "POST", cache: "no-store",
    });
    const result = await readImportResponse(response, desktopFetch);
    if (!response.ok) throw Error(result.error || "The Drive reports could not be fetched.");
    if (result.imported === false) return { notice: result.message };
    if (typeof result.date !== "string" || !Array.isArray(result.rows)) throw Error("Unable to load daily room operations.");
    const snapshot = importedRoomOps(result.date, result.rows);
    if (!rememberRoomOps(cache, snapshot)) throw Error("Sign in again to continue.");
    const duration = Number(response.headers.get("X-CMPRI-Import-Duration-Ms"));
    return { snapshot, notice: duration > 0 ? `Room Reports Imported. (${(duration / 1000).toFixed(1)} seconds)` : "Room Reports Imported." };
  })().finally(() => { cache.refreshing = undefined; });
  return cache.refreshing;
}
