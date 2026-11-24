import { documentPrompt } from "../ai/prompt";
import { referenceContext, structuredOutput, validateOutput, type OrganizeOptions } from "../ai/organize";
import { configuredProvider, ExtractionError } from "../ai/provider";
import { duplicateOf, normalizeExtraction } from "../events/appointments";
import { documentExtractionSchema, maxEvents, type Appointment } from "../events/schema";
import { bisectPage, documentBlocks } from "./blocks";
import type { DocumentContext } from "./contracts";
import { extractDocument } from "./extract";
import { documentLimits } from "./limits";

const extractBlock = structuredOutput(documentExtractionSchema, documentPrompt);

function consolidate(events: Appointment[], next: Appointment) {
  const same = events.find((event) => event.ambiguity === next.ambiguity &&
    (event.date !== null || (event.source === next.source && event.documentSources?.[0]?.page === next.documentSources?.[0]?.page)) &&
    duplicateOf(next, [event]));
  if (!same) {
    events.push(next);
    return;
  }
  for (const source of next.documentSources ?? []) {
    if (!same.documentSources?.some((existing) => existing.page === source.page && existing.excerpt === source.excerpt)) {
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
  const provider = options.provider ?? configuredProvider();
  const queue = documentBlocks(pages);
  const warnings: string[] = [];
  const events: Appointment[] = [];
  const inferenceStart = performance.now();
  let calls = 0;
  let processed = 0;
  let failures = 0;
  const skippedPages = pages.filter(({ text }) => !text).map(({ page }) => page);
  if (skippedPages.length) warnings.push(`Páginas sem texto extraível: ${skippedPages.join(", ")}.`);
  let tokens = 0;
  const onUsage: OrganizeOptions["onUsage"] = (usage) => {
    tokens += usage.total_tokens;
    options.onUsage?.(usage);
  };

  while (queue.length && calls < limits.calls) {
    options.signal?.throwIfAborted();
    const block = queue.shift()!;
    const label = block.page === null ? `bloco ${calls + 1}` : `página ${block.page}, bloco ${calls + 1}`;
    calls++;
    try {
      const extraction = await extractBlock({ text: block.text, page: block.page, heading: block.heading, context, timeZone },
        { ...options, provider, onUsage });
      const drafts = validateOutput(() => normalizeExtraction(extraction, block.text, referenceDate, timeZone, {
        fileName: file.name.slice(0, 255), page: block.page, year: context.year,
        semester: context.semester, subjectCode: context.subjectCode,
      }));
      drafts.forEach((event) => consolidate(events, event));
      if (extraction.overflow && block.text.length > 320 && calls + queue.length + 2 <= limits.calls) {
        queue.unshift(...bisectPage(block.text).map((text) => ({ ...block, text })));
        continue;
      }
      if (extraction.overflow) warnings.push(`O limite de extração foi atingido no seguinte trecho: ${label}. Pode haver outros compromissos.`);
      processed++;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      failures++;
      warnings.push(`Não foi possível processar o seguinte trecho: ${label}.`);
      console.warn("document_block_failed", {
        block: calls, page: block.page, outcome: error instanceof ExtractionError ? error.code : "failed", maxEvents,
      });
    }
  }
  if (queue.length) warnings.push(`${queue.length} bloco(s) não processado(s) por limite de chamadas. Divida o documento e tente novamente.`);
  console.info("document_inference", {
    latencyMs: Math.round(performance.now() - inferenceStart), calls, processed, failures,
    skipped: queue.length, appointments: events.length, totalTokens: tokens,
  });
  return { events, warnings };
}
