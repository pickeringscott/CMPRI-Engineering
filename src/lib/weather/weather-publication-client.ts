import { getValidSession } from "../supabase/client";
import { updatePublishedWeather } from "./live-weather-store";
import { parsePublishedWeatherSnapshot, parseWeatherPublicationInput, type PublishedWeatherRecord } from "./weather-publication";

const ENDPOINT = "/api/weather-preview/animation-override";

async function changePublication(method: "POST" | "DELETE", body?: string) {
  const session = await getValidSession();
  if (!session) throw new Error("Sign in as the Chief Engineer to change published weather.");
  const headers = new Headers({ Authorization: `Bearer ${session.access_token}` });
  if (body) headers.set("Content-Type", "application/json");
  const response = await fetch(ENDPOINT, { method, headers, body, cache: "no-store", credentials: "same-origin" });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const safeMessage = typeof payload?.error === "string" ? payload.error.slice(0, 240) : "";
    throw new Error(safeMessage || "The shared weather change could not be saved.");
  }
  const snapshot = parsePublishedWeatherSnapshot(payload?.publishedWeather);
  if (!snapshot) throw new Error("CMPRI could not confirm the shared weather change.");
  updatePublishedWeather(snapshot);
  return snapshot.record;
}

export async function publishWeatherOverride(input: unknown): Promise<PublishedWeatherRecord | null> {
  const scene = parseWeatherPublicationInput(input);
  if (!scene) throw new Error("Review the weather settings and choose a future expiration.");
  const { weather, expiresAt, surfaceStart } = scene;
  return changePublication("POST", JSON.stringify({ weather, expiresAt, surfaceStart }));
}

export async function removeWeatherOverride(): Promise<null> {
  if (await changePublication("DELETE") !== null) throw new Error("CMPRI could not confirm that published weather was removed.");
  return null;
}
