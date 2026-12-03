'use client';
import { useUiLanguage } from "@/components/UiLanguageProvider";
import { useTimeFormat } from "@/components/TimeFormatProvider";
import { timeFormatOptions } from "@/lib/ui/time-format";
import { useEffect, useRef, useState } from 'react';
import { WINTER_TASKS, WINTER_TASK_IDS, WINTER_YEAR, type WinterItem, type WinterTask } from '@/lib/winter-preparedness';
import styles from './winter.module.css';

export default function WinterChecklist({ initial, initialError, onRetry, persist, reload, onClose, readOnlyMessage = '' }: {
  initial: WinterItem[] | null;
  initialError: string;
  onRetry: () => void;
  persist: (change: { item_id: string; checked: boolean; revision: number }) => Promise<WinterItem>;
  reload: () => Promise<WinterItem[]>;
  onClose: () => void;
  readOnlyMessage?: string;
}) {
  const readOnly = Boolean(readOnlyMessage);
  const { t, locale } = useUiLanguage();
  const timeFormat = useTimeFormat();
  const [updatedItems, setUpdatedItems] = useState<WinterItem[] | null>(null);
  const items = updatedItems ?? initial;
  const ready = items !== null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('All changes saved.');
  const inFlight = useRef(false);
  useEffect(() => {
    const preventClose = (event: Event) => { if (inFlight.current) event.preventDefault(); };
    const preventUnload = (event: BeforeUnloadEvent) => { if (inFlight.current) event.preventDefault(); };
    document.addEventListener('cmpri-modal-cancel-request', preventClose);
    window.addEventListener('beforeunload', preventUnload);
    return () => { document.removeEventListener('cmpri-modal-cancel-request', preventClose); window.removeEventListener('beforeunload', preventUnload); };
  }, []);
  async function change(task: WinterTask, checked: boolean) {
    if (!items || readOnly || inFlight.current || error) return;
    inFlight.current = true; setBusy(true); setStatus('Saving change…');
    try {
      const saved = await persist({ item_id: task.id, checked, revision: items.find(item => item.item_id === task.id)?.revision || 0 });
      setUpdatedItems([...items.filter(item => item.item_id !== saved.item_id), saved]);
      setStatus('All changes saved.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Change was not confirmed saved. Reload before retrying.'); setStatus(''); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function refresh() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true);
    try { setUpdatedItems(await reload()); setError(''); setStatus('Latest saved progress loaded.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not reload saved progress.'); }
    finally { inFlight.current = false; setBusy(false); }
  }
  function renderTask(task: WinterTask) {
    const saved = items?.find(item => item.item_id === task.id);
    return <li key={task.id}>
      <label className={styles.task}>
        <input type="checkbox" aria-label={t(task.text)} checked={saved?.checked || false} disabled={readOnly || busy || !!error} onChange={event => void change(task, event.target.checked)} />
        <span className={styles.printBox} aria-hidden="true">{saved?.checked ? '✓' : ''}</span>
        <span>{t(task.text)}</span>
      </label>
      {saved && <p className={styles.attribution}>{t("Last changed by")}{" "}{saved.changed_by_name} · <time dateTime={saved.changed_at}>{new Date(saved.changed_at).toLocaleString(locale, timeFormatOptions(timeFormat))}</time></p>}
      {task.children && <ul>{task.children.map(renderTask)}</ul>}
    </li>;
  }
  return <main className={styles.page} data-winter-checklist>
    <div className={styles.toolbar}>
      <p>{ready && <>{t("Shared hotel checklist ·")}{" "}{items.filter(item => item.checked).length} / {WINTER_TASK_IDS.length}{" "}{t("complete")}</>}</p>
      <div>
        <button disabled={busy || (!ready && !initialError)} onClick={ready ? () => void refresh() : onRetry}>{t(ready || !initialError ? "Reload" : "Retry")}</button>
        <button disabled={busy || !ready || !!error} onClick={() => window.print()}>{t("Print")}</button>
        <button disabled={busy} onClick={onClose}>{t("Close")}</button>
      </div>
    </div>
    <div className={styles.feedback}>
      {readOnly && <p>{t(readOnlyMessage)}</p>}
      {initialError || error ? <p role="alert">{t(initialError || error)}</p> : <p role="status" className={ready ? undefined : "sr-only"}>{t(ready ? status : "Loading Winter Preparedness 2026…")}</p>}
    </div>
    <article className={styles.sheet} aria-busy={!ready && !initialError}>
      <header><p className={styles.eyebrow}>{t("Winter Preparedness")}{" "}{WINTER_YEAR}</p><h1>{t("Winter Preparedness Checklist")}</h1><p>10.10.2026<br />{t("V1")}<br />{t("Maintenance & IT -> Additional Resources")}</p></header>
      {ready && <ul className={styles.list}>{WINTER_TASKS.map(renderTask)}</ul>}
    </article>
  </main>;
}
