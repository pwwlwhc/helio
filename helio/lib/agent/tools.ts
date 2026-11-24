import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import { calendarDate, clockTime } from "../dates/calendar-date";
import { categories, type Appointment } from "../events/schema";
import { appointmentTitle, confirmationIssues } from "../events/appointments";
import { dateSpan, available, conflicts, type AgendaItem } from "./agenda";
import { appointmentRevision, type Change } from "./contracts";
import type { AgentTool } from "./provider";
import type { SubjectPattern } from "./schedules";

const span = { start: calendarDate, end: calendarDate };
const category = z.enum(Object.keys(categories) as (keyof typeof categories)[]);
const filters = z.strictObject({ ...span, category: category.optional(), subject: z.string().max(80).optional(),
  origin: z.enum(["local", "google", "linked"]).optional() });
const search = filters.extend({ query: z.string().trim().min(1).max(150) });
const timeWindow = { earliest: clockTime, latest: clockTime,
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional() };
const slotsSchema = z.strictObject({ ...span, ...timeWindow, duration: z.number().int().min(5).max(720) });
const plan = z.strictObject({ ...span, ...timeWindow, examId: z.string().max(200),
  duration: z.number().int().min(10).max(720), sessions: z.number().int().min(1).max(6) });
const eventFields = z.strictObject({
  title: z.string().trim().min(1).max(160),
  date: calendarDate,
  category,
  kind: z.enum(["timed", "unknown", "all_day", "deadline"]),
  startTime: clockTime.nullable(),
  endTime: clockTime.nullable(),
  dueTime: clockTime.nullable(),
  description: z.string().max(1500).nullable(),
  location: z.string().max(180).nullable(),
});
const updateArgs = z.strictObject({ id: z.uuid(), changes: eventFields.partial() });
const deleteArgs = z.strictObject({ id: z.uuid() });
const scheduleSearch = z.strictObject({ subject: z.string().trim().min(1).max(160) });
const conflictArgs = z.strictObject({ ...span, proposed: z.strictObject({ date: calendarDate, startTime: clockTime, endTime: clockTime }).optional() });
const empty = z.strictObject({});

export type AgentContext = {
  now: Date; timeZone: string; message: string; local: Appointment[];
  load(start: string, end: string, signal?: AbortSignal): Promise<{ items: AgendaItem[]; note: string }>;
  patterns: SubjectPattern[];
  groups: { name: string; code: string; missing: number; days: number[] }[];
};
type Result = { data: object; events?: AgendaItem[]; slots?: { start: string; end: string }[]; changes?: Change[] };
const fold = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
function protect<T extends z.ZodType>(schema: T, description: string, run: (args: z.output<T>, context: AgentContext) => Result | Promise<Result>) {
  return { schema, description, run: (input: unknown, context: AgentContext) => run(schema.parse(input), context) };
}

function createEvent(fields: z.infer<typeof eventFields>, context: AgentContext): Appointment {
  const event = { ...fields, status: "confirmed" as const, id: crypto.randomUUID(), timeZone: context.timeZone,
    source: context.message, ambiguity: null };
  const issues = confirmationIssues(event);
  if (issues.length) throw new Error(issues.join(" "));
  return event;
}

function localEvent(context: AgentContext, id: string) {
  const event = context.local.find((item) => item.id === id && item.status === "confirmed");
  if (!event) throw new Error("Compromisso local não encontrado. Eventos externos são somente leitura.");
  return event;
}

async function query(input: z.infer<typeof filters>, context: AgentContext, keyword?: string) {
  dateSpan(input.start, input.end);
  const { items, note } = await context.load(input.start, input.end);
  const found = items.filter((event) =>
    (!input.category || event.category === input.category) &&
    (!input.subject || fold(event.subject ?? "").includes(fold(input.subject))) &&
    (!input.origin || event.origin === input.origin) &&
    (!keyword || fold(`${event.title} ${event.description ?? ""} ${event.subject ?? ""}`).includes(fold(keyword))));
  const events = found.slice(0, 15).map((event) => ({ ...event, description: undefined }));
  return { events, data: { events, total: found.length, note, limit: 15 } };
}

