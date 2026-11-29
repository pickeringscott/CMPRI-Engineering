import "server-only";
import type { AskResultItem } from "@/lib/ask-cmpri/types";
import { askPublicDocumentUrl } from "./ask-cmpri-public-document";

export class PublicSearchUnavailableError extends Error {
  constructor() {
    super("Live public web search is unavailable.");
  }
}

function requirePublicIdentity(value: string, label: string) {
  const identity = value.trim();
  if (!identity || identity.length > 200 || /[\u0000-\u001f\u007f]/.test(identity)) {
    throw new Error(`The native equipment ${label} is required for the document search.`);
  }
}

/** Callers derive this identity from a fresh authorized asset. */
export async function searchAskVendorDocuments(
  input: { manufacturer: string; model: string; vendorDomain?: string }, signal: AbortSignal,
) {
  return searchAskEquipmentSources({ ...input, intent: "manual" }, signal);
}

export async function searchAskEquipmentSources(
  input: { manufacturer: string; model: string; intent: "manual" | "manufacturer" | "error-code"; errorCode?: string; vendorDomain?: string },
  signal: AbortSignal,
): Promise<AskResultItem[]> {
  signal.throwIfAborted();
  requirePublicIdentity(input.manufacturer, "manufacturer");
  requirePublicIdentity(input.model, "model");
  if (input.intent === "error-code") requirePublicIdentity(input.errorCode || "", "error code");
  const vendorDomain = input.vendorDomain?.trim();
  if (vendorDomain) askPublicDocumentUrl(vendorDomain.includes("://") ? vendorDomain : "https://" + vendorDomain);
  throw new PublicSearchUnavailableError();
}
