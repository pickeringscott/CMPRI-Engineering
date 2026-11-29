import "server-only";
import { createHash } from "node:crypto";

export type AskOriginalMediaSummary = {
  status: "unavailable" | "not_media" | "unsupported" | "invalid";
  name: string; mimeType: string; size: number; sha256: string;
  kind?: "image" | "audio";
  complete: false;
  message: string;
};
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"]);
const AUDIO_TYPES = new Set(["audio/wav", "audio/mpeg", "audio/aiff", "audio/aac", "audio/ogg", "audio/flac", "audio/mp4", "audio/webm"]);
const aliases: Record<string, string> = { "image/jpg": "image/jpeg", "audio/mp3": "audio/mpeg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/x-aiff": "audio/aiff", "audio/x-flac": "audio/flac", "audio/m4a": "audio/mp4", "audio/x-m4a": "audio/mp4", "audio/opus": "audio/ogg" };
const extensions: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", heic: "image/heic", heif: "image/heif", wav: "audio/wav", mp3: "audio/mpeg", aif: "audio/aiff", aiff: "audio/aiff", aifc: "audio/aiff", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4" };
const ascii = (bytes: Uint8Array, start: number, count: number) => Buffer.from(bytes.subarray(start, start + count)).toString("ascii");
const starts = (bytes: Uint8Array, prefix: number[]) => bytes.length >= prefix.length && prefix.every((value, index) => bytes[index] === value);

function mp3Frame(bytes: Uint8Array) {
  let offset = 0;
  if (ascii(bytes, 0, 3) === "ID3") {
    if (bytes.length < 10 || [6, 7, 8, 9].some(index => bytes[index] > 0x7f)) return false;
    offset = 10 + (bytes[6] << 21) + (bytes[7] << 14) + (bytes[8] << 7) + bytes[9];
    if (bytes[5] & 0x10) offset += 10;
  }
  return offset + 4 <= bytes.length && bytes[offset] === 0xff && (bytes[offset + 1] & 0xe0) === 0xe0
    && (bytes[offset + 1] & 0x18) !== 0x08 && (bytes[offset + 1] & 0x06) !== 0
    && (bytes[offset + 2] & 0xf0) !== 0 && (bytes[offset + 2] & 0xf0) !== 0xf0
    && (bytes[offset + 2] & 0x0c) !== 0x0c;
}

/** Bounded container signatures characterize the original without decoding its contents. */
function sourceType(bytes: Uint8Array, declared: string): string | undefined {
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF") {
    if (ascii(bytes, 8, 4) === "WEBP") return "image/webp";
    if (ascii(bytes, 8, 4) === "WAVE") return "audio/wav";
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === "ftyp") {
    const brand = ascii(bytes, 8, 4);
    if (["heic", "heix", "hevc", "hevx"].includes(brand)) return "image/heic";
    if (["mif1", "msf1"].includes(brand)) return "image/heif";
    if (declared === "audio/mp4" && ["M4A ", "M4B ", "isom", "iso2", "mp41", "mp42"].includes(brand)) return "audio/mp4";
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "FORM" && ["AIFF", "AIFC"].includes(ascii(bytes, 8, 4))) return "audio/aiff";
  if (ascii(bytes, 0, 4) === "fLaC") return "audio/flac";
  if (ascii(bytes, 0, 4) === "OggS") return "audio/ogg";
  if (bytes.length >= 7 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return "audio/aac";
  if (mp3Frame(bytes)) return "audio/mpeg";
  // Keep WebM distinct from arbitrary Matroska/EBML files. The document type is
  // part of the bounded EBML header; no remote references are followed.
  if (declared === "audio/webm" && starts(bytes, [0x1a, 0x45, 0xdf, 0xa3])
    && Buffer.from(bytes.subarray(0, 4096)).includes(Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]))) return "audio/webm";
  return undefined;
}

/** Describe already-authorized original media without sending its bytes to a model. */
export function describeAskOriginalMedia(source: { name: string; mimeType: string; bytes: Uint8Array; sha256?: string }): AskOriginalMediaSummary {
  const bytes = source.bytes, sha256 = createHash("sha256").update(bytes).digest("hex");
  const requested = source.mimeType.split(";", 1)[0].trim().toLowerCase(), declared = aliases[requested] || requested;
  const extension = extensions[source.name.split(".").at(-1)?.toLowerCase() || ""];
  const expected = declared === "application/octet-stream" || !declared ? extension || declared : declared;
  const detected = sourceType(bytes, expected), kind = detected?.startsWith("image/") ? "image" : detected?.startsWith("audio/") ? "audio" : undefined;
  const describe = (status: AskOriginalMediaSummary["status"], message: string): AskOriginalMediaSummary =>
    ({ status, message, name: source.name, mimeType: detected || expected, size: bytes.length, sha256, ...(kind ? { kind } : {}), complete: false });
  if (!bytes.length || source.sha256 !== undefined && source.sha256 !== sha256) return describe("invalid", "The original bytes or their SHA-256 could not be verified.");
  if (!IMAGE_TYPES.has(expected) && !AUDIO_TYPES.has(expected) && expected && expected !== "application/octet-stream") {
    return describe(/^(image|audio|video)\//.test(expected) ? "unsupported" : "not_media", "Ask CMPRI cannot inspect this file format. The original remains available for supported CMPRI uploads.");
  }
  const equivalent = (type: string) => type === detected || [type, detected].every(value => value === "image/heic" || value === "image/heif");
  if (!detected || expected && expected !== "application/octet-stream" && !equivalent(expected) || extension && !equivalent(extension)) {
    return describe("invalid", "The original file's declared media type, filename and actual container signature do not agree.");
  }
  return describe("unavailable", `Ask CMPRI's current chat model cannot inspect ${kind === "image" ? "image" : "audio"} attachments. The original remains available for supported CMPRI uses.`);
}
