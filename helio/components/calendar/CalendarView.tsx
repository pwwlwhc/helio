"use client";

import { useEffect, useRef } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import ptBrLocale from "@fullcalendar/core/locales/pt-br";
import { calendarEvent, calendarLegend } from "@/lib/events/appointments";
import type { Appointment } from "@/lib/events/schema";

export default function CalendarView({
  events, today, focus, onSelect, onClear, storageError,
}: {
  events: Appointment[];
  today: string;
  focus: { date: string } | null;
  onSelect: (id: string) => void;
  onClear: () => boolean;
  storageError: string;
}) {
  const legend = calendarLegend(events);
  const calendar = useRef<FullCalendar>(null);
  const management = useRef<HTMLDetailsElement>(null);
  const clearDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() => calendar.current?.getApi().gotoDate(focus.date));
    return () => cancelAnimationFrame(frame);
  }, [focus]);

  return (
    <section className="calendar-panel" aria-labelledby="calendar-heading">
      <div className="calendar-heading">
        <h2 id="calendar-heading">Minha agenda</h2>
        <div className="calendar-heading-actions">
          <span>{events.length} {events.length === 1 ? "compromisso" : "compromissos"}</span>
          <details className="calendar-management" ref={management}>
            <summary>Gerenciar agenda</summary>
            <button className="danger" type="button" disabled={!events.length}
              onClick={() => clearDialog.current?.showModal()}>
              Limpar todos os compromissos
            </button>
          </details>
        </div>
      </div>
      <dialog ref={clearDialog} aria-labelledby="clear-calendar-heading" aria-describedby="clear-calendar-description">
        <h2 id="clear-calendar-heading">Limpar todos os compromissos?</h2>
        <p id="clear-calendar-description">
          {events.length === 1 ? "O compromisso salvo será removido" : `Os ${events.length} compromissos salvos serão removidos`}
          {" da agenda deste navegador."}
        </p>
        {storageError && <p role="alert">{storageError}</p>}
        <div className="event-actions">
          <button className="secondary" type="button" onClick={() => clearDialog.current?.close()}>Cancelar</button>
          <button className="danger" type="button" disabled={!events.length} onClick={() => {
            if (onClear()) {
              clearDialog.current?.close();
              if (management.current) management.current.open = false;
              management.current?.querySelector("summary")?.focus();
            }
          }}>Limpar agenda</button>
        </div>
      </dialog>
      <FullCalendar
        ref={calendar}
        plugins={[dayGridPlugin]}
        locale={ptBrLocale}
        initialDate={today}
        now={today}
        timeZone="UTC"
        initialView="dayGridMonth"
        headerToolbar={{ start: "title", center: "", end: "today prev,next" }}
        buttonText={{ today: "Hoje" }}
        titleFormat={{ month: "long", year: "numeric" }}
        dayHeaderFormat={{ weekday: "short" }}
        showNonCurrentDates={false}
        fixedWeekCount={false}
        height="auto"
        dayMaxEvents={3}
        eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        events={events.map(calendarEvent)}
        eventContent={({ event, timeText }) => (
          <div className="calendar-event-content" title={event.title}>
            {timeText && <div className="fc-event-time">
              <span className="calendar-event-dot" style={{ backgroundColor: event.backgroundColor }} aria-hidden="true" />
              {timeText}
            </div>}
            <div>{event.title}</div>
          </div>
        )}
        eventClick={({ event }) => onSelect(event.id)}
        eventDidMount={({ el, event }) => {
          el.tabIndex = 0;
          el.setAttribute("role", "button");
          el.onkeydown = (key) => {
            if (key.key === "Enter" || key.key === " ") {
              key.preventDefault();
              onSelect(event.id);
            }
          };
        }}
      />
      {legend.length > 0 && (
        <ul className="calendar-legend" aria-label="Legenda da agenda">
          {legend.map(([key, { label, color, colorLabel }]) => (
            <li key={key} title={colorLabel}>
              <span style={{ backgroundColor: color }} aria-hidden="true" />{label}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
