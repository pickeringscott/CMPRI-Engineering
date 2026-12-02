/// <reference types="node" />
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { createSessionStoragePolicy, SESSION_KEY } from "@/lib/auth/session-storage";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabase/config";
import { installDeviceDataCache, clearDeviceDataCache } from "@/lib/data-cache/browser";

export const OAUTH_PENDING_KEY = "cmpri:auth:oauth-pending";

let client: SupabaseClient | undefined;
let policy: ReturnType<typeof createSessionStoragePolicy> | undefined;
let signingOut = false;
let signingOutCompletion: Promise<void> | undefined;
let stopCacheAuthWatch: (() => void) | undefined;

function sessionPolicy() {
  if (typeof window === "undefined") throw new Error("CMPRI browser sessions are available only in the browser.");
  policy ??= createSessionStoragePolicy(window.localStorage, window.sessionStorage);
  return policy;
}

export function remembersDevice() {
  return sessionPolicy().remembered();
}

export function setRememberOnDevice(value: boolean) {
  if (signingOut || policy?.revoked()) {
    stopCacheAuthWatch?.();
    stopCacheAuthWatch = undefined;
    client = undefined;
    policy = undefined;
  }
  sessionPolicy().setRemember(value);
  signingOut = false;
  signingOutCompletion = undefined;
}

export function clearDeviceSessionStorage() {
  void clearDeviceDataCache();
  sessionPolicy().clear();
}

export function createClient() {
  installDeviceDataCache();
  const owner = sessionPolicy();
  client ??= createSupabaseClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      storageKey: SESSION_KEY,
      storage: owner.storage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  if (!stopCacheAuthWatch && !signingOut && !owner.revoked()) {
    const watched = client;
    const { data: { subscription } } = watched.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || (event === "INITIAL_SESSION" && !session)) {
        queueMicrotask(() => {
          if (client === watched && policy === owner && !signingOut && !owner.revoked()) void clearDeviceDataCache();
        });
      }
    });
    stopCacheAuthWatch = () => subscription.unsubscribe();
  }
  return client;
}

function announceWorkspaceSignOut(navigate: boolean) {
  const event = "cmpri-workspace-sign-out";
  let destination: Window = window;
  try {
    if (window.top?.location.origin === window.location.origin) destination = window.top;
  } catch { /* A different-origin top window cannot host the app transition. */ }
  window.dispatchEvent(new Event(event));
  if (destination !== window) destination.dispatchEvent(new Event(event));
  if (navigate && destination.dispatchEvent(new Event("cmpri-public-sign-in-request", { cancelable: true }))) {
    destination.location.replace("/");
  }
}

export function signOutDevice(navigate = false) {
  if (signingOut) return signingOutCompletion ?? Promise.resolve();
  const owner = sessionPolicy();
  let accessToken: string | undefined;
  try {
    const saved = JSON.parse(owner.storage.getItem(SESSION_KEY) ?? "null");
    if (typeof saved?.access_token === "string" && saved.access_token) accessToken = saved.access_token;
  } catch { /* An invalid local entry still needs to be cleared. */ }
  const departing = accessToken ? createClient() : client;
  signingOut = true;
  signingOutCompletion = (async () => {
    try {
      window.sessionStorage.removeItem(OAUTH_PENDING_KEY);
    } finally {
      owner.revoke();
    }
    stopCacheAuthWatch?.();
    stopCacheAuthWatch = undefined;
    if (departing) void departing.auth.stopAutoRefresh().catch(() => {});
    const reset = (async () => clearDeviceDataCache())();
    // Supabase's local signOut uses this same JWT-scoped revoke. Calling it
    // with the outgoing token avoids a late SDK SIGNED_OUT event in a new login.
    const revoke = (async () => {
      if (accessToken && departing) await departing.auth.admin.signOut(accessToken, "local");
    })();
    announceWorkspaceSignOut(navigate);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled([reset, revoke]),
        new Promise<void>((resolve) => { timeout = setTimeout(resolve, 3000); }),
      ]);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  })();
  return signingOutCompletion;
}

/**
 * Returns a session with a valid (non-expired) access token, refreshing it
 * from Supabase when necessary. The Supabase SDK's getSession() returns
 * whatever is in storage — including expired tokens — without refreshing,
 * so every caller that needs a live token must go through here instead.
 */
export async function getValidSession() {
  const owner = sessionPolicy();
  if (signingOut || owner.revoked()) return null;
  const supabase = createClient();
  const current = () => client === supabase && policy === owner && !signingOut && !owner.revoked();
  const { data, error } = await supabase.auth.getSession();
  if (!current()) return null;
  if (error) throw error;
  if (!data.session) return null;

  const expiresAt = data.session.expires_at;
  const now = Math.floor(Date.now() / 1000);
  if (expiresAt && expiresAt - now < 60) {
    const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
    if (!current()) return null;
    if (refreshError) throw refreshError;
    return refreshed.session;
  }
  return data.session;
}
