import type { AskRecordReference, AskResponse, AskResultItem, AskTable } from "@/lib/ask-cmpri/types";
import { askScreenView } from "@/lib/ask-cmpri/source-screen-views";
import { AskCmpriNativeResults } from "./AskCmpriNativeResults";

type OpenRecord = (record: AskRecordReference) => void;

function safePublicHref(href?: string) {
  try {
    const url = new URL(href || "");
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch { return undefined; }
}

function RecordLink({ record, openRecord, label }: { record: AskRecordReference; openRecord: OpenRecord; label?: string }) {
  return <button className="ask-text-action" type="button" onClick={() => openRecord(record)}>{label || record.label || "Open record"}</button>;
}

function SourceLink({ href, label }: { href?: string; label: string }) {
  const safe = safePublicHref(href);
  return safe ? <a className="ask-text-action" href={safe} target="_blank" rel="noopener noreferrer">{label}</a> : null;
}

function ItemLinks({ item, openRecord }: { item: AskResultItem; openRecord: OpenRecord }) {
  const links = item.links || [];
  const records = item.record && !links.some(link => link.kind === item.record?.kind && link.id === item.record.id) ? [item.record, ...links] : links;
  const href = safePublicHref(item.href);
  if (!records.length && !href) return null;
  return <div className="ask-hit-links">
    {records.map(record => <RecordLink key={record.kind + ":" + record.id} record={record} openRecord={openRecord} />)}
    {href && <SourceLink href={href} label={item.hrefLabel || "Open source"} />}
  </div>;
}

function ResultItem({ item, summary, openRecord }: { item: AskResultItem; summary: string; openRecord: OpenRecord }) {
  const repeatedSummary = typeof item.text === "string" && item.text.trim() === summary;
  return <li className="ask-hit">
    <p className="ask-source-label" data-source={item.sourceType}>{item.source}</p>
    <h4>{item.title}</h4>
    {item.text && !repeatedSummary && <p className="ask-hit-copy">{item.text}</p>}
    {!!item.facts?.length && <dl className="ask-result-facts">{item.facts.map((fact, index) => <div key={index}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>}
    <ItemLinks item={item} openRecord={openRecord} />
  </li>;
}

function ResultsTable({ table, title, openRecord }: { table: AskTable; title: string; openRecord: OpenRecord }) {
  const caption = table.caption || title;
  return <div className="ask-result-table-scroll" role="region" aria-label={caption} tabIndex={0}>
    <table className="ask-result-table">
      <caption className={!table.caption || table.caption.trim() === title?.trim() ? "sr-only" : undefined}><span>{caption}</span></caption>
      <thead><tr>{table.columns.map(column => <th key={column.id} scope="col">{column.label}</th>)}</tr></thead>
      <tbody>{table.rows.map(row => <tr key={row.id}>
        {table.columns.map(column => {
          const cell = row.cells[column.id];
          return <td key={column.id} data-column-id={column.id.toLowerCase().replace(/ +/g, "-")}>
            {!cell ? "—" : typeof cell === "string" ? cell : <>
              {cell.record ? <RecordLink record={cell.record} openRecord={openRecord} label={cell.text} />
                : safePublicHref(cell.href) ? <SourceLink href={cell.href} label={cell.text} /> : cell.text}
              {!!cell.links?.length && <div className="ask-hit-links">{cell.links.map(record =>
                <RecordLink key={record.kind + ":" + record.id} record={record} openRecord={openRecord} />)}</div>}
            </>}
          </td>;
        })}
      </tr>)}</tbody>
    </table>
  </div>;
}

function valueFields(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function ProposalFields({ fields }: { fields: Record<string, unknown> }) {
  const entries = Object.entries(fields);
  if (!entries.length) return null;
  return <dl className="ask-result-facts">
    {entries.map(([label, value]) => <div key={label}>
      <dt>{label.replace(/([a-z\d])([A-Z])/g, "$1 $2").replaceAll("_", " ")}</dt>
      <dd className="ask-proposal-value">{typeof value === "string" && value ? value : JSON.stringify(value, null, 2)}</dd>
    </div>)}
  </dl>;
}

export function AskCmpriProposalValue({ value, format }: { value: string; format?: "cmpri" }) {
  let data: unknown;
  if (format === "cmpri") {
    try { data = JSON.parse(value); } catch { /* Older proposals can be plain text. */ }
  }
  const actions = Array.isArray(data) ? data.map(valueFields) : [];
  if (!actions.length || !actions.every((action): action is Record<string, unknown> & { action: string } =>
    typeof action?.action === "string" && !!action.action.trim())) {
    return <p className="ask-proposal-value">{value}</p>;
  }
  return <ol className="ask-proposal-steps">{actions.map((entry, index) => {
    const { action, values, ...fields } = entry;
    const details = valueFields(values);
    return <li key={index}>
      <h5>{action}</h5>
      <ProposalFields fields={details ? fields : { ...fields, ...(values === undefined ? {} : { values }) }} />
      {details && <ProposalFields fields={details} />}
    </li>;
  })}</ol>;
}

export function AskCmpriAnswer({ result, openRecord }: { result: AskResponse; openRecord: OpenRecord }) {
  const summary = typeof result.summary === "string" ? result.summary.trim() : "";
  const question = result.context?.question;
  const explicitFormat = result.format && (!question || /(?:\b(?:as|in|into|en) (?:a |una? )?(?:table|tabla|columns?|columnas?|bullets?|viñetas?)\b|\b(?:brief|breve)\b|^(?:table|tabla|bullets?|viñetas?)\b)/i.test(question));
  const nativeResults = !explicitFormat && result.items?.some(item => askScreenView(item) || item.joinedRecords?.some(askScreenView));
  const linkedItems = result.format === "brief" && !result.table
    ? result.items?.filter(item => item.record || safePublicHref(item.href) || item.links?.length) || [] : [];
  return <div className="ask-answer">
    {(result.title || summary) && <header className="ask-answer-head">
      {result.title && <h3>{result.title}</h3>}
      {summary && <p className="ask-answer-copy">{result.summary}</p>}
    </header>}
    {nativeResults && result.items ? <AskCmpriNativeResults items={result.items} summary={summary} language={result.context?.language} openRecord={openRecord}
      renderFallback={item => <ResultItem key={item.id} item={item} summary={summary} openRecord={openRecord} />}
      renderLinks={item => <ItemLinks item={item} openRecord={openRecord} />}
    /> : result.table ? <ResultsTable table={result.table} title={result.title} openRecord={openRecord} />
      : result.format !== "brief" && !!result.items?.length && <ul className="ask-result-list" data-format={result.format}>
        {result.items.map(item => <ResultItem key={item.id} item={item} summary={summary} openRecord={openRecord} />)}
      </ul>}
    {!nativeResults && result.format === "brief" && !result.table && !!linkedItems.length &&
      <ul className="ask-result-list" data-format="brief">{linkedItems.map((item) =>
        <li key={item.id}><p className="ask-source-label" data-source={item.sourceType}>{item.source}</p><ItemLinks item={item} openRecord={openRecord} /></li>)}</ul>}
  </div>;
}
