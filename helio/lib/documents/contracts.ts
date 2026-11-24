import { z } from "zod";
import { eventSchema, subjectCodeSchema } from "../events/schema";

export const documentContext = z.strictObject({
  year: z.number().int().min(1900).max(2200).optional(),
  semester: z.enum(["1", "2"]).optional(),
  subjectCode: subjectCodeSchema.optional(),
  subject: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(500).optional(),
});

export type DocumentContext = z.infer<typeof documentContext>;

export const documentResult = z.object({
  events: z.array(eventSchema),
  warnings: z.array(z.string()),
  subjectName: z.string().max(160).optional(),
});

export const acceptedDocuments = ".pdf,.txt,.md,.markdown";
