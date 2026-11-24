"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import DocumentInput from "./DocumentInput";
import CalendarView from "@/components/calendar/CalendarView";
import EventEditor from "@/components/events/EventEditor";
import { confirmationIssues, duplicateOf } from "@/lib/events/appointments";
import { maxInput, organizeResult, type Appointment } from "@/lib/events/schema";
import { calendarStorageKey, readCalendar, writeCalendar } from "@/lib/storage/calendar-storage";

export default function Organizer({ today, documentMaxBytes }: { today: string; documentMaxBytes: number }) {
  const [mode, setMode] = useState<"text" | "document">("text");
  const [text, setText] = useState("");
  const [drafts, setDrafts] = useState<Appointment[]>([]);
  const [confirmed, setConfirmed] = useState<Appointment[]>([]);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [focus, setFocus] = useState<{ date: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const sending = useRef(false);
  const modal = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    function refresh() {
      try {
        setConfirmed(readCalendar());
        setStorageError("");
      } catch {
        setStorageError("Não foi possível ler a agenda salva neste navegador.");
      }
    }
    function onStorage(event: StorageEvent) {
      if (event.key === calendarStorageKey || event.key === null) refresh();
    }
    queueMicrotask(refresh);
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (editing && !modal.current?.open) modal.current?.showModal();
    if (!editing && modal.current?.open) modal.current.close();
  }, [editing]);

  const pending = drafts.filter((draft) => draft.status === "pending");
  const valid = (event: Appointment) => !confirmationIssues(event).length && !duplicateOf(event, confirmed);

  async function submit(form: FormEvent<HTMLFormElement>) {
    form.preventDefault();
    if (!text.trim() || sending.current) return;

    sending.current = true;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const response = await fetch("/api/organize", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const body = await response.json();
      if (!response.ok) {
        setError(typeof body.error === "string" ? body.error : "Não foi possível processar a solicitação.");
        return;
      }
      const result = organizeResult.parse(body);
      setDrafts((current) => [...current.filter((event) => event.status === "pending"), ...result.events]);
      setText("");
      setNotice(result.events.length ? "Revise os compromissos encontrados." : "Nenhum compromisso identificado.");
    } catch {
      setError("Não foi possível processar a solicitação. Tente novamente.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function changeCalendar(update: (current: Appointment[]) => Appointment[]): boolean {
    try {
      const next = update(readCalendar());
      writeCalendar(next);
      setConfirmed(next);
      setStorageError("");
      return true;
    } catch {
      setStorageError("Não foi possível salvar a agenda neste navegador.");
      return false;
    }
  }

  function confirm(events: Appointment[]) {
    const added: Appointment[] = [];
    if (!changeCalendar((current) => {
      const next = [...current];
      for (const event of events) {
        if (!next.some((item) => item.id === event.id) && !confirmationIssues(event).length && !duplicateOf(event, next)) {
          next.push({ ...event, status: "confirmed" });
          added.push(event);
        }
      }
      return next;
    })) return;

    const ids = new Set(added.map((event) => event.id));
    setDrafts((current) => current.map((event) => ids.has(event.id) ? { ...event, status: "confirmed" } : event));
    setNotice(added.length ? `${added.length} ${added.length === 1 ? "compromisso confirmado" : "compromissos confirmados"}.` : "Nenhum compromisso válido para adicionar.");
    const date = added[0]?.date;
    if (date) setFocus({ date });
  }

  function openEvent(id: string) {
    const event = confirmed.find((item) => item.id === id);
    if (event) {
      setConfirmDelete(false);
      setEditing(event);
    }
  }

  function saveEvent(event: Appointment) {
    if (confirmationIssues(event).length) return;
    let saved = false;
    if (!changeCalendar((current) => {
      if (!current.some((item) => item.id === event.id) || duplicateOf(event, current)) return current;
      saved = true;
      return current.map((item) => item.id === event.id ? event : item);
    })) return;
    if (!saved) {
      setNotice("O compromisso não pôde ser atualizado. Confira se já existe na agenda.");
      return;
    }
    setEditing(null);
    setNotice("Compromisso atualizado.");
    if (event.date) setFocus({ date: event.date });
  }

  function deleteEvent(id: string) {
    if (!changeCalendar((current) => current.filter((item) => item.id !== id))) return;
    setEditing(null);
    setNotice("Compromisso excluído.");
  }

  function clearCalendar() {
    if (!changeCalendar(() => [])) return false;
    setNotice("Agenda limpa.");
    return true;
  }

  return (
    <div className="app-shell">
      <header className="brand-bar">
        <div className="brand"><span className="brand-sun" aria-hidden="true" /><h1>Hélio</h1></div>
        <span className="brand-caption">Agenda pessoal</span>
      </header>
      <main className="workspace">
        <section className="assistant-panel" aria-labelledby="assistant-heading">
          <h2 id="assistant-heading">Organize seus compromissos</h2>
          <p className="intro">Escreva o que vem pela frente. Revise as sugestões do Hélio antes de adicioná-las à agenda.</p>
          <div className="input-modes" role="group" aria-label="Modalidade de entrada">
            <button type="button" aria-pressed={mode === "text"} onClick={() => setMode("text")}>Escrever</button>
            <button type="button" aria-pressed={mode === "document"} onClick={() => setMode("document")}>Enviar documento</button>
          </div>
          <div hidden={mode !== "document"}>
            <DocumentInput maxBytes={documentMaxBytes} onResult={(events) => {
              setDrafts((current) => [...current.filter((event) => event.status === "pending"), ...events]);
            }} />
          </div>
          <form hidden={mode !== "text"} onSubmit={submit} aria-busy={busy}>
            <label htmlFor="request">O que você quer organizar?</label>
            <textarea id="request" rows={5} value={text} maxLength={maxInput} required disabled={busy}
              placeholder="Ex.: Tenho reunião amanhã às 10h e dentista às 16h."
              onChange={(event) => setText(event.target.value)} />
            <button className="primary submit" disabled={busy || !text.trim()}>
              {busy ? "Identificando compromissos…" : "Identificar compromissos"}
            </button>
          </form>
          <div className="feedback">
            {mode === "text" && busy && <p role="status">Analisando sua solicitação…</p>}
            {notice && <p role="status">{notice}</p>}
            {mode === "text" && error && <p role="alert">{error}</p>}
            {storageError && <p role="alert">{storageError}</p>}
          </div>
          {pending.length > 0 && <section className="review" aria-labelledby="review-heading">
            <div className="review-heading">
              <h2 id="review-heading">Para revisar</h2>
              <button className="secondary" disabled={!pending.some(valid)} onClick={() => confirm(pending)}>
                Confirmar válidos
              </button>
            </div>
            <div className="review-list">{pending.map((event) => <EventEditor key={event.id} event={event} duplicate={duplicateOf(event, confirmed)}
              onChange={(updated) => setDrafts((current) => current.map((item) => item.id === updated.id ? updated : item))}
              onSave={() => confirm([event])}
              onDiscard={() => setDrafts((current) => current.map((item) =>
                item.id === event.id ? { ...item, status: "discarded" } : item,
              ))} />)}</div>
          </section>}
        </section>
        <CalendarView events={confirmed} today={today} focus={focus} onSelect={openEvent}
          onClear={clearCalendar} storageError={storageError} />
      </main>
      <dialog ref={modal} aria-labelledby="details-heading" onClose={() => setEditing(null)}>
        {editing && <>
          <div className="review-heading">
            <h2 id="details-heading">Detalhes do compromisso</h2>
            <button className="secondary" type="button" onClick={() => setEditing(null)}>Fechar</button>
          </div>
          <EventEditor key={editing.id} event={editing} onChange={setEditing}
            onSave={() => saveEvent(editing)} duplicate={duplicateOf(editing, confirmed)} />
          {storageError && <p role="alert">{storageError}</p>}
          {confirmDelete ? <div className="event-actions delete-actions">
            <button className="secondary" onClick={() => setConfirmDelete(false)}>Cancelar</button>
            <button className="danger" onClick={() => deleteEvent(editing.id)}>Confirmar exclusão</button>
          </div> : <button className="danger" onClick={() => setConfirmDelete(true)}>Excluir compromisso</button>}
        </>}
      </dialog>
    </div>
  );
}
