import { organize } from "@/lib/ai/organize";
import { ExtractionError } from "@/lib/ai/provider";
import { maxInput, organizeInput } from "@/lib/events/schema";

import { acceptsOrigin } from "@/lib/http";

export const runtime = "nodejs";

const maxBodyBytes = 16_384;
const failures = {
  configuration: [503, "Configure a chave DeepSeek e as variáveis do servidor no arquivo .env.local."],
  unavailable: [502, "A DeepSeek está indisponível ou recusou a conexão. Confira a configuração e tente novamente."],
  timeout: [504, "A DeepSeek demorou para responder. Tente novamente."],
  invalid_output: [502, "A DeepSeek retornou uma resposta vazia, incompleta ou inválida. Tente reformular o texto."],
  truncated: [502, "A DeepSeek retornou uma resposta incompleta. Tente reduzir o texto."],
  refused: [422, "O modelo recusou essa solicitação. Revise e tente novamente."],
} as const;

function errorResponse(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!acceptsOrigin(request)) {
    return errorResponse(403, "Origem da solicitação inválida.");
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return errorResponse(415, "Envie a solicitação como JSON.");
  }

  const reader = request.body?.getReader();
  if (!reader) return errorResponse(400, "Envie uma solicitação.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let body = "";
  let payload: unknown;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) {
        void reader.cancel().catch(() => undefined);
        return errorResponse(413, "A solicitação é grande demais.");
      }
      body += decoder.decode(value, { stream: true });
    }
    payload = JSON.parse(body + decoder.decode());
  } catch {
    void reader.cancel().catch(() => undefined);
    return errorResponse(400, "JSON inválido.");
  } finally {
    reader.releaseLock();
  }

  const result = organizeInput.safeParse(payload);
  if (!result.success) return errorResponse(400, `Informe um texto de até ${maxInput} caracteres.`);

  try {
    const events = await organize(result.data.text, { signal: request.signal });
    return Response.json({ events }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof ExtractionError ? error.code : "unavailable";
    const [status, message] = failures[code];
    return errorResponse(status, message);
  }
}
