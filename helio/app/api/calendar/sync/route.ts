import { GoogleIntegrationError, requireGoogleConfig } from "@/lib/google/config";
import { syncInput, writable, type SyncResult } from "@/lib/google/contracts";
import { googleError, json, parse, readMutation, requireSameOrigin, withGoogle } from "@/lib/google/handlers";
import { publish, remove, update } from "@/lib/google/sync";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const config = requireGoogleConfig();
    requireSameOrigin(request, config.origin);
    const input = parse(syncInput, await readMutation(request));
    return await withGoogle(async ({ api, store, subject }) => {
      const calendars = await api.calendars();
      function requireWritable(id: string | undefined) {
        if (!id || !calendars.some((calendar) => calendar.id === id && writable(calendar))) {
          throw new GoogleIntegrationError(403, "Selecione um calendário com permissão de escrita.");
        }
      }
      if (input.action === "publish") {
        requireWritable(input.calendarId);
        const results: SyncResult[] = [];
        for (const event of new Map(input.events.map((item) => [item.id, item])).values()) {
          if (request.signal.aborted) break;
          try {
            const link = await publish(store, api, subject, input.calendarId, event, input);
            results.push({ id: event.id, ok: true, link });
          } catch (error) {
            if (error instanceof GoogleIntegrationError && error.status === 401) throw error;
            results.push({ id: event.id, ok: false,
              error: error instanceof GoogleIntegrationError ? error.message : "O envio falhou. Tente novamente." });
          }
        }
        return json({ results });
      }
      const id = input.action === "update" ? input.event.id : input.id;
      requireWritable(store.link(subject, id)?.calendarId);
      if (input.action === "update") {
        const link = await update(store, api, subject, input.event, input);
        return json({ results: [{ id, ok: true, link }] satisfies SyncResult[] });
      }
      await remove(store, api, subject, id);
      return json({ results: [{ id, ok: true }] satisfies SyncResult[] });
    });
  } catch (error) {
    return googleError(error);
  }
}
