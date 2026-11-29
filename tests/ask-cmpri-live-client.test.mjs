import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { JSDOM } from "jsdom";
import { loadTs } from "./helpers/load-ts.mjs";

const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture({ locale = "en-US", supported = true } = {}) {
  const { window } = new JSDOM("", { url: "https://cmpri.test/engineering" });
  const captures = [], recorders = [], decoded = [], transcriptions = [], syntheses = [], transcripts = [], states = [], sources = [];
  const timers = new Map();
  let nextTimer = 0, now = 0, level = 0, ended = 0, closedAudio = 0;
  window.setInterval = (callback) => { timers.set(++nextTimer, callback); return nextTimer; };
  window.clearInterval = id => timers.delete(id);
  window.setTimeout = (callback, delay) => {
    const id = ++nextTimer, deadline = now + delay;
    timers.set(id, () => { if (now >= deadline && timers.delete(id)) callback(); });
    return id;
  };
  window.clearTimeout = window.clearInterval;
  Object.defineProperty(window.performance, "now", { value: () => now });
  class Recorder {
    static isTypeSupported = type => type.startsWith("audio/webm");
    state = "inactive";
    constructor(stream, options) { this.stream = stream; this.mimeType = options.mimeType; recorders.push(this); }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: this.mimeType }) });
        this.onstop?.();
      });
    }
  }
  if (supported) window.MediaRecorder = Recorder;
  window.AudioContext = class {
    state = "running";
    destination = {};
    async resume() {}
    async close() { this.state = "closed"; closedAudio++; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData(values) { values.fill(level); } }; }
    createMediaStreamSource() { return { connect() {} }; }
    async decodeAudioData(bytes) { decoded.push(bytes); return { duration: 1 }; }
    createBufferSource() {
      const source = {
        disconnected: false, started: false, stopped: false,
        connect() {}, disconnect() { this.disconnected = true; },
        start() { this.started = true; }, stop() { this.stopped = true; },
      };
      sources.push(source);
      return source;
    }
  };
  const media = new window.EventTarget();
  media.enumerateDevices = async () => [{ kind: "audioinput" }];
  media.getUserMedia = options => {
    const pending = deferred();
    captures.push({ ...pending, options });
    return pending.promise;
  };
  const permission = new window.EventTarget();
  permission.state = "granted";
  const { createAskCmpriLiveVoiceController } = loadTs("src/components/ask-cmpri/useAskCmpriLiveVoice.ts", { react: {} }, {
    window, document: window.document, navigator: { mediaDevices: media, permissions: { query: async () => permission } },
    AbortController: window.AbortController, crypto: { randomUUID }, Error, Blob,
  });
  const createController = () => createAskCmpriLiveVoiceController({
    locale,
    onTranscript: (text, id) => transcripts.push({ text, id }),
    onEnd: () => { ended++; },
    transcribe: (audio, signal) => {
      const pending = deferred();
      transcriptions.push({ ...pending, audio, signal });
      return pending.promise;
    },
    synthesizeSpeech: (message, signal, language) => {
      const pending = deferred();
      syntheses.push({ ...pending, message, signal, language });
      return pending.promise;
    },
  }, state => states.push(state));
  const controller = createController();

  function tick(ms, amplitude = 0) {
    level = amplitude;
    for (let elapsed = 0; elapsed < ms; elapsed += 50) {
      now += 50;
      for (const callback of [...timers.values()]) callback();
    }
  }
  async function grant(index = captures.length - 1) {
    const track = Object.assign(new window.EventTarget(), { enabled: true, stopped: false, stop() { this.stopped = true; } });
    captures[index].resolve({ getTracks: () => [track], getAudioTracks: () => [track] });
    await flush();
    return track;
  }
  async function startListening() {
    const start = controller.start();
    const track = await grant();
    await start;
    assert.equal(track.enabled, true);
    return track;
  }
  async function say() {
    tick(250, 0.11);
    tick(1450);
    await flush();
  }
  return {
    window, controller, createController, captures, recorders, transcriptions, syntheses, transcripts, sources, decoded, grant, tick, say, startListening,
    get state() { return states.at(-1); },
    get ended() { return ended; },
    get closedAudio() { return closedAudio; },
    get pendingTimers() { return timers.size; },
    close() { controller.dispose(); window.close(); timers.clear(); },
  };
}

