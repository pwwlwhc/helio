"use client";

import { useState, type FormEvent } from "react";
import { bulkSchedule, editablePattern, minutes, patternInput, weekdayNames, type PatternInput, type SubjectPattern } from "@/lib/agent/schedules";
import type { Appointment } from "@/lib/events/schema";
import { agentRequest } from "./api";

export type ScheduleGroup = { key: string; name: string; code: string; events: Appointment[]; days: number[];
  from: string; until: string; frequent: [number, number][]; missing: number };
export type ApplySchedule = (ids: string[], pattern: PatternInput, includeRevisions: boolean) => void;

function labelDays(days: number[]) {
  return new Intl.ListFormat("pt-BR", { style: "long", type: "conjunction" }).format(days.map((day) => weekdayNames[day]));
}

export default function ScheduleEnrichment({ group, patterns, onSave, onApply }: {
  group: ScheduleGroup; patterns: SubjectPattern[];
  onSave: (pattern: PatternInput) => Promise<void>;
  onApply: ApplySchedule;
}) {
  const [answer, setAnswer] = useState("");
  const [history, setHistory] = useState("");
  const [issue, setIssue] = useState("");
  const [proposal, setProposal] = useState<PatternInput | null>(null);
  const [includeRevisions, setIncludeRevisions] = useState(false);
  const [busy, setBusy] = useState(false);
  const frequent = group.frequent.length ? group.frequent.map(([day]) => day) : [...group.days].sort();
  const suggestions = patterns.filter((pattern) =>
    (group.code ? pattern.code.toUpperCase() === group.code.toUpperCase() : pattern.name.toLowerCase() === group.name.toLowerCase()) &&
    pattern.from <= group.until && pattern.until >= group.from &&
    pattern.schedules.some((item) => group.days.includes(item.day)));
  const preview = proposal && bulkSchedule(group.events, proposal.schedules, includeRevisions, proposal);
  const canSave = proposal && patternInput.safeParse(proposal).success;

  async function interpret(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !answer.trim()) return;
    const message = [history, answer.trim()].filter(Boolean).join("\n").slice(-2000);
    setBusy(true);
    setIssue("");
    setProposal(null);
    try {
      const result = await agentRequest<{ slots: PatternInput["schedules"]; issue: string | null; from?: string | null; until?: string | null }>({
        action: "interpret_schedule", message, subject: group.code || group.name, days: group.days,
      });
      if (result.issue) {
        setHistory(message);
        setIssue(result.issue);
      } else {
        setHistory("");
        const pattern = { name: group.name, code: group.code, from: result.from ?? group.from,
          until: result.until ?? group.until, schedules: result.slots };
        if (pattern.from > pattern.until) setIssue("A validade informada não bate com as datas disponíveis. Informe o período completo.");
        else setProposal(pattern);
      }
      setAnswer("");
    } catch (err) {
      setIssue(err instanceof Error ? err.message : "Não foi possível interpretar os horários.");
    } finally { setBusy(false); }
  }

  function apply() {
    if (proposal && preview?.changed.length) onApply(group.events.map((event) => event.id), proposal, includeRevisions);
  }

  async function saveAndApply() {
    if (!proposal || !canSave || !preview?.changed.length || busy) return;
    setBusy(true);
    try {
      await onSave(proposal);
      apply();
    } catch (err) {
      setIssue(err instanceof Error ? err.message : "Não foi possível salvar o padrão.");
    } finally { setBusy(false); }
  }

  return <section className="schedule-enrichment" aria-label="Horários em lote">
    <h3>Horários de {group.code || group.name}</h3>
    <p>Encontrei {group.missing} {group.missing === 1 ? "aula sem horário" : "aulas sem horário"}. Qual é o horário habitual {frequent.length === 1 ? "desse dia" : "desses dias"} ({labelDays(frequent)})?</p>
    {suggestions.map((item) => <button key={item.id} type="button" className="secondary"
      onClick={() => { setProposal(editablePattern(item)); setIssue(""); }}>
      Ver horário salvo de {item.code || item.name}
    </button>)}
    <form onSubmit={interpret}>
      <label>Horários das aulas
        <input value={answer} maxLength={2000} placeholder="Terça e quinta, das 14h às 15h40" onChange={(event) => setAnswer(event.target.value)} />
      </label>
      <button className="secondary" type="submit" disabled={busy || !answer.trim()}>{busy ? "Interpretando…" : "Preparar horários"}</button>
    </form>
    {issue && <p role="status">{issue}</p>}
    {proposal && preview && <div className="schedule-preview">
      <strong>{proposal.code ? `${proposal.code} · ` : ""}{proposal.name}</strong>
      <ul>{proposal.schedules.map((slot) => <li key={slot.day}>
        {weekdayNames[slot.day]} · {slot.start}–{slot.end} ({minutes(slot.end) - minutes(slot.start)} min)
      </li>)}</ul>
      <p>Validade de {proposal.from.split("-").reverse().join("/")} a {proposal.until.split("-").reverse().join("/")}</p>
      {group.events.some((event) => /revis[aã]o/i.test(event.title)) && <label className="google-check">
        <input type="checkbox" checked={includeRevisions} onChange={(event) => setIncludeRevisions(event.target.checked)} />
        Incluir aulas de revisão compatíveis
      </label>}
      <p role="status">{preview.changed.length} para atualizar · {preview.exceptions.explicit} com horário preservado · {preview.exceptions.revision} revisões excluídas · {preview.exceptions.unmatched} fora dos dias ou da validade</p>
      <div className="event-fields">
        <label>Nome da disciplina
          <input value={proposal.name} maxLength={160} onChange={(event) => setProposal({ ...proposal, name: event.target.value })} />
        </label>
        <label>Sigla
          <input value={proposal.code} maxLength={16} onChange={(event) => setProposal({ ...proposal, code: event.target.value.toUpperCase() })} />
        </label>
      </div>
      <div className="event-actions">
        <button className="secondary" type="button" disabled={!preview.changed.length || !canSave || busy} onClick={() => void saveAndApply()}>Aplicar e salvar padrão</button>
        <button className="primary" type="button" disabled={!preview.changed.length || busy} onClick={apply}>Aplicar horários</button>
      </div>
    </div>}
  </section>;
}
