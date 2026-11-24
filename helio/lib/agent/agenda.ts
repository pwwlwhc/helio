import { Temporal } from "@js-temporal/polyfill";
import type { Appointment } from "../events/schema";
import { appointmentTitle } from "../events/appointments";
import type { GoogleDisplayEvent } from "../google/contracts";

export type AgendaItem = {
  id: string; title: string; start: string; end?: string; date: string;
  origin: "local" | "google" | "linked"; kind: Appointment["kind"];
  category?: Appointment["category"]; subject?: string; description?: string;
};
export function dateSpan(start: string, end: string) {
  const days = Temporal.PlainDate.from(start).until(Temporal.PlainDate.from(end)).days;
  if (days < 0 || days >= 32) throw new Error("Use um intervalo de até 32 dias, em ordem cronológica.");
  return Array.from({ length: days + 1 }, (_, offset) => Temporal.PlainDate.from(start).add({ days: offset }).toString());
}

export function mergeAgenda(local: Appointment[], remote: GoogleDisplayEvent[], linkedIds: Set<string>, timeZone: string): AgendaItem[] {
  const byId = new Map(local.map((item) => [item.id, item]));
  const shown = new Set(remote.flatMap((item) => item.localId ? [item.localId] : []));
  const midnightAfter = (date: string) => Temporal.PlainDate.from(date).add({ days: 1 }).toString();
  const civil = (date: string, time: string, zone: string) => {
    const wall = `${date}T${time}`;
    try {
      return Temporal.PlainDateTime.from(wall).toZonedDateTime(zone, { disambiguation: "reject" })
        .withTimeZone(timeZone).toPlainDateTime().toString();
    } catch {
      return undefined;
    }
  };
  return [
    ...local.flatMap((item): AgendaItem[] => {
      if (item.status !== "confirmed" || !item.date || shown.has(item.id)) return [];
      const time = item.kind === "deadline" ? item.dueTime : item.startTime;
      const start = time ? civil(item.date, time, item.timeZone) ?? item.date : item.date;
      const end = item.kind === "all_day" ? midnightAfter(item.date)
        : item.endTime ? civil(item.date, item.endTime, item.timeZone) : undefined;
      return [{ id: item.id, title: appointmentTitle(item), start, end, date: start.slice(0, 10),
        origin: linkedIds.has(item.id) ? "linked" : "local", category: item.category, subject: item.subjectCode, kind: item.kind,
        description: item.description?.slice(0, 180) }];
    }),
    ...remote.map((item): AgendaItem => {
      const localEvent = item.localId ? byId.get(item.localId) : undefined;
      return { id: item.localId || `google:${item.id}`, title: item.title, start: item.start, end: item.end,
        date: item.start.slice(0, 10), kind: localEvent?.kind === "deadline" ? "deadline" : item.allDay ? "all_day" : "timed",
        origin: item.localId ? "linked" : "google", category: localEvent?.category, subject: localEvent?.subjectCode,
        description: item.description?.slice(0, 180) };
    }),
  ].sort((first, second) => first.start.localeCompare(second.start));
}

const stamp = (value: string) => Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value.length === 16 ? `${value}:00Z` : `${value}Z`);
const iso = (value: number) => new Date(value).toISOString().slice(0, 16);
const mins = 60_000;

function occupied(items: AgendaItem[]) {
  return items.flatMap((item) => {
    if (item.kind === "deadline" || item.kind === "unknown" || !item.end) return [];
    const start = stamp(item.start);
    const end = stamp(item.end);
    return end > start ? [{ id: item.id, start, end }] : [];
  }).sort((a, b) => a.start - b.start);
}

export function conflicts(items: AgendaItem[]) {
  const intervals = occupied(items);
  const result: { first: string; second: string }[] = [];
  for (const [index, item] of intervals.entries()) {
    for (let other = index + 1; other < intervals.length && intervals[other].start < item.end; other++) {
      result.push({ first: item.id, second: intervals[other].id });
      if (result.length >= 30) return result;
    }
  }
  return result;
}

export function available(items: AgendaItem[], options: { start: string; end: string; duration: number;
  earliest: string; latest: string; days?: number[]; deadline?: string; notBefore?: string }, cap = 10) {
  const blocks = occupied(items);
  const slots: { start: string; end: string }[] = [];
  for (const date of dateSpan(options.start, options.end)) {
    if (options.days && !options.days.includes(Temporal.PlainDate.from(date).dayOfWeek % 7)) continue;
    const cutoff = Math.min(stamp(`${date}T${options.latest}`), options.deadline ? stamp(options.deadline) : Infinity);
    let cursor = Math.max(stamp(`${date}T${options.earliest}`), options.notBefore ? stamp(options.notBefore) : -Infinity);
    const duration = options.duration * mins;
    for (const block of [...blocks, { start: cutoff, end: cutoff }]) {
      const edge = Math.min(block.start, cutoff);
      while (cursor + duration <= edge && slots.length < cap) {
        slots.push({ start: iso(cursor), end: iso(cursor + duration) });
        cursor += duration;
      }
      cursor = Math.max(cursor, block.end);
      if (slots.length >= cap || cursor >= cutoff) break;
    }
    if (slots.length >= cap) break;
  }
  return { slots, uncertain: items.some((item) => item.kind === "unknown" || (item.kind === "timed" && !item.end)) };
}
