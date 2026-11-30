import * as notepadClose from "../src/lib/ui/notepad-close.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import React, { act } from "react";
import * as jsx from "react/jsx-runtime";
import { createPortal } from "react-dom";
import { JSDOM } from "jsdom";
import { makeUiTranslator } from "../src/lib/i18n/ui.ts";
import { ASK_DESKTOP_HOST, ASK_DESKTOP_WINDOW_EVENT } from "../src/lib/ui/desktop-windows.ts";
import * as workOrderReference from "../src/lib/work-order-reference.js";
import { PART_STATUSES } from "../src/lib/work-order-parts.ts";
import { loadTs } from "./helpers/load-ts.mjs";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://cmpri.test/engineering" });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
});
const { createRoot } = await import("react-dom/client");
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.show = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

async function fixture({ actualUploads = false, language = "en", autoOpen = true, desktop = false } = {}) {
  const t = makeUiTranslator(language);
  const container = document.createElement("div");
  const mount = document.createElement("div");
  container.append(mount);
  document.body.append(container);
  let root = createRoot(mount);
  const desktopHost = desktop ? document.createElement("div") : null;
  if (desktopHost) {
    desktopHost.dataset.cmpriAskDesktopHost = "";
    container.append(desktopHost);
  }
  const activate = event => { if (desktopHost) desktopHost.dataset.active = String(event.detail.open); };
  window.addEventListener(ASK_DESKTOP_WINDOW_EVENT, activate);
  const requests = [];
  const voiceRequests = [];
  const lookups = [];
  const answers = [];
  const navigated = [];
  const openedModules = [];
  const invalidations = [];
  const preferenceUpdates = [];
  dom.window.postMessage = (message, origin) => { preferenceUpdates.push({ message, origin }); };
  const stagedOriginals = [], removedOriginals = [];
  const uploadRequests = [], revokedFiles = new Set();
  let attachmentPicker, selectedFiles, stageGate;
  const moduleOpened = event => {
    openedModules.push(event.detail.href);
    if (desktopHost) desktopHost.dataset.active = "false";
  };
  window.addEventListener("cmpri-open-modal", moduleOpened);
  const session = { hotelId: "hotel-fixture", user: { id: "chief-fixture", role: "Chief Engineer" }, capabilities: [] };
  const history = new Map();
  let sessionGate;
  let confirmationGate;
  let docs = { documents: [] };
  let documentsStatus = 200;
  let profile = { profile: { id: "chief-fixture" }, preferences: { language: "en", appearance: "dark" }, profile_settings_available: true };
  let popupBlocked = false;
  const popups = [];
  const empty = () => null;
  const spoken = [];
  let voiceOptions;
  let redrawVoice;
  const spokenLanguages = [];
  const voice = { active: false, connected: false, muted: false, speaking: false, microphone: { text: "Microphone" }, refreshMicrophone: async () => {},
    stop() { if (voice.active) { voice.active = voice.connected = voice.muted = false; voiceOptions.onEnd?.(); redrawVoice(); } },
    toggleMute() { voice.muted = !voice.muted; redrawVoice(); },
    start() { voice.active = true; }, speak(text, _id, language) { spoken.push(text); spokenLanguages.push(language); }, newTopic() {}, endFromText: () => false };
  dom.window.open = () => {
    if (popupBlocked) return null;
    const popup = { closed: false, opener: dom.window, location: { replace: url => navigated.push(url) },
      close() { this.closed = true; } };
    popups.push(popup);
    return popup;
  };
  const globals = {
    window, document, HTMLElement, Element, CustomEvent, URL, AbortController, AbortSignal, DOMException, File,
    crypto: { randomUUID: () => crypto.randomUUID(), subtle: { digest: async (_algorithm, bytes) => {
      const digest = createHash("sha256").update(Buffer.from(bytes)).digest();
      return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
    } } },
    innerWidth: 1200, innerHeight: 900, matchMedia: () => ({ matches: desktop }),
    requestAnimationFrame: callback => { queueMicrotask(() => callback(Date.now())); return 1; },
    ResizeObserver: class { observe() {} disconnect() {} },
    fetch: async (url, options = {}) => {
      if (url === "/api/session") {
        if (sessionGate) await sessionGate.promise;
        return Response.json(session);
      }
      if (url.startsWith("/api/assets/documentation?")) {
        lookups.push({ url, headers: options.headers });
        return Response.json(docs, { status: documentsStatus });
      }
      if (url === "/api/profile") return Response.json(profile);
      if (url === "/api/ask-cmpri/voice" || url === "/api/ask-cmpri/speech") {
        voiceRequests.push({ url, ...options });
        return url.endsWith("/voice")
          ? Response.json({ text: "How many PMs remain?" })
          : new Response(new Uint8Array([1, 9, 8, 4]), { headers: { "Content-Type": "audio/mpeg" } });
      }
      if (actualUploads && url === "/api/ask-cmpri/files") {
        const body = JSON.parse(options.body);
        uploadRequests.push({ method: options.method, body });
        if (options.method === "DELETE") {
          revokedFiles.add(body.token || body.descriptor.id);
          return Response.json({ ok: true });
        }
        if (options.method === "POST") return Response.json({ descriptor: body,
          signedUrl: "https://storage.example.invalid/storage/v1/object/upload/sign/private/original?token=fixture", contentType: body.type });
        assert.equal(options.method, "PUT");
        return Response.json({ file: { ...body, token: `private-original-${body.id}`, expiresAt: Date.now() + 86400000 } });
      }
      if (actualUploads && url.startsWith("https://storage.example.invalid/")) {
        assert.equal(options.method, "PUT");
        assert.ok(options.body instanceof File);
        return new Response(null, { status: 200 });
      }
      assert.equal(url, "/api/ask-cmpri", "no media bytes or unrelated API may be fetched");
      const body = JSON.parse(options.body);
      requests.push(body);
      if (body.cancel) return Response.json({ title: "Change cancelled", summary: "No change saved." });
      if (body.confirmationToken) {
        assert.ok(confirmationGate, "unexpected work-order confirmation");
        return await confirmationGate.promise;
      }
      const response = answers.shift();
      assert.ok(response, "the test must supply each answer");
      return typeof response === "function" ? response(body) : await response;
    },
  };
  const presentationDependencies = {
    "react/jsx-runtime": jsx,
    "@/components/UiLanguageProvider": { useUiLanguage: override => ({ language: override || language,
      locale: (override || language) === "es" ? "es-US" : "en-US", t: override ? makeUiTranslator(override) : t }) },
    "@/lib/constants": { HOTEL_TIME_ZONE: "America/Chicago" },
    "@/lib/ask-cmpri/source-screen-views": loadTs("src/lib/ask-cmpri/source-screen-views.ts"),
    "@/lib/dashboard/kpi-filters": loadTs("src/lib/dashboard/kpi-filters.ts"),
    "@/lib/room-availability": loadTs("src/lib/room-availability.ts"),
    "@/lib/room-operations-reports": { normalizePrintedTime: value => value },
    "@/lib/pool-log": loadTs("src/lib/pool-log.ts"),
    "@/lib/work-order-reference.js": workOrderReference,
    "@/lib/work-order-parts": { PART_STATUSES },
    "@/components/PartsStatusPill": { default: empty }, "@/components/WorkOrderImportPill": { default: empty },
    "@/components/GuestGroupBadge": { default: empty }, "@/components/LoyaltyBadge": { default: empty },
  };
  const nativeResults = loadTs("src/components/ask-cmpri/AskCmpriNativeResults.tsx", {
    ...presentationDependencies,
    "@/components/desktop/WorkOrderListRow": loadTs("src/components/desktop/WorkOrderListRow.tsx", presentationDependencies),
    "@/components/PoolLogHistoryTable": loadTs("src/components/PoolLogHistoryTable.tsx", presentationDependencies),
  });
  const component = loadTs("src/components/ask-cmpri/AskCmpri.tsx", {
    react: React, "react/jsx-runtime": jsx, "react-dom": { createPortal }, "next/navigation": { usePathname: () => "/engineering" },
    "@/components/UiLanguageProvider": { useUiLanguage: () => ({ language, t }) },
    "@/lib/auth/client-session": { authorizationHeaders: async () => ({ Authorization: "Bearer fixture" }) },
    "@/lib/auth/session-storage": { SESSION_KEY: "fixture-session" },
    "@/lib/server/roles": loadTs("src/lib/server/roles.ts"),
    "@/lib/data-cache/browser": { invalidateCachedResources: async topics => { invalidations.push(topics); } },
    "@/components/beginners-guide/ask-cmpri-practice": {},
    "@/lib/ui/desktop-windows": { ASK_DESKTOP_HOST, ASK_DESKTOP_WINDOW_EVENT, RESIZE_EDGES: [] },
    "@/lib/ui/window-telescope": { animateWindowTelescope: () => null, captureWindowLauncher: () => undefined },
    "@/lib/work-order-media": { workOrderMediaDigest: async () => "f".repeat(64) }, "@/lib/work-order-attachment-upload": {},
    "./AskCmpriAnswer": loadTs("src/components/ask-cmpri/AskCmpriAnswer.tsx", { ...presentationDependencies, "./AskCmpriNativeResults": nativeResults }),
    "./AskCmpriFiles": { ASK_MAX_FILES: 20, ASK_MAX_ATTACHMENT_BYTES: 100 * 1024 * 1024,
      isAskCmpriTicketMedia: file => file.type.startsWith("image/"), readAskCmpriFileExcerpt: file => file.text(),
      AskCmpriFiles: props => { selectedFiles = props; return null; } },
    "./original-file-upload": actualUploads ? loadTs("src/components/ask-cmpri/original-file-upload.ts", {}, globals) : { createAskOriginalFileStore: () => ({
      stage: async (original, scope, _authorize, signal) => {
        stagedOriginals.push({ original, scope });
        if (stageGate) await stageGate.promise;
        signal.throwIfAborted();
        return { id: crypto.randomUUID(), name: original.name, type: original.type || "application/octet-stream", size: original.size,
          sha256: "f".repeat(64), token: "fixture-private-file-token", expiresAt: Date.now() + 86400000 };
      },
      remove: async original => { removedOriginals.push(original); }, clear: async () => {},
    }) },
    "./AskCmpriAttachments": { AskCmpriAttachments: props => { attachmentPicker = props; return null; }, AskCmpriAttachmentDrafts: empty, AskCmpriFileList: empty,
      AskCmpriDownloadList: empty, useAskCmpriAttachmentDrop: () => ({ dropProps: {}, dragging: false }) },
    "./ask-history": {
      readAskHistory: () => [...history.values()], savedAskTurn: turn => turn,
      updateAskHistoryEntry: (_scope, id, change) => {
        const next = change(history.get(id));
        if (next) history.set(id, next);
        return [...history.values()];
      },
    },
    "./ask-attachment-recovery": { readAskAttachmentRecoveries: async () => [] },
    "./useAskCmpriLiveVoice": { useAskCmpriLiveVoice: options => {
      const [, redraw] = React.useReducer(previous => previous + 1, 0);
      voiceOptions = options;
      redrawVoice = redraw;
      return voice;
    } }, "./ask-cmpri.css": {},
  }, globals).default;
  await act(async () => { root.render(React.createElement(component)); await flush(); });
  const launch = detail => act(async () => {
    window.dispatchEvent(new CustomEvent("cmpri-ask-open", { detail }));
    await flush(); await flush();
  });
  if (autoOpen) await launch({});
  const button = label => [...container.querySelectorAll("button")].find(item => item.textContent === label);
  return {
    container, requests, voiceRequests, lookups, navigated, popups, button, openedModules, spoken, spokenLanguages, invalidations, stagedOriginals, removedOriginals, preferenceUpdates, uploadRequests, revokedFiles, launch,
    connectVoice: () => act(async () => { voice.connected = true; redrawVoice(); }),
    profile: value => { profile = value; },
    async attach(files) { await act(async () => { attachmentPicker.onSelect(files); await flush(); }); },
    async select(files) { await act(async () => { selectedFiles.onFilesChange(files, { pending: 0, error: null }); await flush(); }); },
    holdStage: () => { stageGate = deferred(); return () => stageGate.resolve(); },
    queue: (body, status = 200) => answers.push(typeof body === "function" ? request => Response.json(body(request), { status }) : Response.json(body, { status })),
    holdSession: () => { sessionGate = deferred(); return () => { sessionGate.resolve(); sessionGate = undefined; }; },
    holdConfirmation: () => { confirmationGate = deferred(); return (body, status = 200) => confirmationGate.resolve(Response.json(body, { status })); },
    documents: (value, status = 200) => { docs = value; documentsStatus = status; },
    blockPopup: () => { popupBlocked = true; },
    async submit(question) {
      await act(async () => {
        const field = container.querySelector("#ask-cmpri-query");
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(field, question);
        field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        container.querySelector(".ask-search-pill").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
        await flush(); await flush();
      });
    },
    async click(label) {
      await act(async () => { assert.ok(button(label), label); button(label).click(); await flush(); await flush(); });
    },
    async type(value) {
      await act(async () => {
        const field = container.querySelector("#ask-cmpri-query");
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(field, value);
        field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        await flush();
      });
    },
    async startVoice() {
      await act(async () => { container.querySelector(`[aria-label="${t("Start voice call")}"]`).click(); await flush(); await flush(); });
    },
    async transcript(text, delegationId) {
      await act(async () => { voiceOptions.onTranscript(text, delegationId); await flush(); await flush(); });
    },
    async transcribeAudio(audio, signal) {
      let transcript;
      await act(async () => { transcript = await voiceOptions.transcribe(audio, signal); });
      return transcript;
    },
    async synthesizeSpeech(text, signal, language) {
      let audio;
      await act(async () => { audio = await voiceOptions.synthesizeSpeech(text, signal, language); });
      return audio;
    },
    async reopen(detail = {}) {
      await act(async () => {
        container.querySelector('[aria-label="Close Ask CMPRI"]').click();
        await flush();
        window.dispatchEvent(new CustomEvent("cmpri-ask-open", { detail }));
        await flush(); await flush();
      });
    },
    async remount(detail = {}) {
      await act(async () => { root.unmount(); await flush(); });
      root = createRoot(mount);
      await act(async () => { root.render(React.createElement(component)); await flush(); });
      await act(async () => {
        window.dispatchEvent(new CustomEvent("cmpri-ask-open", { detail }));
        await flush(); await flush();
      });
    },
    async close() {
      await act(async () => { root.unmount(); await flush(); });
      window.removeEventListener("cmpri-open-modal", moduleOpened);
      window.removeEventListener(ASK_DESKTOP_WINDOW_EVENT, activate);
      container.remove();
    },
  };
}

