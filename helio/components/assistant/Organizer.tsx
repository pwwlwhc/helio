"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import DocumentInput from "./DocumentInput";
import AssistantChat from "@/components/agent/AssistantChat";
import ScheduleEnrichment, { type ApplySchedule } from "@/components/agent/ScheduleEnrichment";
import SchedulePatterns from "@/components/agent/SchedulePatterns";
import { agentRequest } from "@/components/agent/api";
import { applyChanges, type Change, type PatternResponse } from "@/lib/agent/contracts";
import { bulkSchedule, scheduleGroups, type PatternInput, type SubjectPattern } from "@/lib/agent/schedules";
import CalendarView from "@/components/calendar/CalendarView";
import GoogleCalendarConnection from "@/components/integrations/GoogleCalendarConnection";
import { useGoogleCalendar } from "@/components/integrations/useGoogleCalendar";
import HelioMascot, { type DocumentMascotActivity, type MascotState } from "@/components/mascot/HelioMascot";
import EventEditor from "@/components/events/EventEditor";
import { confirmationIssues, duplicateOf } from "@/lib/events/appointments";
import { maxInput, organizeResult, type Appointment } from "@/lib/events/schema";
import { calendarStorageKey, readCalendar, writeCalendar } from "@/lib/storage/calendar-storage";

const CELEBRATION_DURATION_MS = 2_200;

