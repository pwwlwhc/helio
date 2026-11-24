import { Temporal } from "@js-temporal/polyfill";
import { CalendarClient } from "../google/calendar";
import { googleConfig } from "../google/config";
import { displayGoogle, googleRange } from "../google/mapper";
import { currentSession } from "../google/oauth";
import { GoogleStore } from "../google/store";
import type { Appointment } from "../events/schema";
import { dateSpan, mergeAgenda } from "./agenda";

export function connectedSubject(token?: string) {
  const config = googleConfig();
  if (!token || !config) return undefined;
  const store = new GoogleStore();
  try { return store.readSession(token, config.key)?.subject; }
  finally { store.close(); }
}

export function agendaLoader(local: Appointment[], timeZone: string, token?: string, calendarId?: string,
  openStore = () => new GoogleStore()) {
  const cache = new Map<string, ReturnType<typeof load>>();
  async function load(start: string, end: string, signal?: AbortSignal) {
    dateSpan(start, end);
    const config = googleConfig();
    const after = Temporal.PlainDate.from(end).add({ days: 1 }).toString();
    function inRange(items: ReturnType<typeof mergeAgenda>) {
      return items.filter((item) => item.date <= end && (item.date >= start || (item.end && item.end > `${start}T00:00:00`)));
    }
    const fallback = (note: string) => ({ items: inRange(mergeAgenda(local, [], new Set(), timeZone)), note });
    if (!config || !token) return fallback("Google Calendar desconectado. Resultados locais apenas.");
    const store = openStore();
    try {
      const session = await currentSession(store, config, token);
      signal?.throwIfAborted();
      const calendar = new CalendarClient(session.accessToken, signal);
      const choices = await calendar.calendars();
      const selected = calendarId ? choices.find((item) => item.id === calendarId) : choices.find((item) => item.primary) ?? choices[0];
      if (!selected) return fallback("Nenhum calendário Google autorizado para esta consulta. Resultados locais apenas.");
      const links = store.links(session.subject);
      const remoteKey = new Map(links.filter((item) => item.calendarId === selected.id).map((item) => [item.eventId, item.localId]));
      const range = googleRange(start, after, timeZone);
      const remote = (await calendar.events(selected.id, range)).flatMap((event) => {
        const display = displayGoogle(event, timeZone);
        if (!display) return [];
        const id = remoteKey.get(event.id);
        if (id && event.extendedProperties?.private?.helioId === id && event.extendedProperties.private.helio === "1") display.localId = id;
        return [display];
      });
      return { items: inRange(mergeAgenda(local, remote, new Set(links.map((item) => item.localId)), timeZone)),
        note: "Agenda local e calendário Google selecionado consultados." };
    } catch {
      return fallback("A consulta ao Google Calendar falhou ou expirou. Resultados locais apenas.");
    } finally { store.close(); }
  }
  return (start: string, end: string, signal?: AbortSignal) => {
    const key = `${start}/${end}`;
    let result = cache.get(key);
    if (!result) {
      result = load(start, end, signal);
      cache.set(key, result);
    }
    return result;
  };
}
