"use client";

import { useEffect, useRef, useState } from "react";
import { getValidSession } from "@/lib/supabase/client";
import { AI_UPLOAD_LIMIT, MANUAL_CONTEXT_LIMIT, truncateManual } from "@/lib/work-order-ai";

type Labels = { t: (label: string) => string; language: string; userId?: string };
type Priority = "High" | "Medium" | "Low";
const buttonClass = "rounded-lg border border-slate-600 px-2 py-1 text-xs font-semibold text-sky-200 disabled:opacity-50";

async function postAi(path: string, body: BodyInit, signal: AbortSignal, userId?: string, contentType?: string) {
  const session = await getValidSession();
  if (!userId || session?.user.id !== userId) throw new Error("Sign in again to continue.");
  const response = await fetch("/api/ai/" + path, {
    method: "POST", signal, body,
    headers: { Authorization: `Bearer ${session.access_token}`, ...(contentType ? { "Content-Type": contentType } : {}) },
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new Error(failure?.error || "The request could not be completed.");
  }
  return response;
}

function useAiRequest() {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => pending.current?.abort(), []);

  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try { await task(controller.signal); }
    catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "The request could not be completed.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { busy, error, run, cancel: () => { pending.current?.abort(); setBusy(false); } };
}

export function WorkOrderAiPriority({ issue, priority, onApply, disabled, t, language, userId }: Labels & {
  issue: string; priority: string; onApply: (priority: Priority) => void; disabled: boolean;
}) {
  const { busy, error, run } = useAiRequest();
  const [suggestion, setSuggestion] = useState<{ issue: string; currentPriority: string; priority: Priority; reason: string }>();
  const current = suggestion?.issue === issue && suggestion.currentPriority === priority ? suggestion : undefined;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <button type="button" className={buttonClass} disabled={disabled || busy || !issue.trim()} onClick={() => void run(async signal => {
        setSuggestion(undefined);
        const response = await postAi("work-order", JSON.stringify({ action: "priority", issue, language }), signal, userId, "application/json");
        const result = await response.json() as { priority: Priority; reason: string };
        if (!signal.aborted) setSuggestion({ ...result, issue, currentPriority: priority });
      })}>{t(busy ? "Analyzing priority…" : "Analyze Priority")}</button>
      {current && <>
        <p role="status" className="text-xs text-slate-300">{t(current.priority)} · {current.reason}</p>
        {current.priority !== priority && <button type="button" className={buttonClass} disabled={disabled} onClick={() => {
          onApply(current.priority);
          setSuggestion(undefined);
        }}>{t("Apply Priority")}</button>}
      </>}
      {error && <p role="alert" className="text-xs text-red-300">{t(error)}</p>}
    </div>
  );
}