test("ordinary reopen selects Search even with history and explicit History remains available", async () => {
  const h = await fixture();
  try {
    h.queue({ title: "Recorded answer", summary: "Existing history" });
    await h.submit("Find room 212.");
    await h.reopen();
    assert.equal(h.container.querySelector('#ask-cmpri-search-tab').getAttribute("aria-selected"), "true");
    assert.equal(h.container.querySelector('#ask-cmpri-search-view .ask-sample-question'), null);
    await h.reopen({ tab: "history" });
    assert.equal(h.container.querySelector('#ask-cmpri-history-tab').getAttribute("aria-selected"), "true");
  } finally { await h.close(); }
});

test("sending a typed question clears the composer and keeps the question visible in the conversation", async () => {
  const h = await fixture();
  try {
    const question = "Show me open work orders from the last 3 days.";
    h.queue({ title: "Open work orders", summary: "One work order." });
    await h.submit(question);
    assert.equal(h.container.querySelector("#ask-cmpri-query").value, "");
    assert.equal(h.requests.at(-1).question, question);
    assert.match(h.container.querySelector(".ask-question").textContent, /Show me open work orders/);
  } finally { await h.close(); }
});

test("a dashboard question opens the modal, submits once, and clears both composers", async () => {
  const h = await fixture({ autoOpen: false });
  try {
    const question = "Which work orders are open?";
    let launcherDraft = question;
    let acknowledgments = 0;
    h.queue({ title: "Open work orders", summary: "One work order." });
    await h.launch({ query: launcherDraft, tab: "search", onQuestionSent() { acknowledgments++; launcherDraft = ""; } });
    assert.equal(h.container.querySelector("#ask-cmpri").open, true);
    assert.deepEqual(h.requests.map(request => request.question), [question]);
    assert.equal(h.container.querySelector(".ask-thread .ask-question").textContent, question);
    assert.equal(h.container.querySelector("#ask-cmpri-query").value, "");
    assert.equal(launcherDraft, "");
    assert.equal(acknowledgments, 1);
  } finally { await h.close(); }
});

