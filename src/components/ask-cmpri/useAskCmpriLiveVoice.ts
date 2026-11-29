"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type VoiceLanguage = "en" | "es";
type MicrophoneState = "checking" | "ready" | "permission" | "blocked" | "missing" | "unsupported";
type MicrophoneStatus = { state: MicrophoneState; text: string };

export interface AskCmpriLiveVoiceOptions {
  onTranscript: (text: string, turnId: string) => void;
  onEnd?: () => void;
  locale?: string;
  enabled?: boolean;
  transcribe: (audio: Blob, signal: AbortSignal) => Promise<string>;
  synthesizeSpeech: (text: string, signal: AbortSignal, language?: VoiceLanguage) => Promise<ArrayBuffer>;
}

interface VoiceState {
  active: boolean;
  connected: boolean;
  muted: boolean;
  reply: string;
  speaking: boolean;
  status: string;
  typingFallback: boolean;
  microphone: MicrophoneStatus;
}

const MESSAGES = {
  en: {
    checking: "Checking microphone…", ready: "Microphone ready",
    permission: "Microphone permission needed — click to allow",
    blocked: "Microphone access is blocked in your browser", missing: "No microphone detected",
    unsupported: "Voice is unavailable in this browser",
    starting: "Starting voice…", listening: "Microphone on · Listening. Pause to send your question.",
    connected: "Connected to Ask CMPRI. I'm listening.",
    greeting: "Microphone on · Playing the ready message.",
    transcribing: "Cloudflare is transcribing your question…", waiting: "Ask CMPRI is working on your answer…",
    speaking: "Reading the answer. Speak to interrupt.",
    occupied: "Ask CMPRI voice is active in another window.",
    ended: "Voice call ended.", empty: "No speech was recognized. Try saying your question again.",
    failed: "Voice could not start. Type your question to continue.",
    playback: "The reply is available as text. You can keep talking.",
    transcription: "The recording could not be transcribed. Type your question to continue.",
  },
  es: {
    checking: "Comprobando el micrófono…", ready: "Micrófono listo",
    permission: "Se necesita permiso para el micrófono. Selecciona el botón para permitirlo.",
    blocked: "Tu navegador bloqueó el acceso al micrófono", missing: "No se detectó ningún micrófono",
    unsupported: "La conversación de voz no está disponible en este navegador",
    starting: "Iniciando la conversación de voz…", listening: "Micrófono activo · Escuchando. Haz una pausa para enviar tu pregunta.",
    connected: "Conectado a Ask CMPRI. Te escucho.",
    greeting: "Micrófono activo · Reproduciendo el saludo.",
    transcribing: "Cloudflare está transcribiendo tu pregunta…", waiting: "Ask CMPRI está preparando tu respuesta…",
    speaking: "Leyendo la respuesta. Habla para interrumpir.",
    occupied: "La voz de Ask CMPRI está activa en otra ventana.",
    ended: "Llamada de voz finalizada.", empty: "No se reconoció la voz. Intenta decir tu pregunta otra vez.",
    failed: "No se pudo iniciar la voz. Escribe tu pregunta para continuar.",
    playback: "La respuesta está disponible como texto. Puedes seguir hablando.",
    transcription: "No se pudo transcribir la grabación. Escribe tu pregunta para continuar.",
  },
};
const SAMPLE_MS = 50;
const GREETING_QUIET_MS = 400;
const PAUSE_MS = 1_400;
const SPEECH_LEVEL = 0.015;
const INTERRUPT_LEVEL = 0.035;
const INTERRUPT_SAMPLE_MS = 25;
const voiceLockName = "cmpri:ask-voice";
const voiceOwner = Symbol.for(voiceLockName);
const SILENT_RECORDING_MS = 8_000;
const MAX_RECORDING_MS = 40_000;

function languageFor(locale?: string) { return /^es(?:-|$)/i.test(locale || "") ? "es" : "en"; }

function initialState(locale?: string): VoiceState {
  return { active: false, connected: false, muted: false, reply: "", speaking: false, status: "", typingFallback: false,
    microphone: { state: "checking", text: MESSAGES[languageFor(locale)].checking } };
}

function endsCall(value: string) {
  return /^(?:(?:ok(?:ay)?|thanks|thank you|gracias)[, ]+)?(?:please )?(?:good[\s-]*bye|hang up|end the call|adi[oó]s|hasta luego|cuelga|termina la llamada)[.!?,;\s]*$/i.test(value.trim().replace(/^[¡¿]+/, ""));
}

