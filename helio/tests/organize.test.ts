import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/organize/route";
import { organize } from "../lib/ai/organize";
import { appointmentColor, calendarEvent, calendarLegend, confirmationIssues, duplicateOf } from "../lib/events/appointments";
import { eventSchema, extractionSchema, type Extraction } from "../lib/events/schema";
import { dateInZone, resolveDate } from "../lib/dates/calendar-date";

const now = new Date("2026-11-25T01:00:00Z");
const today = "2026-11-24";
const timeZone = "America/Sao_Paulo";
const baseDate = { kind: "explicit", month: 12, day: 10, year: null, weekday: null } as const;
const tomorrow = { kind: "tomorrow", month: null, day: null, year: null, weekday: null } as const;
const entry: Extraction["events"][number] = {
  title: "Reunião", subjectCode: null, description: null, category: "meeting", location: null, source: "Reunião amanhã às 10h",
  ambiguity: null, kind: "timed", date: tomorrow, startTime: "10:00", endTime: null, dueTime: null,
};

function extract(events: Extraction["events"], input = entry.source) {
  return organize(input, { now, timeZone, provider: { generate: async () => JSON.stringify({ events }) } });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("política de datas e revisão", () => {
  it("resolve hoje, amanhã e dias da semana no fuso da aplicação", () => {
    expect(dateInZone(now, timeZone)).toBe(today);
    expect(resolveDate({ ...tomorrow, kind: "today" }, today)).toBe(today);
    expect(resolveDate(tomorrow, today)).toBe("2026-11-25");
    expect(resolveDate({ ...tomorrow, kind: "next_weekday", weekday: 4 }, today)).toBe("2026-11-26");
    expect(resolveDate({ ...tomorrow, kind: "next_weekday", weekday: 2 }, today)).toBe("2026-12-01");
    expect(resolveDate({ ...tomorrow, kind: "weekday", weekday: 2 }, today)).toBe(today);
  });

  it("resolve datas sem ano e rejeita datas inexistentes e contraditórias", () => {
    expect(resolveDate(baseDate, today)).toBe("2026-12-10");
    expect(resolveDate({ ...baseDate, month: 1 }, today)).toBe("2027-01-10");
    expect(resolveDate({ ...baseDate, month: 2, day: 31 }, today)).toBeNull();
    expect(resolveDate({ ...baseDate, year: 2027, month: 2, day: 29 }, today)).toBeNull();
    expect(resolveDate({ ...baseDate, weekday: 3 }, today)).toBeNull();
  });

  it("aceita um convite informal com quinta, 19hrs e sem horário de término", async () => {
    const input = "cinema com yasmin quinta 19hrs";
    const [event] = await extract([{
      ...entry, title: "Cinema com Yasmin", category: "personal",
      source: "Cinema com Yasmin  quinta 19hrs", date: { ...tomorrow, kind: "weekday", weekday: 4 }, startTime: "19hrs",
    }], input);
    expect(event).toMatchObject({ date: "2026-11-26", startTime: "19:00", endTime: null, source: input });
    expect(confirmationIssues(event)).toEqual([]);
  });

  it("aceita horário a definir e bloqueia horários inválidos e ambiguidades", async () => {
    const [invalid, unknown, reversed, ambiguous] = await extract([
      { ...entry, startTime: "26:00" },
      { ...entry, startTime: null, kind: "unknown" },
      { ...entry, endTime: "09:00" },
      { ...entry, ambiguity: "Pode ser de manhã ou à noite." },
    ]);
    expect(invalid.startTime).toBeNull();
    expect(confirmationIssues(invalid)).toContain("Há um horário inválido na solicitação.");
    expect(confirmationIssues(unknown)).toEqual([]);
    expect(confirmationIssues({ ...unknown, date: null })).toContain("Informe a data.");
    expect(calendarEvent(unknown)).toMatchObject({
      start: "2026-11-25", allDay: true,
    });
    expect(confirmationIssues(reversed)).toContain("O fim deve ser depois do início, no mesmo dia.");
    expect(confirmationIssues(ambiguous)).toContain("Pode ser de manhã ou à noite.");
    expect(eventSchema.safeParse({ ...unknown, date: "2026-02-31" }).success).toBe(false);
  });

  it("mantém múltiplos compromissos e separa horários, prazos e dia inteiro", async () => {
    const source = "Entregar exercício amanhã";
    const [meeting, deadline, allDay] = await extract([
      entry,
      { ...entry, source, kind: "deadline", startTime: null, dueTime: "19:00" },
      { ...entry, source, kind: "all_day", startTime: null },
    ], `${entry.source} e ${source}`);
    expect(confirmationIssues(meeting)).toEqual([]);
    expect(confirmationIssues(deadline)).toEqual([]);
    expect(calendarEvent(meeting)).toMatchObject({ start: "2026-11-25T10:00:00", allDay: false });
    expect(calendarEvent(deadline)).toMatchObject({ start: "2026-11-25T19:00:00", allDay: false });
    expect(calendarEvent(allDay)).toMatchObject({ start: "2026-11-25", allDay: true });
    expect(calendarEvent({ ...deadline, dueTime: null })).toMatchObject({ start: "2026-11-25", allDay: true });
    expect(meeting.status).toBe("pending");
    await expect(extract([])).resolves.toEqual([]);
  });

  it("persiste a sigla separada e usa o título composto no calendário", async () => {
    const [event] = await extract([{ ...entry, title: "Prova 1", subjectCode: "alg" }]);
    expect(eventSchema.parse(event)).toMatchObject({ title: "Prova 1", subjectCode: "ALG" });
    expect(calendarEvent(event).title).toBe("ALG - Prova 1");
    expect(duplicateOf(event, [{ ...event, id: crypto.randomUUID(), subjectCode: "FIS" }])).toBe(false);
  });

  it("sugere a mesma cor por tag e monta a legenda apenas com opções usadas", async () => {
    const [event] = await extract([{ ...entry, subjectCode: "ALC" }]);
    const other = { ...event, title: "Trabalho de ALC", category: "academic" as const };
    expect(appointmentColor(event)).toBe(appointmentColor(other));
    expect(calendarLegend([event, other]).map(([, item]) => item.label)).toEqual(["ALC"]);
    const customized = { ...event, color: "pink" as const };
    expect(eventSchema.parse(customized).color).toBe("pink");
    expect(calendarEvent(customized).color).toBe("#9b4958");
    expect(calendarLegend([customized])).toEqual([["ALC:#9b4958", {
      label: "ALC", color: "#9b4958", colorLabel: "Rosa",
    }]]);
    expect(calendarLegend([])).toEqual([]);
  });

  it("detecta duplicatas exatas normalizadas e preserva eventos distintos", async () => {
    const [event] = await extract([entry]);
    const existing = { ...event, id: crypto.randomUUID() };
    expect(duplicateOf({ ...event, title: " reunião " }, [existing])).toBe(true);
    expect(duplicateOf({ ...event, startTime: "10:30" }, [existing])).toBe(false);
    expect(duplicateOf({ ...event, location: "Sala A" }, [existing])).toBe(false);
    expect(duplicateOf(event, [event])).toBe(false);
  });

  it("rejeita schema incompleto, JSON inválido e trecho inventado", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(extractionSchema.safeParse({ events: [{ title: "Reunião" }] }).success).toBe(false);
    await expect(extract([{ ...entry, source: "Trecho inventado" }])).rejects.toMatchObject({ code: "invalid_output" });
    await expect(organize(entry.source, {
      now, timeZone, provider: { generate: async () => "{ truncado" },
    })).rejects.toMatchObject({ code: "invalid_output" });
  });
});

