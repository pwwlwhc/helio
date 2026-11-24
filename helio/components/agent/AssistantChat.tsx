"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { appointmentTitle } from "@/lib/events/appointments";
import { readCalendar } from "@/lib/storage/calendar-storage";
import type { AssistantAnswer, Change, Proposal } from "@/lib/agent/contracts";
import type { AgentContext } from "@/lib/agent/tools";
import { agentRequest } from "./api";

const toolLabels: Record<string, string> = {
  get_current_datetime: "Conferindo data e fuso",
  get_calendar_events: "Consultando sua agenda",
  search_events: "Buscando compromissos",
  check_conflicts: "Verificando conflitos",
  find_available_slots: "Encontrando horários disponíveis",
  plan_study: "Planejando sessões de estudo",
  propose_create_event: "Preparando uma sugestão",
  propose_update_event: "Preparando uma alteração",
  propose_delete_event: "Preparando uma exclusão",
  detect_schedule_patterns: "Consultando padrões do documento",
  get_subject_schedule: "Consultando horários salvos",
};
const dateLabel = (value: string) => {
  const [date, time] = value.split("T");
  return `${date.split("-").reverse().join("/")}${time ? ` às ${time.slice(0, 5)}` : ""}`;
};
type Entry = { id: string; user: string; answer?: AssistantAnswer };

function snapshot() {
  return readCalendar().map((event) => ({ ...event, source: "", documentSources: undefined }));
}

export default function AssistantChat({ calendarId, groups, onApply, onActivity }: {
  calendarId?: string;
  groups: AgentContext["groups"];
  onApply: (changes: Change[]) => boolean;
  onActivity: (state: "idle" | "processing" | "error") => void;
}) {
  const [text, setText] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [resolved, setResolved] = useState<Record<string, string>>({});
  const [activeProposal, setActiveProposal] = useState("");
  const busy = useRef(false);
  const thread = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [entries, progress, error, resolved]);

  async function send(form: FormEvent<HTMLFormElement>) {
    form.preventDefault();
    const message = text.trim();
    if (!message || busy.current || activeProposal) return;
    const id = crypto.randomUUID();
    const controller = new AbortController();
    pending.current = controller;
    busy.current = true;
    setError("");
    setProgress("Interpretando sua mensagem…");
    setEntries((current) => [...current.slice(-5), { id, user: message }]);
    setText("");
    onActivity("processing");
    try {
      const response = await fetch("/api/agent", { method: "POST", headers: { "Content-Type": "application/json" },
        signal: controller.signal, body: JSON.stringify({ action: "chat", message, events: snapshot(), calendarId, groups }) });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || "O servidor não conseguiu responder. Tente novamente.");
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("A resposta do assistente não chegou.");
      const decoder = new TextDecoder();
      let buffer = "";
      let answered = false;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines.filter(Boolean)) {
          const item = JSON.parse(line) as { tool?: string; answer?: AssistantAnswer; error?: string };
          if (item.error) throw new Error(item.error);
          if (item.tool) setProgress(toolLabels[item.tool] ?? "Processando…");
          if (item.answer) {
            answered = true;
            setEntries((current) => current.map((entry) => entry.id === id ? { ...entry, answer: item.answer } : entry));
          }
        }
      }
      if (!answered) throw new Error("A resposta do assistente foi interrompida.");
      onActivity("idle");
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : "Não foi possível consultar o assistente.");
        setEntries((current) => current.filter((entry) => entry.id !== id));
        setText(message);
        onActivity("error");
      }
    } finally {
      busy.current = false;
      setProgress("");
      pending.current = null;
    }
  }

  async function resolve(proposal: Proposal, accept: boolean) {
    if (activeProposal || busy.current) return;
    setActiveProposal(proposal.id);
    setError("");
    try {
      if (accept) {
        const { changes } = await agentRequest<{ changes: Change[] }>({ action: "accept", id: proposal.id, events: snapshot() });
        if (!onApply(changes)) throw new Error("O Hélio não conseguiu salvar a alteração neste navegador. Confira a agenda.");
      } else await agentRequest({ action: "cancel", id: proposal.id });
      setResolved((current) => ({ ...current, [proposal.id]: accept ? "Confirmado na agenda local." : "Proposta cancelada." }));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Não foi possível resolver a proposta.");
    } finally {
      setActiveProposal("");
    }
  }

  return <div className="agent-chat">
    <div className="agent-thread" ref={thread} role="log" aria-label="Conversa com Hélio">
      <p className="agent-answer agent-greeting">Oi! Como posso ajudar com sua agenda?</p>
      {entries.map(({ id, user, answer }) => <article key={id}>
        <p className="agent-user"><span className="sr-only">Você: </span>{user}</p>
        {answer && <div className="agent-answer">
          <p><span className="sr-only">Hélio: </span>{answer.text}</p>
          {answer.notices?.map((notice) => <p key={notice} className="time-zone">{notice}</p>)}
          {answer.tools.length > 0 && <details><summary>Consultas realizadas</summary>
            <ul>{answer.tools.map((tool) => <li key={tool}>{toolLabels[tool] ?? tool}</li>)}</ul>
          </details>}
          {answer.events.length > 0 && <ul className="agent-results">{answer.events.map((item) => <li key={item.id}>
            <strong>{item.title}</strong><br />{dateLabel(item.start)} · {item.origin === "local" ? "Local" : "Google"}
          </li>)}</ul>}
          {answer.slots.length > 0 && <ul className="agent-results">{answer.slots.map((slot) => <li key={slot.start}>
            {dateLabel(slot.start)}–{slot.end.slice(11, 16)}
          </li>)}</ul>}
          {answer.proposals.map((proposal) => <section className="agent-proposal" key={proposal.id} aria-label="Proposta">
            <h3>Proposta para a agenda local</h3>
            <ul>{proposal.changes.map((change) => <li key={change.kind === "delete" ? change.id : change.event.id}>
              {change.kind === "delete" ? `Excluir ${change.title}`
                : `${change.kind === "create" ? "Criar" : "Alterar"} ${appointmentTitle(change.event)} · ${dateLabel(change.event.date ?? "")}${change.event.startTime ? ` às ${change.event.startTime}` : ""}${change.event.endTime ? ` até ${change.event.endTime}` : ""}`}
              {change.kind !== "delete" && change.event.description && <p>{change.event.description}</p>}
              {change.kind !== "delete" && change.event.location && <p>{change.event.location}</p>}
            </li>)}</ul>
            {resolved[proposal.id] ? <p role="status">{resolved[proposal.id]}</p> : <div className="event-actions">
              <button className="secondary" type="button" disabled={Boolean(activeProposal) || Boolean(progress)} onClick={() => void resolve(proposal, false)}>Cancelar</button>
              <button className="primary" type="button" disabled={Boolean(activeProposal) || Boolean(progress)} onClick={() => void resolve(proposal, true)}>Confirmar proposta</button>
            </div>}
          </section>)}
        </div>}
      </article>)}
      {progress && <p className="agent-answer agent-progress" role="status">{progress}</p>}
      {error && <p className="agent-answer" role="alert">{error}</p>}
    </div>
    <form className="agent-composer" onSubmit={send} aria-busy={Boolean(progress)}>
      <textarea id="agent-message" aria-label="Mensagem para o Hélio" rows={2} maxLength={2000} value={text}
        placeholder="Mensagem para o Hélio…" disabled={Boolean(progress)}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }} />
      <button className="primary" type="submit" disabled={!text.trim() || Boolean(progress) || Boolean(activeProposal)}>Enviar</button>
    </form>
  </div>;
}
