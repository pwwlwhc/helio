import { Temporal } from "@js-temporal/polyfill";
import { appointmentTitle, confirmationIssues } from "../events/appointments";
import type { Appointment } from "../events/schema";
import { GoogleIntegrationError } from "./config";
import { dateOnlyDeadline, DEFAULT_GOOGLE_DURATION_MINUTES, type GoogleDisplayEvent, type GoogleEvent } from "./contracts";

type DateOptions = { durationMinutes?: number; allowDateOnlyDeadline: boolean; allowUnknownAsAllDay?: boolean };

function zoned(date: string, time: string, timeZone: string) {
  return Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(timeZone, { disambiguation: "reject" });
}

export function googlePayload(event: Appointment, options: DateOptions) {
  if (event.status !== "confirmed" || !event.date || confirmationIssues(event).length) {
    throw new GoogleIntegrationError(400, "Revise e confirme o compromisso no Hélio antes de enviar.");
  }
  if (event.kind === "unknown" && !options.allowUnknownAsAllDay) {
    throw new GoogleIntegrationError(400, "Defina um horário ou confirme o envio como Dia inteiro.");
  }
  if (dateOnlyDeadline(event) && !options.allowDateOnlyDeadline) {
    throw new GoogleIntegrationError(400, "Confirme que prazos sem horário podem aparecer como eventos de dia inteiro.");
  }
  const fields = { summary: appointmentTitle(event), description: event.description ?? "", location: event.location ?? "" };
  if (event.kind === "all_day" || event.kind === "unknown" || dateOnlyDeadline(event)) {
    return { ...fields, start: { date: event.date }, end: { date: Temporal.PlainDate.from(event.date).add({ days: 1 }).toString() } };
  }
  try {
    const start = zoned(event.date, (event.kind === "deadline" ? event.dueTime : event.startTime)!, event.timeZone);
    const end = event.kind === "timed" && event.endTime
      ? zoned(event.date, event.endTime, event.timeZone)
      : start.add({ minutes: options.durationMinutes ?? DEFAULT_GOOGLE_DURATION_MINUTES });
    if (Temporal.ZonedDateTime.compare(start, end) >= 0) throw new RangeError();
    return { ...fields, start: { dateTime: start.toInstant().toString(), timeZone: event.timeZone },
      end: { dateTime: end.toInstant().toString(), timeZone: event.timeZone } };
  } catch {
    throw new GoogleIntegrationError(400, "Confira os horários e o fuso. O horário pode ser inexistente ou ambíguo.");
  }
}

function localDateTime(value: NonNullable<GoogleEvent["start"]>, timeZone: string) {
  if (!value.dateTime) return value.date;
  try {
    let instant;
    try {
      instant = Temporal.Instant.from(value.dateTime);
    } catch {
      instant = Temporal.PlainDateTime.from(value.dateTime).toZonedDateTime(value.timeZone || timeZone).toInstant();
    }
    return instant.toZonedDateTimeISO(timeZone).toPlainDateTime().toString();
  } catch {
    return undefined;
  }
}

export function displayGoogle(event: GoogleEvent, timeZone: string): GoogleDisplayEvent | null {
  if (event.status === "cancelled" || !event.start) return null;
  const start = localDateTime(event.start, timeZone);
  if (!start) return null;
  return { id: event.id, title: event.summary || "Compromisso do Google", start,
    end: event.end && localDateTime(event.end, timeZone), allDay: Boolean(event.start.date),
    description: event.description, location: event.location };
}

export function googleRange(start: string, end: string, timeZone: string) {
  const first = Temporal.PlainDate.from(start);
  const last = Temporal.PlainDate.from(end);
  const days = first.until(last).days;
  if (days < 1 || days > 62) throw new GoogleIntegrationError(400, "Intervalo de calendário inválido.");
  return { timeMin: first.toZonedDateTime(timeZone).toInstant().toString(),
    timeMax: last.toZonedDateTime(timeZone).toInstant().toString() };
}
