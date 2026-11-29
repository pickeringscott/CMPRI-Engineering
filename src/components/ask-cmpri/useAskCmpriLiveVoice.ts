"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type MicrophoneState = "checking" | "ready" | "permission" | "blocked" | "missing" | "unsupported";
type MicrophoneStatus = { state: MicrophoneState; text: string };

export interface AskCmpriLiveVoiceOptions {
  onTranscript: (text: string, turnId: string) => void;
  onEnd?: () => void;
  locale?: string;
  enabled?: boolean;
  transcribe: (audio: Blob, signal: AbortSignal) => Promise<string>;
  synthesizeSpeech: (text: string, signal: AbortSignal) => Promise<ArrayBuffer>;
}

interface VoiceState {
  active: boolean;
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
    starting: "Starting voice…", listening: "Listening. Pause to send your question.",
    connected: "Connected to Ask CMPRI. I'm listening.",
    transcribing: "Transcribing your question…", waiting: "Ask CMPRI is working on your answer…",
    speaking: "Reading the answer. The microphone is paused.",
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
    starting: "Iniciando la conversación de voz…", listening: "Escuchando. Haz una pausa para enviar tu pregunta.",
    connected: "Conectado a Ask CMPRI. Te escucho.",
    transcribing: "Transcribiendo tu pregunta…", waiting: "Ask CMPRI está preparando tu respuesta…",
    speaking: "Leyendo la respuesta. El micrófono está en pausa.",
    ended: "Llamada de voz finalizada.", empty: "No se reconoció la voz. Intenta decir tu pregunta otra vez.",
    failed: "No se pudo iniciar la voz. Escribe tu pregunta para continuar.",
    playback: "La respuesta está disponible como texto. Puedes seguir hablando.",
    transcription: "No se pudo transcribir la grabación. Escribe tu pregunta para continuar.",
  },
};
const SAMPLE_MS = 50;
const PAUSE_MS = 900;
const SILENT_RECORDING_MS = 8_000;
const MAX_RECORDING_MS = 40_000;

function languageFor(locale?: string) { return /^es(?:-|$)/i.test(locale || "") ? "es" : "en"; }

function initialState(locale?: string): VoiceState {
  return { active: false, reply: "", speaking: false, status: "", typingFallback: false,
    microphone: { state: "checking", text: MESSAGES[languageFor(locale)].checking } };
}

function endsCall(value: string) {
  return /^(?:(?:ok(?:ay)?|thanks|thank you|gracias)[, ]+)?(?:please )?(?:good[\s-]*bye|hang up|end the call|adi[oó]s|hasta luego|cuelga|termina la llamada)[.!?,;\s]*$/i.test(value.trim().replace(/^[¡¿]+/, ""));
}

