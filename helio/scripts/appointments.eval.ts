import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { organize } from "../lib/ai/organize";
import type { TokenUsage } from "../lib/ai/provider";
import type { Appointment } from "../lib/events/schema";
import { processDocument } from "../lib/documents/process";
import documents from "../tests/document-evaluation-cases.json";
import texts from "../tests/evaluation-cases.json";
import type { DocumentContext } from "../lib/documents/contracts";

type Expected = {
  aliases: string[];
  date?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  dueTime?: string | null;
};

function titleKey(title: string) {
  return title.normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const timeFields = ["startTime", "endTime", "dueTime"] as const;

function compare(expected: Expected[], actual: Appointment[]) {
  const remaining = new Set(actual);
  const matches: [Expected, Appointment][] = [];
  for (const item of expected) {
    const aliases = item.aliases.map(titleKey);
    const candidates = [...remaining].filter((event) => aliases.includes(titleKey(event.title)));
    const ranking = (event: Appointment) => Number(item.date !== undefined && item.date === event.date) * 4
      + timeFields.filter((key) => item[key] !== undefined && item[key] === event[key]).length;
    candidates.sort((first, second) => ranking(second) - ranking(first));
    if (candidates[0]) {
      matches.push([item, candidates[0]]);
      remaining.delete(candidates[0]);
    }
  }
  const dates = matches.filter(([item]) => item.date !== undefined);
  const times = matches.flatMap(([item, event]) =>
    timeFields.filter((key) => item[key] !== undefined).map((key) => item[key] === event[key]),
  );
  return {
    truePositives: matches.length,
    falsePositives: remaining.size,
    falseNegatives: expected.length - matches.length,
    dateChecked: dates.length,
    dateCorrect: dates.filter(([item, event]) => item.date === event.date).length,
    timeChecked: times.length,
    timeCorrect: times.filter(Boolean).length,
    evidenceMissing: actual.filter((event) => event.documentSources?.some((source) => !source.verified)).length,
  };
}

test("avalia a extração real com exemplos rotulados", async () => {
  if (process.env.HELIO_ALLOW_PAID_EVAL !== "1") {
    throw new Error("Avaliação desabilitada. Consulte o README antes de autorizar chamadas pagas.");
  }
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  if (!process.env.DEEPSEEK_API_KEY?.trim()) throw new Error("Configure DEEPSEEK_API_KEY.");

  const cases = [
    ...texts.map((item, index) => ({ ...item, id: `texto-${index + 1}` })),
    ...documents.map((item, index) => ({ ...item, id: `documento-${index + 1}` })),
  ];
  const reports: (ReturnType<typeof compare> & {
    id: string; failed: boolean; partial: boolean; latencyMs: number; usageReported: number; tokens: TokenUsage | null;
  })[] = [];
  for (const item of cases) {
    const usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
    let usageReported = 0;
    const onUsage = (value: TokenUsage) => {
      usageReported++;
      usage.input_tokens += value.input_tokens;
      usage.output_tokens += value.output_tokens;
      usage.total_tokens += value.total_tokens;
    };
    const options = { now: new Date(`${item.referenceDate}T12:00:00Z`), timeZone: item.timeZone, onUsage };
    const start = performance.now();
    let events: Appointment[] = [];
    let partial = false;
    let failed = false;
    try {
      if ("file" in item) {
        const file = new File([new Uint8Array(await readFile(new URL(`../tests/fixtures/${item.file}`, import.meta.url)))], item.file);
        const result = await processDocument(file, item.context as DocumentContext, options);
        events = result.events;
        partial = result.warnings.length > 0;
      } else {
        events = await organize(item.text, options);
      }
    } catch {
      failed = true;
    }
    reports.push({
      id: item.id, failed, partial, latencyMs: Math.round(performance.now() - start), usageReported,
      tokens: usageReported ? usage : null, ...compare(item.expected, events),
    });
  }

  const sum = (key: "truePositives" | "falsePositives" | "falseNegatives" | "dateChecked" |
    "dateCorrect" | "timeChecked" | "timeCorrect" | "evidenceMissing") => reports.reduce((total, row) => total + row[key], 0);
  const truePositives = sum("truePositives");
  const falsePositives = sum("falsePositives");
  const falseNegatives = sum("falseNegatives");
  const ratio = (correct: number, total: number) => total ? correct / total : null;
  const times = reports.map(({ latencyMs }) => latencyMs).sort((a, b) => a - b);
  console.log(JSON.stringify({
    cases: reports,
    aggregate: {
      precision: ratio(truePositives, truePositives + falsePositives),
      recall: ratio(truePositives, truePositives + falseNegatives),
      dateAccuracy: ratio(sum("dateCorrect"), sum("dateChecked")),
      timeAccuracy: ratio(sum("timeCorrect"), sum("timeChecked")),
      unlabelledCandidates: falsePositives,
      unverifiedDocumentEvidence: sum("evidenceMissing"),
      latencyP50Ms: times[Math.ceil(times.length * 0.5) - 1],
      latencyP95Ms: times[Math.ceil(times.length * 0.95) - 1],
      tokens: reports.reduce((total, row) => ({
        input: total.input + (row.tokens?.input_tokens ?? 0),
        output: total.output + (row.tokens?.output_tokens ?? 0),
        total: total.total + (row.tokens?.total_tokens ?? 0),
      }), { input: 0, output: 0, total: 0 }),
    },
  }, null, 2));
  if (reports.every(({ failed }) => failed)) throw new Error("Nenhum caso recebeu uma resposta avaliável.");
});
