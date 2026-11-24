import type { EventInput } from "@fullcalendar/core";
import { clockTime, resolveDate } from "../dates/calendar-date";
import { categories, eventColors, eventSchema, maxEvents, subjectCodeSchema, type Appointment, type EventColor, type Extraction } from "./schema";

const categoryColors: Record<Appointment["category"], EventColor> = {
  exam: "terracotta", academic: "purple", class: "blue", meeting: "blue", personal: "pink",
  study: "green", deadline: "gold", other: "graphite",
};

export function appointmentColor(event: Appointment): EventColor {
  if (event.color) return event.color;
  if (!event.subjectCode) return categoryColors[event.category];
  const colors = Object.keys(eventColors) as EventColor[];
  const index = [...event.subjectCode].reduce((hash, character) =>
    (hash * 31 + character.charCodeAt(0)) % colors.length, 0);
  return colors[index];
}

export function calendarLegend(events: Appointment[]) {
  const items = new Map<string, { label: string; color: string; colorLabel: string }>();
  for (const event of events) {
    const label = event.subjectCode || categories[event.category];
    const { hex: color, label: colorLabel } = eventColors[appointmentColor(event)];
    items.set(`${label}:${color}`, { label, color, colorLabel });
  }
  return [...items.entries()].sort(([, first], [, second]) => first.label.localeCompare(second.label, "pt-BR"));
}

export function formatSubjectCode(value: string) {
  return value.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toUpperCase();
}

export function appointmentTitle(event: Appointment): string {
  const title = event.title.trim();
  return event.subjectCode && title ? `${event.subjectCode} - ${title}` : title;
}

function literalTextSource(input: string, source: string): string | undefined {
  if (!source) return undefined;
  if (input.includes(source)) return source;
  const words = source.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(words.join("\\s+"), "iu").exec(input)?.[0];
}

function normalizeClock(value: string | null): string | null {
  if (value === null) return null;
  const input = value.trim();
  const written = /^(\d{1,2})\s*h(?:r(?:s)?)?\s*([0-5]\d)?\.?$/i.exec(input)
    ?? /^(\d{1,2}):([0-5]\d)(?::00)?$/.exec(input);
  const candidate = written ? `${written[1].padStart(2, "0")}:${written[2] ?? "00"}` : input;
  return clockTime.safeParse(candidate).data ?? null;
}

export function normalizeExtraction(
  extraction: Extraction, input: string, today: string, timeZone: string,
  document?: { fileName: string; page: number | null; year?: number; semester?: "1" | "2"; subjectCode?: string },
): Appointment[] {
  if (extraction.events.length > maxEvents) throw new Error("invalid_output");

  return extraction.events.map((event) => {
    const proposedSource = event.source.trim();
    const literalSource = document
      ? (input.includes(proposedSource) && proposedSource ? proposedSource : undefined)
      : literalTextSource(input, proposedSource);
    const source = literalSource ?? proposedSource;
    const verified = literalSource !== undefined;
    if ((!verified && !document) || !event.title.trim() || event.title.length > 160) {
      throw new Error("invalid_output");
    }
    const reference = event.date;
    const year = reference?.year ?? document?.year;
    const date = !document
      ? reference && resolveDate(reference, today)
      : reference?.kind === "explicit" && year != null
        ? resolveDate({ ...reference, year }, today)
        : null;
    const yearConflict = document?.year && reference?.year != null && document.year !== reference.year;
    const semesterConflict = document?.semester && reference?.month &&
      (document.semester === "1" ? reference.month > 6 : reference.month <= 6);
    const startTime = normalizeClock(event.startTime);
    const endTime = normalizeClock(event.endTime);
    const dueTime = normalizeClock(event.dueTime);
    const badTime = (event.startTime !== null && startTime === null) ||
      (event.endTime !== null && endTime === null) || (event.dueTime !== null && dueTime === null);
    const ambiguity = [
      event.ambiguity?.trim(),
      document && !verified ? "O trecho proposto não foi localizado no texto extraído. Confira o documento." : null,
      document && reference?.kind === "explicit" && year == null ? "O documento não informa um ano de referência." : null,
      document && reference && reference.kind !== "explicit" ? "A data relativa precisa de uma referência no documento." : null,
      reference?.kind === "explicit" && !date && (!document || year != null) ? "A data informada é inválida ou contraditória." : null,
      !document && reference && reference.kind !== "explicit" && !date ? "A data informada é inválida ou contraditória." : null,
      yearConflict ? "O ano do documento diverge do ano de referência informado." : null,
      semesterConflict ? "O mês está fora do semestre informado. Confira se o calendário acadêmico prevê essa data." : null,
      badTime ? "Há um horário inválido na solicitação." : null,
    ].filter(Boolean).join(" ");

    const { subjectCode: suggestedCode, ...fields } = event;
    const subjectCode = document?.subjectCode ?? subjectCodeSchema.safeParse(formatSubjectCode(suggestedCode ?? "")).data;
    return {
      ...fields,
      title: event.title.trim(),
      ...(subjectCode ? { subjectCode } : {}),
      source,
      ...(document ? { documentSources: [{
        fileName: document.fileName, page: verified ? document.page : null, excerpt: source, verified,
      }] } : {}),
      id: crypto.randomUUID(),
      date,
      startTime,
      endTime,
      dueTime,
      ambiguity: ambiguity || null,
      timeZone,
      status: "pending",
    };
  });
}

