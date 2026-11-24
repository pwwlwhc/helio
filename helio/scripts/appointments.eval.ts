import { existsSync } from "node:fs";
import { basename } from "node:path";
import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { organize } from "../lib/ai/organize";
import type { TokenUsage } from "../lib/ai/provider";
import type { Appointment } from "../lib/events/schema";
import { processDocument } from "../lib/documents/process";
import documents from "../tests/document-evaluation-cases.json";
import alg1 from "../tests/alg1-evaluation.json";
import texts from "../tests/evaluation-cases.json";
import type { DocumentContext } from "../lib/documents/contracts";

type Expected = {
  aliases?: string[];
  line?: number;
  category?: string;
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

function matchesIdentity(expected: Expected, event: Appointment) {
  if (expected.line !== undefined) {
    return event.category === expected.category && event.documentSources?.some((source) =>
      source.verified && source.page === 1 && source.line === expected.line,
    );
  }
  return expected.aliases?.map(titleKey).includes(titleKey(event.title));
}

function compare(expected: Expected[], actual: Appointment[]) {
  const remaining = new Set(actual);
  const matches: [Expected, Appointment][] = [];
  for (const item of expected) {
    const candidates = [...remaining].filter((event) => matchesIdentity(item, event));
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
  const duplicates = [...remaining].filter((event) =>
    matches.some(([item, matched]) => matchesIdentity(item, event) && matched.date === event.date &&
      timeFields.every((field) => matched[field] === event[field])),
  ).length;
  return {
    duplicates,
    inventedCandidates: remaining.size - duplicates,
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

  const benchmark = process.env.HELIO_EVAL_PDF;
  const repeats = Number(process.env.HELIO_EVAL_REPEATS ?? 3);
  if (benchmark && (!Number.isInteger(repeats) || repeats < 2 || repeats > 5)) {
    throw new Error("Use entre 2 e 5 repetições em HELIO_EVAL_REPEATS.");
  }
  const benchmarkFile = benchmark
    ? new File([new Uint8Array(await readFile(benchmark))], basename(benchmark))
    : undefined;

  const cases = benchmarkFile
    ? Array.from({ length: repeats }, (_, index) => ({
      id: `algoritmos-1-${index + 1}`, referenceDate: "2026-11-24", timeZone: "America/Sao_Paulo", expected: alg1,
    }))
    : [
    ...texts.map((item, index) => ({ ...item, id: `texto-${index + 1}` })),
    ...documents.map((item, index) => ({ ...item, id: `documento-${index + 1}` })),
  ];
  const reports: (ReturnType<typeof compare> & {
    id: string; failed: boolean; partial: boolean; latencyMs: number; usageReported: number; calls: number | null; tokens: TokenUsage | null;
  })[] = [];
  const footprints: Set<string>[] = [];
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
    let calls: number | null = null;
    try {
      if (benchmarkFile) {
        const result = await processDocument(benchmarkFile, {}, options);
        events = result.events;
        partial = result.warnings.length > 0;
        calls = result.calls;
        footprints.push(new Set(events.map((event) => JSON.stringify([
          event.documentSources?.[0]?.line ?? titleKey(event.title), event.category, event.date,
          event.startTime, event.endTime, event.dueTime,
        ]))));
      } else if ("file" in item) {
        const file = new File([new Uint8Array(await readFile(new URL(`../tests/fixtures/${item.file}`, import.meta.url)))], item.file);
        const result = await processDocument(file, item.context as DocumentContext, options);
        events = result.events;
        partial = result.warnings.length > 0;
        calls = result.calls;
      } else if ("text" in item) {
        events = await organize(item.text, options);
        calls = 1;
      }
    } catch {
      failed = true;
    }
    reports.push({
      id: item.id, failed, partial, latencyMs: Math.round(performance.now() - start), usageReported, calls,
      tokens: usageReported ? usage : null, ...compare(item.expected, events),
    });
  }

  const sum = (key: "truePositives" | "falsePositives" | "falseNegatives" | "dateChecked" |
    "dateCorrect" | "timeChecked" | "timeCorrect" | "evidenceMissing" | "duplicates" | "inventedCandidates") => reports.reduce((total, row) => total + row[key], 0);
  const truePositives = sum("truePositives");
  const falsePositives = sum("falsePositives");
  const falseNegatives = sum("falseNegatives");
  const ratio = (correct: number, total: number) => total ? correct / total : null;
  const times = reports.map(({ latencyMs }) => latencyMs).sort((a, b) => a - b);
  let pairTotal = 0;
  let pairScores = 0;
  for (const [index, first] of footprints.entries()) {
    for (const second of footprints.slice(index + 1)) {
      const union = new Set([...first, ...second]);
      if (!union.size) continue;
      pairScores += [...first].filter((item) => second.has(item)).length / union.size;
      pairTotal++;
    }
  }
  console.log(JSON.stringify({
    cases: reports,
    aggregate: {
      precision: ratio(truePositives, truePositives + falsePositives),
      recall: ratio(truePositives, truePositives + falseNegatives),
      f1: ratio(2 * truePositives, 2 * truePositives + falsePositives + falseNegatives),
      duplicates: sum("duplicates"),
      inventedCandidates: sum("inventedCandidates"),
      consistencyJaccard: ratio(pairScores, pairTotal),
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
