export function manualWeatherAlertScope(): string | null {
  if (process.env.VERCEL_ENV === "production") return "production";
  if (process.env.VERCEL_ENV !== "preview") return null;

  const host = process.env.VERCEL_URL;
  if (host) return `preview-${host}`;
  if (process.env.VERCEL === "1" || process.env.VERCEL_GIT_COMMIT_REF) return null;
  return "preview-local";
}
