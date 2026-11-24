import { defaultTimeZone } from "@/lib/dates/calendar-date";
import { GoogleIntegrationError } from "@/lib/google/config";
import { rangeSchema } from "@/lib/google/contracts";
import { json, parse, withGoogle } from "@/lib/google/handlers";
import { displayGoogle, googleRange } from "@/lib/google/mapper";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return withGoogle(async ({ api, store, subject }) => {
    const range = parse(rangeSchema, Object.fromEntries(new URL(request.url).searchParams));
    const timeZone = process.env.APP_TIMEZONE || defaultTimeZone;
    const interval = googleRange(range.start, range.end, timeZone);
    const calendars = await api.calendars();
    if (!calendars.some((calendar) => calendar.id === range.calendarId)) {
      throw new GoogleIntegrationError(403, "Selecione um calendário autorizado.");
    }
    const links = new Map(store.links(subject).filter((link) => link.calendarId === range.calendarId).map((link) => [link.eventId, link]));
    const events = (await api.events(range.calendarId, interval)).flatMap((event) => {
      const display = displayGoogle(event, timeZone);
      if (!display) return [];
      const link = links.get(event.id);
      const meta = event.extendedProperties?.private;
      if (link && meta?.helio === "1" && meta.helioId === link.localId) {
        display.localId = link.localId;
        display.changed = Boolean(link.etag && link.etag !== event.etag);
      }
      return [display];
    });
    return json({ events });
  });
}
