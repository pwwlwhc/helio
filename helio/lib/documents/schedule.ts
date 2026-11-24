import type { Extraction } from "../events/schema";

const datedLine = /^(?:\|\s*)?(?:(?:\d{1,3}|[-–—])(?:\s*\|\s*|\s+))?(?:(?:segunda|terça|terca|quarta|quinta|sexta|sábado|sabado|domingo)(?:[- ]feira)?(?:\s*\|\s*|\s+))?(\d{1,2})[./-](\d{1,2})(?:[./-](\d{4}))?(?![\d/])\s*(.*)$/iu;

export function scheduleRows(text: string) {
  const lines = text.split("\n");
  const dated = lines.flatMap((text, index) => {
    const match = datedLine.exec(text.trim());
    return match ? [{
      text, line: index + 1, day: Number(match[1]), month: Number(match[2]),
      year: match[3] ? Number(match[3]) : null, activity: match[4].replace(/^[\s|:–—-]+/, "").trim(),
    }] : [];
  });
  const hasHeader = lines.some((line) => /\bdata\b.+\b(tópicos|conteúdo|atividade|atividades|assunto|descrição)\b/iu.test(line));
  const indexed = dated.some((row) => /^(?:\d+|[-–—])\s/.test(row.text.trim()) && /\bfeira\b/iu.test(row.text));
  if (dated.length < 2 || (!hasHeader && !indexed && !dated.some((row) => row.text.trim().startsWith("|")))) return null;
  return dated.filter((row) => /[\p{L}\p{N}]/u.test(row.activity));
}

export type ScheduleRow = NonNullable<ReturnType<typeof scheduleRows>>[number];
type ExtractedEvent = Extraction["events"][number];

function namedActivity(text: string): ExtractedEvent["category"] | undefined {
  if (/^(?:exame|avaliação|prova(?!\s+d[aeo]\s+(?:otimalidade|correção|existência)))\b/iu.test(text)) return "exam";
  if (/^(?:entrega|prazo)\b/iu.test(text)) return "deadline";
  if (/^(?:aula|revisão)\b/iu.test(text)) return "class";
  if (/^reunião\b/iu.test(text)) return "meeting";
  return undefined;
}

export function anchorScheduleEvent(event: ExtractedEvent, rows: ScheduleRow[]) {
  const source = event.source.trim();
  if (!source || !/[\p{L}]/u.test(source)) return null;
  const matches = rows.filter((row) => row.text.includes(source));
  if (matches.length !== 1) return null;
  const [row] = matches;
  const start = row.text.indexOf(source);
  const end = start + source.length;
  const activityStart = row.text.lastIndexOf(row.activity);
  if (activityStart < 0 || !/[\p{L}\p{N}]/u.test(row.text.slice(Math.max(start, activityStart), end))) return null;
  const date = event.date;
  if (date && (date.kind !== "explicit" || date.day !== row.day || date.month !== row.month ||
      (date.year !== null && row.year !== null && date.year !== row.year))) return null;

  const standaloneType = namedActivity(source);
  const primaryType = namedActivity(row.activity);
  const category = standaloneType ?? primaryType ?? event.category;
  const rowTimes = new Set([...row.activity.matchAll(/\b([01]?\d|2[0-3])\s*(?::([0-5]\d)|h([0-5]\d)?)\b/giu)]
    .map((match) => `${match[1].padStart(2, "0")}:${match[2] ?? match[3] ?? "00"}`));
  const supportedTime = (time: string | null) => time && rowTimes.has(time) ? time : null;
  const startTime = supportedTime(event.startTime);
  const allDay = event.kind === "all_day" && /\bdia inteiro\b/iu.test(row.activity);
  const kind = category === "deadline" ? "deadline" : startTime && event.kind === "timed" ? "timed"
    : allDay ? "all_day" : "unknown";
  const condition = /\b(?:somente|só|apenas)\s+(?:se|para)\b.+/iu.exec(row.activity)?.[0];
  const normalized: ExtractedEvent = {
    ...event,
    category,
    kind,
    startTime: kind === "timed" ? startTime : null,
    endTime: kind === "timed" ? supportedTime(event.endTime) : null,
    dueTime: kind === "deadline" ? supportedTime(event.dueTime) : null,
    date: { kind: "explicit" as const, day: row.day, month: row.month, year: row.year ?? date?.year ?? null, weekday: date?.weekday ?? null },
    description: condition && !event.description?.includes(condition)
      ? [event.description, condition].filter(Boolean).join("\n") : event.description,
  };
  return { event: normalized, row, standaloneType, start, end, rank: start <= activityStart ? source.length : 0 };
}
