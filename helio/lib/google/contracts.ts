import { z } from "zod";
import { calendarDate } from "../dates/calendar-date";
import { eventSchema, type Appointment } from "../events/schema";
import { appointmentTitle } from "../events/appointments";

export const calendarId = z.string().min(1).max(1024);
export const bulkLimit = 20;
export const DEFAULT_GOOGLE_DURATION_MINUTES = 60;

export const calendarEntry = z.object({
  id: calendarId, summary: z.string().optional(), summaryOverride: z.string().optional(),
  primary: z.boolean().optional(), accessRole: z.enum(["freeBusyReader", "reader", "writer", "owner"]),
  deleted: z.boolean().optional(),
});
export type GoogleCalendar = z.infer<typeof calendarEntry>;

const googleDate = z.object({ date: calendarDate.optional(), dateTime: z.string().optional(), timeZone: z.string().optional() });
export const remoteEvent = z.object({
  id: z.string().min(1), etag: z.string().min(1).optional(), status: z.string().optional(),
  summary: z.string().optional(), description: z.string().optional(), location: z.string().optional(),
  start: googleDate.optional(), end: googleDate.optional(),
  extendedProperties: z.object({ private: z.record(z.string(), z.string()).optional() }).optional(),
});
export type GoogleEvent = z.infer<typeof remoteEvent>;
export type GoogleDisplayEvent = {
  id: string; title: string; start: string; end?: string; allDay: boolean;
  description?: string; location?: string; localId?: string; changed?: boolean;
};

export const rangeSchema = z.object({ calendarId, start: calendarDate, end: calendarDate });

export const syncInput = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("publish"), calendarId, events: z.array(eventSchema).min(1).max(bulkLimit),
    durationMinutes: z.number().int().min(5).max(720).optional(), allowDateOnlyDeadline: z.boolean(), allowUnknownAsAllDay: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("update"), event: eventSchema,
    durationMinutes: z.number().int().min(5).max(720).optional(), allowDateOnlyDeadline: z.boolean(), allowUnknownAsAllDay: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal("delete"), id: z.uuid() }),
]);

export function writable(calendar: GoogleCalendar) {
  return calendar.accessRole === "owner" || calendar.accessRole === "writer";
}

export type LinkStatus = Pick<import("./store").GoogleLink, "localId" | "calendarId" | "fingerprint">;
export type SyncResult = { id: string; ok: true; link?: LinkStatus } | { id: string; ok: false; error: string };

export function eventSnapshot(event: Appointment) {
  return JSON.stringify([appointmentTitle(event), event.description, event.location,
    event.date, event.kind, event.startTime, event.endTime, event.dueTime, event.timeZone]);
}

export function needsDuration(event: Appointment) {
  return (event.kind === "timed" && !event.endTime) || (event.kind === "deadline" && Boolean(event.dueTime));
}

export function dateOnlyDeadline(event: Appointment) {
  return event.kind === "deadline" && !event.dueTime;
}
