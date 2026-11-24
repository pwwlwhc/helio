import { z } from "zod";
import { GoogleIntegrationError } from "./config";
import { calendarEntry, remoteEvent, type GoogleCalendar, type GoogleEvent } from "./contracts";

export class CalendarClient {
  constructor(private token: string, private signal?: AbortSignal) {}

  private async call(path: string, method = "GET", data?: object, etag?: string) {
    let response: Response;
    try {
      response = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
        method, cache: "no-store", signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(9000)]) : AbortSignal.timeout(9000),
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(data ? { "Content-Type": "application/json" } : {}),
          ...(etag ? { "If-Match": etag } : {}),
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
    } catch {
      throw new GoogleIntegrationError(502, "Não foi possível falar com o Google Calendar. Tente novamente.");
    }
    if (!response.ok) {
      const messages: Record<number, string> = {
        401: "O acesso Google expirou. Conecte novamente.",
        403: "O Google não autorizou esta operação nesse calendário.",
        404: "O evento ou calendário não foi encontrado no Google.",
        409: "Já existe um evento com esse identificador.",
        410: "O evento foi removido do Google.",
        412: "O evento mudou no Google. Confira a versão externa antes de continuar.",
        429: "O Google limitou as requisições. Aguarde e tente novamente.",
      };
      throw new GoogleIntegrationError(response.status < 500 ? response.status : 502,
        messages[response.status] ?? "O Google Calendar não concluiu a operação.");
    }
    return response.status === 204 ? null : response.json();
  }

  private async pages<Schema extends z.ZodType>(path: string, params: Record<string, string>, item: Schema) {
    const result: z.output<Schema>[] = [];
    const schema = z.object({ items: z.array(item).optional(), nextPageToken: z.string().optional() });
    let pageToken: string | undefined;
    for (let page = 0; page < 20; page++) {
      const query = new URLSearchParams(params);
      if (pageToken) query.set("pageToken", pageToken);
      const data = schema.parse(await this.call(`${path}?${query}`));
      result.push(...data.items ?? []);
      pageToken = data.nextPageToken;
      if (!pageToken) return result;
    }
    throw new GoogleIntegrationError(502, "O Google retornou muitas páginas. Diminua o intervalo consultado.");
  }

  calendars(): Promise<GoogleCalendar[]> {
    return this.pages("/users/me/calendarList", { maxResults: "250" }, calendarEntry)
      .then((items) => items.filter((item) => !item.deleted && item.accessRole !== "freeBusyReader"));
  }

  events(id: string, range: { timeMin: string; timeMax: string }): Promise<GoogleEvent[]> {
    return this.pages(this.eventPath(id), { ...range, singleEvents: "true", showDeleted: "false",
      maxResults: "250", orderBy: "startTime" }, remoteEvent);
  }

  async event(id: string, eventId: string) {
    return remoteEvent.parse(await this.call(this.eventPath(id, eventId)));
  }

  async create(id: string, data: object) {
    return remoteEvent.parse(await this.call(`${this.eventPath(id)}?sendUpdates=none`, "POST", data));
  }

  async update(id: string, eventId: string, data: object, etag: string) {
    return remoteEvent.parse(await this.call(`${this.eventPath(id, eventId)}?sendUpdates=none`, "PATCH", data, etag));
  }

  async remove(id: string, eventId: string, etag: string) {
    await this.call(`${this.eventPath(id, eventId)}?sendUpdates=none`, "DELETE", undefined, etag);
  }

  private eventPath(id: string, eventId?: string) {
    return `/calendars/${encodeURIComponent(id)}/events${eventId ? `/${encodeURIComponent(eventId)}` : ""}`;
  }
}
