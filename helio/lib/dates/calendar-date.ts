import { z } from "zod";

export const defaultTimeZone = "America/Sao_Paulo";
export const calendarDate = z.iso.date();
export const clockTime = z.iso.time({ precision: -1 });

export function dateInZone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const referenceKinds = ["explicit", "today", "tomorrow", "weekday", "next_weekday"] as const;

export const dateReference = z.strictObject({
  kind: z.enum(referenceKinds),
  year: z.number().int().nullable(),
  month: z.number().int().nullable(),
  day: z.number().int().nullable(),
  weekday: z.number().int().nullable(),
});

function shift(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function resolveDate(reference: z.infer<typeof dateReference>, today: string): string | null {
  const { kind, year, month, day, weekday } = reference;
  if (kind === "explicit") {
    if (month === null || day === null || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const currentYear = Number(today.slice(0, 4));
    const format = (value: number) => `${value}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const current = format(year ?? currentYear);
    const candidate = year === null && current < today ? format(currentYear + 1) : current;
    if (!calendarDate.safeParse(candidate).success) return null;
    if (weekday !== null && new Date(`${candidate}T00:00:00Z`).getUTCDay() !== weekday) return null;
    return candidate;
  }

  if (year !== null || month !== null || day !== null) return null;
  if (kind === "today" || kind === "tomorrow") {
    return weekday === null ? shift(today, kind === "today" ? 0 : 1) : null;
  }
  if (weekday === null || weekday < 0 || weekday > 6) return null;

  const current = new Date(`${today}T00:00:00Z`).getUTCDay();
  const offset = (weekday - current + 7) % 7;
  return shift(today, kind === "next_weekday" && offset === 0 ? 7 : offset);
}
