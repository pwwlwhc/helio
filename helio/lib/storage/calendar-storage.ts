import { z } from "zod";
import { confirmationIssues } from "../events/appointments";
import { eventSchema, type Appointment } from "../events/schema";

export const calendarStorageKey = "helio:calendar:v1";

export function readCalendar(): Appointment[] {
  const raw = localStorage.getItem(calendarStorageKey);
  if (!raw) return [];
  const events = z.array(eventSchema).parse(JSON.parse(raw));
  if (events.some((event) => event.status !== "confirmed" || confirmationIssues(event).length)) {
    throw new Error("invalid_calendar");
  }
  return events;
}

export function writeCalendar(events: Appointment[]) {
  localStorage.setItem(calendarStorageKey, JSON.stringify(events));
}
