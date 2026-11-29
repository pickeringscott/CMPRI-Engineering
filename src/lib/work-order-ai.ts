export const MANUAL_CONTEXT_LIMIT = 12_000;
export const AI_UPLOAD_LIMIT = 4_000_000;

export function truncateManual(text: string) {
  return text.slice(0, MANUAL_CONTEXT_LIMIT).replace(/[\uD800-\uDBFF]$/, "");
}