export function WorkOrderAiDictation({ onTranscript, disabled, t, userId }: Pick<Labels, "t" | "userId"> & {
  onTranscript: (text: string) => void; disabled: boolean;
}) {
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<number>(0);
  const latest = useRef(onTranscript);
  const canAppend = useRef(!disabled);
  const active = useRef(false);
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const { busy, error, run } = useAiRequest();
  useEffect(() => { latest.current = onTranscript; canAppend.current = !disabled; }, [disabled, onTranscript]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      window.clearTimeout(timer.current);
      const current = recorder.current;
      recorder.current = null;
      if (!current) return;
      current.onstop = null;
      if (current.state !== "inactive") current.stop();
      current.stream.getTracks().forEach(track => track.stop());
    };
  }, []);

  async function toggle() {
    if (recorder.current?.state === "recording") {
      recorder.current.stop();
      return;
    }
    setStarting(true);
    await run(async () => {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Microphone recording requires a supported browser and a secure connection.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {
        throw new Error("Microphone access failed. Check your browser permissions and microphone.");
      });
      try {
        if (!active.current) { stream.getTracks().forEach(track => track.stop()); return; }
        const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find(type => MediaRecorder.isTypeSupported(type));
        const current = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        const chunks: Blob[] = [];
        current.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        current.onerror = () => { if (current.state !== "inactive") current.stop(); };
        current.onstop = () => {
          window.clearTimeout(timer.current);
          stream.getTracks().forEach(track => track.stop());
          recorder.current = null;
          setRecording(false);
          void run(async signal => {
            const audio = new Blob(chunks, { type: current.mimeType });
            if (!audio.size) throw new Error("No audio was recorded.");
            if (audio.size > AI_UPLOAD_LIMIT) throw new Error("The recording was too large. Try a shorter recording.");
            const response = await postAi("transcribe", audio, signal, userId, "application/octet-stream");
            const { text } = await response.json() as { text: string };
            if (signal.aborted) return;
            if (!text) throw new Error("No speech was recognized.");
            if (!canAppend.current) throw new Error("Wait for the current save before adding dictated text.");
            latest.current(text);
          });
        };
        current.start();
        recorder.current = current;
        setRecording(true);
        timer.current = window.setTimeout(() => { if (current.state === "recording") current.stop(); }, 45_000);
      } catch (failure) {
        stream.getTracks().forEach(track => track.stop());
        throw failure;
      }
    });
    if (active.current) setStarting(false);
  }

  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <button type="button" aria-pressed={recording} className={buttonClass} disabled={!recording && (disabled || starting || busy)}
        onClick={() => void toggle()}>{t(recording ? "Stop Recording" : starting ? "Starting Microphone…" : busy ? "Transcribing…" : "Dictate Issue")}</button>
      {error && <p role="alert" className="text-xs text-red-300">{t(error)}</p>}
    </div>
  );
}

const formats = ["txt", "md", "csv"] as const;
type ExportFormat = typeof formats[number];

