"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useUiLanguage } from "@/components/UiLanguageProvider";
import type { AskResponse } from "@/lib/ask-cmpri/types";
import { authorizationHeaders } from "@/lib/auth/client-session";
import { AskCmpriAnswer } from "./AskCmpriAnswer";

type Props = { workOrderId: string; assetId: string; assetLabel: string; active: boolean };

export default function AskTicketTroubleshooting({ workOrderId, assetId, assetLabel, active }: Props) {
  const { language, t } = useUiLanguage();
  const request = useRef<AbortController>(null);
  const [result, setResult] = useState<AskResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async (web: boolean) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/ask-cmpri/troubleshooting", {
        method: "POST", cache: "no-store", signal: controller.signal,
        headers: { ...await authorizationHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ workOrderId, assetId, language, web }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || typeof body?.summary !== "string") throw new Error(body?.error || "Ask CMPRI could not complete this troubleshooting request.");
      if (!controller.signal.aborted) setResult(body);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Ask CMPRI is unavailable.");
    } finally {
      if (request.current === controller && !controller.signal.aborted) setPending(false);
    }
  }, [assetId, language, workOrderId]);

  useEffect(() => {
    if (!active) return;
    const start = window.setTimeout(() => void load(true), 0);
    return () => {
      window.clearTimeout(start);
      request.current?.abort();
    };
  }, [active, load]);

  return <section className="ask-ticket-panel" aria-label={t("Ask CMPRI troubleshooting", "Diagnóstico con Ask CMPRI")}>
    <h3 className="ask-ticket-heading"><i className="ask-cmpri-mark" aria-hidden="true" />Ask CMPRI</h3>
    <p className="ask-ticket-equipment">{t("Selected equipment", "Equipo seleccionado")} · <strong>{assetLabel}</strong></p>
    {pending && <p className="ask-request-status" role="status">{t("Checking equipment sources…", "Consultando las fuentes del equipo…")}</p>}
    {error && <p className="ask-request-status" role="alert">{error}</p>}
    {result && <AskCmpriAnswer result={result} openRecord={() => {}} />}
    <button type="button" onClick={() => void load(true)} disabled={!active || pending} className="ask-quiet ask-ticket-refresh">
      {t("Search manufacturer sources", "Buscar fuentes del fabricante")}
    </button>
  </section>;
}