test("a dashboard microphone opens the modal and mute appears after connection", async () => {
  const h = await fixture({ autoOpen: false });
  try {
    await h.launch({ voice: true });
    assert.equal(h.container.querySelector("#ask-cmpri").open, true);
    assert.ok(h.button("Stop"));
    assert.equal(h.button("Mute microphone"), undefined);
    assert.deepEqual(h.requests, []);
    await h.connectVoice();
    await h.click("Mute microphone");
    assert.equal(h.container.querySelector(".ask-voice-meta [role=status]").textContent, "Microphone muted.");
    assert.ok(h.button("Unmute microphone"));
    assert.ok(h.button("Stop"));
    await h.click("Unmute microphone");
    assert.ok(h.button("Mute microphone"));
    await h.click("Stop");
    assert.equal(h.button("Mute microphone"), undefined);
  } finally { await h.close(); }
});

test("desktop Ask stays open with the same conversation, draft, and call after launching a record", async () => {
  const h = await fixture({ desktop: true });
  try {
    const host = h.container.querySelector(ASK_DESKTOP_HOST);
    const ask = host.querySelector("#ask-cmpri");
    assert.equal(ask.open, true);
    assert.equal(ask.getAttribute("aria-modal"), "false");
    h.queue({ title: "Pool hours", summary: "The pool is open.", items: [{ id: "pool", title: "Pool status", source: "CMPRI",
      record: { kind: "module", id: "/pool", label: "Open Pool Status" } }] });
    await h.submit("What are the pool hours?");
    await h.startVoice();
    await h.connectVoice();
    await h.type("A question I haven't sent");
    await h.click("Open Pool Status");
    assert.deepEqual(h.openedModules, ["/pool"]);
    assert.equal(host.dataset.active, "false");
    assert.equal(host.querySelector("#ask-cmpri"), ask);
    assert.equal(ask.open, true);
    assert.ok(h.button("Stop"));
    assert.equal(ask.querySelector(".ask-thread .ask-question").textContent, "What are the pool hours?");
    assert.equal(ask.querySelector("#ask-cmpri-query").value, "A question I haven't sent");
    await act(async () => { window.dispatchEvent(new dom.window.Event("cmpri-ask-activate")); await flush(); });
    assert.equal(host.dataset.active, "true");
    assert.equal(ask.querySelector("#ask-cmpri-query").value, "A question I haven't sent");
    assert.equal(h.requests.length, 1);
  } finally { await h.close(); }
});