export function confirmationIssues(event: Appointment): string[] {
  if (event.subjectCode !== undefined && !subjectCodeSchema.safeParse(event.subjectCode).success) {
    return ["Comece a tag com uma letra ou número e use até 16 letras, números ou hífens."];
  }
  const schema = eventSchema.safeParse(event);
  if (!schema.success) return ["Confira os formatos de data e horário."];
  const issues: string[] = [];
  if (!event.title.trim() || event.title.length > 160) issues.push("Informe um título de até 160 caracteres.");
  if (!event.date) issues.push("Informe a data.");
  if (event.ambiguity) issues.push(event.ambiguity);
  if (event.kind === "timed" && !event.startTime) issues.push("Informe o horário de início.");
  if (event.kind === "timed" && event.startTime && event.endTime && event.endTime <= event.startTime) {
    issues.push("O fim deve ser depois do início, no mesmo dia.");
  }
  if ((event.kind !== "timed" && (event.startTime || event.endTime)) ||
      (event.kind !== "deadline" && event.dueTime)) {
    issues.push("Os horários precisam corresponder ao tipo de compromisso.");
  }
  return issues;
}

function comparableText(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function distinctDocumentRows(first: Appointment, second: Appointment): boolean {
  return Boolean(first.documentSources?.some((left) => left.verified && left.line !== undefined &&
    second.documentSources?.some((right) => right.verified && right.line !== undefined &&
      left.fileName === right.fileName && left.page === right.page && left.line !== right.line)));
}

export function sameDocumentAppointment(first: Appointment, second: Appointment): boolean {
  if (distinctDocumentRows(first, second) || first.date !== second.date || first.kind !== second.kind || first.timeZone !== second.timeZone ||
      first.startTime !== second.startTime || first.dueTime !== second.dueTime ||
      (first.endTime && second.endTime && first.endTime !== second.endTime) ||
      (first.location && second.location && comparableText(first.location) !== comparableText(second.location))) {
    return false;
  }

  const a = comparableText(first.title);
  const b = comparableText(second.title);
  const titlesMatch = a === b || (
    a.length >= 5 && b.length >= 5 &&
    JSON.stringify(a.match(/\d+/g)) === JSON.stringify(b.match(/\d+/g)) &&
    (` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `))
  );
  if (!titlesMatch) return false;

  return Boolean(first.documentSources?.some((left) => left.verified &&
    second.documentSources?.some((right) => {
      if (!right.verified || left.fileName !== right.fileName) return false;
      const excerptA = comparableText(left.excerpt);
      const excerptB = comparableText(right.excerpt);
      if (!excerptA || !excerptB) return false;
      if (excerptA === excerptB) return first.date !== null || left.page === right.page;
      return left.page === right.page && Math.min(excerptA.length, excerptB.length) >= 12 &&
        (` ${excerptA} `.includes(` ${excerptB} `) || ` ${excerptB} `.includes(` ${excerptA} `));
    })));
}

export function duplicateOf(event: Appointment, confirmed: Appointment[]): boolean {
  const normalize = (value: string | null) => (value ?? "").normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
  const key = (item: Appointment) => JSON.stringify([
    normalize(item.title), item.subjectCode, item.date, item.startTime, item.endTime, item.dueTime, item.kind,
    item.timeZone, item.category, normalize(item.location), normalize(item.description),
  ]);
  return confirmed.some((item) => item.id !== event.id && !distinctDocumentRows(event, item) && (key(item) === key(event) || sameDocumentAppointment(event, item)));
}

export function calendarEvent(event: Appointment): EventInput {
  const time = event.kind === "deadline" ? event.dueTime : event.startTime;
  return {
    id: event.id,
    title: appointmentTitle(event),
    start: time ? `${event.date}T${time}:00` : event.date ?? undefined,
    end: event.kind === "timed" && event.endTime ? `${event.date}T${event.endTime}:00` : undefined,
    allDay: !time,
    color: eventColors[appointmentColor(event)].hex,
  };
}
