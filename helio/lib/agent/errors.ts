import { ExtractionError } from "../ai/deepseek";
import { GoogleIntegrationError } from "../google/config";
import { AssistantError } from "./store";

const providerErrors = {
  configuration: "Configure o acesso à DeepSeek para usar o assistente.",
  timeout: "A DeepSeek demorou para responder. Tente uma solicitação mais curta.",
  unavailable: "Não consegui conectar à DeepSeek. Tente novamente.",
  invalid_output: "A DeepSeek devolveu uma resposta inválida. Tente reformular a mensagem.",
  truncated: "A resposta da DeepSeek ficou incompleta. Tente uma solicitação mais curta.",
  refused: "A DeepSeek recusou esta solicitação. Tente reformular a mensagem.",
} as const;

export function assistantErrorDetails(error: unknown) {
  if (error instanceof AssistantError || error instanceof GoogleIntegrationError) {
    return { status: error.status, message: error.message, code: "request_rejected" };
  }
  if (error instanceof ExtractionError) {
    return { status: error.code === "configuration" ? 503 : error.code === "timeout" ? 504 : 502,
      message: providerErrors[error.code], code: error.code };
  }
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "";
  if (code.startsWith("ERR_SQLITE") || ["EACCES", "EPERM", "ENOSPC", "EROFS"].includes(code)) {
    return { status: 503, message: "Não consegui acessar o armazenamento local do assistente. Tente novamente.", code: "storage_unavailable" };
  }
  return { status: 502, message: "Não consegui concluir a resposta do assistente. Sua mensagem pode ser reenviada.", code: "unexpected" };
}