function csvCell(value: string) {
  const safe = /^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function download(stem: string, title: string, fields: [string, string][], format: ExportFormat) {
  const content = format === "csv"
    ? fields.map(([label]) => csvCell(label)).join(",") + "\r\n" + fields.map(([, value]) => csvCell(value)).join(",") + "\r\n"
    : [format === "md" ? "# " + title : title,
      ...fields.map(([label, value]) => format === "md" ? `## ${label}\n\n${value}` : `${label}\n${value}`)].join("\n\n") + "\n";
  const mime = { txt: "text/plain", md: "text/markdown", csv: "text/csv" }[format];
  const url = URL.createObjectURL(new Blob([content], { type: mime + ";charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = stem.replace(/[^a-z0-9_-]/gi, "-") + "." + format;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function WorkOrderAiExport({ stem, title, fields, t }: {
  stem: string; title: string; fields: [string, string][]; t: Labels["t"];
}) {
  return <div role="group" aria-label={title} className="mt-2 flex flex-wrap gap-2">
    {formats.map(format => <button key={format} type="button" className={buttonClass}
      onClick={() => download(stem, title, fields, format)}>{t("Download")} .{format}</button>)}
  </div>;
}

function WorkOrderGuideAudio({ guide, language, userId, t }: Labels & { guide: string }) {
  const [playing, setPlaying] = useState(false);
  const audio = useRef<{ element: HTMLAudioElement; url: string } | null>(null);
  const { busy, cancel, error, run } = useAiRequest();

  function releaseAudio() {
    const current = audio.current;
    if (!current) return;
    audio.current = null;
    current.element.pause();
    URL.revokeObjectURL(current.url);
  }
  useEffect(() => () => releaseAudio(), []);

  async function readAloud(signal: AbortSignal) {
    const chunks = guide.match(/[\s\S]{1,1800}(?:\s|$)|[\s\S]{1,1800}/g) || [];
    for (const text of chunks) {
      const response = await postAi("speak", JSON.stringify({ text, language }), signal, userId, "application/json");
      const blob = await response.blob();
      if (signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const element = new Audio(url);
      audio.current = { element, url };
      setPlaying(true);
      try {
        await new Promise<void>((resolve, reject) => {
          element.onended = () => resolve();
          element.onpause = () => resolve();
          element.onerror = () => reject(new Error("The audio could not be played."));
          void element.play().catch(reject);
        });
        if (audio.current?.element !== element || signal.aborted) return;
      } finally { releaseAudio(); }
    }
  }

  return <>
    <button type="button" className={buttonClass} onClick={() => {
      if (busy) { cancel(); releaseAudio(); setPlaying(false); return; }
      void run(async signal => {
        try { await readAloud(signal); }
        finally { if (!signal.aborted) setPlaying(false); }
      });
    }}>{t(playing ? "Stop Audio" : busy ? "Cancel Audio" : "Read Aloud")}</button>
    {error && <p role="alert" className="text-xs text-red-300">{t(error)}</p>}
  </>;
}

export function WorkOrderAiGuide({ issue, equipment, stem, disabled, t, language, userId }: Labels & {
  issue: string; equipment?: string; stem: string; disabled: boolean;
}) {
  const context = JSON.stringify({ issue, equipment });
  const [manual, setManual] = useState<{ filename: string; text: string }>();
  const [generated, setGenerated] = useState<{ context: string; manualText?: string; guide: string }>();
  const upload = useAiRequest();
  const generation = useAiRequest();
  const source = generated?.context === context && generated.manualText === manual?.text ? generated : undefined;

  return (
    <section aria-label={t("AI Troubleshooting")} className="my-2 space-y-2 rounded-lg border border-slate-700 p-2">
      <label className="block text-xs font-semibold text-slate-300">
        {t("Manual or reference file")}
        <input type="file" accept=".pdf,.txt,.md,.csv" className="mt-1 block max-w-full text-xs"
          disabled={disabled || upload.busy} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            void upload.run(async signal => {
              if (file.size > AI_UPLOAD_LIMIT) throw new Error("Choose a file under 4 MB.");
              const form = new FormData();
              form.append("file", file);
              const response = await postAi("parse-file", form, signal, userId);
              const result = await response.json() as { filename: string; text: string };
              if (!signal.aborted) setManual(result);
            });
          }} />
      </label>
      {upload.busy && <p role="status" className="text-xs">{t("Reading file…")}</p>}
      {manual && <div className="flex flex-wrap items-center gap-2 text-xs">
        <span>{manual.filename}{manual.text.length > MANUAL_CONTEXT_LIMIT ? " · " + t("Using the first 12,000 characters") : ""}</span>
        <button type="button" className={buttonClass} onClick={() => setManual(undefined)}>{t("Remove Manual")}</button>
      </div>}
      <button type="button" className={buttonClass} disabled={disabled || !issue.trim() || upload.busy || generation.busy}
        onClick={() => void generation.run(async signal => {
          const response = await postAi("work-order", JSON.stringify({ action: "troubleshoot", issue, equipment, language,
            manualText: manual ? truncateManual(manual.text) : undefined }), signal, userId, "application/json");
          const { guide } = await response.json() as { guide: string };
          if (!signal.aborted) setGenerated({ context, manualText: manual?.text, guide });
        })}>{t(generation.busy ? "Generating guide…" : "Generate Troubleshooting Guide")}</button>
      {source && <>
        <p className="whitespace-pre-wrap break-words text-sm text-slate-200">{source.guide}</p>
        <WorkOrderGuideAudio key={JSON.stringify([context, manual?.filename, source.guide])}
          guide={source.guide} language={language} userId={userId} t={t} />
        <WorkOrderAiExport stem={stem + "-troubleshooting"} title={t("Troubleshooting Guide")} t={t}
          fields={[[t("Issue"), issue], ...(equipment ? [[t("Equipment"), equipment] as [string, string]] : []),
            ...(manual ? [[t("Manual"), manual.filename] as [string, string]] : []), [t("Guide"), source.guide]]} />
      </>}
      {[upload.error, generation.error].filter(Boolean).map((message, index) => <p key={index} role="alert" className="text-xs text-red-300">{t(message)}</p>)}
    </section>
  );
}