test("authorization for a sent question cannot clear a newer draft", async () => {
  const h = await fixture();
  try {
    const release = h.holdSession();
    h.queue({ title: "Recorded answer", summary: "The first question was answered." });
    await h.submit("Find room 212.");
    await h.type("Write a separate follow-up");
    await act(async () => { release(); await flush(); await flush(); });
    assert.equal(h.container.querySelector("#ask-cmpri-query").value, "Write a separate follow-up");
    assert.equal(h.requests.at(-1).question, "Find room 212.");
  } finally { await h.close(); }
});

test("an Ask timeout appears once in the current view", async () => {
  const h = await fixture();
  const timeout = "Ask CMPRI took too long to respond. Try again.";
  const globalAlert = () => h.container.querySelector(".ask-request-status[role=alert]");
  try {
    h.queue({ error: timeout }, 504);
    await h.submit("Find room 212.");
    assert.equal(h.container.querySelector(".ask-outcome").textContent, timeout);
    assert.equal(globalAlert(), null);
    await h.click("History");
    assert.equal(globalAlert().textContent, timeout);
    await act(async () => {
      const entry = h.container.querySelector(".ask-history-entry");
      entry.open = true;
      entry.dispatchEvent(new dom.window.Event("toggle"));
      await flush();
    });
    assert.equal(globalAlert(), null);
    await h.click("Search");
    assert.equal(globalAlert(), null);
  } finally { await h.close(); }
});

test("Cloudflare voice picker offers tagged English voices and hides while typing", async () => {
  const oldPreference = "cmpri:ask-live-voice:v1:hotel-fixture:chief-fixture";
  window.localStorage.setItem(oldPreference, "marin");
  const h = await fixture();
  try {
    const picker = h.container.querySelector('.ask-search-pill .ask-voice-picker');
    const selector = picker.querySelector('select');
    assert.equal(picker.hidden, false);
    assert.equal(selector.getAttribute("aria-label"), "Cloudflare voice");
    assert.equal(selector.value, "luna");
    assert.deepEqual([...selector.options].map(option => [option.value, option.text]), [
      ["luna", "Luna · Female"], ["asteria", "Asteria · Female"],
      ["apollo", "Apollo · Male"], ["orion", "Orion · Male"],
    ]);
    await act(async () => {
      selector.value = "apollo";
      selector.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      await flush();
    });
    assert.equal(selector.value, "apollo");
    await h.type("A question");
    assert.equal(picker.hidden, true);
    await h.type(" ");
    assert.equal(picker.hidden, true, "whitespace is still composer text");
    await h.type("");
    assert.equal(picker.hidden, false);
    await h.reopen();
    assert.equal(h.container.querySelector('.ask-voice-picker select').value, "apollo");
  } finally { window.localStorage.removeItem(oldPreference); await h.close(); }
});

test("Cloudflare uses one saved voice per account and the default when another language is spoken", async () => {
  const preference = "cmpri:ask-live-voice:v1:hotel-fixture:chief-fixture";
  const h = await fixture({ language: "es" });
  try {
    const selector = h.container.querySelector('.ask-search-pill .ask-voice-picker select');
    assert.equal(selector.getAttribute("aria-label"), "Voz de Cloudflare");
    assert.deepEqual([...selector.options].map(option => [option.value, option.text]), [
      ["aquila", "Aquila · Masculina"], ["celeste", "Celeste · Femenina"],
      ["selena", "Selena · Femenina"], ["javier", "Javier · Masculina"],
    ]);
    await act(async () => {
      selector.value = "selena";
      selector.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      await flush();
    });
    assert.equal(window.localStorage.getItem(preference), "selena");
    assert.equal(window.localStorage.getItem("cmpri:ask-cloudflare-voice:v1:hotel-fixture:chief-fixture:es"), null);
    await h.remount();
    assert.equal(h.container.querySelector('.ask-voice-picker select').value, "selena");
    await h.startVoice();
    await h.synthesizeSpeech("Quedan cuatro PM.", new AbortController().signal);
    assert.deepEqual(JSON.parse(h.voiceRequests.at(-1).body), { text: "Quedan cuatro PM.", speaker: "selena", language: "es" });
    await h.synthesizeSpeech("Four PMs remain.", new AbortController().signal, "en");
    assert.deepEqual(JSON.parse(h.voiceRequests.at(-1).body), { text: "Four PMs remain.", speaker: "luna", language: "en" });
  } finally { window.localStorage.removeItem(preference); await h.close(); }
});

test("CMPRI module references open their native window and external module targets are ignored", async () => {
  const h = await fixture();
  try {
    h.queue({ title: "PM schedule", summary: "Remaining PMs", items: [{ id: "pm", title: "Preventive maintenance", source: "CMPRI",
      record: { kind: "module", id: "/engineering/preventive-maintenance", label: "Open PMs" } }] });
    await h.submit("Show PMs.");
    await h.click("Open PMs");
    assert.deepEqual(h.openedModules, ["/engineering/preventive-maintenance"]);
    await h.reopen();
    h.queue({ title: "Weather", summary: "", items: [{ id: "weather", title: "Weather", source: "CMPRI",
      record: { kind: "module", id: "/previews/cmpri-weather-preview.html", label: "Open weather" } }] });
    await h.submit("Show weather.");
    await h.click("Open weather");
    assert.deepEqual(h.openedModules, ["/engineering/preventive-maintenance", "/previews/cmpri-weather-preview.html"]);
    await h.reopen();
    const invalidPaths = ["//external.example/path", "https://external.example/path", "/../api/users", "/weather-preview.html", "/previews/cmpri-weather-preview.html/../api/users", "/api/users", "/api", "/unregistered.html"];
    h.queue({ title: "Invalid target", summary: "", items: invalidPaths.map((id, index) => ({ id: String(index), title: "Bad", source: "CMPRI",
      record: { kind: "module", id, label: `Invalid module ${index}` } })) });
    await h.submit("Show module.");
    for (const [index] of invalidPaths.entries()) await h.click(`Invalid module ${index}`);
    assert.equal(h.openedModules.length, 2);
  } finally { await h.close(); }
});

