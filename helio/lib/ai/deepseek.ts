import OpenAI from "openai";

export type Failure = "configuration" | "unavailable" | "timeout" | "invalid_output" | "truncated" | "refused";

export class ExtractionError extends Error {
  constructor(public readonly code: Failure) {
    super(code);
  }
}

export function configuredDeepSeek() {
  const provider = process.env.LLM_PROVIDER || "deepseek";
  const baseURL = process.env.LLM_BASE_URL || "https://api.deepseek.com";
  const model = process.env.LLM_MODEL || "deepseek-flash";
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (provider !== "deepseek" || !/^https:\/\/api\.deepseek\.com\/?$/.test(baseURL) || !apiKey) {
    throw new ExtractionError("configuration");
  }

  return { provider, model, client: new OpenAI({ baseURL, apiKey, timeout: 20_000, maxRetries: 0, logLevel: "off" }) };
}

