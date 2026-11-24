import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/documents/route";
import { splitPage, documentBlocks } from "../lib/documents/blocks";
import { extractDocument } from "../lib/documents/extract";
import { documentReferenceYear } from "../lib/documents/reference-year";
import { processDocument } from "../lib/documents/process";
import { ExtractionError } from "../lib/ai/provider";
import { eventSchema, type Extraction } from "../lib/events/schema";
import { confirmationIssues } from "../lib/events/appointments";
import { calendarStorageKey, readCalendar } from "../lib/storage/calendar-storage";

const limits = { bytes: 1024 * 1024, pages: 8, characters: 12_000, calls: 4 };
const now = new Date("2026-11-24T15:00:00Z");
const timeZone = "America/Sao_Paulo";
const date = { kind: "explicit", month: 9, day: 12, year: null, weekday: null } as const;
const base: Extraction["events"][number] = {
  title: "Prova de estatística", subjectCode: null, description: null, category: "exam", location: null,
  source: "12/09 - Prova de estatistica - 14h", ambiguity: null, kind: "timed", date,
  startTime: "14:00", endTime: null, dueTime: null,
};

async function fixture(name: string) {
  return new File([new Uint8Array(await readFile(new URL(`./fixtures/${name}`, import.meta.url)))], name);
}
const mock = (events: Extraction["events"] = [base], overflow = false) => JSON.stringify({ events, overflow });

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("extração de documentos", () => {
  it("lê o PDF real de duas páginas preservando as referências", async () => {
    const pages = await extractDocument(await fixture("cronograma.pdf"), limits);
    expect(pages).toEqual([
      { page: 1, text: expect.stringContaining(base.source) },
      { page: 2, text: expect.stringContaining("19/10 - Entrega do projeto - 18h") },
    ]);
  });

  it("reconstrói uma tabela em que o rótulo de revisão aparece antes da data no fluxo interno", async () => {
    const pages = await extractDocument(await fixture("tabela-fora-de-ordem.pdf"), limits);
    const [block] = documentBlocks(pages);
    expect(block.rows?.map((row) => row.text)).toEqual([
      "05/09/2026 | Introducao | Livro 1",
      "12/09/2026 | REVISAO | Aulas 1 a 5",
    ]);
  });

  it.each(["cronograma.txt", "cronograma.md"])("lê texto UTF-8 de %s", async (name) => {
    const [page] = await extractDocument(await fixture(name), limits);
    expect(page.page).toBeNull();
    expect(page.text).toContain(name.endsWith(".md") ? "| 10/09 | Prova de matrizes | 14h |" : "Seminário de óptica");
  });

  it("rejeita formato inválido, PDF corrompido, arquivo vazio e binário disfarçado", async () => {
    await expect(extractDocument(new File(["texto"], "arquivo.exe"), limits)).rejects.toMatchObject({ status: 415 });
    await expect(extractDocument(new File(["texto"], "arquivo.pdf"), limits)).rejects.toMatchObject({ status: 415 });
    await expect(extractDocument(new File(["%PDF-1.4\nquebrado"], "arquivo.pdf"), limits)).rejects.toMatchObject({ status: 422 });
    await expect(extractDocument(new File([""], "arquivo.txt"), limits)).rejects.toMatchObject({ status: 422 });
    await expect(extractDocument(new File([new Uint8Array([255, 0])], "arquivo.md"), limits)).rejects.toMatchObject({ status: 415 });
  });

  it.each(["protegido.pdf", "criptografado.pdf"])("rejeita o PDF criptografado %s", async (name) => {
    await expect(extractDocument(await fixture(name), limits)).rejects.toThrow(/criptografados ou protegidos/);
  });

  it("explica o limite de páginas, bytes e texto e diferencia PDFs sem camada de texto", async () => {
    await expect(extractDocument(await fixture("sem-texto.pdf"), limits)).rejects.toThrow(/digitalizados/);
    await expect(extractDocument(await fixture("cronograma.pdf"), { ...limits, pages: 1 })).rejects.toThrow(/limite de páginas/);
    await expect(extractDocument(await fixture("cronograma.pdf"), { ...limits, bytes: 100 })).rejects.toThrow(/limite de tamanho/);
    await expect(extractDocument(await fixture("cronograma.txt"), { ...limits, characters: 20 })).rejects.toThrow(/limite de texto/);
    await expect(extractDocument(await fixture("cronograma.pdf"), { ...limits, characters: 20 })).rejects.toThrow(/limite de texto/);
  });

  it("divide documentos longos com sobreposição e sem misturar páginas", () => {
    const text = Array.from({ length: 200 }, (_, index) => `Linha ${index} — reunião de estudos.`).join("\n");
    const blocks = documentBlocks([{ page: 1, text }, { page: 2, text: "Segunda página" }]);
    expect(blocks.length).toBeGreaterThan(3);
    expect(blocks[0].text.length).toBeLessThanOrEqual(3200);
    expect(blocks.at(-1)).toMatchObject({ page: 2, text: "Segunda página" });
    for (const line of text.split("\n")) expect(blocks.some((block) => block.text.includes(line))).toBe(true);
    expect(splitPage("😀".repeat(44), 21, 4).every((block) => !/\p{Surrogate}/u.test(block))).toBe(true);
  });
});

