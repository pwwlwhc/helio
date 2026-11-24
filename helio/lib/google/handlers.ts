import { cookies } from "next/headers";
import { z } from "zod";
import { CalendarClient } from "./calendar";
import { GoogleIntegrationError, requireGoogleConfig } from "./config";
import { currentSession, sessionCookie } from "./oauth";
import { GoogleStore } from "./store";
import { acceptsOrigin } from "../http";

export function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function googleError(error: unknown) {
  if (error instanceof GoogleIntegrationError) return json({ error: error.message }, error.status);
  return json({ error: "Não foi possível concluir a operação com o Google Calendar." }, 502);
}

export function requireSameOrigin(request: Request, origin: string) {
  if (request.headers.get("origin") !== origin || !acceptsOrigin(request)) {
    throw new GoogleIntegrationError(403, "Origem da solicitação inválida.");
  }
}

export function cookieOptions(maxAge: number, path = "/") {
  return { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", maxAge, path };
}

export async function withGoogle(handler: (context: {
  api: CalendarClient; store: GoogleStore; subject: string; email: string;
}) => Promise<Response>) {
  let store: GoogleStore | undefined;
  let token: string | undefined;
  try {
    const config = requireGoogleConfig();
    token = (await cookies()).get(sessionCookie)?.value;
    if (!token) throw new GoogleIntegrationError(401, "Conecte a sua conta Google primeiro.");
    store = new GoogleStore();
    const session = await currentSession(store, config, token);
    return await handler({ api: new CalendarClient(session.accessToken), store, subject: session.subject, email: session.email });
  } catch (error) {
    if (error instanceof GoogleIntegrationError && error.status === 401 && token) {
      store?.deleteSession(token);
      (await cookies()).set(sessionCookie, "", cookieOptions(0));
    }
    return googleError(error);
  } finally {
    store?.close();
  }
}

export async function readMutation(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    throw new GoogleIntegrationError(415, "Envie a solicitação como JSON.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new GoogleIntegrationError(400, "Solicitação vazia.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 512_000) {
        void reader.cancel().catch(() => undefined);
        throw new GoogleIntegrationError(413, "Envie menos compromissos por vez.");
      }
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } catch (error) {
    if (error instanceof GoogleIntegrationError) throw error;
    throw new GoogleIntegrationError(400, "Solicitação inválida.");
  } finally {
    reader.releaseLock();
  }
}

export function parse<Schema extends z.ZodType>(schema: Schema, data: unknown): z.output<Schema> {
  const result = schema.safeParse(data);
  if (!result.success) throw new GoogleIntegrationError(400, "Confira os dados enviados.");
  return result.data;
}
