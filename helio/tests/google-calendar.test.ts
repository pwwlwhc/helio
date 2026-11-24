import { createHash } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as connection } from "../app/api/calendar/calendars/route";
import { POST as syncRequest } from "../app/api/calendar/sync/route";
import { CalendarClient } from "../lib/google/calendar";
import { googleConfig, GoogleIntegrationError, type GoogleConfig } from "../lib/google/config";
import type { GoogleEvent } from "../lib/google/contracts";
import { displayGoogle, googlePayload, googleRange } from "../lib/google/mapper";
import { currentSession, exchangeCode, login, verifyState } from "../lib/google/oauth";
import { GoogleStore, seal, unseal } from "../lib/google/store";
import { publish, remove, stableEventId, update } from "../lib/google/sync";
import type { Appointment } from "../lib/events/schema";

const config: GoogleConfig = {
  clientId: "test-client", clientSecret: "test-secret", key: Buffer.alloc(32, 1),
  origin: "http://localhost:3000", redirect: "http://localhost:3000/api/auth/google/callback",
};
const subject = "subject-a";
const creds = { subject, email: "test@example.test", accessToken: "access", refreshToken: "refresh", accessExpiry: 0 };
const event: Appointment = {
  id: "dbb23d4d-075c-4637-b377-381be7df1810", title: "Prova 1", subjectCode: "ALG", description: "Somente reposição",
  category: "exam", location: "Sala A", source: "Trecho privado do documento", ambiguity: null,
  date: "2026-12-31", timeZone: "America/Sao_Paulo", kind: "timed", startTime: "22:30",
  endTime: "23:30", dueTime: null, status: "confirmed",
};
const options = { allowDateOnlyDeadline: false };
let store: GoogleStore;