type Recording = { recorder: MediaRecorder; timer: number; submit: boolean; speechFrames: number };
type VoiceCall = {
  audio: AudioContext;
  stream?: MediaStream;
  analyser?: AnalyserNode;
  recording?: Recording;
  operation?: AbortController;
  playback?: AudioBufferSourceNode;
  playbackMonitor?: number;
  releaseVoice?: () => void;
  greeting?: { audio?: AudioBuffer };
  mutedGreetingTimer?: number;
  version: number;
  waitingFor?: string;
};

export function createAskCmpriLiveVoiceController(options: AskCmpriLiveVoiceOptions, publish: (state: VoiceState) => void) {
  const text = MESSAGES[languageFor(options.locale)];
  const { mediaDevices } = navigator;
  const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const supported = typeof Audio === "function" && typeof window.MediaRecorder === "function"
    && typeof mediaDevices?.getUserMedia === "function" && window.isSecureContext !== false;
  const events = new AbortController();
  let state = initialState(options.locale);
  let current: VoiceCall | undefined;
  let disposed = false;
  let permission: PermissionStatus | undefined;
  let probe: Promise<MicrophoneStatus> | undefined;

  function update(next: Partial<VoiceState>) {
    state = { ...state, ...next };
    if (!disposed) publish(state);
  }

  function setMicrophone(value: MicrophoneState) {
    const microphone = { state: value, text: text[value] };
    update({ microphone });
    return microphone;
  }

  function permissionChanged() {
    if (permission?.state === "denied" && state.active) fail(text.blocked);
    void refreshMicrophone();
  }

  function refreshMicrophone(): Promise<MicrophoneStatus> {
    if (!supported) return Promise.resolve(setMicrophone("unsupported"));
    if (probe) return probe;
    probe = (async () => {
      try {
        const next = await navigator.permissions?.query({ name: "microphone" });
        if (!disposed && next !== permission) {
          permission?.removeEventListener("change", permissionChanged);
          permission = next;
          permission?.addEventListener("change", permissionChanged, { signal: events.signal });
        }
      } catch { /* A click can still request permission. */ }
      const policyDocument = document as Document & {
        permissionsPolicy?: { allowsFeature: (name: string) => boolean };
        featurePolicy?: { allowsFeature: (name: string) => boolean };
      };
      const policy = policyDocument.permissionsPolicy ?? policyDocument.featurePolicy;
      if (permission?.state === "denied" || policy?.allowsFeature("microphone") === false) return setMicrophone("blocked");
      if (current?.stream) return setMicrophone("ready");
      try {
        const devices = await mediaDevices.enumerateDevices();
        if ((devices.length || permission?.state === "granted") && devices.every(device => device.kind !== "audioinput")) return setMicrophone("missing");
      } catch { /* Device labels can remain private before permission. */ }
      return setMicrophone(permission?.state === "granted" ? "ready" : "permission");
    })().finally(() => { probe = undefined; });
    return probe;
  }

  function claimVoice(call: VoiceCall): boolean | Promise<boolean> {
    if (typeof navigator.locks?.request === "function") {
      // An origin-wide lease also covers other tabs and independently mounted iframes.
      return new Promise<boolean>((resolve, reject) => {
        void navigator.locks.request(voiceLockName, { ifAvailable: true }, lock => {
          if (!lock || current !== call) { resolve(false); return; }
          return new Promise<void>(release => {
            call.releaseVoice = release;
            resolve(true);
          });
        }).catch(reject);
      });
    }
    let host: Window = window;
    try {
      const top = window.top;
      if (top && top.location.origin === window.location.origin) host = top;
    } catch { /* A different-origin host can't share the lease. */ }
    const owners = host as unknown as Record<symbol, VoiceCall | undefined>;
    if (owners[voiceOwner]) return false;
    owners[voiceOwner] = call;
    call.releaseVoice = () => {
      if (owners[voiceOwner] === call) delete owners[voiceOwner];
    };
    return true;
  }

  function inputLevel(analyser: AnalyserNode, samples: Float32Array<ArrayBuffer>) {
    analyser.getFloatTimeDomainData(samples);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    return Math.sqrt(energy / samples.length);
  }

  function endRecording(call: VoiceCall, submit = false) {
    const recording = call.recording;
    if (!recording) return;
    call.recording = undefined;
    window.clearInterval(recording.timer);
    recording.submit = submit;
    if (!submit) recording.recorder.onstop = recording.recorder.ondataavailable = null;
    if (recording.recorder.state !== "inactive") recording.recorder.stop();
  }

  function cancelOperation(call: VoiceCall) {
    window.clearInterval(call.playbackMonitor);
    call.playbackMonitor = undefined;
    call.operation?.abort();
    call.operation = undefined;
    call.waitingFor = undefined;
    const playback = call.playback;
    call.playback = undefined;
    if (playback) {
      playback.onended = null;
      try { playback.stop(); } catch { /* Playback may have already stopped. */ }
      playback.disconnect();
    }
  }

  function stop() {
    const call = current;
    if (!call) return;
    current = undefined;
    window.clearTimeout(call.mutedGreetingTimer);
    cancelOperation(call);
    endRecording(call);
    for (const track of call.stream?.getTracks() || []) track.stop();
    if (call.audio.state !== "closed") void call.audio.close().catch(() => {});
    call.releaseVoice?.();
    update({ active: false, connected: false, muted: false, speaking: false, status: text.ended, typingFallback: false });
    options.onEnd?.();
  }

  function fail(reason: string) {
    if (current) stop();
    else options.onEnd?.();
    update({ active: false, speaking: false, status: reason, typingFallback: true });
  }

  async function submitAudio(call: VoiceCall, audio: Blob) {
    if (state.muted) return;
    if (!audio.size) {
      listen(call, text.empty);
      return;
    }
    const operation = new AbortController();
    call.operation = operation;
    try {
      const words = (await options.transcribe(audio, operation.signal)).trim();
      if (current !== call || call.operation !== operation) return;
      call.operation = undefined;
      if (!words) {
        listen(call, text.empty);
        return;
      }
      if (endsCall(words)) {
        stop();
        return;
      }
      call.greeting = undefined;
      const turnId = crypto.randomUUID();
      call.waitingFor = turnId;
      listen(call, text.waiting);
      if (current === call) options.onTranscript(words, turnId);
    } catch (error) {
      if (current === call && !operation.signal.aborted) {
        fail(error instanceof Error && error.message ? error.message : text.transcription);
      }
    }
  }

  function listen(call: VoiceCall, status = text.listening, interrupted = false) {
    if (current !== call || state.muted || !call.stream || !call.analyser) return;
    const version = ++call.version;
    const analyser = call.analyser;
    const samples = new Float32Array(analyser.fftSize);
    const chunks: Blob[] = [];
    const started = window.performance.now();
    let lastVoice = started;
    let heardSpeech = false;

    try {
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"]
        .find(type => window.MediaRecorder.isTypeSupported(type));
      const recorder = new window.MediaRecorder(call.stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 48_000 });
      const recording = { recorder, timer: 0, submit: false, speechFrames: interrupted ? 2 : 0 };
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        if (current !== call || call.version !== version) return;
        if (recording.submit) void submitAudio(call, new Blob(chunks, { type: recorder.mimeType }));
        else fail(text.failed);
      };
      recorder.onerror = () => { if (current === call && call.version === version) fail(text.failed); };
      recorder.start();

      recording.timer = window.setInterval(() => {
        const now = window.performance.now();
        if (inputLevel(analyser, samples) >= SPEECH_LEVEL) {
          recording.speechFrames += 1;
          lastVoice = now;
          if (!heardSpeech && recording.speechFrames >= 3) {
            heardSpeech = true;
            // Resuming speech supersedes pending audio for the earlier question.
            // Its text answer can still appear in the conversation.
            if (call.waitingFor || state.speaking) {
              cancelOperation(call);
              update({ speaking: false, status: text.listening });
            }
          }
        } else {
          recording.speechFrames = 0;
          if (!heardSpeech && now - lastVoice >= GREETING_QUIET_MS && readyGreeting(call, analyser, samples)) return;
        }
        if (heardSpeech && (now - lastVoice >= PAUSE_MS || now - started >= MAX_RECORDING_MS)) {
          update({ status: text.transcribing, reply: "" });
          endRecording(call, true);
        } else if (!heardSpeech && now - started >= SILENT_RECORDING_MS) {
          endRecording(call);
          listen(call, state.status);
        }
      }, SAMPLE_MS);
      call.recording = recording;
      update({ status });
    } catch {
      fail(text.failed);
    }
  }

  function resumeListening(call: VoiceCall, status = text.listening, interrupted = false) {
    cancelOperation(call);
    update({ speaking: false, status });
    if (!call.recording) listen(call, status, interrupted);
  }

  function recoverPlayback(call: VoiceCall, error: unknown) {
    const detail = error instanceof Error && error.message.startsWith("Workers AI") ? error.message : "";
    resumeListening(call, [detail, text.playback].filter(Boolean).join(" "));
  }

  function playBuffer(call: VoiceCall, buffer: AudioBuffer, analyser: AnalyserNode, samples: Float32Array<ArrayBuffer>) {
    try {
      // Monitor the echo-cancelled microphone while playing, but discard the
      // listening recording so the assistant's outgoing audio is never sent.
      endRecording(call);
      const playback = call.audio.createBufferSource();
      playback.buffer = buffer;
      call.playback = playback;
      playback.connect(call.audio.destination);
      playback.onended = () => {
        if (current !== call || call.playback !== playback) return;
        call.playback = undefined;
        playback.disconnect();
        resumeListening(call);
      };
      playback.start();
      let consecutive = 0;
      call.playbackMonitor = window.setInterval(() => {
        if (current !== call || call.playback !== playback) return;
        consecutive = !state.muted && inputLevel(analyser, samples) >= INTERRUPT_LEVEL ? consecutive + 1 : 0;
        if (consecutive >= 3) resumeListening(call, text.listening, true);
      }, INTERRUPT_SAMPLE_MS);
    } catch (error) {
      recoverPlayback(call, error);
    }
  }

  function readyGreeting(call: VoiceCall, analyser: AnalyserNode, samples: Float32Array<ArrayBuffer>) {
    if (!call.greeting) return false;
    const { audio } = call.greeting;
    if (!audio) {
      if (!call.operation) void play(call, text.connected, languageFor(options.locale), true);
      return false;
    }
    call.greeting = undefined;
    update({ speaking: true, status: text.greeting });
    playBuffer(call, audio, analyser, samples);
    return true;
  }

  async function play(call: VoiceCall, answer: string, language?: VoiceLanguage, greeting = false) {
    const analyser = call.analyser;
    if (!analyser) return;
    const operation = new AbortController();
    call.operation = operation;
    update({ speaking: true, status: greeting ? text.greeting : text.speaking, ...(greeting ? {} : { reply: answer }) });
    try {
      const bytes = await options.synthesizeSpeech(answer, operation.signal, language);
      if (current !== call || call.operation !== operation) return;
      const buffer = await call.audio.decodeAudioData(bytes);
      if (current !== call || call.operation !== operation) return;

      // The listener waits for quiet again before playing a prepared greeting.
      if (greeting) {
        if (call.greeting) {
          call.greeting.audio = buffer;
          if (state.muted && call.mutedGreetingTimer === undefined) readyGreeting(call, analyser, new Float32Array(analyser.fftSize));
        }
        return;
      }
      // Give speech detected during reply synthesis priority.
      const samples = new Float32Array(analyser.fftSize);
      if (!state.muted && (call.recording?.speechFrames || inputLevel(analyser, samples) >= INTERRUPT_LEVEL)) {
        resumeListening(call);
        return;
      }
      playBuffer(call, buffer, analyser, samples);
    } catch (error) {
      if (current === call && call.operation === operation) {
        if (greeting) call.greeting = undefined;
        recoverPlayback(call, error);
      }
    }
  }

  function speak(answer: string, turnId?: string, language?: VoiceLanguage) {
    const call = current;
    if (!call?.waitingFor || call.waitingFor !== turnId) return;
    call.waitingFor = undefined;
    const message = answer.trim();
    if (message) void play(call, message, language);
    else update({ status: text.listening });
  }

  async function start() {
    if (current || disposed) return;
    if (!supported || !Audio) {
      setMicrophone("unsupported");
      fail(text.unsupported);
      return;
    }

    let call: VoiceCall | undefined;
    try {
      const session: VoiceCall = { audio: new Audio(), version: 0, greeting: {} };
      call = current = session;
      update({ active: true, reply: "", status: text.starting, typingFallback: false });
      // Resume from the user's click before awaiting microphone permission.
      const soundReady = session.audio.resume().then(() => true, () => false);
      const claim = claimVoice(session);
      const claimed = typeof claim === "boolean" ? claim : await claim;
      if (current !== session) return;
      if (!claimed) { fail(text.occupied); return; }
      const stream = await mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (current !== session) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      session.stream = stream;
      if (!await soundReady) throw new Error(text.failed);
      if (current !== session) return;
      for (const track of stream.getAudioTracks()) track.addEventListener("ended", () => {
        if (current === session) fail(text.missing);
      }, { once: true });
      const analyser = session.audio.createAnalyser();
      analyser.fftSize = 1024;
      session.audio.createMediaStreamSource(stream).connect(analyser);
      session.analyser = analyser;
      setMicrophone("ready");
      listen(session);
      if (current === session) update({ connected: true });
    } catch (error) {
      if (disposed || current !== call) return;
      if (error instanceof Error && ["NotAllowedError", "SecurityError"].includes(error.name)) {
        setMicrophone("blocked");
        fail(text.blocked);
      } else if (error instanceof Error && error.name === "NotFoundError") {
        setMicrophone("missing");
        fail(text.missing);
      } else fail(text.failed);
    }
  }

  function toggleMute() {
    const call = current;
    const analyser = call?.analyser;
    if (!call?.stream || !analyser || !state.connected) return;
    const muted = !state.muted;
    for (const track of call.stream.getAudioTracks()) track.enabled = !muted;
    update({ muted });
    if (muted) {
      endRecording(call);
      // Discard any unsent turn without interrupting a pending answer or its playback.
      if (!state.speaking && !call.waitingFor) {
        call.version += 1;
        cancelOperation(call);
      }
      // Muting stops the recorder. The ready message still plays after quiet.
      if (call.greeting) call.mutedGreetingTimer = window.setTimeout(() => {
        call.mutedGreetingTimer = undefined;
        if (current === call && state.muted) readyGreeting(call, analyser, new Float32Array(analyser.fftSize));
      }, GREETING_QUIET_MS);
    } else {
      window.clearTimeout(call.mutedGreetingTimer);
      call.mutedGreetingTimer = undefined;
      if (!call.playback) listen(call, state.speaking || call.waitingFor ? state.status : text.listening);
    }
  }

  function newTopic() {
    const call = current;
    if (!call?.analyser) return;
    cancelOperation(call);
    endRecording(call);
    update({ reply: "", speaking: false });
    listen(call);
  }

  function skipSpeech() {
    if (current && state.speaking) {
      current.greeting = undefined;
      resumeListening(current);
    }
  }

  function endFromText(value: string) {
    if (!state.active || !endsCall(value)) return false;
    stop();
    return true;
  }

  mediaDevices?.addEventListener?.("devicechange", () => { void refreshMicrophone(); }, { signal: events.signal });
  window.addEventListener("pagehide", stop, { signal: events.signal });
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || !state.active) return;
    event.preventDefault();
    stop();
  }, { signal: events.signal });

  function dispose() {
    disposed = true;
    events.abort();
    stop();
  }

  return { start, stop, toggleMute, speak, skipSpeech, newTopic, endFromText, refreshMicrophone, dispose };
}

