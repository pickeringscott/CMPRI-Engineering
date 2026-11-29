import type { NextRequest } from "next/server";
import { extractText } from "unpdf";
import { AI_UPLOAD_LIMIT } from "@/lib/work-order-ai";
import { aiError, aiJson, authorizeWorkOrderAi, boundedBody } from "@/lib/server/work-order-ai-request";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: NextRequest) {
  try {
    await authorizeWorkOrderAi(request);
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.startsWith("multipart/form-data;")) return aiJson({ error: "Upload a file as multipart form data." }, 400);
    const body = await boundedBody(request, AI_UPLOAD_LIMIT + 16_000);
    const form = await new Response(body, { headers: { "Content-Type": contentType } }).formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File) || !file.size) return aiJson({ error: "Choose a non-empty file." }, 400);
    if (file.size > AI_UPLOAD_LIMIT) return aiJson({ error: "Choose a file under 4 MB." }, 413);
    if (!/\.(pdf|txt|md|csv)$/i.test(file.name)) return aiJson({ error: "Choose a PDF, TXT, MD or CSV file." }, 415);

    try {
      const bytes = await file.arrayBuffer();
      let text: string;
      if (/\.pdf$/i.test(file.name)) {
        ({ text } = await extractText(new Uint8Array(bytes), { mergePages: true }));
      } else {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      }
      if (!text.trim()) return aiJson({ error: "No readable text was found. For a scanned PDF, upload a text-searchable copy." }, 422);
      return aiJson({ filename: file.name, text });
    } catch {
      return aiJson({ error: "The document could not be read. Check that it is an unlocked PDF or a UTF-8 text file." }, 422);
    }
  } catch (error) { return aiError(error); }
}