function request(text: string, headers = {}) {
  return new Request("http://localhost:3000/api/organize", {
    method: "POST", body: JSON.stringify({ text }),
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function stubDeepSeek(output: unknown, status = "completed", httpStatus = 200, reason?: string) {
  vi.stubEnv("DEEPSEEK_API_KEY", "dummy-test-key");
  vi.stubEnv("LLM_PROVIDER", "deepseek");
  vi.stubEnv("LLM_BASE_URL", "https://api.deepseek.com");
  vi.stubEnv("LLM_MODEL", "deepseek-flash");
  vi.stubEnv("APP_TIMEZONE", timeZone);
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
    object: "response", status, output, incomplete_details: reason ? { reason } : null,
    usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
  }, { status: httpStatus }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const message = (text: string) => [{ type: "message", status: "completed", content: [{ type: "output_text", text }] }];

describe("route e SDK oficial com transporte simulado", () => {
  it("envia JSON Schema sem ferramentas ou raciocínio e registra somente métricas", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const fetch = stubDeepSeek(message(JSON.stringify({ events: [entry] })));
    const result = await POST(request(entry.source));
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body.events[0]).toMatchObject({ title: entry.title, status: "pending", timeZone });
    const [url, options] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://api.deepseek.com/responses");
    const sent = JSON.parse(String(options?.body));
    expect(sent).toMatchObject({
      model: "deepseek-flash", reasoning: { effort: "none" }, store: false,
      text: { format: { type: "json_schema", schema: { type: "object", required: ["events"] } } },
    });
    expect(sent.tools).toBeUndefined();
    expect(JSON.parse(sent.input)).toMatchObject({ text: entry.source, timeZone });
    expect(log).toHaveBeenCalledWith("llm_request", expect.objectContaining({
      latencyMs: expect.any(Number), inputTokens: 100, outputTokens: 50, totalTokens: 150,
    }));
    expect(JSON.stringify(log.mock.calls)).not.toContain(entry.source);
    expect(JSON.stringify(log.mock.calls)).not.toContain("dummy-test-key");
  });

  it.each([
    { output: message("   "), status: "completed", expected: 502 },
    { output: message("{}"), status: "completed", expected: 502 },
    { output: message("{}"), status: "incomplete", expected: 502 },
    { output: [], status: "incomplete", reason: "content_filter", expected: 422 },
    { output: [{ type: "message", content: [{ type: "refusal" }] }], status: "completed", expected: 422 },
    { output: [], status: "failed", httpStatus: 503, expected: 502 },
  ])("trata resposta do provedor $status (HTTP $expected)", async ({ output, status, httpStatus, reason, expected }) => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubDeepSeek(output, status, httpStatus, reason);
    const result = await POST(request(entry.source));
    expect(result.status).toBe(expected);
    expect(await result.json()).toHaveProperty("error");
  });

  it("aceita a origem do navegador quando o Next reescreve a URL interna", async () => {
    const fetch = stubDeepSeek([]);
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    const result = await POST(request(entry.source, {
      Origin: "http://127.0.0.1:32187", Host: "127.0.0.1:32187", "Sec-Fetch-Site": "same-origin",
    }));
    expect(result.status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("bloqueia configurações ausentes, carga excessiva e origem cruzada sem acionar a API", async () => {
    const fetch = stubDeepSeek([]);
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    expect((await POST(request(entry.source))).status).toBe(503);
    expect((await POST(request(" "))).status).toBe(400);
    expect((await POST(request("a".repeat(20_000)))).status).toBe(413);
    expect((await POST(request(entry.source, { Origin: "https://example.org" }))).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });
});
