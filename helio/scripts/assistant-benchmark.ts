import { existsSync } from "node:fs";
import { test } from "vitest";
import { dateSpan, mergeAgenda } from "../lib/agent/agenda";
import { agentModel } from "../lib/agent/provider";
import { runAssistant } from "../lib/agent/run";
import { AssistantStore } from "../lib/agent/store";
import type { Appointment } from "../lib/events/schema";

const timeZone = "America/Sao_Paulo";
const now = new Date("2026-11-24T11:00:00Z");
const examId = "f26417b2-efe8-4dfb-abd9-fbb51d9a0e8a";
const local: Appointment[] = [
  { id: examId, title: "Prova de Algoritmos", date: "2026-11-26", timeZone, category: "exam",
    kind: "timed", startTime: "14:00", endTime: "16:00", dueTime: null, source: "", ambiguity: null,
    location: null, description: null, status: "confirmed" },
  { id: "d1228dac-8000-45dd-bfd8-ce545e26bf0f", title: "Reunião", date: "2026-11-25", timeZone, category: "meeting",
    kind: "timed", startTime: "10:00", endTime: "12:00", dueTime: null, source: "", ambiguity: null,
    location: null, description: null, status: "confirmed" },
];
const scenarios = [
  { id: "agenda", message: "Quais provas tenho até sexta?", tool: "get_calendar_events", event: examId },
  { id: "horarios", message: "Ache 2 horas livres amanhã entre 9h e 13h.", tool: "find_available_slots", slots: false },
  { id: "planejamento", message: "Planeje 2 sessões de 1 hora para estudar antes da prova de Algoritmos. Entre 8h e 18h.", tool: "plan_study", proposals: 1 },
  { id: "exclusao", message: "Exclua minha única prova de Algoritmos desta semana.", tool: "propose_delete_event", proposals: 1 },
];

test("avalia o agente em uma agenda sintética sem executar alterações", async () => {
  if (process.env.HELIO_ALLOW_PAID_EVAL !== "1") throw new Error("Avaliação paga desabilitada. Consulte o README.");
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const model = agentModel();
  const store = new AssistantStore("memory");
  const report = [];
  try {
    for (const scenario of scenarios) {
      const result = await runAssistant({ model, owner: scenario.id, store, context: {
        now, timeZone, message: scenario.message, local, groups: [], patterns: [],
        load: async (start, end) => {
          dateSpan(start, end);
          return { items: mergeAgenda(local, [], new Set(), timeZone).filter((event) => event.date >= start && event.date <= end),
            note: "Agenda sintética local, Google desconectado." };
        },
      } });
      const toolCorrect = result.tools.includes(scenario.tool);
      const semanticallyCorrect = toolCorrect &&
        (scenario.event === undefined || result.events.some((event) => event.id === scenario.event)) &&
        (scenario.slots === undefined || Boolean(result.slots.length) === scenario.slots) &&
        (scenario.proposals === undefined || result.proposals.length === scenario.proposals);
      report.push({ id: scenario.id, toolCorrect, semanticallyCorrect, ...result.usage,
        proposals: result.proposals.length, mutationsExecuted: 0, answer: result.text,
        events: result.events.map(({ date, title }) => ({ date, title })), slots: result.slots });
    }
    console.log(JSON.stringify({ scenarios: report, success: report.filter((item) => item.semanticallyCorrect).length / report.length }, null, 2));
  } finally { store.close(); }
});
