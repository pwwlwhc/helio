import { z } from "zod";
import { dateInZone, defaultTimeZone } from "../dates/calendar-date";
import { normalizeExtraction } from "../events/appointments";
import { extractionSchema } from "../events/schema";
import { extractionPrompt } from "./prompt";
import { configuredProvider, ExtractionError, type StructuredProvider, type TokenUsage } from "./provider";

export type OrganizeOptions = {
  now?: Date;
  timeZone?: string;
  provider?: StructuredProvider;
  signal?: AbortSignal;
  onUsage?: (usage: TokenUsage) => void;
};

export function referenceContext({
  now = new Date(), timeZone = process.env.APP_TIMEZONE || defaultTimeZone,
}: OrganizeOptions) {
  try {
    return { referenceDate: dateInZone(now, timeZone), timeZone };
  } catch {
    throw new ExtractionError("configuration");
  }
}

export function structuredOutput<Schema extends z.ZodType>(schema: Schema, instructions: string, temperature?: number) {
  const jsonSchema = z.toJSONSchema(schema, { target: "draft-7" });
  delete jsonSchema.$schema;
  return async (input: object, options: OrganizeOptions): Promise<z.output<Schema>> => {
    const output = await (options.provider ?? configuredProvider()).generate({
      instructions, input: JSON.stringify(input), schema: jsonSchema,
      signal: options.signal, onUsage: options.onUsage, temperature,
    });
    return validateOutput(() => schema.parse(JSON.parse(output)));
  };
}

export function validateOutput<Result>(validate: () => Result): Result {
  try {
    return validate();
  } catch {
    console.warn("llm_output_rejected", { reason: "invalid_contract" });
    throw new ExtractionError("invalid_output");
  }
}

const extractText = structuredOutput(extractionSchema, extractionPrompt);

export async function organize(text: string, options: OrganizeOptions = {}) {
  const { referenceDate, timeZone } = referenceContext(options);
  const extraction = await extractText({ text, referenceDate, timeZone }, options);
  return validateOutput(() => normalizeExtraction(extraction, text, referenceDate, timeZone));
}
