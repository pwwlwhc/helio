import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { assistantErrorDetails } from "@/lib/agent/errors";
import { structuredOutput } from "@/lib/ai/organize";
import { agentInput } from "@/lib/agent/contracts";
import { agendaLoader, connectedSubject } from "@/lib/agent/google";
import { schedulePrompt } from "@/lib/agent/prompt";
import { agentModel } from "@/lib/agent/provider";
import { runAssistant } from "@/lib/agent/run";
import { scheduleAnswer, weeklyAnswer } from "@/lib/agent/schedules";
import { AssistantError, AssistantStore, ownerKey } from "@/lib/agent/store";
import { defaultTimeZone } from "@/lib/dates/calendar-date";
import { cookieOptions, json, readMutation } from "@/lib/google/handlers";
import { sessionCookie } from "@/lib/google/oauth";
import { acceptsOrigin } from "@/lib/http";

export const runtime = "nodejs";
const assistantCookie = "helio_assistant";
const interpret = structuredOutput(weeklyAnswer, schedulePrompt, 0);

export async function GET() {
  const jar = await cookies();
  const token = jar.get(assistantCookie)?.value;
  if (!token || !/^[\w-]{43}$/.test(token)) return json({ patterns: [] });
  const store = new AssistantStore();
  try {
    const owner = ownerKey(token, connectedSubject(jar.get(sessionCookie)?.value));
    return json({ patterns: store.patterns(owner) });
  } catch { return json({ error: "Não foi possível consultar os padrões." }, 502); }
  finally { store.close(); }
}

export async function POST(request: Request) {
  let store: AssistantStore | undefined;
  let action = "validation";
  let stage = "request";
  try {
    if (!request.headers.get("origin") || !acceptsOrigin(request)) throw new AssistantError(403, "Origem inválida.");
    const parsed = agentInput.safeParse(await readMutation(request));
    if (!parsed.success) throw new AssistantError(400, "Revise os dados da solicitação. A agenda enviada pode ter até 300 itens.");
    const input = parsed.data;
    action = input.action;
    stage = "session";
    const jar = await cookies();
    let token = jar.get(assistantCookie)?.value;
    if (!token || !/^[\w-]{43}$/.test(token)) {
      token = randomBytes(32).toString("base64url");
      jar.set(assistantCookie, token, cookieOptions(180 * 86400));
    }
    const googleToken = jar.get(sessionCookie)?.value;
    let account: string | undefined;
    try {
      account = connectedSubject(googleToken);
    } catch {
      // Keep memory isolated even when a Google session cannot be read.
      account = googleToken ? `unavailable:${ownerKey(googleToken)}` : undefined;
      console.warn("assistant_session", { code: "google_session_unavailable" });
    }
    stage = "storage";
    store = new AssistantStore();
    const owner = ownerKey(token, account);
    stage = "operation";
    switch (input.action) {
      case "accept": {
        const changes = store.accept(owner, input.id, input.events);
        console.info("assistant_proposal", { action: "accepted", changes: changes.length });
        return json({ changes });
      }
      case "cancel":
        store.cancel(owner, input.id);
        return json({ cancelled: true });
      case "save_pattern": return json({ patterns: store.savePattern(owner, input.pattern, input.id) });
      case "delete_pattern": return json({ patterns: store.deletePattern(owner, input.id) });
      case "interpret_schedule": {
        const answer = await interpret({ subject: input.subject, days: input.days, answers: input.message },
          { signal: request.signal });
        if (answer.subject && answer.subject.trim().toLocaleLowerCase("pt-BR") !== input.subject.trim().toLocaleLowerCase("pt-BR")) {
          return json({ slots: [], issue: `Esta revisão é de ${input.subject}. Os horários informados se referem a esta disciplina?` });
        }
        return json(scheduleAnswer(answer, input.days));
      }
      case "chat": {
        stage = "provider";
        const model = agentModel();
        const ownedStore = store;
        stage = "context";
        const timeZone = process.env.APP_TIMEZONE || defaultTimeZone;
        const context = {
          now: new Date(), timeZone, message: input.message, local: input.events.filter((event) => event.status === "confirmed"),
          load: agendaLoader(input.events, timeZone, googleToken, input.calendarId), patterns: store.patterns(owner),
          groups: input.groups ?? [],
        };
        stage = "stream";
        const encoder = new TextEncoder();
        const cancellation = new AbortController();
        const signal = cancellation.signal;
        const requestSignal = request.signal;
        let streamCancelled = false;
        const abort = () => cancellation.abort();
        if (requestSignal.aborted) abort();
        else requestSignal.addEventListener("abort", abort, { once: true });
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (value: object) => {
              if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(value) + "\n"));
            };
            try {
              const answer = await runAssistant({ model, owner, store: ownedStore, context, signal, progress: (tool) => send({ tool }) });
              if (answer.failed) send({ error: answer.text });
              else send({ answer });
            } catch (error) {
              const details = assistantErrorDetails(error);
              if (!signal.aborted) console.warn("assistant_route", { action: "chat_stream", code: details.code, status: details.status });
              send({ error: details.message });
            } finally {
              requestSignal.removeEventListener("abort", abort);
              ownedStore.close();
              if (!streamCancelled) controller.close();
            }
          },
          cancel() { streamCancelled = true; abort(); },
        });
        store = undefined;
        return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "private, no-store" } });
      }
    }
  } catch (error) {
    const details = assistantErrorDetails(error);
    if (details.status >= 500) {
      const type = error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError" : "Error";
      const runtimeCode = error instanceof Error && "code" in error && typeof error.code === "string" &&
        /^ERR_[A-Z0-9_]{1,60}$/.test(error.code) ? error.code : undefined;
      const providerFailure = stage === "provider" && error instanceof TypeError
        ? error.message.includes("is not a constructor") ? "invalid_constructor"
          : error.message.includes("is not a function") ? "invalid_function"
            : "other_type_error"
        : undefined;
      console.warn("assistant_route", { action, stage, type, runtimeCode, providerFailure, code: details.code, status: details.status });
    }
    return json({ error: details.message }, details.status);
  } finally { store?.close(); }
}
