import { randomUUID } from "node:crypto";
import { assistantErrorDetails } from "./errors";
import { assistantPrompt } from "./prompt";
import { agentTools, tools, type AgentContext } from "./tools";
import type { AgentMessage, AgentModel } from "./provider";
import type { AssistantAnswer, Change } from "./contracts";
import type { AssistantStore } from "./store";

function limit(name: string, fallback: number, max: number) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 && value <= max ? value : fallback;
}

export const agentLimits = () => ({
  calls: limit("AGENT_MAX_CALLS", 5, 10), iterations: limit("AGENT_MAX_ITERATIONS", 5, 10),
  tools: limit("AGENT_MAX_TOOLS", 10, 20), milliseconds: limit("AGENT_TIMEOUT_MS", 30_000, 90_000),
  context: limit("AGENT_CONTEXT_CHARS", 25_000, 80_000), tokens: limit("AGENT_TOKEN_BUDGET", 14_000, 40_000),
});

async function within<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => { abort = () => reject(signal.reason); });
  signal.addEventListener("abort", abort, { once: true });
  try { return await Promise.race([work(), stopped]); }
  finally { signal.removeEventListener("abort", abort); }
}

export async function runAssistant({ context, owner, store, model, signal, progress, limits = agentLimits() }: {
  context: AgentContext; owner: string; store: AssistantStore; model: AgentModel; signal?: AbortSignal;
  progress?: (name: string) => void; limits?: ReturnType<typeof agentLimits>;
}): Promise<AssistantAnswer> {
  const started = performance.now();
  const execution = randomUUID();
  const deadline = AbortSignal.timeout(limits.milliseconds);
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const messages: AgentMessage[] = [{ role: "system", content: assistantPrompt }];
  let history: ReturnType<AssistantStore["history"]> = [];
  try { history = store.history(owner); }
  catch { console.warn("assistant_history", { execution, operation: "read_failed" }); }
  for (const turn of history) {
    messages.push({ role: "user", content: turn.user }, { role: "assistant", content: turn.answer });
    if (turn.references) messages.push({ role: "assistant", content: `Referências de dados da resposta anterior: ${turn.references}` });
  }
  messages.push({ role: "user", content: context.message });
  const result: AssistantAnswer = {
    text: "", tools: [], events: [], slots: [], proposals: [],
    usage: { calls: 0, toolCalls: 0, tokens: 0, invalidCalls: 0, latencyMs: 0 },
  };
  const proposed: Change[][] = [];
  const notices = new Set<string>();
  const seenCalls = new Set<string>();
  for (let iteration = 0; iteration < limits.iterations && result.usage.calls < limits.calls; iteration++) {
    if (bounded.aborted || result.usage.tokens >= limits.tokens || JSON.stringify(messages).length >= limits.context) break;
    const llmStart = performance.now();
    let completion;
    try {
      result.usage.calls++;
      completion = await within(() => model(messages, agentTools, bounded), bounded);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      const details = assistantErrorDetails(error);
      console.info("assistant_model", { execution, iteration, outcome: "failed", code: details.code,
        status: details.status, ms: Math.round(performance.now() - llmStart) });
      result.failed = result.usage.toolCalls === 0;
      result.text = details.message;
      break;
    }
    result.usage.tokens += completion.tokens;
    console.info("assistant_model", { execution, iteration, tokens: completion.tokens, ms: Math.round(performance.now() - llmStart) });
    if (!completion.calls.length) {
      result.text = completion.text;
      break;
    }
    const remaining = limits.tools - result.usage.toolCalls;
    if (completion.calls.length > remaining) break;
    messages.push({ role: "assistant", content: completion.text || null, tool_calls: completion.calls.map((call) => ({
      id: call.id, type: "function", function: { name: call.name, arguments: call.arguments },
    })) });
    for (const call of completion.calls) {
      if (bounded.aborted) break;
      result.usage.toolCalls++;
      let payload: object;
      const toolStart = performance.now();
      const permitted = Object.hasOwn(tools, call.name);
      const toolName = permitted ? call.name : "unknown";
      try {
        if (!permitted || seenCalls.has(call.id) || call.arguments.length > 3000) throw new Error("Ferramenta ou argumentos inválidos.");
        seenCalls.add(call.id);
        progress?.(call.name);
        const answer = await within(async () => tools[call.name as keyof typeof tools].run(JSON.parse(call.arguments),
          { ...context, load: (start, end) => context.load(start, end, bounded) }), bounded);
        if ("note" in answer.data && typeof answer.data.note === "string" && /somente|apenas|falhou|desconectado/i.test(answer.data.note)) {
          notices.add(answer.data.note);
        }
        if ("uncertain" in answer.data && answer.data.uncertain) {
          notices.add("Há compromissos sem horário completo. A disponibilidade pode ser parcial.");
        }
        result.tools = [...new Set([...result.tools, call.name])];
        if (answer.events) result.events = answer.events.slice(0, 15);
        if (answer.slots) result.slots = answer.slots;
        if (answer.changes && proposed.length < 3) proposed.push(answer.changes);
        payload = answer.changes && proposed.length >= 3 && !proposed.includes(answer.changes)
          ? { error: "Limite de propostas atingido." } : answer.data;
      } catch (error) {
        result.usage.invalidCalls++;
        payload = { error: error instanceof Error && !(error instanceof SyntaxError) && error.name !== "ZodError"
          ? error.message.slice(0, 180) : "Argumentos inválidos. Revise o contrato da ferramenta." };
      }
      const encoded = JSON.stringify(payload);
      messages.push({ role: "tool", tool_call_id: call.id,
        content: encoded.length <= 8500 ? encoded : JSON.stringify({ error: "Resultado muito grande. Use um intervalo menor." }) });
      console.info("assistant_tool", { execution, tool: toolName, ms: Math.round(performance.now() - toolStart) });
    }
  }
  signal?.throwIfAborted();
  result.notices = [...notices];
  result.proposals = proposed.map((changes) => store.propose(owner, changes));
  if (result.proposals.length) result.text = "Preparei a proposta. Confira os detalhes e confirme para alterar a agenda local.";
  result.text ||= "Cheguei ao limite desta consulta. Confira os resultados disponíveis ou reformule a pergunta.";
  result.usage.latencyMs = Math.round(performance.now() - started);
  try {
    if (!result.failed) store.append(owner, { user: context.message, answer: result.text.slice(0, 3000),
      references: JSON.stringify(result.events.map(({ id, title, date }) => ({ id, title, date })).slice(0, 12)).slice(0, 2500) });
  } catch {
    console.warn("assistant_history", { execution, operation: "write_failed" });
  }
  console.info("assistant_result", { execution, ...result.usage, proposals: result.proposals.length });
  return result;
}
