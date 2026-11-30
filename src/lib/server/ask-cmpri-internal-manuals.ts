import "server-only";
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { manualTextContainsExactIdentity } from "@/lib/manual-document-match";
import { loadAskVendorAsset, retainAskDocument, type AskVendorReview } from "./ask-cmpri-vendor-document";

const MAX_BYTES = 100 * 1024 * 1024;
const assetDocuments = z.object({ documents: z.array(z.object({ name: z.string(), storage_path: z.string(),
  source: z.enum(["asset", "catalog"]), selected_guide: z.boolean().optional(), id: z.string().nullish(),
  document_key: z.string().optional(), updated_at: z.string().nullish() })), catalog_warnings: z.array(z.string()).optional() });
const storedDocuments = z.object({ files: z.array(z.object({ title: z.string(), storage_path: z.string(), size: z.number(),
  catalog_status: z.string().optional(), object_id: z.string(), object_version: z.string().nullish(), etag: z.string().nullish() })) });

type ListedPdf = { id: string; name: string; path: string; source: "asset" | "catalog" | "stored";
  selectedGuide?: boolean; size?: number; needsReview?: boolean };

function pdfChoice(path: string, name: string, source: ListedPdf["source"], hotel: string, identity: unknown[]): ListedPdf | undefined {
  if (!/\.pdf$/i.test(path) || path.length > 1000 || path.includes("://") || /[\\\u0000-\u001f\u007f]/.test(path)
    || !(path.startsWith(`${hotel}/`) || /^asset docs\//i.test(path))
    || path.split("/").some(part => !part || part === "." || part === "..")) return;
  const filename = (/\.pdf$/i.test(name) ? name : path.split("/").at(-1)!).replace(/[\\/\u0000-\u001f\u007f]/g, "-");
  if (!filename || filename.length > 255) return;
  return { id: createHash("sha256").update(JSON.stringify([path, ...identity])).digest("hex"), name: filename, path, source };
}

function namedMatch(value: string, name: string) {
  return value.toLowerCase().replace(/\.pdf$/, "").includes(name.toLowerCase().replace(/\.pdf$/, ""));
}

async function list(request: NextRequest, assetId: string, name: string) {
  const current = await loadAskVendorAsset(request, assetId);
  const hotel = current.auth.principal.hotelId;
  const catalog = assetDocuments.safeParse(current.documentList);
  if (!catalog.success) throw new Error("The native document list could not be read. CMPRI could not confirm whether the original is stored internally.");
  const choices = new Map<string, ListedPdf>();
  for (const row of catalog.data.documents) {
    const choice = pdfChoice(row.storage_path, row.name, row.source, hotel, [row.id, row.document_key, row.updated_at]);
    if (choice && (!name || namedMatch(row.name, name) || namedMatch(choice.name, name))) {
      choices.set(choice.id, { ...choice, selectedGuide: row.selected_guide === true });
    }
  }
  if (!choices.size) {
    const url = new URL("/api/assets/documentation", request.url);
    url.searchParams.set("asset_id", assetId);
    url.searchParams.set("mode", "stored");
    const { GET } = await import("@/app/api/assets/documentation/route");
    const headers = new Headers();
    for (const key of ["authorization", "x-cmpri-property"]) {
      const value = request.headers.get(key);
      if (value) headers.set(key, value);
    }
    const response = await GET(new NextRequest(url, { headers, signal: request.signal }));
    // Stored importer inventory is edit-role-only. The linked/native catalog list above is still available to readers.
    if (!response.ok && response.status !== 403) throw new Error("The native stored-PDF list could not be read. Retry the CMPRI lookup before searching public sources.");
    if (response.ok) {
      const stored = storedDocuments.safeParse(await response.json());
      if (!stored.success) throw new Error("The native stored-PDF list could not be read.");
      const { manufacturer, model_number, model_family } = current.asset;
      const model = model_number || model_family;
      for (const row of stored.data.files) {
        const choice = pdfChoice(row.storage_path, row.title, "stored", hotel, [row.object_id, row.object_version, row.etag, row.size]);
        if (!choice) continue;
        const matches = name ? namedMatch(row.title, name) || namedMatch(choice.name, name)
          : manufacturer && model && manualTextContainsExactIdentity(row.title + " " + choice.name, manufacturer)
            && manualTextContainsExactIdentity(row.title + " " + choice.name, model);
        if (matches) choices.set(choice.id, { ...choice, size: row.size, needsReview: row.catalog_status === "content_mismatch" });
      }
    }
  }
  return { current, choices, warnings: catalog.data.catalog_warnings || [] };
}

export async function findAskInternalManuals(request: NextRequest, assetId: string, name = "") {
  const { current, choices, warnings } = await list(request, assetId, name.trim());
  return { asset: current.asset, warnings, matches: [...choices.values()].map(({ id, name, source, selectedGuide, needsReview }) =>
    ({ id, name, source, selectedGuide, needsReview })) };
}

/** Re-list native sources before reading. Paths, signed URLs and private authorization stay server-side. */
export async function readAskInternalManual(request: NextRequest, input: { assetId: string; documentId: string; name: string; intended: AskVendorReview["intended"] }, signal: AbortSignal) {
  const { current, choices } = await list(request, input.assetId, input.name);
  const file = choices.get(input.documentId);
  if (!file) throw new Error("This original is no longer in the authorized CMPRI document list. Find it again before continuing.");
  if (file.needsReview) throw new Error("The stored PDF has a catalog mismatch warning. Review the original and resolve the warning in Equipment before using it in the Troubleshooting Guide.");
  signal.throwIfAborted();
  const { data, error } = await current.auth.admin.storage.from("asset-documentation").download(file.path);
  if (error || !data || !data.size || data.size > MAX_BYTES || file.size !== undefined && file.size !== data.size) {
    throw new Error("The exact stored PDF could not be opened. Reload CMPRI's document list before continuing.");
  }
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("The original stored document is not a valid PDF.");
  return retainAskDocument(current, bytes, file.name, "", input.intended, signal);
}