describe("interpretação e revisão de documentos", () => {
  it("extrai vários compromissos, une duplicatas entre blocos e mantém cada evidência", async () => {
    const shared = "12/09 - Prova de estatistica - 14h";
    const other = "19/10 - Entrega do projeto - 18h";
    const first = `${"a ".repeat(1400)}\n${shared}\n${"b ".repeat(250)}\n${other}`;
    const generate = vi.fn(async ({ input }: { input: string }) => {
      const { text } = JSON.parse(input);
      return mock([
        ...(text.includes(shared) ? [base] : []),
        ...(text.includes(other) ? [{ ...base, title: "Entrega do projeto", source: other,
          date: { ...date, month: 10, day: 19 }, startTime: null, dueTime: "18:00", kind: "deadline" as const }] : []),
      ]);
    });
    const result = await processDocument(new File([first], "plano.txt"), { year: 2026 },
      { provider: { generate }, now, timeZone, limits });
    expect(generate.mock.calls.length).toBeGreaterThan(1);
    expect(result.events.map((event) => event.date)).toEqual(["2026-09-12", "2026-10-19"]);
    expect(result.events[0].documentSources).toEqual([{ fileName: "plano.txt", page: null, excerpt: shared, verified: true }]);
    expect(result.warnings).toEqual([]);
  });

  it("consolida três variações da mesma linha sem unir outra prova ou outro horário", async () => {
    const source = "12/09 - Prova 1 de estatística - 14h";
    const fullLine = `Avaliações: ${source}`;
    const event = { ...base, title: "Prova 1", source };
    const file = new File([fullLine], "plano.txt");
    const result = await processDocument(file, { year: 2026 }, { now, timeZone, limits, provider: {
      generate: async () => mock([
        event,
        { ...event, title: "Prova 1 de Estatística", source: fullLine, description: "Avaliação do semestre", subjectCode: "EST" },
        { ...event, title: "PROVA 1", category: "academic", location: "Sala 3" },
        { ...event, title: "Prova 2" },
        { ...event, startTime: "15:00" },
      ]),
    } });
    expect(result.events).toHaveLength(3);
    expect(result.events[0]).toMatchObject({
      title: "Prova 1", subjectCode: "EST", location: "Sala 3", description: "Avaliação do semestre",
    });
    expect(result.events[0].documentSources?.map((item) => item.excerpt)).toEqual([source, fullLine]);
  });

  it("preserva o mesmo evento em páginas diferentes sem repetir e mantém eventos com horário distinto", async () => {
    const file = await fixture("cronograma.pdf");
    const result = await processDocument(file, { year: 2026 }, { now, timeZone, limits, provider: {
      generate: async ({ input }) => {
        const { page } = JSON.parse(input);
        return page === 1 ? mock() : mock([
          { ...base, source: "19/10 - Entrega do projeto - 18h" },
          { ...base, source: "19/10 - Entrega do projeto - 18h", startTime: "18:00" },
        ]);
      },
    } });
    expect(result.events).toHaveLength(2);
    expect(result.events[0].documentSources?.map((source) => source.page)).toEqual([1, 2]);
  });

  it("usa o contexto para datas sem ano, preserva anos explícitos e sinaliza conflitos", async () => {
    const file = new File([base.source], "plano.txt");
    const generate = vi.fn(async () => mock([base, { ...base, date: { ...date, year: 2025 } }]));
    const result = await processDocument(file, { year: 2026, semester: "1", subjectCode: "EST" }, { now, timeZone, limits, provider: { generate } });
    expect(result.events[0].date).toBe("2026-09-12");
    expect(result.events[0].ambiguity).toContain("semestre");
    expect(result.events[0].subjectCode).toBe("EST");
    expect(result.events[1].date).toBe("2025-09-12");
    expect(result.events[1].ambiguity).toContain("diverge");
    const unresolved = await processDocument(file, {}, { now, timeZone, limits, provider: { generate } });
    expect(unresolved.events[0].date).toBeNull();
    expect(confirmationIssues(unresolved.events[0]).join(" ")).toContain("ano de referência");
  });

  it("mantém os rascunhos válidos e informa falhas parciais, trecho inventado e limites", async () => {
    const file = await fixture("cronograma.pdf");
    const generate = vi.fn().mockResolvedValueOnce(mock([base, { ...base, source: "inventado" }])).mockRejectedValueOnce(new Error("simulado"));
    const { events, warnings } = await processDocument(file, { year: 2026 }, { now, timeZone, limits, provider: { generate } });
    expect(events[0].documentSources?.[0]).toMatchObject({ page: 1, verified: true });
    expect(events[1].documentSources?.[0]).toMatchObject({ page: null, verified: false });
    expect(confirmationIssues(events[1]).join(" ")).toContain("não foi localizado");
    expect(warnings).toEqual([expect.stringContaining("página 2")]);
    generate.mockReset().mockResolvedValue(mock([], true));
    const capped = await processDocument(file, {}, { now, timeZone, limits: { ...limits, calls: 1 }, provider: { generate } });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(capped.warnings.join(" ")).toMatch(/outros compromissos.*não processado/);
  });

  it("subdivide um bloco denso dentro do orçamento de chamadas", async () => {
    const text = `${base.source}\n${"nota ".repeat(90)}`;
    const generate = vi.fn(async ({ input }: { input: string }) => {
      const block = JSON.parse(input).text;
      return block.length === text.trim().length ? mock([base], true) : mock(block.includes(base.source) ? [base] : []);
    });
    const result = await processDocument(new File([text], "plano.md"), { year: 2026 }, { now, timeZone, limits, provider: { generate } });
    expect(generate).toHaveBeenCalledTimes(3);
    expect(result.events).toHaveLength(1);
    expect(result.warnings).toEqual([]);
  });

  it("lê compromissos antigos do armazenamento sem exigir evidência documental", () => {
    const { subjectCode, ...legacy } = base;
    expect(subjectCode).toBeNull();
    const old = {
      ...legacy, id: crypto.randomUUID(), date: "2026-09-12", status: "confirmed", timeZone,
    };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => key === calendarStorageKey ? JSON.stringify([old]) : null,
    });
    expect(eventSchema.parse(old).documentSources).toBeUndefined();
    expect(readCalendar()).toEqual([old]);
  });

  it("valida multipart na rota e preserva a mensagem de configuração sem chamar a API", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const form = new FormData();
    form.set("file", await fixture("cronograma.pdf"));
    form.set("context", JSON.stringify({ year: 2026 }));
    const response = await POST(new Request("http://localhost/api/documents", { method: "POST", body: form }));
    expect(response.status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("cronogramas tabulares", () => {
  const table = [
    "Data | Atividade | Tópicos",
    "08/09/2026 |",
    "09/09/2026 | Aula 1 | Grafos, ciclos e Cormen 17.1",
    "10/09/2026 | Revisão | Aulas 1 a 5",
    "11/09/2026 | Prova substitutiva | Somente para quem perdeu uma prova.",
  ];
  const assessment = (source: string, day: number, title: string) => ({
    ...base, source, title, date: { ...date, day, year: 2026 },
  });

  it("preserva linhas, ignora datas vazias e consolida tópicos da mesma aula", async () => {
    const generate = vi.fn(async ({ input }: { input: string; temperature?: number }) => {
      expect(JSON.parse(input)).toMatchObject({ table: true });
      expect(JSON.parse(input).text).not.toContain("08/09/2026");
      return mock([
        assessment("Cormen 17.1", 9, "Leitura de Cormen"),
        assessment(table[2], 9, "Aula 1"),
        assessment(table[3], 10, "Revisão"),
        assessment(table[3], 10, "Prova 1"),
        assessment(table[4], 11, "Prova substitutiva"),
        assessment(table[1], 8, "Aula extra"),
        assessment(table[2], 12, "Data diferente"),
      ]);
    });
    const file = new File([table.join("\n")], "cronograma.txt");
    const { events, warnings, calls } = await processDocument(file, {}, { provider: { generate }, limits, now, timeZone });
    expect(generate.mock.calls[0][0].temperature).toBe(0);
    expect(calls).toBe(1);
    expect(events.map(({ title, startTime }) => [title, startTime])).toEqual([
      ["Aula 1", null], ["Revisão", null], ["Prova substitutiva", null],
    ]);
    expect(events.find((event) => event.title === "Prova substitutiva")?.description).toContain("Somente para quem perdeu");
    expect(events.find((event) => event.title === "Revisão")?.category).toBe("class");
    expect(events.find((event) => event.title === "Aula 1")?.documentSources?.[0]?.line).toBe(3);
    expect(warnings[0]).toContain("2 item(ns)");
  });

  it("usa os filhos do overflow sem somar os resultados do pai e recupera truncamento", async () => {
    const file = new File([table.join("\n")], "cronograma.txt");
    const generate = vi.fn()
      .mockResolvedValueOnce(mock([assessment(table[2], 9, "Tópico falso do pai")], true))
      .mockResolvedValueOnce(mock([assessment(table[2], 9, "Aula 1"), assessment(table[3], 10, "Revisão")]))
      .mockResolvedValueOnce(mock([assessment(table[4], 11, "Prova substitutiva")]));
    const result = await processDocument(file, {}, { provider: { generate }, limits, now, timeZone });
    expect(result.calls).toBe(3);
    expect(result.warnings).toEqual([]);
    expect(result.events.map(({ title }) => title)).toEqual(["Aula 1", "Revisão", "Prova substitutiva"]);
    generate.mockReset()
      .mockRejectedValueOnce(new ExtractionError("truncated"))
      .mockResolvedValueOnce(mock([assessment(table[2], 9, "Aula 1"), assessment(table[3], 10, "Revisão")]))
      .mockResolvedValueOnce(mock([assessment(table[4], 11, "Prova substitutiva")]));
    const retried = await processDocument(file, {}, { provider: { generate }, limits, now, timeZone });
    expect(retried.calls).toBe(3);
    expect(retried.events).toHaveLength(3);
    expect(retried.warnings).toEqual([]);
  });
});


describe("ano de referência de um documento", () => {
  it("usa o ano rotulado no documento inteiro e ignora anos sem rótulo ou conflitantes", () => {
    const assessment = { page: 2, text: "Prova 1   03/09   20" };
    expect(documentReferenceYear([{ page: 1, text: "Semestre: 2º | Ano: 2026" }, assessment])).toBe(2026);
    expect(documentReferenceYear([{ page: 1, text: "Publicado em 2025" }, assessment])).toBeUndefined();
    expect(documentReferenceYear([{ page: 1, text: "Ano: 2026" }, { page: 2, text: "Ano letivo: 2025" }])).toBeUndefined();
  });

  it("resolve dia e mês com o ano indicado fora do bloco enviado à IA", async () => {
    const source = "Prova 1   03/09   20";
    const file = new File([`Plano de ensino · Ano: 2026\n${"Apresentação da disciplina.\n".repeat(150)}${source}`], "plano.txt");
    const generate = vi.fn(async ({ input }: { input: string }) => {
      const { text, context } = JSON.parse(input);
      expect(context.year).toBe(2026);
      if (!text.includes(source)) return mock([]);
      expect(text).not.toContain("Ano: 2026");
      return mock([{ ...base, title: "Prova 1", kind: "unknown", startTime: null, source,
        date: { ...date, day: 3, month: 9 } }]);
    });
    const result = await processDocument(file, {}, { provider: { generate }, now, timeZone, limits });
    expect(result.events).toHaveLength(1);
    expect(result.events[0].date).toBe("2026-09-03");
    expect(confirmationIssues(result.events[0])).toEqual([]);
  });
});
