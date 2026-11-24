"use client";

import { useRef, useState, type FormEvent } from "react";
import { acceptedDocuments, documentResult } from "@/lib/documents/contracts";
import type { DocumentMascotActivity } from "@/components/mascot/HelioMascot";
import type { Appointment } from "@/lib/events/schema";

function formatSize(bytes: number) {
  return bytes < 1024 * 1024
    ? `${(bytes / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} KB`
    : `${(bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;
}

const groupNames: Record<Appointment["category"], [string, string]> = {
  exam: ["prova", "provas"],
  academic: ["trabalho acadêmico", "trabalhos acadêmicos"],
  class: ["aula", "aulas"],
  meeting: ["reunião", "reuniões"],
  personal: ["compromisso pessoal", "compromissos pessoais"],
  study: ["sessão de estudo", "sessões de estudo"],
  deadline: ["prazo de entrega", "prazos de entrega"],
  other: ["outro compromisso", "outros compromissos"],
};

export default function DocumentInput({ maxBytes, onActivity, onResult }: {
  maxBytes: number;
  onActivity: (state: DocumentMascotActivity) => void;
  onResult: (events: Appointment[], fileName: string, subjectName?: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [subjectName, setSubjectName] = useState<string>();
  const [resultEvents, setResultEvents] = useState<Appointment[]>([]);
  const [selectedGroups, setSelectedGroups] = useState<Appointment["category"][]>([]);
  const [count, setCount] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const chooseButton = useRef<HTMLButtonElement>(null);

  const groupCounts = new Map<Appointment["category"], number>();
  for (const event of resultEvents) {
    groupCounts.set(event.category, (groupCounts.get(event.category) ?? 0) + 1);
  }

  function resetResult() {
    setWarnings([]);
    setCount(null);
    setSubjectName(undefined);
    setResultEvents([]);
    setSelectedGroups([]);
  }

  function choose(files: FileList | null) {
    if (!files?.length || sending.current) return;
    resetResult();
    setError("");
    const selected = files[0];
    if (files.length !== 1 || !/\.(pdf|txt|md|markdown)$/i.test(selected.name) || !selected.size || selected.size > maxBytes) {
      onActivity("error");
      setError(`Selecione um único PDF, TXT ou Markdown não vazio de até ${formatSize(maxBytes)}.`);
      return;
    }
    onActivity("idle");
    setFile(selected);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || sending.current) return;
    const body = new FormData();
    body.set("file", file);
    sending.current = true;
    setBusy(true);
    onActivity("processing");
    resetResult();
    setError("");
    try {
      const response = await fetch("/api/documents", { method: "POST", body });
      const result = await response.json();
      if (!response.ok) {
        onActivity("error");
        setError(typeof result.error === "string" ? result.error : "Não foi possível processar o documento.");
        return;
      }
      const { events, warnings, subjectName } = documentResult.parse(result);
      setSubjectName(subjectName);
      setWarnings(warnings);
      setCount(events.length);
      setResultEvents(events);
      onActivity(events.length ? "success" : warnings.length ? "error" : "idle");
    } catch {
      onActivity("error");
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
          <p className="document-drop-title">Selecione ou arraste um documento</p>
          <p>PDF com texto, TXT ou Markdown · até {formatSize(maxBytes)}</p>
          <input hidden ref={input} type="file" accept={acceptedDocuments} aria-label="Arquivo do documento" onChange={(event) => {
            choose(event.target.files);
            event.target.value = "";
          }} />
          <button ref={chooseButton} className="secondary" type="button" onClick={() => input.current?.click()}>
            {file ? "Trocar arquivo" : "Selecionar arquivo"}
          </button>
        </div>
        {file && <div className="document-file">
          <span><strong>{file.name}</strong><br />{formatSize(file.size)}</span>
          <button className="secondary" type="button" onClick={() => {
            setFile(null);
            onActivity("idle");
            setError("");
            resetResult();
            chooseButton.current?.focus();
          }}>Remover</button>
        </div>}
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
      {resultEvents.length > 0 && (
        <fieldset className="document-groups">
          <legend>Quais grupos você quer revisar?</legend>
          {[...groupCounts].map(([category, total]) => (
            <label key={category}>
              <input type="checkbox" checked={selectedGroups.includes(category)} onChange={(event) => {
                const checked = event.target.checked;
                setSelectedGroups((current) => checked ? [...current, category] : current.filter((item) => item !== category));
              }} />
              {total} {groupNames[category][total === 1 ? 0 : 1]}
            </label>
          ))}
          <div className="event-actions">
            <button className="secondary" type="button" onClick={() => setSelectedGroups([...groupCounts.keys()])}>Selecionar todos</button>
            <button className="primary" type="button" disabled={!selectedGroups.length} onClick={() => {
              if (!file) return;
              onResult(resultEvents.filter((event) => selectedGroups.includes(event.category)), file.name, subjectName);
              setResultEvents([]);
              setSelectedGroups([]);
            }}>Revisar selecionados</button>
          </div>
        </fieldset>
      )}
    </form>
  );
}
