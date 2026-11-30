import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { AskResultItem } from "@/lib/ask-cmpri/types";
import { askPublicDocumentUrl } from "./ask-cmpri-public-document";

const searchResponse = z.object({
  success: z.literal(true),
  result: z.object({ chunks: z.array(z.object({
    item: z.object({ key: z.string(), metadata: z.object({ source_url: z.string().optional() }).optional() }).optional(),
  })) }),
});

function publicIdentity(value: string | null) {
  const field = value?.trim().replace(/ +/g, " ") || "";
  return field.length <= 100 && /[\p{L}\p{N}]/u.test(field) && /^[\p{L}\p{N} ._+&'()/-]+$/u.test(field)
    && !/\b(?:guest|reservation|confirmation|loyalty|membership|serial|password|token|email|address|room|hotel|property|private)\b/i.test(field)
    ? field : "";
}

/** Search one configured public document index after the authorized CMPRI lookup misses. */
export async function searchAskCloudflareManuals(asset: {
  manufacturer: string | null; model_number: string | null; model_family: string | null; serial_number: string | null;
}, signal: AbortSignal): Promise<AskResultItem[]> {
  const manufacturer = publicIdentity(asset.manufacturer);
  const model = publicIdentity(asset.model_number?.trim() || asset.model_family);
  const serial = asset.serial_number?.trim().toLowerCase();
  if (!manufacturer || !model || serial && [manufacturer, model].some(value => value.toLowerCase().includes(serial))) {
    throw new Error("Confirm the equipment's public manufacturer and model before searching the Cloudflare index.");
  }
  return searchCloudflareIndex(`${manufacturer} ${model}`, signal);
}

/** Only public equipment identifiers validated by the native search or ticket routes reach this index. */
export async function searchAskCloudflareEquipment(input: {
  manufacturer: string; model: string; errorCode?: string; vendorDomain?: string;
}, signal: AbortSignal): Promise<AskResultItem[]> {
  const manufacturer = publicIdentity(input.manufacturer);
  const model = publicIdentity(input.model);
  const code = input.errorCode ? publicIdentity(input.errorCode) : "";
  if (!manufacturer || !model || input.errorCode && !code) {
    throw new Error("Confirm the public equipment identifiers before searching the Cloudflare index.");
  }
  return searchCloudflareIndex([manufacturer, model, code].filter(Boolean).join(" "), signal, input.vendorDomain);
}

async function searchCloudflareIndex(query: string, signal: AbortSignal, vendorDomain?: string): Promise<AskResultItem[]> {
  signal.throwIfAborted();
  const instance = process.env.CLOUDFLARE_AI_SEARCH_INSTANCE?.trim();
  const namespace = process.env.CLOUDFLARE_AI_SEARCH_NAMESPACE?.trim() || "default";
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !token) throw new Error("Cloudflare document search requires CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on the server.");
  if (!instance || ![accountId, namespace, instance].every(value => /^[\w-]+$/.test(value))) {
    throw new Error("The Cloudflare AI Search index configuration is invalid.");
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
  let response: Response;
  try {
    response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai-search/namespaces/${namespace}/instances/${instance}/search`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      cache: "no-store", redirect: "error", signal: deadline,
      body: JSON.stringify({ query, ai_search_options: {
        query_rewrite: { enabled: false }, reranking: { enabled: false },
        retrieval: { retrieval_type: "keyword", keyword_match_mode: "and", max_num_results: 8 },
      } }),
    });
  } catch {
    signal.throwIfAborted();
    throw new Error(deadline.aborted ? "Cloudflare document search timed out." : "Cloudflare document search could not be reached.");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if ([402, 429].includes(response.status)) throw new Error("Cloudflare stopped document search at its usage or rate limit.");
    if ([401, 403].includes(response.status)) throw new Error("The server's Cloudflare token cannot query the configured AI Search index.");
    if (response.status === 404) throw new Error("The configured Cloudflare AI Search index was not found.");
    throw new Error("Cloudflare could not complete the document search.");
  }
  const result = searchResponse.safeParse(await response.json().catch(() => null));
  signal.throwIfAborted();
  if (!result.success) throw new Error("Cloudflare returned an unreadable document search result.");
  const items = new Map<string, AskResultItem>();
  for (const { item } of result.data.result.chunks) {
    if (!item) continue;
    for (const value of [item.key, item.metadata?.source_url]) {
      if (!value) continue;
      let url: URL;
      try { url = askPublicDocumentUrl(value); } catch { continue; }
      if (vendorDomain && url.hostname !== vendorDomain && !url.hostname.endsWith("." + vendorDomain)) continue;
      if (!items.has(url.href)) {
        const filename = url.pathname.split("/").filter(Boolean).at(-1);
        items.set(url.href, {
          id: "cloudflare-document:" + createHash("sha256").update(url.href).digest("hex"),
          title: filename?.slice(0, 180) || url.hostname, href: url.href, hrefLabel: "Open document source",
          source: "Cloudflare AI Search · " + url.hostname, sourceType: "web",
        });
      }
      break;
    }
  }
  return [...items.values()];
}