test("voice makes its spoken ready confirmation interruptible and captures only caller audio", async () => {
  const h = fixture();
  try {
    assert.equal((await h.controller.refreshMicrophone()).state, "ready");
    assert.equal(h.captures.length, 0);
    const start = h.controller.start();
    assert.equal(h.captures[0].options.audio.echoCancellation, true);
    const track = await h.grant();
    await start;
    assert.equal(track.enabled, true);
    assert.equal(h.recorders.length, 1);
    assert.match(h.state.status, /Microphone on.*Listening/);
    assert.equal(h.syntheses.length, 0);
    h.tick(400);
    assert.equal(h.syntheses.length, 1);
    assert.equal(h.syntheses[0].message, "Connected to Ask CMPRI. I'm listening.");
    assert.equal(h.syntheses[0].language, "en");
    h.syntheses[0].resolve(new ArrayBuffer(4));
    await flush();
    h.tick(50);
    assert.equal(h.sources[0].started, true);
    assert.equal(track.enabled, true);
    await h.say();
    assert.equal(h.sources[0].stopped, true);
    assert.equal(h.transcriptions.length, 1);
    h.transcriptions[0].resolve("");
    await flush();
    h.tick(24_000);
    await flush();
    assert.equal(h.transcriptions.length, 1, "silent recordings stay on the device");
    assert.equal(h.syntheses.length, 1, "the ready message is once per call");
  } finally { h.close(); }
});

test("startup noise delays the spoken ready confirmation without losing the selected greeting", async () => {
  const h = fixture({ locale: "es-US" });
  try {
    await h.startListening();
    h.tick(50, 0.11);
    h.tick(350);
    assert.equal(h.syntheses.length, 0, "the greeting waits for continuous quiet after noise");
    h.tick(50);
    assert.equal(h.syntheses.length, 1);
    assert.equal(h.syntheses[0].message, "Conectado a Ask CMPRI. Te escucho.");
    assert.equal(h.syntheses[0].language, "es");

    h.tick(50, 0.11);
    h.syntheses[0].resolve(new ArrayBuffer(4));
    await flush();
    h.tick(350);
    assert.equal(h.sources.length, 0, "the prepared greeting waits through another transient");
    h.tick(50);
    assert.equal(h.sources[0].started, true);
    assert.equal(h.syntheses.length, 1, "the same speech audio is used");
    assert.equal(h.transcriptions.length, 0);
    h.sources[0].onended();
    h.tick(8_500);
    assert.equal(h.syntheses.length, 1, "the ready message plays once per call");
  } finally { h.close(); }
});

test("one utterance with a brief hesitation produces just one turn and one audible reply", async () => {
  const h = fixture();
  try {
    const track = await h.startListening();
    h.tick(300, 0.11);
    assert.equal(h.syntheses.length, 0, "the greeting stays quiet when the caller speaks right away");
    h.tick(1000);
    h.tick(400, 0.11);
    await flush();
    assert.equal(h.transcriptions.length, 0);
    h.tick(1450);
    await flush();
    assert.equal(h.transcriptions.length, 1);
    assert.equal(h.transcriptions[0].audio.size, 3);
    assert.match(h.transcriptions[0].audio.type, /^audio\/webm/);
    assert.equal(track.enabled, true);
    h.transcriptions[0].resolve("  Is room 212's work order open?  ");
    await flush();
    const [{ text, id }] = h.transcripts;
    assert.equal(text, "Is room 212's work order open?");
    h.tick(500);
    assert.equal(h.syntheses.length, 0, "a submitted question replaces the greeting even during a quiet wait");
    h.controller.speak("Stale answer", randomUUID());
    assert.equal(h.syntheses.length, 0);
    h.controller.speak("La orden está abierta.", id, "es");
    h.controller.speak("Duplicate answer", id);
    assert.equal(h.syntheses.length, 1);
    assert.equal(h.syntheses[0].language, "es");
    h.syntheses[0].resolve(new ArrayBuffer(4));
    await flush();
    assert.equal(h.sources[0].started, true);
    assert.equal(track.enabled, true, "the microphone can detect an interruption");
    h.tick(1_800, 0.019);
    assert.equal(h.sources[0].stopped, false, "quiet residual output does not trigger an interruption");
    assert.equal(h.transcriptions.length, 1, "outgoing audio is not recorded");
    h.tick(100);
    h.sources[0].onended();
    await h.say();
    assert.equal(h.transcriptions.length, 2);
  } finally { h.close(); }
});

