export function weatherRetryAt(header: string | null, now = Date.now()): number | null {
  if (!header?.trim()) return null;
  const value = /^\d+$/.test(header.trim()) ? now + Number(header) * 1000 : Date.parse(header);
  return Number.isFinite(value) && value > now ? value : null;
}