test("a voice reply reads localized evidence with the summary in one selected speaker request", async () => {
  const preference = "cmpri:ask-live-voice:v1:hotel-fixture:chief-fixture";
  window.localStorage.setItem(preference, "celeste");
  const h = await fixture();
  try {
    await h.startVoice();
    const summary = "Quedan cuatro tareas.";
    const detail = "Dos tareas son de plomería.";
    const source = { id: "source", title: "Fuente", facts: [], source: "CMPRI", sourceType: "internal", text: "Duas tarefas são de encanamento." };
    h.queue({ title: "Tareas", summary, spokenDetail: detail, context: { language: "es" }, items: [source] });
    await h.transcript("How many tasks remain? Answer in Spanish.", "requested-language");
    assert.equal(h.requests.at(-1).voice, true);
    const text = `${summary} ${detail}`;
    assert.deepEqual(h.spoken, [text]);
    assert.deepEqual(h.spokenLanguages, ["es"]);
    await h.synthesizeSpeech(h.spoken[0], new AbortController().signal, h.spokenLanguages[0]);
    assert.equal(h.voiceRequests.length, 1);
    assert.deepEqual(JSON.parse(h.voiceRequests[0].body), { text, language: "es", speaker: "celeste" });
  } finally { window.localStorage.removeItem(preference); await h.close(); }
});

test("a long voice proposal keeps its review preface and the original answer length limit", async () => {
  const h = await fixture();
  try {
    await h.startVoice();
    const summary = "Review this change.";
    const detail = "Check the schedule. ".repeat(40).trim();
    h.queue({ title: "Review", summary, spokenDetail: detail,
      proposal: { token: "fixture", id: "pool", field: "cmpri", label: "Close pool", from: "Open", to: "Closed" } });
    await h.transcript("Close the pool.", "pool-proposal");
    const preface = "This is a proposal; it has not been applied. Review the confirmation in Ask CMPRI. ";
    assert.deepEqual(h.spoken, [preface + `${summary} ${detail}`.slice(0, 500)]);
  } finally { await h.close(); }
});

test("change confirmation uses the original plain proposal text and actions", async () => {
  const h = await fixture();
  try {
    h.queue({ title: "Review proposed change", summary: "Close pool", proposal: { token: "fixture", id: "pool", field: "cmpri",
      label: "Close pool", from: "Open", to: "Closed", effects: ["Update the recorded pool status."] } });
    await h.submit("Close the pool.");
    const proposal = h.container.querySelector(".ask-proposal");
    assert.equal(proposal.querySelector("h4").textContent, "Close pool");
    assert.deepEqual([...proposal.querySelectorAll(":scope > p")].map(row => row.textContent), ["Current · Open", "Proposed · Closed", "Update the recorded pool status."]);
    assert.equal(proposal.querySelector("dl"), null);
    assert.deepEqual([...proposal.querySelectorAll("button")].map(button => button.textContent), ["Confirm change", "Cancel"]);
  } finally { await h.close(); }
});

test("voice turns use authenticated Cloudflare transcription and audio for the selected speaker", async () => {
  const h = await fixture();
  try {
    h.queue({ title: "Room", summary: "The recorded room details." });
    await h.submit("Show room 212.");
    assert.equal(h.spoken.length, 0);
    assert.equal(h.voiceRequests.length, 0);
    await act(async () => {
      const selector = h.container.querySelector('.ask-voice-picker select');
      selector.value = "apollo";
      selector.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      await flush();
    });
    await h.startVoice();
    const signal = new AbortController().signal;
    const recording = new Blob([new Uint8Array([10, 20, 30])], { type: "audio/webm" });
    const question = await h.transcribeAudio(recording, signal);
    assert.equal(question, "How many PMs remain?");
    h.queue({ title: "PM schedule", summary: "There are four PMs remaining." });
    await h.transcript(question);
    assert.equal(h.requests.at(-1).question, question);
    assert.deepEqual(h.spoken, ["There are four PMs remaining."]);
    const audio = await h.synthesizeSpeech(h.spoken[0], signal);
    assert.deepEqual([...new Uint8Array(audio)], [1, 9, 8, 4]);
    const [transcribe, speech] = h.voiceRequests.slice(-2);
    assert.equal(transcribe.url, "/api/ask-cmpri/voice");
    assert.equal(transcribe.body, recording);
    assert.equal(transcribe.headers["Content-Type"], "application/octet-stream");
    assert.equal(transcribe.headers["X-CMPRI-Voice-Language"], "en");
    assert.equal(speech.url, "/api/ask-cmpri/speech");
    assert.deepEqual(JSON.parse(speech.body), { text: h.spoken[0], speaker: "apollo", language: "en" });
    for (const request of [transcribe, speech]) {
      assert.equal(request.headers.Authorization, "Bearer fixture");
      assert.equal(request.method, "POST");
      assert.equal(request.signal, signal);
    }
    await h.click("Stop");
    await assert.rejects(h.transcribeAudio(recording, signal), { name: "AbortError" });
    assert.equal(h.voiceRequests.length, 2);
  } finally { await h.close(); }
});

test("a repeated receipt for the same voice capture submits one question", async () => {
  const h = await fixture();
  try {
    await h.startVoice();
    const question = "Is the pool open?";
    const result = { title: "Pool status", summary: "The pool is open." };
    h.queue(result);
    await h.transcript(question, "pool-capture-1");
    await h.transcript(question, "pool-capture-1");
    assert.equal(h.requests.filter(request => request.question === question).length, 1);
    assert.equal(h.container.querySelectorAll(".ask-thread .ask-question").length, 1);

    h.queue(result);
    await h.transcript(question, "pool-capture-2");
    assert.equal(h.requests.filter(request => request.question === question).length, 2);
    assert.equal(h.container.querySelectorAll(".ask-thread .ask-question").length, 2);
  } finally { await h.close(); }
});

