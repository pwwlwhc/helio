import { ExtractionError } from "@/lib/ai/provider";
import { documentContext } from "@/lib/documents/contracts";
import { DocumentError, documentLimits } from "@/lib/documents/limits";
import { processDocument } from "@/lib/documents/process";
import { acceptsOrigin } from "@/lib/http";

export const runtime = "nodejs";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function boundedForm(request: Request, contentType: string, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) throw new DocumentError(400, "Envie um documento.");
  let total = 0;
  const chunks: Buffer[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        void reader.cancel().catch(() => undefined);
        throw new DocumentError(413, "O arquivo ultrapassa o limite de tamanho.");
      }
      chunks.push(Buffer.from(value));
    }
    return await new Response(Buffer.concat(chunks, total), { headers: { "Content-Type": contentType } }).formData();
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    throw new DocumentError(400, "Não foi possível ler o formulário enviado.");
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  if (!acceptsOrigin(request)) return json({ error: "Origem da solicitação inválida." }, 403);
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    return json({ error: "Envie um arquivo no formulário de documentos." }, 415);
  }
  const limits = documentLimits();
  const bodyLimit = limits.bytes + 32 * 1024;
  if (Number(request.headers.get("content-length")) > bodyLimit) {
    return json({ error: "O arquivo ultrapassa o limite de tamanho." }, 413);
  }
  try {
    const form = await boundedForm(request, contentType, bodyLimit);
    const files = form.getAll("file");
    if (files.length !== 1 || !(files[0] instanceof File)) {
      return json({ error: "Selecione um único documento." }, 400);
    }
    const rawContext = form.get("context");
    let context;
    try {
      context = documentContext.parse(rawContext === null ? {} : JSON.parse(String(rawContext)));
    } catch {
      return json({ error: "Confira o ano, o semestre e os campos de contexto." }, 400);
    }
    return json(await processDocument(files[0], context, { limits, signal: request.signal }));
  } catch (error) {
    if (error instanceof DocumentError) return json({ error: error.message }, error.status);
    if (error instanceof ExtractionError && error.code === "configuration") {
      return json({ error: "Configure a chave DeepSeek e as variáveis do servidor no arquivo .env.local." }, 503);
    }
    return json({ error: "Não foi possível processar o documento." }, 500);
  }
}