test("speech during ready-message synthesis interrupts it and takes priority", async () => {
  const h = fixture();
  try {
    await h.startListening();
    h.tick(400);
    await h.say();
    assert.equal(h.syntheses[0].signal.aborted, true);
    h.syntheses[0].resolve(new ArrayBuffer(4));
    h.transcriptions[0].resolve("Check the room status");
    await flush();
    h.tick(450);
    assert.equal(h.sources.length, 0);
    assert.equal(h.syntheses.length, 1);
    assert.equal(h.transcripts.length, 1);
    h.controller.speak("The room is ready.", h.transcripts[0].id);
    assert.equal(h.syntheses[1].message, "The room is ready.");
  } finally { h.close(); }
});

test("speech during synthesis keeps the previous answer from starting to play", async () => {
  const h = fixture();
  try {
    await h.startListening();
    await h.say();
    h.transcriptions[0].resolve("First question");
    await flush();
    h.controller.speak("First answer.", h.transcripts[0].id);
    h.tick(250, 0.11);
    assert.equal(h.syntheses[0].signal.aborted, true);
    h.syntheses[0].resolve(new ArrayBuffer(4));
    await flush();
    assert.equal(h.sources.length, 0);
    h.tick(1450);
    await flush();
    assert.equal(h.transcriptions.length, 2);
  } finally { h.close(); }
});

test("caller speech stops the active voice before the follow-up plays", async () => {
  const h = fixture();
  try {
    await h.startListening();
    await h.say();
    h.transcriptions[0].resolve("First question");
    await flush();
    h.controller.speak("First answer.", h.transcripts[0].id);
    h.syntheses[0].resolve(new ArrayBuffer(4));
    await flush();
    assert.equal(h.sources[0].started, true);
    assert.equal(h.sources[0].stopped, false);
    await h.say();
    assert.equal(h.sources[0].stopped, true);
    assert.equal(h.sources[0].disconnected, true);
    assert.equal(h.state.speaking, false);
    h.transcriptions[1].resolve("Follow-up question");
    await flush();
    h.controller.speak("Follow-up answer.", h.transcripts[1].id);
    h.syntheses[1].resolve(new ArrayBuffer(4));
    await flush();
    assert.equal(h.sources[1].started, true);
    h.controller.skipSpeech();
    assert.equal(h.sources[1].stopped, true);
    assert.equal(h.ended, 0);
  } finally { h.close(); }
});

test("mute discards unsubmitted microphone audio and unmute resumes the same call", async () => {
  const h = fixture();
  try {
    const start = h.controller.start();
    assert.equal(h.state.connected, false);
    h.controller.toggleMute();
    assert.equal(h.state.muted, false);
    const track = await h.grant();
    await start;
    assert.equal(h.state.connected, true);
    h.tick(250, 0.11);
    h.controller.toggleMute();
    assert.equal(h.state.muted, true);
    assert.equal(track.enabled, false);
    assert.equal(track.stopped, false);
    assert.equal(h.recorders[0].state, "inactive");
    h.tick(350, 0.11);
    assert.equal(h.syntheses.length, 0);
    h.tick(50, 0.11);
    assert.equal(h.syntheses[0].message, "Connected to Ask CMPRI. I'm listening.");
    h.syntheses[0].resolve(new ArrayBuffer(4));
    await flush();
    assert.equal(h.sources[0].started, true);
    await h.say();
    assert.equal(h.transcriptions.length, 0);
    assert.equal(h.syntheses.length, 1);
    assert.equal(h.sources[0].stopped, false);
    h.sources[0].onended();
    assert.equal(h.recorders.length, 1);

    h.controller.toggleMute();
    assert.equal(h.state.muted, false);
    assert.equal(track.enabled, true);
    await h.say();
    assert.equal(h.transcriptions.length, 1);
    h.controller.toggleMute();
    assert.equal(h.transcriptions[0].signal.aborted, true);
    h.transcriptions[0].resolve("Discard this turn.");
    await flush();
    assert.equal(h.transcripts.length, 0);
    assert.equal(h.state.active, true);
    assert.equal(h.ended, 0);
    assert.equal(h.captures.length, 1);
    h.controller.stop();
    assert.equal(h.state.connected, false);
    assert.equal(h.state.muted, false);
    assert.equal(track.stopped, true);
  } finally { h.close(); }
});

test("muting during greeting synthesis still plays one ready message", async () => {
  const h = fixture();
  try {
    const track = await h.startListening();
    h.tick(400);
    assert.equal(h.syntheses.length, 1);
    h.controller.toggleMute();
    assert.equal(track.enabled, false);
    h.syntheses[0].resolve(new ArrayBuffer(4));
    await flush();
    h.tick(350);
    assert.equal(h.sources.length, 0);
    h.tick(50);
    assert.equal(h.sources[0].started, true);
    assert.equal(h.syntheses.length, 1);
    await h.say();
    assert.equal(h.sources[0].stopped, false);
    assert.equal(h.transcriptions.length, 0);
  } finally { h.close(); }
});