beforeEach(() => { store = new GoogleStore("memory"); });
afterEach(() => { store.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("OAuth e sessão", () => {
  it("gera o PKCE S256, vincula state ao navegador e consome uma única vez", () => {
    const { state, url } = login(store, config);
    const params = new URL(url).searchParams;
    expect(params.get("state")).toBe(state);
    expect(params.get("access_type")).toBe("offline");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(() => verifyState(store, config, state, "x".repeat(43))).toThrow(/inválida/);
    const { verifier } = verifyState(store, config, state, state);
    expect(params.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(() => verifyState(store, config, state, state)).toThrow(/já foi usada/);
  });

  it("troca o código usando o verificador e valida a identidade junto à biblioteca oficial", async () => {
    const token = vi.spyOn(OAuth2Client.prototype, "getToken").mockResolvedValue({
      tokens: { access_token: "access", refresh_token: "refresh", id_token: "identity", expiry_date: 456 },
      res: null,
    } as never);
    const verify = vi.spyOn(OAuth2Client.prototype, "verifyIdToken").mockResolvedValue({
      getPayload: () => ({ sub: subject, email: creds.email, email_verified: true }),
    } as never);
    await expect(exchangeCode(config, "code", "verifier")).resolves.toMatchObject({ subject, refreshToken: "refresh" });
    expect(token).toHaveBeenCalledWith({ code: "code", codeVerifier: "verifier" });
    expect(verify).toHaveBeenCalledWith({ idToken: "identity", audience: config.clientId });
  });

  it("criptografa credenciais, expira sessões e isola os cookies", () => {
    const token = store.createSession(creds, 1200, config.key);
    expect(store.readSession(token, config.key, 1000)).toEqual(creds);
    expect(store.readSession(token, config.key, 1200)).toBeNull();
    expect(store.readSession("outro", config.key, 1000)).toBeNull();
    const sealed = seal(creds, config.key, "session");
    expect(sealed).not.toContain(creds.refreshToken);
    expect(() => unseal(sealed, config.key, "outra sessão")).toThrow();
    expect(() => unseal(sealed, Buffer.alloc(32, 2), "session")).toThrow();
  });

  it("renova tokens e invalida a sessão quando o Google revoga o acesso", async () => {
    const token = store.createSession(creds, Date.now() + 3600_000, config.key);
    const refresh = vi.spyOn(OAuth2Client.prototype, "refreshAccessToken").mockResolvedValue({
      credentials: { access_token: "fresh", expiry_date: Date.now() + 3600_000 }, res: null,
    } as never);
    await expect(currentSession(store, config, token)).resolves.toMatchObject({ accessToken: "fresh", refreshToken: "refresh" });
    expect(store.readSession(token, config.key)?.accessToken).toBe("fresh");
    store.updateSession(token, creds, config.key);
    refresh.mockRejectedValue({ response: { data: { error: "invalid_grant" } } });
    await expect(currentSession(store, config, token)).rejects.toMatchObject({ status: 401 });
    expect(store.readSession(token, config.key)).toBeNull();
  });

  it("sem credenciais Google retorna desconectado e mantém operação local", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    expect(googleConfig()).toBeNull();
    expect(await (await connection()).json()).toEqual({ configured: false, connected: false });
  });

  it("rejeita uma mutação de outra origem antes de acessar a conta", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", config.clientId);
    vi.stubEnv("GOOGLE_CLIENT_SECRET", config.clientSecret);
    vi.stubEnv("GOOGLE_SESSION_SECRET", config.key.toString("hex"));
    vi.stubEnv("GOOGLE_REDIRECT_URI", config.redirect);
    vi.stubEnv("APP_URL", config.origin);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const response = await syncRequest(new Request(config.origin + "/api/calendar/sync", {
      method: "POST", headers: { Origin: "http://outro.test", "Content-Type": "application/json" }, body: "{}",
    }));
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("formato Calendar", () => {
  it("transforma horário civil em instante, preserva fuso, tag, condições e evita enviar evidências", () => {
    const payload = googlePayload(event, options);
    expect(payload).toEqual({
      summary: "ALG - Prova 1", description: "Somente reposição", location: "Sala A",
      start: { dateTime: "2027-01-01T01:30:00Z", timeZone: "America/Sao_Paulo" },
      end: { dateTime: "2027-01-01T02:30:00Z", timeZone: "America/Sao_Paulo" },
    });
    expect(displayGoogle({ id: "remote", ...payload }, "America/Sao_Paulo")?.start).toMatch(/^2026-12-31T22:30/);
    expect(googleRange("2026-12-01", "2027-01-01", "America/Sao_Paulo")).toEqual({
      timeMin: "2026-12-01T03:00:00Z", timeMax: "2027-01-01T03:00:00Z",
    });
  });

  it("usa 60 minutos como padrão e fim exclusivo em eventos de dia inteiro", () => {
    expect(googlePayload({ ...event, endTime: null }, options).end.dateTime).toBe("2027-01-01T02:30:00Z");
    const timed = googlePayload({ ...event, endTime: null }, { ...options, durationMinutes: 120 });
    expect(timed.end.dateTime).toBe("2027-01-01T03:30:00Z");
    const deadline = { ...event, kind: "deadline" as const, startTime: null, endTime: null };
    expect(() => googlePayload(deadline, options)).toThrow(/dia inteiro/);
    expect(googlePayload(deadline, { allowDateOnlyDeadline: true }).end.date).toBe("2027-01-01");
    const undatedTime = { ...deadline, kind: "unknown" as const };
    expect(() => googlePayload(undatedTime, options)).toThrow(/Defina um horário/);
    expect(googlePayload(undatedTime, { ...options, allowUnknownAsAllDay: true })).toMatchObject({
      start: { date: "2026-12-31" }, end: { date: "2027-01-01" },
    });
  });

  it("rejeita hora ambígua e exclui cancelados da agenda", () => {
    expect(() => googlePayload({ ...event, date: "2026-11-01", startTime: "01:30", endTime: "02:30",
      timeZone: "America/New_York" }, options)).toThrow(/ambíguo/);
    expect(displayGoogle({ id: "gone", status: "cancelled" }, "America/Sao_Paulo")).toBeNull();
  });

  it("pagina ocorrências no intervalo e envia If-Match nas mutações", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ items: [{ id: "one" }], nextPageToken: "next" }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: "two" }] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    const api = new CalendarClient("fake");
    expect((await api.events("agenda@exemplo.test", { timeMin: "start", timeMax: "end" })).map(({ id }) => id)).toEqual(["one", "two"]);
    expect(String(fetch.mock.calls[0][0])).toContain("singleEvents=true");
    expect(String(fetch.mock.calls[1][0])).toContain("pageToken=next");
    await api.remove("agenda@exemplo.test", "two", '"v2"');
    expect(fetch.mock.calls[2][1]?.headers).toMatchObject({ "If-Match": '"v2"' });
  });
});

function fakeCalendar() {
  const remote = new Map<string, GoogleEvent>();
  return {
    remote,
    event: vi.fn(async (_calendar: string, id: string) => {
      const found = remote.get(id);
      if (!found) throw new GoogleIntegrationError(404, "ausente");
      return found;
    }),
    create: vi.fn(async (_calendar: string, body: object) => {
      const data = body as GoogleEvent;
      if (remote.has(data.id)) throw new GoogleIntegrationError(409, "duplicado");
      const created = { ...data, etag: '"v1"' };
      remote.set(data.id, created);
      return created;
    }),
    update: vi.fn(async (_calendar: string, id: string, payload: object, etag: string) => {
      expect(remote.get(id)?.etag).toBe(etag);
      const value = { ...payload, id, etag: '"v2"' } as GoogleEvent;
      remote.set(id, value);
      return value;
    }),
    remove: vi.fn(async (_calendar: string, id: string, etag: string) => {
      expect(remote.get(id)?.etag).toBe(etag);
      remote.delete(id);
    }),
  };
}

describe("idempotência e sincronização", () => {
  it("recupera criação com resposta perdida e não cria novamente após recarregar", async () => {
    const api = fakeCalendar();
    const original = api.create.getMockImplementation()!;
    api.create.mockImplementationOnce(async (...args) => {
      await original(...args);
      throw new GoogleIntegrationError(502, "falha simulada após criação");
    });
    await expect(publish(store, api, subject, "cal", event, options)).rejects.toMatchObject({ status: 502 });
    await expect(publish(store, api, subject, "cal", event, options)).resolves.toMatchObject({ localId: event.id });
    await publish(store, api, subject, "cal", event, options);
    expect(api.remote.size).toBe(1);
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(api.remote.has(stableEventId(subject, "cal", event.id))).toBe(true);
  });

  it("preserva sucesso parcial e isola associações entre contas e calendários", async () => {
    const api = fakeCalendar();
    await publish(store, api, subject, "cal", event, options);
    const another = { ...event, id: crypto.randomUUID(), status: "pending" as const };
    await expect(publish(store, api, subject, "cal", another, options)).rejects.toMatchObject({ status: 400 });
    expect(store.links(subject)).toHaveLength(1);
    await expect(update(store, api, "subject-b", event, options)).rejects.toMatchObject({ status: 404 });
    await expect(publish(store, api, subject, "outro", event, options)).rejects.toMatchObject({ status: 409 });
    expect(store.links("subject-b")).toHaveLength(0);
  });

  it("atualiza e exclui somente vínculos gerenciados e pode publicar de novo após exclusão", async () => {
    const api = fakeCalendar();
    await publish(store, api, subject, "cal", event, options);
    const id = stableEventId(subject, "cal", event.id);
    await update(store, api, subject, { ...event, title: "Reagendado" }, options);
    expect(api.remote.get(id)?.summary).toBe("ALG - Reagendado");
    await remove(store, api, subject, event.id);
    expect(store.link(subject, event.id)).toBeUndefined();
    await publish(store, api, subject, "cal", event, options);
    expect(api.remote.has(stableEventId(subject, "cal", event.id, 1))).toBe(true);
  });

  it("bloqueia edição e exclusão diante de modificações externas e IDs não verificados", async () => {
    const api = fakeCalendar();
    await publish(store, api, subject, "cal", event, options);
    const id = stableEventId(subject, "cal", event.id);
    api.remote.set(id, { ...api.remote.get(id)!, summary: "Mudou no Google", etag: '"externo"' });
    await expect(update(store, api, subject, event, options)).rejects.toMatchObject({ status: 412 });
    await expect(remove(store, api, subject, event.id)).rejects.toMatchObject({ status: 412 });
    api.remote.set(id, { ...api.remote.get(id)!, extendedProperties: undefined });
    await expect(remove(store, api, subject, event.id)).rejects.toMatchObject({ status: 409 });
    expect(api.update).not.toHaveBeenCalled();
    expect(api.remove).not.toHaveBeenCalled();
  });
});
