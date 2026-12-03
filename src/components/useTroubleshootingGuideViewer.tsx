"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useUiLanguage } from "@/components/UiLanguageProvider";
import type { FrontDeskGuide } from "@/lib/dashboard/front-desk-guides";
import { modalThemeStyle } from "@/lib/ui/header-palette";
import GuidePdfViewer from "./GuidePdfViewer";

/** Reuse the in-app PDF viewer for both guide buttons and the existing dropdown. */
export function useTroubleshootingGuideViewer() {
  const { t } = useUiLanguage();
  const [selected, setSelected] = useState<FrontDeskGuide | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | undefined>(undefined);
  const titleId = useId();

  useEffect(() => {
    if (selected && dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal();
  }, [selected]);

  function openGuide(guide: FrontDeskGuide, opener?: HTMLElement) {
    openerRef.current = opener;
    setSelected(guide);
  }

  function closeViewer() {
    setSelected(null);
    if (openerRef.current?.isConnected) openerRef.current.focus();
    openerRef.current = undefined;
  }

  const guideViewer = selected && createPortal(
    <dialog ref={dialogRef} data-cmpri-modal-theme="true" style={modalThemeStyle("Front Desk Quick Guides")} aria-labelledby={titleId} onClose={closeViewer} className="fixed inset-0 m-auto h-[90dvh] w-[94vw] max-w-6xl overflow-hidden rounded-xl border border-slate-600 bg-slate-950 p-0 text-white backdrop:bg-black/70">
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-700 p-3">
          <h2 id={titleId} className="mr-auto text-sm font-bold">{t(selected.label)}</h2>
          <button type="button" autoFocus onClick={() => dialogRef.current?.close()} aria-label={t("Close guide")} className="rounded border border-slate-600 px-3 py-2 text-sm">{t("Close")}</button>
        </header>
        <GuidePdfViewer key={selected.id} src={selected.key} />
      </div>
    </dialog>, document.body,
  );
  return { openGuide, guideViewer };
}
