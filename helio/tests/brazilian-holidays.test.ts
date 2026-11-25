import { describe, expect, it } from "vitest";
import { brazilianHoliday } from "../lib/dates/brazilian-holidays";

describe("feriados no calendário brasileiro", () => {
  it.each([
    ["2026-01-01", "Confraternização Universal"],
    ["2026-11-20", "Dia da Consciência Negra"],
    ["2023-11-20", undefined],
    ["2026-04-03", "Sexta-feira da Paixão"],
    ["2027-03-26", "Sexta-feira da Paixão"],
    ["2026-04-05", undefined],
    ["2026-06-04", undefined],
  ])("classifica %s pela data civil UTC", (date, holiday) => {
    expect(brazilianHoliday(new Date(date))).toBe(holiday);
  });
});
