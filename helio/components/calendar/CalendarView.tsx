"use client";

import { useEffect, useRef, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import ptBrLocale from "@fullcalendar/core/locales/pt-br";
import { brazilianHoliday } from "@/lib/dates/brazilian-holidays";
import { calendarEvent, calendarLegend } from "@/lib/events/appointments";
import type { useGoogleCalendar } from "@/components/integrations/useGoogleCalendar";
import type { GoogleDisplayEvent } from "@/lib/google/contracts";
import type { Appointment } from "@/lib/events/schema";

export default function CalendarView({
  google, events, today, focus, onSelect, onClear, storageError,
}: {
  google: ReturnType<typeof useGoogleCalendar>;
  events: Appointment[];
  today: string;
  focus: { date: string } | null;
  onSelect: (id: string) => void;
  onClear: () => boolean;
  storageError: string;
}) {
  const [external, setExternal] = useState<GoogleDisplayEvent | null>(null);
  const externalDialog = useRef<HTMLDialogElement>(null);
  const localById = new Map(events.map((event) => [event.id, event]));
  const visibleRemoteLinks = new Set(google.remoteEvents.flatMap((item) => item.localId ? [item.localId] : []));
  const localEvents = events.filter((event) => !visibleRemoteLinks.has(event.id)).map((event) => ({
    ...calendarEvent(event), extendedProps: { origin: google.linkMap.get(event.id)?.fingerprint ? "linked" : "local" },
  }));
  const googleEvents = google.remoteEvents.map((event) => {
    const local = event.localId ? localById.get(event.localId) : undefined;
    return {
      id: `google:${event.id}`, title: event.title, start: event.start, end: event.end, allDay: event.allDay,
      color: local ? calendarEvent(local).color : event.localId ? "#346952" : "#365e83",
      extendedProps: { origin: event.localId ? "linked" : "google" },
    };
  });

  function select(id: string) {
    if (!id.startsWith("google:")) {
      onSelect(id);
      return;
    }
    const item = google.remoteEvents.find((event) => `google:${event.id}` === id);
    if (!item) return;
    if (item.localId && localById.has(item.localId)) {
      onSelect(item.localId);
      return;
    }
    setExternal(item);
    externalDialog.current?.showModal();
  }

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
      <dialog ref={externalDialog} aria-labelledby="external-event-title" onClose={() => setExternal(null)}>
        {external && <div className="google-confirm">
          <h2 id="external-event-title">{external.title}</h2>
          <p>{external.localId ? "Publicado pelo Hélio · Google Calendar" : "Google Calendar · Somente leitura"}</p>
          <p>{new Intl.DateTimeFormat("pt-BR", {
            dateStyle: "medium", ...(external.allDay ? {} : { timeStyle: "short" }), timeZone: "UTC",
          }).format(new Date(external.allDay ? external.start : `${external.start}Z`))}</p>
          {external.location && <p>{external.location}</p>}
          {external.description && <p className="google-description">{external.description}</p>}
          <button className="secondary" type="button" onClick={() => externalDialog.current?.close()}>Fechar</button>
        </div>}
      </dialog>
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
        dayCellClassNames={({ date, isOther }) => !isOther && brazilianHoliday(date) ? ["calendar-holiday"] : []}
        dayCellContent={({ date, dayNumberText }) => {
          const holiday = brazilianHoliday(date);
          return holiday ? <>
            <span className="calendar-holiday-label" title={holiday} aria-label={holiday}>Feriado</span>
            {dayNumberText}
          </> : dayNumberText;
        }}
        showNonCurrentDates={false}
        fixedWeekCount={false}
        height="auto"
        dayMaxEvents={3}
        eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        datesSet={({ startStr, endStr }) => google.setVisibleRange({ start: startStr.slice(0, 10), end: endStr.slice(0, 10) })}
        events={[...localEvents, ...googleEvents]}
        eventContent={({ event, timeText }) => (
          <div className="calendar-event-content" title={event.title}>
            {timeText && <div className="fc-event-time">
              <span className="calendar-event-dot" style={{ backgroundColor: event.backgroundColor }} aria-hidden="true" />
              {timeText}
            </div>}
            <div>{event.title}</div>
            {event.extendedProps.origin !== "local" && <small className="calendar-origin">
              {event.extendedProps.origin === "linked" ? "Sincronizado" : "Google"}
            </small>}
          </div>
        )}
        eventClick={({ event }) => select(event.id)}
        eventDidMount={({ el }) => {
          el.tabIndex = 0;
          el.setAttribute("role", "button");
          el.onkeydown = (key) => {
            if (key.key === "Enter" || key.key === " ") {
              key.preventDefault();
              el.click();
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
