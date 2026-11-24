"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { acceptedDocuments, documentContext, documentResult } from "@/lib/documents/contracts";
import { formatSubjectCode } from "@/lib/events/appointments";
import type { Appointment } from "@/lib/events/schema";

function formatSize(bytes: number) {
  return bytes < 1024 * 1024
    ? `${(bytes / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} KB`
    : `${(bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;
}

export default function DocumentInput({ maxBytes, onResult }: {
  maxBytes: number;
  onResult: (events: Appointment[]) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [count, setCount] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const fileId = useId();

  function choose(files: FileList | null) {
    if (!files?.length || sending.current) return;
    setWarnings([]);
    setCount(null);
    setError("");
    const selected = files[0];
    if (files.length !== 1 || !/\.(pdf|txt|md|markdown)$/i.test(selected.name) || !selected.size || selected.size > maxBytes) {
      setError(`Selecione um único PDF, TXT ou Markdown não vazio de até ${formatSize(maxBytes)}.`);
      return;
    }
    setFile(selected);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || sending.current) return;
    const fields = new FormData(event.currentTarget);
    const year = String(fields.get("year") ?? "");
    const context = documentContext.safeParse({
      year: year ? Number(year) : undefined,
      semester: fields.get("semester") || undefined,
      subject: fields.get("subject"),
      subjectCode: formatSubjectCode(String(fields.get("subjectCode") ?? "")) || undefined,
      notes: fields.get("notes"),
    });
    if (!context.success) {
      setError("Confira o ano, o semestre e a sigla nos campos de contexto.");
      return;
    }

    const body = new FormData();
    body.set("file", file);
    body.set("context", JSON.stringify(context.data));
    sending.current = true;
    setBusy(true);
    setCount(null);
    setError("");
    setWarnings([]);
    try {
      const response = await fetch("/api/documents", { method: "POST", body });
      const result = await response.json();
      if (!response.ok) {
        setError(typeof result.error === "string" ? result.error : "Não foi possível processar o documento.");
        return;
      }
      const { events, warnings } = documentResult.parse(result);
      setWarnings(warnings);
      setCount(events.length);
      onResult(events);
    } catch {
      setError("Não foi possível processar o documento. Tente novamente.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-busy={busy}>
      <fieldset disabled={busy}>
        <div className={`document-drop${dragging ? " is-dragging" : ""}`}
          onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => { event.preventDefault(); setDragging(false); choose(event.dataTransfer.files); }}>
          <label htmlFor={fileId}>Selecione ou arraste um documento</label>
          <p>PDF com texto, TXT ou Markdown · até {formatSize(maxBytes)}</p>
          <input id={fileId} ref={input} type="file" accept={acceptedDocuments} onChange={(event) => {
            choose(event.target.files);
            event.target.value = "";
          }} />
        </div>
        {file && <div className="document-file">
          <span><strong>{file.name}</strong><br />{formatSize(file.size)}</span>
          <button className="secondary" type="button" onClick={() => {
            setFile(null);
            setError("");
            setWarnings([]);
            setCount(null);
            input.current?.focus();
          }}>Remover</button>
        </div>}
        <details className="document-context">
          <summary>Contexto acadêmico opcional</summary>
          <div className="event-fields">
            <label>Ano de referência<input name="year" type="number" min={1900} max={2200} placeholder="2026" /></label>
            <label>Semestre<select name="semester"><option value="">Selecione</option><option value="1">1º semestre</option><option value="2">2º semestre</option></select></label>
            <label>Disciplina<input name="subject" maxLength={120} /></label>
            <label>Sigla da matéria<input name="subjectCode" maxLength={16} placeholder="ALG" /></label>
            <label className="wide">Contexto adicional<textarea name="notes" rows={2} maxLength={500} /></label>
          </div>
        </details>
        <button className="primary submit" disabled={busy || !file}>{busy ? "Processando documento…" : "Identificar compromissos"}</button>
      </fieldset>
      <div className="feedback">
        {busy && <p role="status">Extraindo texto e identificando compromissos…</p>}
        {count !== null && <p role="status">{count} {count === 1 ? "compromisso identificado" : "compromissos identificados"}.</p>}
        {error && <p role="alert">{error}</p>}
        {warnings.length > 0 && <ul className="issues" aria-label="Avisos de processamento">
          {warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>}
      </div>
    </form>
  );
}
