import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import { configuredDeepSeek, ExtractionError } from "../ai/deepseek";
import { AssistantError } from "./store";

export type AgentMessage = ChatCompletionMessageParam;
export type AgentTool = ChatCompletionTool;
export type ToolCall = { id: string; name: string; arguments: string };
export type AgentCompletion = { text: string; calls: ToolCall[]; tokens: number };
export type AgentModel = (messages: AgentMessage[], tools: AgentTool[], signal?: AbortSignal) => Promise<AgentCompletion>;

export function agentModel(): AgentModel {
  const { client, model } = configuredDeepSeek();
  return async (messages, tools, signal) => {
    const response = await client.chat.completions.create({
      model, messages, tools, reasoning_effort: "none", max_tokens: 900, temperature: 0.2,
    }, { signal }).catch((error: unknown) => {
      if (signal?.aborted || error instanceof OpenAI.APIConnectionTimeoutError) throw new ExtractionError("timeout");
      if (error instanceof OpenAI.APIError && (error.status === 401 || error.status === 403)) {
        throw new ExtractionError("configuration");
      }
      if (error instanceof OpenAI.APIError && error.status === 400) {
        throw new AssistantError(502, "A DeepSeek rejeitou a consulta do Assistente. Tente reformular a mensagem.");
      }
      if (error instanceof OpenAI.APIError && error.status === 402) {
        throw new AssistantError(402, "A DeepSeek informou saldo insuficiente.");
      }
      if (error instanceof OpenAI.APIError && error.status === 429) {
        throw new AssistantError(429, "A DeepSeek limitou as requisições. Aguarde um pouco antes de reenviar.");
      }
      throw new ExtractionError("unavailable");
    });
    const choice = response.choices[0];
    if (!choice || choice.finish_reason === "content_filter") throw new ExtractionError("invalid_output");
    const calls = choice.message.tool_calls?.flatMap((call) => call.type === "function"
      ? [{ id: call.id, name: call.function.name, arguments: call.function.arguments }] : []) ?? [];
    return { text: choice.message.content?.trim() ?? "", calls, tokens: response.usage?.total_tokens ?? 0 };
  };
}
