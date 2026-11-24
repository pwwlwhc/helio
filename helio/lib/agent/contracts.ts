import { z } from "zod";
import { duplicateOf } from "../events/appointments";
import { eventSchema, type Appointment } from "../events/schema";
import type { AgendaItem } from "./agenda";
import { patternInput, type SubjectPattern } from "./schedules";

export const snapshots = z.array(eventSchema).max(300);
export const agentInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("chat"), message: z.string().trim().min(1).max(2000),
    events: snapshots, calendarId: z.string().max(1024).optional(),
    groups: z.array(z.strictObject({ name: z.string().max(160), code: z.string().max(16),
      missing: z.number().int().nonnegative(), days: z.array(z.number().int().min(0).max(6)).max(7) })).max(15).optional(),
  }),
  z.strictObject({ action: z.literal("accept"), id: z.uuid(), events: snapshots }),
  z.strictObject({ action: z.literal("cancel"), id: z.uuid() }),
  z.strictObject({ action: z.literal("interpret_schedule"), message: z.string().trim().min(1).max(2000),
    subject: z.string().max(160), days: z.array(z.number().int().min(0).max(6)).min(1).max(7) }),
  z.strictObject({ action: z.literal("save_pattern"), id: z.uuid().optional(), pattern: patternInput }),
  z.strictObject({ action: z.literal("delete_pattern"), id: z.uuid() }),
]);

export type Change =
  | { kind: "create"; event: Appointment }
  | { kind: "update"; before: string; event: Appointment }
  | { kind: "delete"; before: string; id: string; title: string };

export type Proposal = { id: string; changes: Change[]; expires: number };
export type AssistantAnswer = {
  text: string; tools: string[]; events: AgendaItem[]; notices?: string[]; failed?: boolean;
  slots: { start: string; end: string }[]; proposals: Proposal[];
  usage: { calls: number; toolCalls: number; tokens: number; invalidCalls: number; latencyMs: number };
};
export type PatternResponse = { patterns: SubjectPattern[] };

export function appointmentRevision(event: Appointment) {
  return JSON.stringify(eventSchema.parse({ ...event, source: "", documentSources: undefined }));
}

export function applyChanges(current: Appointment[], changes: Change[]) {
  const next = new Map(current.map((event) => [event.id, event]));
  for (const change of changes) {
    const id = change.kind === "delete" ? change.id : change.event.id;
    const previous = next.get(id);
    if (change.kind === "create") {
      if (previous && appointmentRevision(previous) !== appointmentRevision(change.event)) throw new Error("O compromisso já existe com outros dados.");
      if (!previous && duplicateOf(change.event, [...next.values()])) throw new Error("Já existe um compromisso com esses dados.");
      if (!previous) next.set(id, change.event);
    } else if (change.kind === "delete") {
      if (previous && appointmentRevision(previous) !== change.before) throw new Error("O compromisso mudou. Peça uma nova proposta.");
      next.delete(id);
    } else {
      if (previous && appointmentRevision(previous) === appointmentRevision(change.event)) continue;
      if (!previous || appointmentRevision(previous) !== change.before) throw new Error("O compromisso mudou. Peça uma nova proposta.");
      if (duplicateOf(change.event, [...next.values()])) throw new Error("Já existe um compromisso com esses dados.");
      next.set(id, { ...change.event, source: previous.source, documentSources: previous.documentSources });
    }
  }
  return [...next.values()];
}
