"use client";

import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";

const events = [
  {
    id: "1",
    title: "Prova IA",
    start: "2026-07-18",
  },
  {
    id: "2",
    title: "Entrega Banco",
    start: "2026-07-22",
  },
];

export default function CalendarView() {
  return (
    <div className="h-full rounded-xl overflow-hidden bg-white text-black">
      <FullCalendar
        plugins={[dayGridPlugin]}
        initialView="dayGridMonth"
        locale="pt-br"
        events={events}
        height="100%"
      />
    </div>
  );
}