export function useAskCmpriLiveVoice(options: AskCmpriLiveVoiceOptions) {
  const { locale, enabled = true } = options;
  const callbacks = useRef(options);
  const controller = useRef<ReturnType<typeof createAskCmpriLiveVoiceController> | null>(null);
  const [state, setState] = useState(() => initialState(locale));

  useEffect(() => { callbacks.current = options; }, [options]);
  useEffect(() => {
    if (!enabled) return;
    const current = createAskCmpriLiveVoiceController({
      locale,
      onTranscript: (text, turnId) => callbacks.current.onTranscript(text, turnId),
      onEnd: () => callbacks.current.onEnd?.(),
      transcribe: (audio, signal) => callbacks.current.transcribe(audio, signal),
      synthesizeSpeech: (text, signal, language) => callbacks.current.synthesizeSpeech(text, signal, language),
    }, setState);
    controller.current = current;
    queueMicrotask(() => {
      if (controller.current !== current) return;
      setState(initialState(locale));
      void current.refreshMicrophone();
    });
    return () => {
      controller.current = null;
      current.dispose();
    };
  }, [enabled, locale]);

  return {
    ...(enabled ? state : initialState(locale)),
    start: useCallback(() => controller.current?.start(), []),
    stop: useCallback(() => controller.current?.stop(), []),
    toggleMute: useCallback(() => controller.current?.toggleMute(), []),
    newTopic: useCallback(() => controller.current?.newTopic(), []),
    endFromText: useCallback((text: string) => controller.current?.endFromText(text) ?? false, []),
    speak: useCallback((text: string, turnId?: string, language?: VoiceLanguage) => controller.current?.speak(text, turnId, language), []),
    skipSpeech: useCallback(() => controller.current?.skipSpeech(), []),
    refreshMicrophone: useCallback(() => controller.current?.refreshMicrophone(), []),
  };
}
