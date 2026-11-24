import { documentPrompt } from "../ai/prompt";
import { referenceContext, structuredOutput, validateOutput, type OrganizeOptions } from "../ai/organize";
import { configuredProvider, ExtractionError } from "../ai/provider";
import { duplicateOf, normalizeExtraction, sameDocumentAppointment } from "../events/appointments";
import { documentExtractionSchema, maxEvents, type Appointment } from "../events/schema";
import { documentBlocks, splitBlock } from "./blocks";
import type { DocumentContext } from "./contracts";
import { extractDocument } from "./extract";
import { documentLimits } from "./limits";
import { documentReferenceYear, documentSubjectName } from "./reference-year";
import { anchorScheduleEvent } from "./schedule";

const extractBlock = structuredOutput(documentExtractionSchema, documentPrompt, 0);
type DocumentBlock = ReturnType<typeof documentBlocks>[number];

function consolidate(events: Appointment[], next: Appointment) {
  const same = events.find((event) => sameDocumentAppointment(event, next) ||
    (event.ambiguity === next.ambiguity &&
      (event.date !== null || (event.source === next.source && event.documentSources?.[0]?.page === next.documentSources?.[0]?.page)) &&
      duplicateOf(next, [event])));
  if (!same) {
    events.push(next);
    return;
  }
  same.description ??= next.description;
  same.location ??= next.location;
  same.endTime ??= next.endTime;
  same.subjectCode ??= next.subjectCode;
  same.ambiguity = [...new Set([same.ambiguity, next.ambiguity].filter(Boolean))].join(" ") || null;
  for (const source of next.documentSources ?? []) {
    if (!same.documentSources?.some((existing) => existing.page === source.page && existing.line === source.line && existing.excerpt === source.excerpt)) {
      same.documentSources?.push(source);
    }
  }
}

