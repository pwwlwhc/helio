import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import { calendarDate, clockTime } from "../dates/calendar-date";
import type { Appointment } from "../events/schema";

export const weekdayNames = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
export const weekday = (date: string) => Temporal.PlainDate.from(date).dayOfWeek % 7;
export const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

const day = z.number().int().min(0).max(6);
export const weeklyAnswer = z.strictObject({
  subject: z.string().nullable(),
  schedules: z.array(z.strictObject({ day, start: clockTime.nullable(), end: clockTime.nullable(),
    duration: z.number().int().min(1).max(720).nullable() })).max(7),
  from: calendarDate.nullable(), until: calendarDate.nullable(),
});
const weekdaySchedule = z.strictObject({ day, start: clockTime, end: clockTime }).refine((slot) => minutes(slot.end) > minutes(slot.start));
export const patternInput = z.strictObject({
  name: z.string().trim().min(1).max(160),
  code: z.string().trim().max(16),
  from: calendarDate,
  until: calendarDate,
  schedules: z.array(weekdaySchedule).min(1).max(7),
}).refine((pattern) => pattern.from <= pattern.until && new Set(pattern.schedules.map((item) => item.day)).size === pattern.schedules.length);

export type PatternInput = z.infer<typeof patternInput>;
export type SubjectPattern = PatternInput & { id: string; updated: number; durations: number[] };
export function editablePattern({ name, code, from, until, schedules }: SubjectPattern): PatternInput {
  return { name, code, from, until, schedules };
}

export type WeeklyAnswer = z.infer<typeof weeklyAnswer>;
type Slot = PatternInput["schedules"][number];

export function scheduleAnswer(answer: WeeklyAnswer, allowed: number[]) {
  if (!answer.schedules.length) return { slots: [], issue: "Qual é o horário de início e de término das aulas?" };
  const slots: Slot[] = [];
  const seen = new Set<number>();
  for (const item of answer.schedules) {
    const label = weekdayNames[item.day];
    if (!allowed.includes(item.day)) return { slots: [], issue: `Não encontrei aulas na ${label} neste grupo. Quais dias você quer indicar?` };
    if (seen.has(item.day)) return { slots: [], issue: `Apareceu mais de um horário para ${label}. Qual deles vale?` };
    const start = item.start;
    const endAt = start && item.duration !== null ? minutes(start) + item.duration : null;
    const computedEnd = endAt !== null && endAt < 1440
      ? `${String(Math.floor(endAt / 60)).padStart(2, "0")}:${String(endAt % 60).padStart(2, "0")}` : null;
    if (item.end && item.duration !== null && item.end !== computedEnd) {
      return { slots: [], issue: `O horário de término e a duração de ${label} divergem. Qual devo usar?` };
    }
    const end = item.end ?? computedEnd;
    if (!start || !end) return { slots: [], issue: start
      ? `Qual é a duração ou o horário de término da aula de ${label}?`
      : `Qual é o horário de início e de término da aula de ${label}?` };
    if (minutes(end) <= minutes(start)) return { slots: [], issue: `O término de ${label} precisa ser depois do início. Qual é o horário correto?` };
    slots.push({ day: item.day, start, end });
    seen.add(item.day);
  }
  if (answer.from && answer.until && answer.from > answer.until) {
    return { slots: [], issue: "As datas de validade estão invertidas. Qual é o período correto?" };
  }
  return { slots, issue: null, from: answer.from, until: answer.until };
}

export function regularOrRevision(event: Appointment) {
  if (event.category !== "class" || /\b(?:prova|exame|prazo|entrega|substitutiva)\b/i.test(event.title)) return null;
  return /\brevis[aã]o\b/i.test(event.title) ? "revision" : "regular";
}

export function scheduleGroups(events: Appointment[], fallback: string) {
  const groups = new Map<string, { name: string; code: string; events: Appointment[] }>();
  for (const event of events) {
    if (!regularOrRevision(event) || !event.date || event.status !== "pending") continue;
    const code = event.subjectCode ?? "";
    const key = code || fallback;
    const group = groups.get(key) ?? { name: fallback, code, events: [] };
    group.events.push(event);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([key, group]) => {
    const dates = group.events.flatMap((event) => event.date ? [event.date] : []).sort();
    const counts = new Map<number, number>();
    for (const event of group.events) if (event.date && regularOrRevision(event) === "regular") {
      const day = weekday(event.date);
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    return { ...group, key, from: dates[0], until: dates.at(-1)!,
      days: [...new Set(dates.map(weekday))], frequent: [...counts].sort((a, b) => b[1] - a[1]).filter(([, count]) => count >= 2),
      missing: group.events.filter((event) => needsSchedule(event)).length };
  });
}

function needsSchedule(event: Appointment) {
  return event.kind === "unknown" && !event.startTime && !event.endTime && !event.dueTime;
}

export function bulkSchedule(events: Appointment[], slots: Slot[], includeRevisions: boolean,
  period?: Pick<PatternInput, "from" | "until">) {
  const changed: Appointment[] = [];
  const exceptions = { explicit: 0, revision: 0, unmatched: 0, other: 0 };
  for (const event of events) {
    const type = regularOrRevision(event);
    if (event.status !== "pending" || !type || !event.date) { exceptions.other++; continue; }
    if (!needsSchedule(event)) { exceptions.explicit++; continue; }
    if (type === "revision" && !includeRevisions) { exceptions.revision++; continue; }
    const slot = slots.find((item) => item.day === weekday(event.date!));
    if (!slot || (period && (event.date < period.from || event.date > period.until))) { exceptions.unmatched++; continue; }
    changed.push({ ...event, kind: "timed", startTime: slot.start, endTime: slot.end });
  }
  return { changed, exceptions };
}
