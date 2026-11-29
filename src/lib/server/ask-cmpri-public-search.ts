import "server-only";
import { createHash } from "node:crypto";
import type { AskResultItem } from "@/lib/ask-cmpri/types";
import { askPublicDocumentUrl } from "./ask-cmpri-public-document";

function publicIdentity(value: string, label: string): string {
  const identity = value.trim();
  if (!identity || identity.length > 200 || /[\u0000-\u001f\u007f]/.test(identity)) {
    throw new Error(`The native equipment ${label} is required for the document search.`);
  }
  return identity;
}

export async function searchPublicWeb(query: string, domains: readonly string[], signal: AbortSignal): Promise<AskResultItem[]> {
  const apiKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!apiKey) return [];
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", [query, ...(domains.length === 1 ? ["site:" + domains[0]] : [])].join(" "));
  url.searchParams.set("count", "15");
  url.searchParams.set("text_decorations", "false");
  const response = await fetch(url, {
    cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
  });
  if (!response.ok) throw new Error("Public web search is unavailable.");
  const data = await response.json() as { web?: { results?: { url: string; title?: string; description?: string }[] } };
  const unique = new Map<string, AskResultItem>();
  for (const result of data.web?.results || []) {
    try {
      const source = askPublicDocumentUrl(result.url);
      if (domains.length && !domains.some(domain => source.hostname === domain || source.hostname.endsWith("." + domain))) continue;
      unique.set(source.href, {
        id: "vendor-document-" + createHash("sha256").update(source.href).digest("hex").slice(0, 20),
        title: result.title?.slice(0, 180) || source.hostname, text: result.description?.slice(0, 950),
        source: "Web · " + source.hostname, sourceType: "web", href: source.href, hrefLabel: "Open source",
      });
    } catch { /* Skip invalid or non-public search results. */ }
  }
  return [...unique.values()].slice(0, 10);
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
  const manufacturer = publicIdentity(input.manufacturer, "manufacturer");
  const model = publicIdentity(input.model, "model");
  const suffix = input.intent === "manual" ? "official manufacturer owner or service manual PDF"
    : input.intent === "manufacturer" ? "official manufacturer specifications and support"
      : "official manufacturer error code " + publicIdentity(input.errorCode || "", "error code");
  const vendorDomain = input.vendorDomain?.trim();
  const vendor = vendorDomain ? askPublicDocumentUrl(vendorDomain.includes("://") ? vendorDomain : "https://" + vendorDomain) : undefined;
  if (!process.env.BRAVE_SEARCH_API_KEY?.trim()) throw new Error("Public vendor search is unavailable. Configure BRAVE_SEARCH_API_KEY on the server.");
  return searchPublicWeb(`${manufacturer} ${model} ${suffix}`, vendor ? [vendor.hostname] : [], signal);
}