test("a result card keeps its source when its body repeats the answer summary", async () => {
  const h = await fixture();
  try {
    const summary = "The pool is open.";
    h.queue({ title: "Pool status", summary, items: [
      { id: "pool-status", title: "Pool Status", text: summary, source: "CMPRI · Pool Status", sourceType: "internal",
        facts: [{ label: "Hours", value: "6 a.m. to 10 p.m." }],
        record: { kind: "module", id: "/pool", label: "Open Pool Status" } },
      { id: "pool-reading", title: "Pool Log", text: "Latest daily checks are available.", source: "CMPRI · Pool Log", sourceType: "internal" },
    ] });
    await h.submit("Is the pool open?");
    const result = h.container.querySelector(".ask-thread .ask-answer");
    assert.equal([...result.querySelectorAll("p")].filter(node => node.textContent === summary).length, 1);
    assert.ok(h.button("Open Pool Status"));
    assert.match(result.textContent, /6 a\.m\. to 10 p\.m\./);
    assert.match(result.textContent, /Latest daily checks are available/);
  } finally { await h.close(); }
});

test("Ask reuses native work-order rows and the Pool Log history table in the same result", async () => {
  const h = await fixture();
  try {
    const facts = fields => Object.entries(fields).map(([label, value]) => ({ label, value }));
    h.queue({ title: "Records", summary: "Work orders and pool readings.", items: [
      { id: "ticket", title: "WO#2401", text: "Door closer is leaking.", source: "CMPRI · work_orders", sourceType: "internal",
        screen: { path: "/work-orders", operation: "work_orders.list", collection: "work_orders" },
        record: { kind: "order", id: "ticket", label: "2401" }, facts: facts({ room: "Room 108", priority: "Urgent", room_status: "Vacant Ready" }) },
      { id: "pool-reading", title: "Pool reading", source: "CMPRI · pool_log", sourceType: "internal",
        screen: { path: "/engineering/pool-log", operation: "pool.log", collection: "history" },
        facts: facts({ log_date: "2026-11-29", ph_am: "7.4", flow_rate_gpm: "0", temperature_f: "78", closure_condition: "false" }) },
    ] });
    await h.submit("Show work orders and the pool reading.");
    const workOrders = h.container.querySelector('[data-native-layout="work-orders"]');
    assert.match(workOrders.querySelector(".work-order-ticket-line").textContent, /WO#2401.*Urgent Priority/);
    assert.doesNotMatch(workOrders.querySelector(".work-order-ticket-line").textContent, /Open/);
    assert.match(workOrders.querySelector(".work-order-room-line").textContent, /Room 108.*Available/);
    assert.match(workOrders.querySelector("button").textContent, /Door closer is leaking/);
    const pool = h.container.querySelector('[data-native-layout="pool-log"]');
    assert.deepEqual([...pool.querySelectorAll("thead th")].slice(0, 8).map(cell => cell.textContent),
      ["Date", "AM pH", "AM bromine", "PM pH", "PM bromine", "Sample location", "Flow rate (GPM)", "Water temp (°F)"]);
    assert.equal(pool.querySelector("tbody tr").cells[6].textContent, "0");
    assert.equal(h.requests.length, 1);
  } finally { await h.close(); }
});

test("a joined response renders matching source sections and native column order for projected records", async () => {
  const h = await fixture();
  try {
    const facts = fields => Object.entries(fields).map(([label, value]) => ({ label, value }));
    h.queue({ title: "Equipment inventory", summary: "These records are linked.", items: [{
      id: "joined", title: "Combined result", source: "CMPRI", sourceType: "internal", joinedRecords: [
        { id: "device", title: "TV", source: "CMPRI · enseo", sourceType: "internal",
          screen: { path: "/engineering/enseo-assignments", operation: "enseo.read", collection: "assignments" },
          facts: facts({ endpoint_code: "108A", device_type: "STB", room_number: "108", asset_name: "Guest TV" }) },
        { id: "stock", title: "Power cable", source: "CMPRI · inventory", sourceType: "internal",
          screen: { path: "/engineering/parts", operation: "engineering_catalog.read", collection: "inventory" },
          facts: facts({ quantity_reserved: "2", quantity_on_hand: "5", unit_of_measure: "EA" }) },
      ],
    }] });
    await h.submit("Show the linked device and inventory.");
    const join = h.container.querySelector(".ask-native-join");
    assert.deepEqual([...join.querySelectorAll("h4")].map(label => label.textContent), ["Enseo Assignments", "Parts Catalog"]);
    assert.deepEqual([...join.querySelectorAll("thead th")].map(label => label.textContent), ["Device", "Type", "Room", "Endpoint"]);
    assert.deepEqual([...join.querySelectorAll("dl > div")].slice(0, 3).map(fact => fact.textContent.trim().replace(/\s+/g, " ")),
      ["On hand5 EA", "Reserved2 EA", "Available3 EA"]);
  } finally { await h.close(); }
});

test("all twenty explicitly attached originals reach native Ask as private references without browser File objects", async () => {
  const h = await fixture();
  try {
    const files = Array.from({ length: 20 }, (_, index) => new File([`Original ${index}`], `Original-${index}.pdf`, { type: "application/pdf" }));
    await h.attach(files);
    h.queue({ title: "Originals received", summary: "Ready for the requested native review." });
    await h.submit("Review these files for a Staff Note.");
    assert.equal(h.stagedOriginals.length, 20);
    assert.ok(h.stagedOriginals.every((entry, index) => entry.original === files[index]));
    const request = h.requests.find(body => body.question);
    assert.equal(request.files.length, 20);
    assert.ok(request.files.every(file => file.file.token === "fixture-private-file-token" && !("original" in file)));
    assert.equal(request.attachments.length, 0, "PDFs are native originals, not invented legacy work-order photo metadata");
  } finally { await h.close(); }
});

test("Files selections upload only their original and retain submitted evidence for follow-ups", async () => {
  const h = await fixture();
  try {
    const selected = new File(["original spreadsheet"], "Selected.xlsx", { type: "application/octet-stream" });
    await h.select([{ id: "selected-local-file", name: selected.name, type: selected.type, size: selected.size, text: "", original: selected }]);
    h.queue({ title: "Selected source", summary: "Ready" });
    await h.submit("Import this selected original.");
    assert.equal(h.stagedOriginals.length, 1);
    assert.equal(h.stagedOriginals[0].original, selected);
    assert.equal(h.requests[0].files[0].file.name, selected.name);
    await h.select([]);
    assert.deepEqual(h.removedOriginals, [], "clearing a selection cannot revoke evidence needed by a pending confirmation");
    h.queue({ title: "Next question", summary: "Ready" });
    await h.submit("What is the pool status?");
    assert.equal(h.requests.at(-1).files[0].file.name, selected.name, "the same conversation keeps its explicitly supplied original");
  } finally { await h.close(); }
});

test("saved History resumes its original after a normal modal close or full unmount without revocation or reupload", async () => {
  for (const mode of ["close", "unmount"]) {
    const h = await fixture({ actualUploads: true });
    try {
      let original;
      await h.attach([new File(["original vendor source"], "Original.pdf", { type: "application/pdf" })]);
      h.queue(request => {
        original = request.files[0].file;
        return { title: "Original received", summary: "The attached original is available for this conversation.",
          context: { native: { files: [original] } } };
      });
      await h.submit("Review the original manual.");
      assert.ok(original?.token, "the real staging helper must finish before closing");
      assert.equal(h.uploadRequests.filter(call => call.method === "POST").length, 1);
      if (mode === "unmount") await h.remount({ tab: "history" });
      else await h.reopen({ tab: "history" });
      await h.click("Resume search");
      assert.equal(h.revokedFiles.size, 0, `${mode} must preserve originals referenced by retained History`);
      h.queue(request => {
        assert.deepEqual(request.previous.native.files, [original]);
        assert.equal(h.revokedFiles.has(original.token), false);
        return { title: "Original available", summary: "Follow-up used the same original.", context: request.previous };
      });
      await h.submit("Continue with that same original manual.");
      assert.match(h.container.textContent, /Follow-up used the same original/);
      assert.equal(h.uploadRequests.filter(call => call.method === "POST").length, 1, "resuming does not require selecting the original again");
      assert.equal(h.uploadRequests.some(call => call.method === "DELETE"), false);
    } finally { await h.close(); }
  }
});

test("closing an Ask task during original-file upload cannot send a late search", async () => {
  const h = await fixture();
  try {
    const release = h.holdStage();
    await h.attach([new File(["original"], "Manual.pdf", { type: "application/pdf" })]);
    await h.submit("Review this manual.");
    assert.equal(h.requests.length, 0);
    await h.reopen();
    await act(async () => { release(); await flush(); await flush(); });
    assert.equal(h.requests.length, 0);
  } finally { await h.close(); }
});

test("native CMPRI proposals use neutral confirmation and the existing confirmation lifecycle", async () => {
  const h = await fixture();
  try {
    h.queue({ title: "Review change", summary: "Review the proposed operation.", proposal: {
      token: "fixture-native-change-token", id: "pool-fixture", field: "cmpri", label: "Pool operation", from: "Open", to: "Closed", effects: [],
    } });
    await h.submit("Close the pool for maintenance.");
    assert.equal(h.invalidations.length, 0, "reviewing a proposal does not refresh other modules");
    assert.equal(h.preferenceUpdates.length, 0);
    h.profile({ profile: { id: "chief-fixture" }, preferences: { language: "es", appearance: "light" } });
    assert.ok(h.button("Confirm change"));
    const finish = h.holdConfirmation();
    await h.click("Confirm change");
    await act(async () => { finish({ title: "Change saved", summary: "Fixture saved" }); await flush(); await flush(); });
    assert.equal(h.button("Confirm change"), undefined);
    assert.equal(h.requests.filter(body => body.confirmationToken === "fixture-native-change-token").length, 1);
    assert.deepEqual(h.invalidations, [undefined], "a native change invalidates every affected CMPRI resource, including pool status");
    assert.deepEqual(JSON.parse(JSON.stringify(h.preferenceUpdates)), [{ origin: "https://cmpri.test", message: {
      type: "cmpri-profile-preferences-updated", preferences: { language: "es", appearance: "light" },
    } }], "only the current native profile readback updates the mounted language/theme");
  } finally { await h.close(); }
});

test("a failed native confirmation still refreshes resources because earlier batch operations may have saved", async () => {
  const h = await fixture();
  try {
    h.queue({ title: "Review changes", summary: "Review two operations.", proposal: {
      token: "native.fixture-batch", id: "fixture", field: "cmpri", label: "CMPRI operations", from: "", to: "Two changes", effects: [],
    } });
    await h.submit("Update the work order and pool.");
    h.profile({ profile: { id: "another-user" }, preferences: { language: "es", appearance: "light" } });
    const finish = h.holdConfirmation();
    await h.click("Confirm change");
    assert.equal(h.invalidations.length, 0, "do not refresh before the native attempt returns");
    await act(async () => {
      finish({ title: "Partly saved", summary: "One operation saved; the next was rejected." }, 409);
      await flush(); await flush();
    });
    assert.deepEqual(h.invalidations, [undefined]);
    assert.equal(h.preferenceUpdates.length, 0, "a different account's profile cannot change this window's language/theme");
    assert.match(h.container.textContent, /One operation saved/);
  } finally { await h.close(); }
});

const proposal = {
  title: "Review proposed change", summary: "Create work order",
  proposal: { token: "fixture-proposal-token", id: "location-319", field: "create", label: "Create work order", to: "319 · Toilet issue" },
  context: { rooms: ["319"], pending: { field: "create", needs: "review", value: "Toilet issue" } },
};

test("a correcting follow-up retires the old review before authorization and after a failed reply", async () => {
  const h = await fixture();
  try {
    h.queue(proposal);
    await h.submit("Create a work order for room 319: toilet issue.");
    assert.ok(h.button("Confirm submission"));
    const release = h.holdSession();
    h.queue({ error: "Synthetic reply failure" }, 502);
    await h.submit("The toilet will not flush.");
    assert.equal(h.button("Confirm submission"), undefined, "old confirmation disappears before network authorization completes");
    await act(async () => { release(); await flush(); await flush(); });
    assert.equal(h.button("Confirm submission"), undefined, "failed replacement cannot restore an outdated review");
    assert.ok(h.requests.some(body => body.cancel && body.confirmationToken === proposal.proposal.token));
    const followUp = h.requests.find(body => body.question === "The toilet will not flush.");
    assert.deepEqual(followUp.previous.rooms, ["319"], "retiring the control preserves the selected room for the correction");
    assert.equal(followUp.previous.pending.field, "create");
    assert.equal(h.requests.filter(body => body.confirmationToken && !body.cancel).length, 0);
  } finally { await h.close(); }
});

test("a question cannot race a confirmation that is already saving", async () => {
  const h = await fixture();
  try {
    h.queue(proposal);
    await h.submit("Create a work order for room 319: toilet issue.");
    const finish = h.holdConfirmation();
    await h.click("Confirm submission");
    await h.submit("The toilet will not flush.");
    assert.equal(h.requests.filter(body => body.question).length, 1);
    assert.equal(h.requests.filter(body => body.cancel).length, 0);
    await act(async () => { finish({ title: "Work order created", summary: "Fixture saved" }); await flush(); await flush(); });
    assert.equal(h.button("Confirm submission"), undefined);
    assert.deepEqual(Array.from(h.invalidations[0]), ["orders", "rooms", "reference"], "existing work-order confirmations keep their resource refresh");
  } finally { await h.close(); }
});

test("a typed cancellation retires the review without sending a new model request", async () => {
  const h = await fixture();
  try {
    h.queue(proposal);
    await h.submit("Create a work order for room 319: toilet issue.");
    await h.submit("Cancel that");
    assert.equal(h.button("Confirm submission"), undefined);
    assert.equal(h.requests.filter(body => body.question).length, 1);
    assert.equal(h.requests.filter(body => body.cancel).length, 1);
    assert.equal(h.invalidations.length, 0, "cancelling does not invalidate CMPRI resources");
    assert.match(h.container.textContent, /Change cancelled/);
  } finally { await h.close(); }
});

const manualAnswer = {
  title: "Equipment manual", summary: "Registered manual",
  items: [{ id: "asset-fixture", title: "Laundry equipment", source: "CMPRI · Assets",
    links: [{ kind: "file", id: "wanted-document", assetId: "exact-asset", label: "Service manual.pdf" }] }],
};

test("a registered manual resolves its exact authorized document and does not prefetch PDF bytes", async () => {
  const h = await fixture();
  try {
    h.documents({ documents: [
      { id: "other-document", name: "Other.pdf", url: "https://files.example/other.pdf" },
      { id: "wanted-document", name: "Service manual.pdf", url: "https://files.example/manual.pdf" },
    ] });
    h.queue(manualAnswer);
    await h.submit("Find the registered manual.");
    await h.click("Service manual.pdf");
    assert.deepEqual(h.navigated, ["https://files.example/manual.pdf"]);
    assert.equal(h.lookups.length, 1);
    assert.equal(h.lookups[0].url, "/api/assets/documentation?asset_id=exact-asset");
    assert.equal(h.lookups[0].headers.Authorization, "Bearer fixture");
    assert.equal(h.popups[0].opener, null);
  } finally { await h.close(); }
});

test("a missing document closes the pending tab and a blocked popup gives a usable manual link", async () => {
  const h = await fixture();
  try {
    h.queue(manualAnswer);
    await h.submit("Find the registered manual.");
    await h.click("Service manual.pdf");
    assert.equal(h.popups[0].closed, true);
    assert.match(h.container.textContent, /manual is no longer available/);
    h.blockPopup();
    h.documents({ documents: [{ id: "wanted-document", name: "Service manual.pdf", url: "https://files.example/manual.pdf" }] });
    await h.click("Service manual.pdf");
    assert.equal(h.container.querySelector('a[href="https://files.example/manual.pdf"]')?.target, "_blank");
    assert.equal(h.navigated.length, 0);
  } finally { await h.close(); }
});

test("Ask has no embedded Notepad and legacy notebook requests open the standalone note window", async () => {
  const h = await fixture();
  try {
    assert.equal(h.button("Staff Notes"), undefined);
    assert.equal(h.button("Notepad"), undefined);
    assert.deepEqual([...h.container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent), ["Search", "History", "Files"]);
    assert.equal(h.container.querySelector(".cmpri-notepad-host,#ask-cmpri-staff-view"), null);
    for (const tab of ["notepad", "staff"]) {
      const noteId = tab === "notepad" ? "shared-project" : "legacy-staff-note";
      await h.remount({ tab, noteId });
      assert.equal(h.container.querySelector("#ask-cmpri").open, false);
      assert.equal(h.openedModules.at(-1), "/notepad?note=" + noteId);
    }
    await h.remount({ tab: "notepad" });
    assert.equal(h.openedModules.at(-1), "/notepad");
  } finally { await h.close(); }
});

test("Ask note results open the exact standalone Notepad record while authorized search remains available", async () => {
  const h = await fixture();
  try {
    for (const kind of ["staffNote", "personalNote"]) {
      await h.remount();
      const id = kind === "staffNote" ? "shared-project" : "private";
      h.queue({ title: "Saved note", summary: "Your saved note", items: [{ id: "note:" + id, title: "Note title", source: "CMPRI · Notepad", sourceType: "internal", record: { kind, id, label: "Open Notepad note" } }] });
      await h.submit("Find my note.");
      await h.click("Open Notepad note");
      assert.equal(h.openedModules.at(-1), "/notepad?note=" + id);
      assert.equal(h.container.querySelector("#ask-cmpri").open, false);
    }
  } finally { await h.close(); }
});

test("closing Ask does not flush or close the independent Notepad window", async () => {
  const h = await fixture();
  const host = document.createElement("div");host.className = "cmpri-notepad-host";document.body.append(host);
  try {
    let flushes = 0;
    host.addEventListener(notepadClose.NOTEPAD_CLOSE_REQUEST, event => { event.preventDefault(); flushes++; });
    await act(async () => { h.container.querySelector('[aria-label="Close Ask CMPRI"]').click(); await flush(); });
    assert.equal(flushes, 0);
    assert.equal(h.container.querySelector("#ask-cmpri").open, false);
    assert.equal(host.isConnected, true);
  } finally { host.remove(); await h.close(); }
});
