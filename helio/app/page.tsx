import CalendarView from "@/components/calendar/CalendarView";

export default function Home() {
  return (
    <main className="h-screen bg-zinc-950 text-white flex">

      {/* Sidebar */}
      <aside className="w-80 border-r border-zinc-800 p-6">

        <h1 className="text-3xl font-bold">
          Organiza<span className="text-blue-500">AI</span>
        </h1>

        <p className="mt-2 text-zinc-400">
          Sua agenda inteligente.
        </p>

        <textarea
          placeholder="Tenho prova quinta às 14h..."
          className="mt-8 w-full h-40 rounded-lg bg-zinc-900 border border-zinc-700 p-4 resize-none"
        />

        <button className="mt-4 w-full rounded-lg bg-blue-600 py-3 hover:bg-blue-500">
          ✨ Organizar
        </button>

      </aside>

      {/* Calendário */}
      <section className="flex-1 p-6">
        <CalendarView />
      </section>

    </main>
  );
}