type Recording = { recorder: MediaRecorder; timer: number; submit: boolean };
type VoiceCall = {
  audio: AudioContext;
  stream?: MediaStream;
  analyser?: AnalyserNode;
  recording?: Recording;
  operation?: AbortController;
  playback?: AudioBufferSourceNode;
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

  function setInput(call: VoiceCall, enabled: boolean) {
    for (const track of call.stream?.getAudioTracks() || []) track.enabled = enabled;
  }

  function endRecording(call: VoiceCall, submit = false) {
    const recording = call.recording;
    if (!recording) return;
    call.recording = undefined;
    window.clearInterval(recording.timer);
    recording.submit = submit;
    if (!submit) recording.recorder.onstop = recording.recorder.ondataavailable = null;
    if (recording.recorder.state !== "inactive") recording.recorder.stop();
    if (submit) setInput(call, false);
  }

  function cancelOperation(call: VoiceCall) {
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
    cancelOperation(call);
    endRecording(call);
    for (const track of call.stream?.getTracks() || []) track.stop();
    if (call.audio.state !== "closed") void call.audio.close().catch(() => {});
    update({ active: false, speaking: false, status: text.ended, typingFallback: false });
    options.onEnd?.();
  }

  function fail(reason: string) {
    if (current) stop();
    else options.onEnd?.();
    update({ active: false, speaking: false, status: reason, typingFallback: true });
  }

  async function submitAudio(call: VoiceCall, audio: Blob) {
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
      const turnId = crypto.randomUUID();
      call.waitingFor = turnId;
      update({ status: text.waiting });
      options.onTranscript(words, turnId);
    } catch (error) {
      if (current === call && !operation.signal.aborted) {
        fail(error instanceof Error && error.message ? error.message : text.transcription);
      }
    }
  }

  function listen(call: VoiceCall, status = text.listening) {
    if (current !== call || !call.stream || !call.analyser) return;
    setInput(call, true);
    const version = ++call.version;
    const analyser = call.analyser;
    const samples = new Float32Array(analyser.fftSize);
    const chunks: Blob[] = [];
    const started = window.performance.now();
    let lastVoice = started;
    let consecutive = 0;
    let heardSpeech = false;

    try {
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"]
        .find(type => window.MediaRecorder.isTypeSupported(type));
      const recorder = new window.MediaRecorder(call.stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 48_000 });
      const recording = { recorder, timer: 0, submit: false };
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
        analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        if (Math.sqrt(energy / samples.length) >= 0.015) {
          consecutive += 1;
          heardSpeech ||= consecutive >= 3;
          lastVoice = now;
        } else {
          consecutive = 0;
        }
        if (heardSpeech && (now - lastVoice >= PAUSE_MS || now - started >= MAX_RECORDING_MS)) {
          update({ status: text.transcribing, reply: "" });
          endRecording(call, true);
        } else if (!heardSpeech && now - started >= SILENT_RECORDING_MS) {
          endRecording(call);
          listen(call);
        }
      }, SAMPLE_MS);
      call.recording = recording;
      update({ speaking: false, status });
    } catch {
      fail(text.failed);
    }
  }

  async function play(call: VoiceCall, answer: string, greeting = false) {
    setInput(call, false);
    const operation = new AbortController();
    call.operation = operation;
    update({ speaking: true, status: text.speaking, ...(greeting ? {} : { reply: answer }) });
    try {
      const bytes = await options.synthesizeSpeech(answer, operation.signal);
      if (current !== call || call.operation !== operation) return;
      const buffer = await call.audio.decodeAudioData(bytes);
      if (current !== call || call.operation !== operation) return;
      const playback = call.audio.createBufferSource();
      playback.buffer = buffer;
      playback.connect(call.audio.destination);
      call.playback = playback;
      playback.onended = () => {
        if (current !== call || call.playback !== playback) return;
        call.playback = undefined;
        call.operation = undefined;
        playback.disconnect();
        listen(call);
      };
      playback.start();
    } catch (error) {
      if (current === call && call.operation === operation) {
        cancelOperation(call);
        const detail = error instanceof Error && error.message.startsWith("Workers AI") ? error.message : "";
        listen(call, [detail, text.playback].filter(Boolean).join(" "));
      }
    }
  }

  function speak(answer: string, turnId?: string) {
    const call = current;
    if (!call?.waitingFor || call.waitingFor !== turnId) return;
    call.waitingFor = undefined;
    const message = answer.trim();
    if (message) void play(call, message);
    else listen(call);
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
      const session: VoiceCall = { audio: new Audio(), version: 0 };
      call = current = session;
      update({ active: true, reply: "", status: text.starting, typingFallback: false });
      // Resume from the user's click before awaiting microphone permission.
      const soundReady = session.audio.resume().then(() => true, () => false);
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
      void play(session, text.connected, true);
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

  function newTopic() {
    const call = current;
    if (!call?.analyser) return;
    cancelOperation(call);
    endRecording(call);
    update({ reply: "" });
    listen(call);
  }

  function skipSpeech() {
    if (current && state.speaking) {
      cancelOperation(current);
      listen(current);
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

  return { start, stop, speak, skipSpeech, newTopic, endFromText, refreshMicrophone, dispose };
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
      synthesizeSpeech: (text, signal) => callbacks.current.synthesizeSpeech(text, signal),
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
    newTopic: useCallback(() => controller.current?.newTopic(), []),
    endFromText: useCallback((text: string) => controller.current?.endFromText(text) ?? false, []),
    speak: useCallback((text: string, turnId?: string) => controller.current?.speak(text, turnId), []),
    skipSpeech: useCallback(() => controller.current?.skipSpeech(), []),
    refreshMicrophone: useCallback(() => controller.current?.refreshMicrophone(), []),
  };
}
