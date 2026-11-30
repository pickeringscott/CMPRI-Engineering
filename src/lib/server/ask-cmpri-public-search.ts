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
  const vendor = input.vendorDomain?.trim();
  const vendorDomain = vendor ? askPublicDocumentUrl(vendor.includes("://") ? vendor : "https://" + vendor).hostname : undefined;
  // Manual discovery goes through findAssetDocument so that CMPRI is searched first.
  if (input.intent !== "manual" && process.env.CLOUDFLARE_AI_SEARCH_INSTANCE?.trim()) {
    const { searchAskCloudflareEquipment } = await import("./ask-cmpri-cloudflare-search");
    return searchAskCloudflareEquipment({ manufacturer: input.manufacturer, model: input.model, vendorDomain,
      ...(input.intent === "error-code" ? { errorCode: input.errorCode } : {}),
    }, signal);
  }
  throw new PublicSearchUnavailableError();
}
