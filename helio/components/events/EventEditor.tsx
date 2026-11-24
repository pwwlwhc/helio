"use client";

import { useId, useState } from "react";
import { appointmentColor, appointmentTitle, confirmationIssues, formatSubjectCode } from "@/lib/events/appointments";
import { categories, eventColors, type Appointment, type EventColor } from "@/lib/events/schema";

const kinds: Record<Appointment["kind"], string> = {
  unknown: "Horário a definir",
  timed: "Com horário",
  all_day: "Dia inteiro",
  deadline: "Prazo de entrega",
};

export default function EventEditor({
  event, onChange, onSave, onDiscard, duplicate,
}: {
  event: Appointment;
  onChange: (event: Appointment) => void;
  onSave: () => void;
  onDiscard?: () => void;
  duplicate: boolean;
}) {
  const [expanded, setExpanded] = useState(event.status === "confirmed" || Boolean(event.ambiguity) || confirmationIssues(event).length > 0);
  const colorId = useId();
  const suggestedColor = appointmentColor({ ...event, color: undefined });
  const issues = confirmationIssues(event);
  const update = (change: Partial<Appointment>) => onChange({ ...event, ...change });

  return (
    <article className="event-editor">
      <div className="event-heading">
        <div>
          <h3>{appointmentTitle(event) || "Sem título"}</h3>
          <span>{categories[event.category]} · {event.date?.split("-").reverse().join("/") ?? "Data a definir"}
            {event.startTime || event.dueTime ? ` · ${event.startTime || event.dueTime}` : ""}
            {event.kind === "unknown" && " · Horário a definir"}</span>
        </div>
        <button className="secondary" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Recolher" : "Editar"}
        </button>
      </div>

      <div className="event-fields">
        <label>Tag (opcional)<input value={event.subjectCode ?? ""} maxLength={16} placeholder="Ex.: ALC"
          onChange={(e) => update({ subjectCode: formatSubjectCode(e.target.value) || undefined })} /></label>
        <div>
          <label htmlFor={colorId}>Cor</label>
          <span className="event-color-field">
            <span style={{ backgroundColor: eventColors[appointmentColor(event)].hex }} aria-hidden="true" />
            <select id={colorId} value={event.color ?? ""} onChange={(e) => update({ color: (e.target.value || undefined) as EventColor | undefined })}>
              <option value="">Sugerida · {eventColors[suggestedColor].label}</option>
              {Object.entries(eventColors).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </span>
        </div>
      </div>

      {expanded && (
        <div className="event-fields">
          <label className="wide">Título<input value={event.title} maxLength={160} onChange={(e) => update({ title: e.target.value })} /></label>
          <label>Data<input type="date" value={event.date ?? ""} onChange={(e) => update({ date: e.target.value || null })} /></label>
          <label>Tipo<select value={event.kind} onChange={(e) => {
            const kind = e.target.value as Appointment["kind"];
            update({ kind,
              startTime: kind === "timed" ? event.startTime : null,
              endTime: kind === "timed" ? event.endTime : null,
              dueTime: kind === "deadline" ? event.dueTime : null,
            });
          }}>
            {Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          {event.kind === "timed" && <>
            <label>Início<input type="time" value={event.startTime ?? ""} onChange={(e) => update({ startTime: e.target.value || null })} /></label>
            <label>Fim (opcional)<input type="time" value={event.endTime ?? ""} onChange={(e) => update({ endTime: e.target.value || null })} /></label>
          </>}
          {event.kind === "deadline" && <label>Hora limite (opcional)<input type="time" value={event.dueTime ?? ""} onChange={(e) => update({ dueTime: e.target.value || null })} /></label>}
          <label>Categoria<select value={event.category} onChange={(e) => update({ category: e.target.value as Appointment["category"] })}>
            {Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>Local<input value={event.location ?? ""} onChange={(e) => update({ location: e.target.value || null })} /></label>
          <label className="wide">Descrição<textarea rows={2} value={event.description ?? ""} onChange={(e) => update({ description: e.target.value || null })} /></label>
          <p className="wide time-zone">Fuso horário · {event.timeZone}</p>
        </div>
      )}

      {event.documentSources?.length ? (
        <details className="document-evidence" open>
          <summary>Evidência no documento</summary>
          {event.documentSources.map((source, index) => <figure key={index}>
            <figcaption>{source.fileName}{source.page ? ` · página ${source.page}` : ""}
              {!source.verified && " · trecho não localizado"}</figcaption>
            <blockquote>{source.excerpt || "Sem trecho de origem."}</blockquote>
          </figure>)}
        </details>
      ) : <blockquote>{event.source}</blockquote>}
      {(issues.length > 0 || duplicate) && (
        <ul className="issues" aria-label="Pendências">
          {issues.map((issue, index) => <li key={index}>{issue}</li>)}
          {duplicate && <li>Já existe um compromisso com esses dados.</li>}
        </ul>
      )}
      {event.ambiguity && (
        <button className="secondary ambiguity" type="button" onClick={() => update({ ambiguity: null })}>
          Marcar dúvida como resolvida
        </button>
      )}
      <div className="event-actions">
        {onDiscard && <button className="secondary" type="button" onClick={onDiscard}>Descartar</button>}
        <button className="primary" type="button" onClick={onSave} disabled={issues.length > 0 || duplicate}>
          {event.status === "confirmed" ? "Salvar alterações" : "Confirmar"}
        </button>
      </div>
    </article>
  );
}