test("mute lets a submitted answer play and unmute restores spoken interruption", async () => {
  const h = fixture();
  try {
    const track = await h.startListening();
    await h.say();
    h.transcriptions[0].resolve("First question");
    await flush();
    h.controller.toggleMute();
    h.controller.speak("First answer.", h.transcripts[0].id);
    h.tick(250, 0.11);
    h.syntheses[0].resolve(new ArrayBuffer(4));
    await flush();
    assert.equal(h.sources[0].started, true);
    assert.equal(track.enabled, false);
    await h.say();
    assert.equal(h.sources[0].stopped, false);
    assert.equal(h.transcriptions.length, 1);
    h.controller.toggleMute();
    assert.equal(track.enabled, true);
    await h.say();
    assert.equal(h.sources[0].stopped, true);
    assert.equal(h.transcriptions.length, 2);
    assert.equal(h.ended, 0);
  } finally { h.close(); }
});

test("only one controller can hold the microphone and play answers in the same window", async () => {
  const h = fixture();
  const second = h.createController();
  try {
    const track = await h.startListening();
    await second.start();
    assert.equal(h.captures.length, 1);
    assert.match(h.state.status, /active in another window/);
    h.controller.stop();
    assert.equal(track.stopped, true);
    const start = second.start();
    const replacement = await h.grant();
    await start;
    assert.equal(replacement.stopped, false);
    assert.equal(h.captures.length, 2);
  } finally { second.dispose(); h.close(); }
});

test("stopping a call suppresses late transcription and releases microphone and playback", async () => {
  const h = fixture();
  try {
    const track = await h.startListening();
    await h.say();
    h.controller.stop();
    assert.equal(h.transcriptions[0].signal.aborted, true);
    assert.equal(track.stopped, true);
    assert.equal(h.pendingTimers, 0);
    assert.equal(h.closedAudio, 1);
    h.transcriptions[0].resolve("Late words");
    await flush();
    assert.equal(h.transcripts.length, 0);
    assert.equal(h.ended, 1);
    assert.equal(h.state.active, false);
  } finally { h.close(); }
});

test("stopping while permission is pending releases a stream that arrives after stop", async () => {
  const h = fixture();
  try {
    const start = h.controller.start();
    h.controller.stop();
    const track = await h.grant();
    await start;
    assert.equal(track.stopped, true);
    assert.equal(h.ended, 1);
    assert.equal(h.syntheses.length, 0);
  } finally { h.close(); }
});

test("new topic discards an in-flight recording and accepts only the next topic’s transcript", async () => {
  const h = fixture();
  try {
    const track = await h.startListening();
    await h.say();
    h.controller.newTopic();
    assert.equal(h.transcriptions[0].signal.aborted, true);
    assert.equal(track.enabled, true);
    h.transcriptions[0].resolve("From the previous topic.");
    await h.say();
    h.transcriptions[1].resolve("From the new topic.");
    await flush();
    assert.deepEqual(h.transcripts.map(turn => turn.text), ["From the new topic."]);
    assert.equal(h.ended, 0);
  } finally { h.close(); }
});

test("empty speech resumes listening and Spanish goodbye closes before submitting to Ask", async () => {
  const h = fixture({ locale: "es-US" });
  try {
    const track = await h.startListening();
    assert.match(h.state.status, /Escuchando/);
    await h.say();
    h.transcriptions[0].resolve("  ");
    await flush();
    assert.match(h.state.status, /No se reconoció la voz/);
    assert.equal(track.enabled, true);
    await h.say();
    h.transcriptions[1].resolve("¡Adiós!");
    await flush();
    assert.equal(h.ended, 1);
    assert.equal(track.stopped, true);
    assert.equal(h.transcripts.length, 0);
  } finally { h.close(); }
});

test("transcription failures keep typing available and unsupported browsers never request audio", async () => {
  const h = fixture();
  const unsupported = fixture({ supported: false });
  try {
    const track = await h.startListening();
    await h.say();
    h.transcriptions[0].reject(new Error("Workers AI usage limit reached."));
    await flush();
    assert.equal(track.stopped, true);
    assert.equal(h.state.typingFallback, true);
    assert.equal(h.state.status, "Workers AI usage limit reached.");
    await unsupported.controller.start();
    assert.equal(unsupported.captures.length, 0);
    assert.equal(unsupported.state.microphone.state, "unsupported");
    assert.equal(unsupported.state.typingFallback, true);
  } finally { h.close(); unsupported.close(); }
});
