import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { loadTs } from "./helpers/load-ts.mjs";

const media = loadTs("src/lib/server/ask-cmpri-model-media.ts", { "server-only": {} });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRz8AAAAASUVORK5CYII=", "base64");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
function wav() {
  const bytes = Buffer.alloc(48);
  bytes.write("RIFF"); bytes.writeUInt32LE(40, 4); bytes.write("WAVEfmt ", 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write("data", 36); bytes.writeUInt32LE(4, 40); bytes.writeInt16LE(12, 44); bytes.writeInt16LE(-17, 46);
  return bytes;
}
test("image and audio originals expose metadata and an inspection limitation without providing bytes", () => {
  for (const [name, mimeType, bytes, kind] of [["Original.png", "image/png", png, "image"],
    ["Original.wav", "audio/wav", wav(), "audio"]]) {
    const summary = media.describeAskOriginalMedia({ name, mimeType, bytes, sha256: digest(bytes) });
    assert.equal(summary.status, "unavailable");
    assert.equal(summary.kind, kind);
    assert.equal(summary.complete, false);
    assert.equal(summary.sha256, digest(bytes));
    assert.equal(summary.size, bytes.length);
    assert.match(summary.message, new RegExp("cannot inspect " + kind));
    assert.ok(!JSON.stringify(summary).includes(bytes.toString("base64")));
  }
});

test("fake MIME, contradictory filenames, changed hashes and unsupported originals never become model media", () => {
  const cases = [
    [{ name: "fake.png", mimeType: "image/png", bytes: Buffer.from("<html>not an image</html>") }, "invalid"],
    [{ name: "wrong.jpg", mimeType: "image/jpeg", bytes: png }, "invalid"],
    [{ name: "wrong.jpg", mimeType: "image/png", bytes: png }, "invalid"],
    [{ name: "original.png", mimeType: "image/png", bytes: png, sha256: "0".repeat(64) }, "invalid"],
    [{ name: "animation.gif", mimeType: "image/gif", bytes: Buffer.from("GIF89aoriginal") }, "unsupported"],
    [{ name: "source.txt", mimeType: "text/plain", bytes: Buffer.from("Original textual evidence") }, "not_media"],
    [{ name: "empty.png", mimeType: "image/png", bytes: Buffer.alloc(0) }, "invalid"],
  ];
  for (const [source, expected] of cases) {
    const summary = media.describeAskOriginalMedia(source);
    assert.equal(summary.status, expected); assert.equal(summary.complete, false);
  }
});

test("common original audio containers use their verified signature and canonical media type", () => {
  const cases = [
    ["source.mp3", "audio/mp3", Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0]), "audio/mpeg"],
    ["tagged.mp3", "audio/mpeg", Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x64]), "audio/mpeg"],
    ["source.aiff", "audio/aiff", Buffer.from("FORM\0\0\0\u0010AIFFsource"), "audio/aiff"],
    ["source.flac", "audio/flac", Buffer.from("fLaCactual container"), "audio/flac"],
    ["source.ogg", "audio/ogg", Buffer.from("OggSactual container"), "audio/ogg"],
    ["source.aac", "audio/aac", Buffer.from([0xff, 0xf1, 0x50, 0x80, 0, 0xff, 0xfc]), "audio/aac"],
    ["source.m4a", "audio/m4a", Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypM4A source")]), "audio/mp4"],
    ["source.webm", "audio/webm", Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x8b, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]), "audio/webm"],
  ];
  for (const [name, mimeType, bytes, canonical] of cases) {
    const summary = media.describeAskOriginalMedia({ name, mimeType, bytes });
    assert.equal(summary.status, "unavailable", name); assert.equal(summary.kind, "audio"); assert.equal(summary.mimeType, canonical);
    assert.equal(summary.complete, false);
  }
});
