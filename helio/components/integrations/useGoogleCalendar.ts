"use client";

import { useEffect, useMemo, useState } from "react";
import { bulkLimit, eventSnapshot, type GoogleCalendar, type GoogleDisplayEvent, type LinkStatus, type SyncResult } from "@/lib/google/contracts";
import type { Appointment } from "@/lib/events/schema";

type Session = {
  configured: boolean;
  connected: boolean;
  email?: string;
  calendars?: GoogleCalendar[];
  links?: LinkStatus[];
};

export type VisibleRange = { start: string; end: string };
export type Operation = { action: "publish" | "update" | "delete"; events: Appointment[]; destination: GoogleCalendar };
export type PublicationOptions = { durationMinutes?: number; allowDateOnlyDeadline: boolean; allowUnknownAsAllDay?: boolean };

async function request<Data>(url: string, options?: RequestInit): Promise<Data> {
  const response = await fetch(url, { cache: "no-store", ...options });
  const data = await response.json();
  if (!response.ok) {
    throw new CalendarRequestError(response.status, typeof data.error === "string" ? data.error : "Não foi possível acessar o Google Calendar.");
  }
  return data as Data;
}

class CalendarRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const noConnection: Session = { configured: false, connected: false };

export function useGoogleCalendar(events: Appointment[]) {
  const [session, setSession] = useState<Session | null>(null);
  const [selected, setSelected] = useState("");
  const [range, setRange] = useState<VisibleRange | null>(null);
  const [calendarRevision, reloadCalendar] = useState(0);
  const [sessionRevision, reloadSession] = useState(0);
  const [remote, setRemote] = useState<{ calendarId: string; start: string; end: string; items: GoogleDisplayEvent[] } | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [rangeError, setRangeError] = useState("");
  const [working, setWorking] = useState(false);
  const [running, setRunning] = useState<string[]>([]);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [hashes, setHashes] = useState<Record<string, string>>({});
  const calendars = session?.calendars;
  const calendar = calendars?.find(({ id }) => id === selected) ?? calendars?.find(({ primary }) => primary) ?? calendars?.[0];
  const linkMap = useMemo(() => new Map(session?.links?.map((link) => [link.localId, link])), [session?.links]);

  useEffect(() => {
    const params = new URL(window.location.href);
    const result = params.searchParams.get("google");
    if (!result) return;
    params.searchParams.delete("google");
    window.history.replaceState(null, "", params);
    queueMicrotask(() => {
      if (result === "denied") setError("A autorização Google foi cancelada.");
      if (result === "error") setError("Não foi possível validar a autorização. Confira a configuração e tente novamente.");
      if (result === "connected") setMessage("Conta Google conectada.");
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void request<Session>("/api/calendar/calendars", { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setSession(data); })
      .catch((error) => {
        if (controller.signal.aborted) return;
        const reconnect = error instanceof CalendarRequestError && error.status === 401;
        setSession((current) => reconnect ? { ...noConnection, configured: true } : current ?? { ...noConnection, configured: true });
        setError(error.message);
      });
    return () => controller.abort();
  }, [sessionRevision]);

  const calendarId = calendar?.id;
  const rangeStart = range?.start;
  const rangeEnd = range?.end;
  useEffect(() => {
    if (!calendarId || !rangeStart || !rangeEnd) return;
    const controller = new AbortController();
    void request<{ events: GoogleDisplayEvent[] }>(`/api/calendar/events?${new URLSearchParams({
      calendarId, start: rangeStart, end: rangeEnd,
    })}`, { signal: controller.signal }).then(({ events }) => {
      if (controller.signal.aborted) return;
      setRemote({ calendarId, start: rangeStart, end: rangeEnd, items: events });
      setRangeError("");
    }).catch((err) => {
      if (controller.signal.aborted) return;
      setRangeError(err.message);
      if (err instanceof CalendarRequestError && err.status === 401) {
        setSession({ ...noConnection, configured: true });
        setError(err.message);
      }
    });
    return () => controller.abort();
  }, [calendarId, rangeStart, rangeEnd, calendarRevision]);

  useEffect(() => {
    if (!linkMap.size) return;
    let active = true;
    void Promise.all(events.filter(({ id }) => linkMap.has(id)).map(async (event) => {
      if (!globalThis.crypto?.subtle) return [event.id, ""] as const;
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(eventSnapshot(event)));
      return [event.id, Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("")] as const;
    })).then((result) => { if (active) setHashes(Object.fromEntries(result)); });
    return () => { active = false; };
  }, [events, linkMap]);

  const remoteEvents = remote && calendarId === remote.calendarId && rangeStart === remote.start && rangeEnd === remote.end
    ? remote.items : [];

  function status(id: string) {
    if (running.includes(id)) return "Sincronizando";
    if (failures[id]) return "Falha de sincronização";
    const link = linkMap.get(id);
    if (!link) return "Local";
    if (!link.fingerprint) return "Aguardando sincronização";
    if (remoteEvents.some((item) => item.localId === id && item.changed)) return "Alterado no Google";
    if (hashes[id] && hashes[id] !== link.fingerprint) return "Necessita atualização";
    return "Sincronizado";
  }

  function setVisibleRange(next: VisibleRange) {
    setRange((current) => current?.start === next.start && current.end === next.end ? current : next);
  }

  function refresh() {
    setError("");
    setRangeError("");
    reloadSession((revision) => revision + 1);
    reloadCalendar((revision) => revision + 1);
  }

  async function disconnect() {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      const data = await request<{ warning?: string }>("/api/auth/google/disconnect", { method: "POST" });
      setSession({ ...noConnection, configured: true });
      setRemote(null);
      setSelected("");
      setRangeError("");
      setFailures({});
      reloadSession((revision) => revision + 1);
      setMessage(data.warning || "Conta Google desconectada.");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Não foi possível desconectar.");
    } finally {
      setWorking(false);
    }
  }

  async function run(operation: Operation, options: PublicationOptions) {
    if (working) return [];
    setWorking(true);
    setError("");
    setMessage("");
    setRunning(operation.events.map(({ id }) => id));
    const results: SyncResult[] = [];
    const send = (body: object) => request<{ results: SyncResult[] }>("/api/calendar/sync", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    try {
      if (operation.action === "publish") {
        for (let offset = 0; offset < operation.events.length; offset += bulkLimit) {
          const batch = operation.events.slice(offset, offset + bulkLimit);
          const response = await send({ action: "publish", events: batch.map(forGoogle),
            calendarId: operation.destination.id, ...options });
          results.push(...response.results);
        }
      } else {
        const [event] = operation.events;
        const body = operation.action === "update"
          ? { action: "update", event: forGoogle(event), ...options }
          : { action: "delete", id: event.id };
        results.push(...(await send(body)).results);
      }
    } catch (error) {
      if (error instanceof CalendarRequestError && error.status === 401) {
        setSession({ ...noConnection, configured: true });
        setError(error.message);
      }
      const explanation = error instanceof Error ? error.message : "Falha ao sincronizar.";
      const reported = new Set(results.map(({ id }) => id));
      results.push(...operation.events.filter(({ id }) => !reported.has(id)).map(({ id }) => ({ id, ok: false as const, error: explanation })));
    } finally {
      setRunning([]);
      setWorking(false);
    }
    setFailures((current) => {
      const next = { ...current };
      for (const result of results) {
        if (result.ok) delete next[result.id];
        else next[result.id] = result.error;
      }
      return next;
    });
    setSession((current) => {
      if (!current?.connected) return current;
      const next = new Map(current.links?.map((link) => [link.localId, link]));
      for (const result of results) {
        if (!result.ok) continue;
        if (result.link) next.set(result.id, result.link);
        else next.delete(result.id);
      }
      return { ...current, links: [...next.values()] };
    });
    const succeeded = results.filter((result) => result.ok).length;
    const failed = results.length - succeeded;
    setMessage(failed ? `${succeeded} concluído(s) e ${failed} com falha.`
      : operation.action === "delete" ? "Evento removido do Google. A cópia local continua na agenda."
        : operation.action === "update" ? "Evento atualizado no Google Calendar."
          : `${succeeded} compromisso(s) publicado(s) no Google Calendar.`);
    reloadSession((revision) => revision + 1);
    reloadCalendar((revision) => revision + 1);
    return results;
  }

  return { session, calendar, setSelected, setVisibleRange, remoteEvents, refresh, disconnect, run,
    linkMap, status, failures, working, message, error: error || rangeError };
}

function forGoogle(event: Appointment): Appointment {
  return { ...event, source: "", documentSources: undefined };
}
