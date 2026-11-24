"use client";

import { useId, useRef, useState } from "react";
import { dateOnlyDeadline, DEFAULT_GOOGLE_DURATION_MINUTES, needsDuration, writable, type GoogleCalendar } from "@/lib/google/contracts";
import { appointmentTitle } from "@/lib/events/appointments";
import type { Appointment } from "@/lib/events/schema";
import { type Operation, type useGoogleCalendar } from "./useGoogleCalendar";

type Connection = ReturnType<typeof useGoogleCalendar>;
const calendarName = (calendar: GoogleCalendar) => calendar.summaryOverride || calendar.summary || "Calendário Google";

export default function GoogleCalendarConnection({ google, events }: { google: Connection; events: Appointment[] }) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [allowAllDay, setAllowAllDay] = useState(false);
  const calendarSelectId = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const { calendar, session, working } = google;

  const eligible = events.filter((event) => !google.linkMap.get(event.id)?.fingerprint &&
    (!google.linkMap.get(event.id) || google.linkMap.get(event.id)?.calendarId === calendar?.id));
  const picked = eligible.filter(({ id }) => selectedIds.includes(id));
  const usesDefaultDuration = operation?.action !== "delete" && operation?.events.some(needsDuration);
  const requiresAllDay = operation?.action !== "delete" &&
    operation?.events.some((event) => event.kind === "unknown" || dateOnlyDeadline(event));

  function review(next: Operation) {
    setAllowAllDay(false);
    setOperation(next);
    modal.current?.showModal();
  }

  return (
    <>
      <button className="secondary google-sync-action" type="button"
        disabled={working || !session?.connected || !calendar || !writable(calendar) || !eligible.length}
        onClick={() => {
          if (calendar) review({ action: "publish", events: eligible, destination: calendar });
        }}>
        {working ? "Sincronizando…" : "Sincronizar agendas"}
      </button>
      <details className="google-integration">
        <summary>Google Calendar{session?.connected && <span>Conectado</span>}</summary>
        <div className="google-content">
          {session === null ? <p role="status">Verificando a conexão…</p> : !session.connected ? (
            <>
              <p>Consulte sua agenda do Google e envie os compromissos que escolher.</p>
              {session.configured ? (
                <form action="/api/auth/google/connect" method="post">
                  <button className="secondary" type="submit">Conectar Google Calendar</button>
                </form>
              ) : <p>Integração indisponível. Para habilitar, configure as credenciais Google no servidor.</p>}
            </>
          ) : (
            <>
              <p className="google-account">Conta conectada · {session.email}</p>
              <div className="google-controls">
                <div className="google-calendar-field">
                  <label htmlFor={calendarSelectId}>Calendário Google</label>
                  <select id={calendarSelectId} value={calendar?.id ?? ""} disabled={working || !calendar}
                    onChange={(e) => { google.setSelected(e.target.value); setSelectedIds([]); }}>
                    {!calendar && <option value="">Nenhum calendário disponível</option>}
                    {session.calendars?.map((item) => <option key={item.id} value={item.id}>{calendarName(item)}{!writable(item) && " (leitura)"}</option>)}
                  </select>
                </div>
                <button className="secondary" type="button" disabled={working} onClick={google.refresh}>Atualizar compromissos</button>
                <button className="secondary" type="button" disabled={working} onClick={() => void google.disconnect()}>Desconectar</button>
              </div>
              {events.length > 0 && <details className="google-publish">
                <summary>Publicar e gerenciar compromissos</summary>
                <ul className="google-event-list">
                  {events.map((event) => {
                    const link = google.linkMap.get(event.id);
                    const destination = session.calendars?.find((item) => item.id === link?.calendarId);
                    const permitted = destination && writable(destination);
                    const canPick = eligible.includes(event) && calendar && writable(calendar);
                    return <li key={event.id}>
                      <div>
                        <strong>{appointmentTitle(event)}</strong>
                        <p>{event.date?.split("-").reverse().join("/")} · {google.status(event.id)}
                          {destination && ` · ${calendarName(destination)}`}</p>
                        {google.failures[event.id] && <p role="alert">{google.failures[event.id]}</p>}
                      </div>
                      {canPick && <label className="google-check">
                        <input type="checkbox" disabled={working} checked={selectedIds.includes(event.id)}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSelectedIds((current) => checked ? [...current, event.id] : current.filter((id) => id !== event.id));
                          }} />
                        Selecionar
                      </label>}
                      {link?.fingerprint && permitted && <div className="google-actions">
                        <button className="secondary" type="button" disabled={working}
                          onClick={() => review({ action: "update", events: [event], destination })}>Atualizar no Google</button>
                        <button className="danger" type="button" disabled={working}
                          onClick={() => review({ action: "delete", events: [event], destination })}>Excluir do Google</button>
                      </div>}
                    </li>;
                  })}
                </ul>
                {calendar && writable(calendar) && <div className="event-actions">
                  <button className="secondary" type="button" disabled={working || !eligible.length}
                    onClick={() => review({ action: "publish", events: eligible, destination: calendar })}>Enviar todos aptos</button>
                  <button className="primary" type="button" disabled={working || !picked.length}
                    onClick={() => review({ action: "publish", events: picked, destination: calendar })}>Enviar selecionados</button>
                </div>}
              </details>}
            </>
          )}
        </div>
      </details>
      <div className="feedback">
        {google.message && <p role="status">{google.message}</p>}
        {google.error && <p role="alert">{google.error}</p>}
      </div>
      <dialog ref={modal} aria-labelledby="google-operation-title" onClose={() => setOperation(null)}>
        {operation && <form className="google-confirm" onSubmit={(e) => {
          e.preventDefault();
          if (requiresAllDay && !allowAllDay) return;
          modal.current?.close();
          void google.run(operation, {
            allowDateOnlyDeadline: allowAllDay, allowUnknownAsAllDay: allowAllDay,
          }).then((results) => setSelectedIds(results.filter((result) => !result.ok).map(({ id }) => id)));
        }}>
          <h2 id="google-operation-title">{operation.action === "delete" ? "Excluir do Google Calendar?"
            : operation.action === "update" ? "Atualizar no Google Calendar?" : "Publicar no Google Calendar?"}</h2>
          <p>{calendarName(operation.destination)} · {operation.events.length} {operation.events.length === 1 ? "compromisso" : "compromissos"}</p>
          {operation.action === "delete" && <p>A cópia local continuará na agenda do Hélio.</p>}
          {usesDefaultDuration && <p>Itens com horário de início e sem término terão {DEFAULT_GOOGLE_DURATION_MINUTES} minutos.</p>}
          {requiresAllDay && <label className="google-check">
            <input type="checkbox" checked={allowAllDay} required onChange={(e) => setAllowAllDay(e.target.checked)} />
            Enviar itens sem horário como eventos de dia inteiro no Google.
          </label>}
          <div className="event-actions">
            <button className="secondary" type="button" onClick={() => modal.current?.close()}>Cancelar</button>
            <button className={operation.action === "delete" ? "danger" : "primary"} type="submit"
              disabled={requiresAllDay && !allowAllDay}>Confirmar no Google</button>
          </div>
        </form>}
      </dialog>
    </>
  );
}