export async function processDocument(
  file: File, context: DocumentContext, options: OrganizeOptions & { limits?: ReturnType<typeof documentLimits> } = {},
) {
  const limits = options.limits ?? documentLimits();
  const start = performance.now();
  let pages;
  try {
    pages = await extractDocument(file, limits, options.signal);
  } catch (error) {
    console.warn("document_text_extraction", { latencyMs: Math.round(performance.now() - start), outcome: "failed" });
    throw error;
  }
  console.info("document_text_extraction", {
    latencyMs: Math.round(performance.now() - start), pages: pages.length, outcome: "completed",
  });

  const { referenceDate, timeZone } = referenceContext(options);
  const year = context.year ?? documentReferenceYear(pages);
  const extractionContext = { ...context, year };
  const blocks = documentBlocks(pages);
  const provider = options.provider ?? configuredProvider();
  const warnings: string[] = [];
  const events: Appointment[] = [];
  const inferenceStart = performance.now();
  const budget = AbortSignal.timeout(90_000);
  const signal = options.signal ? AbortSignal.any([options.signal, budget]) : budget;
  let calls = 0;
  let processed = 0;
  let failures = 0;
  let skipped = 0;
  let tokens = 0;
  const skippedPages = pages.filter(({ text }) => !text).map(({ page }) => page);
  if (skippedPages.length) warnings.push(`Páginas sem texto extraível: ${skippedPages.join(", ")}.`);

  const onUsage: OrganizeOptions["onUsage"] = (usage) => {
    tokens += usage.total_tokens;
    options.onUsage?.(usage);
  };

  async function readBlock(block: DocumentBlock, reserved: number): Promise<{ events: Appointment[]; complete: boolean }> {
    options.signal?.throwIfAborted();
    if (calls >= limits.calls || budget.aborted) {
      skipped++;
      return { events: [], complete: false };
    }
    const number = ++calls;
    const label = block.page === null ? `bloco ${number}` : `página ${block.page}, bloco ${number}`;
    let drafts: Appointment[] = [];
    let overflow = false;
    let rejected = 0;
    let uncovered = 0;
    let failure: string | undefined;
    try {
      const extraction = await extractBlock({ text: block.text, page: block.page, heading: block.heading,
        table: Boolean(block.rows), context: extractionContext, timeZone }, { ...options, signal, provider, onUsage });
      overflow = extraction.overflow || extraction.events.length > maxEvents ||
        (extraction.events.length === maxEvents && !block.rows);
      const candidates = extraction.events.slice(0, maxEvents);
      const document = { fileName: file.name.slice(0, 255), page: block.page,
        year, semester: context.semester, subjectCode: context.subjectCode };
      const rows = block.rows;
      if (rows) {
        const seen = new Map<number, { start: number; end: number; event: Appointment; independent: boolean }[]>();
        const anchoredEvents = candidates.map((candidate) => anchorScheduleEvent(candidate, rows))
          .filter((item) => item !== null);
        rejected = candidates.length - anchoredEvents.length;
        for (const anchored of anchoredEvents.sort((first, second) => second.rank - first.rank)) {
          const [draft] = validateOutput(() => normalizeExtraction({ events: [anchored.event] }, block.text, referenceDate, timeZone, document));
          const previous = seen.get(anchored.row.line) ?? [];
          const independent = Boolean(anchored.standaloneType);
          const same = previous.find(({ start, end, event, independent: priorIndependent }) =>
            (start < anchored.end && anchored.start < end) || !independent || !priorIndependent ||
            (event.category === draft.category && event.startTime === draft.startTime && event.dueTime === draft.dueTime),
          );
          if (same) {
            same.event.description ??= draft.description;
            continue;
          }
          for (const source of draft.documentSources ?? []) source.line = anchored.row.line;
          previous.push({ start: anchored.start, end: anchored.end, event: draft, independent });
          seen.set(anchored.row.line, previous);
          drafts.push(draft);
        }
        drafts.sort((first, second) => (first.documentSources?.[0]?.line ?? 0) - (second.documentSources?.[0]?.line ?? 0));
        uncovered = rows.length - seen.size;
        if (extraction.events.length === maxEvents && uncovered) overflow = true;
      } else {
        drafts = validateOutput(() => normalizeExtraction({ events: candidates }, block.text, referenceDate, timeZone, document));
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      failure = error instanceof ExtractionError ? error.code : "failed";
      overflow = failure === "truncated";
    }

    if (overflow && !budget.aborted) {
      const parts = splitBlock(block);
      if (parts.length && calls + reserved + parts.length <= limits.calls) {
        const first = await readBlock(parts[0], reserved + 1);
        const second = await readBlock(parts[1], reserved);
        const children = [...first.events, ...second.events];
        if (first.complete && second.complete) return { events: children, complete: true };
        const partials = parts.filter((_, index) => ![first, second][index].complete);
        const fallback = drafts.filter((event) => event.source && partials.some((part) => part.text.includes(event.source)));
        return { events: [...children, ...fallback], complete: false };
      }
    }

    if (overflow) warnings.push(`O limite de extração foi atingido no seguinte trecho: ${label}. Pode haver outros compromissos.`);
    else if (failure) warnings.push(`Não foi possível processar o seguinte trecho: ${label}.`);
    if (failure) {
      failures++;
      console.warn("document_block_failed", { block: number, page: block.page, outcome: failure });
    } else {
      processed++;
    }
    if (uncovered && !overflow) warnings.push(`Há ${uncovered} linha(s) datada(s) sem compromisso reconhecido: ${label}. Confira o documento.`);
    if (rejected) warnings.push(`${rejected} item(ns) sem correspondência segura na tabela foram ignorados: ${label}.`);
    return { events: drafts, complete: !overflow && !failure && !rejected && !uncovered };
  }

  for (const [index, block] of blocks.entries()) {
    const result = await readBlock(block, blocks.length - index - 1);
    result.events.forEach((event) => consolidate(events, event));
  }
  if (skipped) warnings.push(`${skipped} bloco(s) não processado(s) por limite de chamadas ou tempo. Divida o documento e tente novamente.`);
  console.info("document_inference", {
    latencyMs: Math.round(performance.now() - inferenceStart), calls, processed, failures,
    skipped, appointments: events.length, totalTokens: tokens,
  });
  return { events, warnings, calls, subjectName: documentSubjectName(pages) };
}
