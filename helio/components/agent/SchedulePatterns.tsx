"use client";

import { useState } from "react";
import { editablePattern, minutes, patternInput, weekdayNames, type PatternInput, type SubjectPattern } from "@/lib/agent/schedules";

export default function SchedulePatterns({ patterns, onSave, onDelete }: {
  patterns: SubjectPattern[];
  onSave: (pattern: PatternInput, id?: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState<{ id: string; value: PatternInput } | null>(null);
  const [deleting, setDeleting] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!editing || busy) return;
    const parsed = patternInput.safeParse(editing.value);
    if (!parsed.success) { setError("Confira as datas, os dias e os horários do padrão."); return; }
    setBusy(true);
    setError("");
    try { await onSave(parsed.data, editing.id); setEditing(null); }
    catch (err) { setError(err instanceof Error ? err.message : "Não foi possível salvar."); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    if (busy) return;
    if (deleting !== id) { setDeleting(id); return; }
    setBusy(true);
    setError("");
    try { await onDelete(id); setDeleting(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Não foi possível excluir."); }
    finally { setBusy(false); }
  }

  return <details className="google-integration schedule-library">
    <summary>Padrões de horários</summary>
    <div className="google-content">
      {!patterns.length && <p>Os horários que você salvar durante a revisão de documentos aparecem aqui.</p>}
      {patterns.map((item) => <article className="agent-proposal" key={item.id}>
        <strong>{item.code ? `${item.code} · ` : ""}{item.name}</strong>
        <p>{item.from.split("-").reverse().join("/")} a {item.until.split("-").reverse().join("/")}</p>
        <ul>{item.schedules.map((slot) => <li key={slot.day}>
          {weekdayNames[slot.day]} · {slot.start}–{slot.end} ({minutes(slot.end) - minutes(slot.start)} min)
        </li>)}</ul>
        {editing?.id === item.id ? (
          <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <div className="event-fields">
              <label>Disciplina<input value={editing.value.name} maxLength={160} onChange={(e) => setEditing({ ...editing, value: { ...editing.value, name: e.target.value } })} /></label>
              <label>Sigla<input value={editing.value.code} maxLength={16} onChange={(e) => setEditing({ ...editing, value: { ...editing.value, code: e.target.value.toUpperCase() } })} /></label>
              <label>Válido desde<input type="date" value={editing.value.from} onChange={(e) => setEditing({ ...editing, value: { ...editing.value, from: e.target.value } })} /></label>
              <label>Válido até<input type="date" value={editing.value.until} onChange={(e) => setEditing({ ...editing, value: { ...editing.value, until: e.target.value } })} /></label>
              {editing.value.schedules.map((slot, index) => <div className="wide schedule-row" key={index}>
                <label>Dia<select value={slot.day} onChange={(e) => {
                  const day = Number(e.target.value);
                  setEditing({ ...editing, value: { ...editing.value, schedules: editing.value.schedules.map((entry, idx) => idx === index ? { ...entry, day } : entry) } });
                }}>{weekdayNames.map((day, idx) => <option key={day} value={idx}>{day}</option>)}</select></label>
                {(["start", "end"] as const).map((field) => <label key={field}>{field === "start" ? "Início" : "Término"}
                  <input type="time" value={slot[field]} onChange={(e) => setEditing({ ...editing, value: { ...editing.value,
                    schedules: editing.value.schedules.map((entry, idx) => idx === index ? { ...entry, [field]: e.target.value } : entry) } })} />
                </label>)}
              </div>)}
            </div>
            <div className="event-actions">
              <button className="secondary" type="button" onClick={() => setEditing(null)}>Cancelar</button>
              <button className="primary" type="submit" disabled={busy}>Salvar alterações</button>
            </div>
          </form>
        ) : <div className="event-actions">
          <button className="secondary" type="button" disabled={busy} onClick={() => {
            setError(""); setDeleting(""); setEditing({ id: item.id, value: editablePattern(item) });
          }}>Editar padrão</button>
          {deleting === item.id && <button className="secondary" type="button" onClick={() => setDeleting("")}>Cancelar</button>}
          <button className="danger" type="button" disabled={busy} onClick={() => void remove(item.id)}>{deleting === item.id ? "Confirmar exclusão" : "Excluir padrão"}</button>
        </div>}
      </article>)}
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}