export default function Organizer({ today, documentMaxBytes }: { today: string; documentMaxBytes: number }) {
  const [mode, setMode] = useState<"text" | "document">("text");
  const [writingMode, setWritingMode] = useState<"assistant" | "quick">("assistant");
  const [assistantState, setAssistantState] = useState<"idle" | "processing" | "error">("idle");
  const [patterns, setPatterns] = useState<SubjectPattern[]>([]);
  const [patternsError, setPatternsError] = useState("");
  const [text, setText] = useState("");
  const [drafts, setDrafts] = useState<Appointment[]>([]);
  const [documentBatches, setDocumentBatches] = useState<{ fileName: string; subjectName?: string; ids: string[] }[]>([]);
  const [confirmed, setConfirmed] = useState<Appointment[]>([]);
  const google = useGoogleCalendar(confirmed);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [focus, setFocus] = useState<{ date: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [busy, setBusy] = useState(false);
  const [documentState, setDocumentState] = useState<Exclude<DocumentMascotActivity, "success">>("idle");
  const [celebration, setCelebration] = useState<number | null>(null);
  const celebrationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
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

  useEffect(() => () => clearTimeout(celebrationTimer.current), []);

  const connectedAccount = google.session?.email;
  useEffect(() => {
    let active = true;
    agentRequest<PatternResponse>().then(({ patterns }) => {
      if (active) { setPatterns(patterns); setPatternsError(""); }
    }).catch(() => {
      if (active) { setPatterns([]); setPatternsError("Não foi possível consultar os horários salvos."); }
    });
    return () => { active = false; };
  }, [connectedAccount]);

  async function savePattern(pattern: PatternInput, id?: string) {
    const result = await agentRequest<PatternResponse>({ action: "save_pattern", pattern, id });
    setPatterns(result.patterns);
  }

  async function deletePattern(id: string) {
    const result = await agentRequest<PatternResponse>({ action: "delete_pattern", id });
    setPatterns(result.patterns);
  }

  const mascotState: MascotState = documentState === "processing"
    ? "document-processing"
    : busy || assistantState === "processing" ? "processing"
    : storageError || (mode === "text" ? error || assistantState === "error" : documentState === "error")
      ? "error"
      : celebration !== null ? "success" : "idle";

  function stopCelebration() {
    clearTimeout(celebrationTimer.current);
    setCelebration(null);
  }

  function celebrate() {
    clearTimeout(celebrationTimer.current);
    setCelebration((current) => (current ?? 0) + 1);
    celebrationTimer.current = setTimeout(() => setCelebration(null), CELEBRATION_DURATION_MS);
  }

  function handleDocumentActivity(state: DocumentMascotActivity) {
    if (state === "success") {
      setDocumentState("idle");
      celebrate();
    } else {
      if (state === "processing" || state === "error") stopCelebration();
      setDocumentState(state);
    }
  }

  const tagSuggestionsId = useId();
  const savedTags = [...new Set(confirmed.flatMap((event) => event.subjectCode ? [event.subjectCode] : []))].sort();
  const pending = drafts.filter((draft) => draft.status === "pending");
  const groups = documentBatches.flatMap(({ fileName, subjectName, ids }) =>
    scheduleGroups(pending.filter((event) => ids.includes(event.id)), subjectName || fileName.replace(/\.[^.]+$/, "").slice(0, 160)).map((group) => ({
      ...group, key: `${ids[0]}:${group.key}`,
    })));
  const applySchedule: ApplySchedule = (ids, pattern, includeRevisions) => {
    setDrafts((current) => {
      const { changed } = bulkSchedule(current.filter((item) => ids.includes(item.id)), pattern.schedules, includeRevisions, pattern);
      const changes = new Map(changed.map((event) => [event.id, event]));
      return current.map((event) => changes.get(event.id) ?? event);
    });
    setNotice("Horários preenchidos nos rascunhos. Revise e confirme quando estiverem prontos.");
  };

  const valid = (event: Appointment) => !confirmationIssues(event).length && !duplicateOf(event, confirmed);

  async function submit(form: FormEvent<HTMLFormElement>) {
    form.preventDefault();
    if (!text.trim() || sending.current) return;

    sending.current = true;
    stopCelebration();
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
      if (result.events.length) celebrate();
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
    if (added.length) celebrate();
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
        <div className="brand"><HelioMascot key={mascotState === "success" ? celebration : 0} state={mascotState} size="brand" /><h1>Hélio</h1></div>
        <span className="brand-caption">Agenda pessoal</span>
      </header>
      <main className="workspace">
        <section className="assistant-panel" aria-labelledby="assistant-heading">
          <div className="assistant-intro">
            <div>
              <h2 id="assistant-heading">Organize seus compromissos</h2>
              <p className="intro">Escreva o que vem pela frente. Revise as sugestões do Hélio antes de adicioná-las à agenda.</p>
            </div>
            <HelioMascot key={mascotState === "success" ? celebration : 0} state={mascotState} size="assistant" />
          </div>
          <div className="input-modes" role="group" aria-label="Modalidade de entrada">
            <button type="button" aria-pressed={mode === "text"} onClick={() => setMode("text")}>Escrever</button>
            <button type="button" aria-pressed={mode === "document"} onClick={() => setMode("document")}>Enviar documento</button>
          </div>
          <div hidden={mode !== "document"}>
            <DocumentInput maxBytes={documentMaxBytes} onActivity={handleDocumentActivity} onResult={(events, fileName, subjectName) => {
              const fresh: Appointment[] = [];
              for (const event of events) {
                const existing = [...confirmed, ...pending, ...fresh];
                if (!existing.some((item) => item.id === event.id) && !duplicateOf(event, existing)) {
                  fresh.push(event);
                }
              }
              if (!fresh.length) {
                setNotice("Os compromissos deste envio já estão na agenda ou em revisão.");
                return;
              }
              setDocumentBatches((current) => [...current, { fileName, subjectName, ids: fresh.map((event) => event.id) }]);
              setDrafts((current) => [...current.filter((event) => event.status === "pending"), ...fresh]);
            }} />
          </div>
          <div hidden={mode !== "text"}>
            <div className="assistant-writing-mode" role="group" aria-label="Modo de escrita">
              <button className="secondary" type="button" aria-pressed={writingMode === "assistant"} onClick={() => setWritingMode("assistant")}>Assistente</button>
              <button className="secondary" type="button" aria-pressed={writingMode === "quick"} onClick={() => setWritingMode("quick")}>Extração rápida</button>
            </div>
            <div hidden={writingMode !== "assistant"}>
              <AssistantChat key={connectedAccount || "local"} calendarId={google.calendar?.id}
                groups={groups.slice(0, 15).map(({ name, code, days, missing }) => ({ name, code, days, missing }))}
                onActivity={setAssistantState}
                onApply={(changes: Change[]) => {
                  const saved = changeCalendar((current) => applyChanges(current, changes));
                  if (saved) {
                    const first = changes.find((change) => change.kind !== "delete");
                    if (first?.event.date) setFocus({ date: first.event.date });
                    celebrate();
                  }
                  return saved;
                }} />
            </div>
          </div>
          <form hidden={mode !== "text" || writingMode !== "quick"} onSubmit={submit} aria-busy={busy}>
            <label htmlFor="request">Texto para extrair compromissos</label>
            <textarea id="request" rows={4} value={text} maxLength={maxInput} required disabled={busy}
              placeholder="Me conta aqui :D"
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
          <GoogleCalendarConnection google={google} events={confirmed} />
          <SchedulePatterns key={connectedAccount || "local"} patterns={patterns} onSave={savePattern} onDelete={deletePattern} />
          {patternsError && <p className="feedback" role="alert">{patternsError}</p>}
          {pending.length > 0 && <section className="review" aria-labelledby="review-heading">
            <div className="review-heading">
              <h2 id="review-heading">Para revisar</h2>
              <button className="secondary" disabled={!pending.some(valid)} onClick={() => confirm(pending)}>
                Confirmar válidos
              </button>
            </div>
            {documentBatches.map(({ fileName, ids }) => {
              const tagged = confirmed.find((event) => event.subjectCode && ids.includes(event.id));
              const tag = tagged?.subjectCode;
              if (!tag || !pending.some((event) => ids.includes(event.id) && event.subjectCode !== tag)) return null;

              return <div className="document-tag-action" key={ids[0]}>
                <span>{fileName}</span>
                <button className="secondary" type="button" onClick={() => setDrafts((current) => current.map((event) =>
                  event.status === "pending" && ids.includes(event.id)
                    ? { ...event, subjectCode: tag, color: event.color ?? tagged.color }
                    : event,
                ))}>Usar {tag} nos demais deste envio</button>
              </div>;
            })}
            {groups.filter((group) => group.missing > 0).map((group) => (
              <ScheduleEnrichment key={group.key} group={group} patterns={patterns} onSave={savePattern} onApply={applySchedule} />
            ))}
            <div className="review-list">{pending.map((event) => <EventEditor key={event.id} event={event} tagSuggestionsId={tagSuggestionsId} duplicate={duplicateOf(event, confirmed)}
              onChange={(updated) => setDrafts((current) => current.map((item) => item.id === updated.id ? updated : item))}
              onSave={() => confirm([event])}
              onDiscard={() => setDrafts((current) => current.map((item) =>
                item.id === event.id ? { ...item, status: "discarded" } : item,
              ))} />)}</div>
          </section>}
        </section>
        <CalendarView google={google} events={confirmed} today={today} focus={focus} onSelect={openEvent}
          onClear={clearCalendar} storageError={storageError} />
      </main>
      <datalist id={tagSuggestionsId}>
        {savedTags.map((tag) => <option key={tag} value={tag} />)}
      </datalist>
      <dialog ref={modal} aria-labelledby="details-heading" onClose={() => setEditing(null)}>
        {editing && <>
          <div className="review-heading">
            <h2 id="details-heading">Detalhes do compromisso</h2>
            <button className="secondary" type="button" onClick={() => setEditing(null)}>Fechar</button>
          </div>
          <EventEditor key={editing.id} event={editing} tagSuggestionsId={tagSuggestionsId} onChange={setEditing}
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
