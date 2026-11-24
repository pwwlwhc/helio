import { z } from "zod";
import { calendarDate, clockTime, dateReference } from "../dates/calendar-date";

export const categories = {
  exam: "Prova",
  academic: "Trabalho acadêmico",
  class: "Aula",
  meeting: "Reunião",
  personal: "Compromisso pessoal",
  study: "Estudo",
  deadline: "Prazo de entrega",
  other: "Outros",
} as const;

const common = {
  title: z.string(),
  description: z.string().nullable(),
  category: z.enum(Object.keys(categories) as (keyof typeof categories)[]),
  location: z.string().nullable(),
  source: z.string(),
  ambiguity: z.string().nullable(),
};

export const eventColors = {
  terracotta: { label: "Terracota", hex: "#895130" },
  purple: { label: "Roxo", hex: "#674c87" },
  blue: { label: "Azul", hex: "#365e83" },
  pink: { label: "Rosa", hex: "#9b4958" },
  green: { label: "Verde", hex: "#346952" },
  gold: { label: "Dourado", hex: "#81571d" },
  graphite: { label: "Grafite", hex: "#505c60" },
} as const;

export type EventColor = keyof typeof eventColors;

export const subjectCodeSchema = z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,15}$/);

const kind = z.enum(["timed", "all_day", "deadline", "unknown"]);
const extractedEvent = z.strictObject({
  ...common,
  subjectCode: z.string().nullable(),
  date: dateReference.nullable(),
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  dueTime: z.string().nullable(),
  kind,
});

export const extractionSchema = z.strictObject({ events: z.array(extractedEvent) });
export const documentExtractionSchema = extractionSchema.extend({ overflow: z.boolean() });

export const maxEvents = 8;
export const maxInput = 2000;

export const documentSourceSchema = z.strictObject({
  fileName: z.string().min(1).max(255),
  page: z.number().int().positive().nullable(),
  excerpt: z.string(),
  line: z.number().int().positive().optional(),
  verified: z.boolean(),
});

export const eventSchema = z.strictObject({
  ...common,
  id: z.uuid(),
  subjectCode: subjectCodeSchema.optional(),
  color: z.enum(Object.keys(eventColors) as EventColor[]).optional(),
  date: calendarDate.nullable(),
  startTime: clockTime.nullable(),
  endTime: clockTime.nullable(),
  dueTime: clockTime.nullable(),
  kind,
  timeZone: z.string().min(1),
  documentSources: z.array(documentSourceSchema).optional(),
  status: z.enum(["pending", "confirmed", "discarded"]),
});

export type Appointment = z.infer<typeof eventSchema>;
export type Extraction = z.infer<typeof extractionSchema>;

export const organizeInput = z.strictObject({ text: z.string().trim().min(1).max(maxInput) });
export const organizeResult = z.strictObject({ events: z.array(eventSchema).max(maxEvents) });
