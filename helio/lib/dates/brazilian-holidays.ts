// Datas fixas do calendário federal brasileiro.
const fixedHolidays: Readonly<Record<string, string>> = {
  "01-01": "Confraternização Universal",
  "04-21": "Tiradentes",
  "05-01": "Dia do Trabalho",
  "09-07": "Independência do Brasil",
  "10-12": "Nossa Senhora Aparecida",
  "11-02": "Finados",
  "11-15": "Proclamação da República",
  "12-25": "Natal",
};

function goodFriday(year: number): string {
  // Computus gregoriano de Meeus/Jones/Butcher.
  const goldenNumber = year % 19;
  const century = Math.floor(year / 100);
  const yearOfCentury = year % 100;
  const leapCenturies = Math.floor(century / 4);
  const correction = Math.floor((century + 8) / 25);
  const lunarOffset = (19 * goldenNumber + century - leapCenturies -
    Math.floor((century - correction + 1) / 3) + 15) % 30;
  const weekdayOffset = (32 + 2 * (century % 4) + 2 * Math.floor(yearOfCentury / 4) -
    lunarOffset - (yearOfCentury % 4)) % 7;
  const leapCorrection = Math.floor((goldenNumber + 11 * lunarOffset + 22 * weekdayOffset) / 451);
  const easter = lunarOffset + weekdayOffset - 7 * leapCorrection + 114;
  const friday = new Date(0);
  friday.setUTCFullYear(year, Math.floor(easter / 31) - 1, (easter % 31) - 1);
  return friday.toISOString().slice(0, 10);
}

export function brazilianHoliday(date: Date): string | undefined {
  const iso = date.toISOString().slice(0, 10);
  const monthDay = iso.slice(5);
  const year = date.getUTCFullYear();
  if (monthDay === "11-20" && year >= 2024) return "Dia da Consciência Negra";
  return fixedHolidays[monthDay] ??
    (monthDay >= "03-20" && monthDay <= "04-23" && iso === goodFriday(year) ? "Sexta-feira da Paixão" : undefined);
}