export const tools = {
  get_current_datetime: protect(empty, "Consulta a data, hora e fuso de referência.", (_input, context) => {
    const time = Temporal.Instant.fromEpochMilliseconds(context.now.getTime()).toZonedDateTimeISO(context.timeZone);
    return { data: { date: time.toPlainDate().toString(), time: time.toPlainTime().toString({ smallestUnit: "minute" }), timeZone: context.timeZone } };
  }),
  get_calendar_events: protect(filters, "Lista compromissos no intervalo inclusivo (até 32 dias), com filtros opcionais.", (input, context) => query(input, context)),
  search_events: protect(search, "Busca título, descrição ou disciplina no intervalo inclusivo.", (input, context) => query(input, context, input.query)),
  check_conflicts: protect(conflictArgs, "Verifica conflitos de horários. Opcionalmente compara uma atividade proposta.", async (input, context) => {
    dateSpan(input.start, input.end);
    const { items, note } = await context.load(input.start, input.end);
    const candidates = [...items];
    if (input.proposed) {
      const { date, startTime, endTime } = input.proposed;
      if (startTime >= endTime || date < input.start || date > input.end) throw new Error("Horário ou data da proposta inválidos.");
      candidates.push({ id: "proposta", title: "Atividade proposta", date, start: `${date}T${startTime}`,
        end: `${date}T${endTime}`, kind: "timed", origin: "local" });
    }
    const pairs = conflicts(candidates).filter((pair) => !input.proposed || pair.first === "proposta" || pair.second === "proposta");
    const events = candidates.filter((item) => pairs.some((pair) => pair.first === item.id || pair.second === item.id))
      .map((event) => ({ ...event, description: undefined }));
    return { events, data: { pairs, events, note, uncertain: items.some((item) => item.kind === "unknown" || (item.kind === "timed" && !item.end)) } };
  }),
  find_available_slots: protect(slotsSchema, "Calcula horários livres. Duração em minutos. Informe janela diária e dias permitidos se houver.", async (input, context) => {
    dateSpan(input.start, input.end);
    if (input.earliest >= input.latest) throw new Error("A janela de horários precisa estar em ordem.");
    const { items, note } = await context.load(input.start, input.end);
    const notBefore = Temporal.Instant.fromEpochMilliseconds(context.now.getTime()).toZonedDateTimeISO(context.timeZone)
      .toPlainDateTime().toString({ smallestUnit: "minute", roundingMode: "ceil" });
    const result = available(items, { ...input, notBefore });
    return { slots: result.slots, data: { ...result, note } };
  }),
  plan_study: protect(plan, "Distribui estudo antes do compromisso de prova identificado. Duração total em minutos.", async (input, context) => {
    dateSpan(input.start, input.end);
    if (input.duration % input.sessions || input.duration / input.sessions < 5 || input.earliest >= input.latest) {
      throw new Error("Informe sessões de duração inteira e uma janela válida.");
    }
    const { items, note } = await context.load(input.start, input.end);
    const exam = items.find((event) => event.id === input.examId && (event.category === "exam" || /\b(?:prova|exame)\b/i.test(event.title)));
    if (!exam) throw new Error("Não encontrei a prova nesse intervalo. Consulte a agenda primeiro.");
    const notBefore = Temporal.Instant.fromEpochMilliseconds(context.now.getTime()).toZonedDateTimeISO(context.timeZone)
      .toPlainDateTime().toString({ smallestUnit: "minute", roundingMode: "ceil" });
    const result = available(items, { ...input, duration: input.duration / input.sessions, deadline: exam.start, notBefore }, input.sessions);
    if (result.slots.length < input.sessions) {
      return { slots: result.slots, data: { ...result, note, issue: "Não há espaço suficiente para todas as sessões." } };
    }
    const changes: Change[] = result.slots.map(({ start, end }, index) => ({ kind: "create",
      event: createEvent({ title: `Estudo para ${exam.title.slice(0, 110)} · ${index + 1}/${input.sessions}`,
        category: "study", date: start.slice(0, 10), kind: "timed", startTime: start.slice(11, 16),
        endTime: end.slice(11, 16), dueTime: null, description: null, location: null }, context) }));
    return { slots: result.slots, changes, data: { ...result, note, exam: exam.title, proposalPrepared: true } };
  }),
  propose_create_event: protect(eventFields, "Prepara um compromisso local para confirmação, sem gravar. Envie null para campos desconhecidos.", (input, context) => {
    const event = createEvent(input, context);
    return { changes: [{ kind: "create", event }], data: { title: event.title, date: event.date, proposalPrepared: true } };
  }),
  propose_update_event: protect(updateArgs, "Prepara edição de um compromisso local identificado de forma inequívoca. Inclua só os campos que mudam.", (input, context) => {
    const original = localEvent(context, input.id);
    if (!Object.keys(input.changes).length) throw new Error("Informe o que deve mudar.");
    const event = { ...original, ...input.changes, documentSources: undefined, source: "" };
    const issues = confirmationIssues(event);
    if (issues.length) throw new Error(issues.join(" "));
    return { changes: [{ kind: "update", before: appointmentRevision(original), event }], data: {
      id: event.id, title: appointmentTitle(event), date: event.date, proposalPrepared: true,
    } };
  }),
  propose_delete_event: protect(deleteArgs, "Prepara exclusão local para confirmação explícita. Exige ID inequívoco.", (input, context) => {
    const event = localEvent(context, input.id);
    return { changes: [{ kind: "delete", id: event.id, before: appointmentRevision(event), title: appointmentTitle(event) }],
      data: { id: event.id, title: appointmentTitle(event), proposalPrepared: true } };
  }),
  detect_schedule_patterns: protect(empty, "Consulta os grupos de aulas e dias do documento atualmente em revisão.", (_input, context) =>
    ({ data: { groups: context.groups } })),
  get_subject_schedule: protect(scheduleSearch, "Consulta padrões salvos para uma disciplina, incluindo suas datas de validade.", (input, context) =>
    ({ data: { patterns: context.patterns.filter((item) => [item.code, item.name].some((value) => fold(value).includes(fold(input.subject)))).slice(0, 5) } })),
};

export const agentTools: AgentTool[] = Object.entries(tools).map(([name, { description, schema }]) => {
  const parameters = z.toJSONSchema(schema, { target: "draft-7", unrepresentable: "any" });
  delete parameters.$schema;
  return { type: "function", function: { name, description, parameters } };
});
