import OpenAI from "openai";

export type TokenUsage = { input_tokens: number; output_tokens: number; total_tokens: number };

type StructuredRequest = {
  instructions: string;
  input: string;
  schema: Record<string, unknown>;
  signal?: AbortSignal;
  temperature?: number;
  onUsage?: (usage: TokenUsage) => void;
};

export interface StructuredProvider {
  generate(request: StructuredRequest): Promise<string>;
}

type Failure = "configuration" | "unavailable" | "timeout" | "invalid_output" | "truncated" | "refused";

export class ExtractionError extends Error {
  constructor(public readonly code: Failure) {
    super(code);
  }
}

export function configuredProvider(): StructuredProvider {
  const provider = process.env.LLM_PROVIDER || "deepseek";
  const baseURL = process.env.LLM_BASE_URL || "https://api.deepseek.com";
  const model = process.env.LLM_MODEL || "deepseek-flash";
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (provider !== "deepseek" || !/^https:\/\/api\.deepseek\.com\/?$/.test(baseURL) || !apiKey) {
    throw new ExtractionError("configuration");
  }

  const client = new OpenAI({ baseURL, apiKey, timeout: 20_000, maxRetries: 0, logLevel: "off" });

  return {
    async generate({ instructions, input, schema, signal, onUsage, temperature }) {
      const start = performance.now();
      let usage: TokenUsage | undefined;
      let outcome: Failure | "completed" = "completed";
      try {
        const response = await client.responses.create({
          model,
          instructions,
          input,
          reasoning: { effort: "none" },
          store: false,
          max_output_tokens: 2400,
          temperature,
          text: { format: { type: "json_schema", name: "appointments", schema } },
        }, { signal });

        usage = response.usage ?? undefined;
        if (usage) onUsage?.(usage);
        const refused = response.output?.some((item) =>
          item.type === "message" && item.content.some((part) => part.type === "refusal"),
        );
        if (refused || response.incomplete_details?.reason === "content_filter") throw new ExtractionError("refused");
        if (response.incomplete_details?.reason === "max_output_tokens") throw new ExtractionError("truncated");
        if (response.status === "failed") throw new ExtractionError("unavailable");
        const incomplete = response.output?.some((item) => item.type === "message" && item.status !== "completed");
        if (response.status !== "completed" || incomplete || !response.output_text?.trim()) {
          throw new ExtractionError("invalid_output");
        }
        return response.output_text;
      } catch (error) {
        const failure = error instanceof ExtractionError ? error : new ExtractionError(
          error instanceof OpenAI.APIConnectionTimeoutError ? "timeout" : "unavailable",
        );
        outcome = failure.code;
        throw failure;
      } finally {
        console.info("llm_request", {
          provider, model, outcome, latencyMs: Math.round(performance.now() - start),
          inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens, totalTokens: usage?.total_tokens,
        });
      }
    },
  };
}
