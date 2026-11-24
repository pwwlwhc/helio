import { createHash } from "node:crypto";
import type { CalendarClient } from "./calendar";
import { GoogleIntegrationError } from "./config";
import { eventSnapshot, type GoogleEvent, type LinkStatus } from "./contracts";
import { googlePayload } from "./mapper";
import type { GoogleLink, GoogleStore } from "./store";
import type { Appointment } from "../events/schema";

type CalendarApi = Pick<CalendarClient, "event" | "create" | "update" | "remove">;
type Options = Parameters<typeof googlePayload>[1];

export function stableEventId(subject: string, calendarId: string, localId: string, generation = 0) {
  return createHash("sha256").update(JSON.stringify(["helio", subject, calendarId, localId, generation])).digest("hex");
}

export function linkStatus({ localId, calendarId, fingerprint }: GoogleLink): LinkStatus {
  return { localId, calendarId, fingerprint };
}

function fingerprint(event: Appointment) {
  return createHash("sha256").update(eventSnapshot(event)).digest("hex");
}

function ownedVersion(remote: GoogleEvent, link: GoogleLink) {
  const meta = remote.extendedProperties?.private;
  if (remote.id !== link.eventId || meta?.helio !== "1" || meta.helioId !== link.localId ||
      !remote.etag || remote.status === "cancelled") {
    throw new GoogleIntegrationError(409, "O vínculo com um evento gerenciado pelo Hélio não pôde ser verificado.");
  }
  return remote.etag;
}

function requireLink(store: GoogleStore, subject: string, localId: string) {
  const link = store.link(subject, localId);
  if (!link?.etag) throw new GoogleIntegrationError(404, "Este compromisso não está publicado por esta conta.");
  return { ...link, etag: link.etag };
}

function payloadWithOrigin(event: Appointment, options: Options, hash: string) {
  return { ...googlePayload(event, options), extendedProperties: { private: {
    helio: "1", helioId: event.id, helioFingerprint: hash,
  } } };
}

function sameDate(first: GoogleEvent["start"], second: ReturnType<typeof googlePayload>["start"]) {
  if (second.date) return first?.date === second.date;
  if (!first?.dateTime || !second.dateTime) return false;
  const instant = Date.parse(first.dateTime);
  return Number.isFinite(instant) && instant === Date.parse(second.dateTime);
}

function recoverable(remote: GoogleEvent, payload: ReturnType<typeof payloadWithOrigin>, hash: string) {
  return remote.extendedProperties?.private?.helioFingerprint === hash &&
    remote.summary === payload.summary && (remote.description ?? "") === payload.description &&
    (remote.location ?? "") === payload.location && sameDate(remote.start, payload.start) && sameDate(remote.end, payload.end);
}

export async function publish(store: GoogleStore, api: CalendarApi, subject: string, calendarId: string,
  event: Appointment, options: Options) {
  const hash = fingerprint(event);
  const payload = payloadWithOrigin(event, options, hash);
  const link = store.reserve(subject, event.id, calendarId, (generation) => stableEventId(subject, calendarId, event.id, generation));
  if (link.calendarId !== calendarId) throw new GoogleIntegrationError(409, "Este compromisso já está associado a outro calendário.");
  if (link.etag) {
    if (link.fingerprint !== hash) throw new GoogleIntegrationError(409, "O compromisso local mudou. Use Atualizar no Google.");
    const remote = await api.event(calendarId, link.eventId);
    if (ownedVersion(remote, link) !== link.etag) conflict();
    return linkStatus(link);
  }

  let remote;
  try {
    remote = await api.create(calendarId, { ...payload, id: link.eventId });
  } catch (error) {
    if (!(error instanceof GoogleIntegrationError) || error.status !== 409) throw error;
    remote = await api.event(calendarId, link.eventId);
    ownedVersion(remote, link);
    if (!recoverable(remote, payload, hash)) conflict();
  }

  const saved = { ...link, etag: ownedVersion(remote, link), fingerprint: hash };
  store.record(subject, saved);
  return linkStatus(saved);
}

function conflict(): never {
  throw new GoogleIntegrationError(412, "O evento mudou no Google. Confira a versão externa antes de continuar.");
}

export async function update(store: GoogleStore, api: CalendarApi, subject: string, event: Appointment, options: Options) {
  const link = requireLink(store, subject, event.id);
  const hash = fingerprint(event);
  const payload = payloadWithOrigin(event, options, hash);
  const remote = await api.event(link.calendarId, link.eventId);
  if (ownedVersion(remote, link) !== link.etag) {
    if (!recoverable(remote, payload, hash)) conflict();
    const recovered = { ...link, etag: remote.etag!, fingerprint: hash };
    store.record(subject, recovered);
    return linkStatus(recovered);
  }
  const updated = await api.update(link.calendarId, link.eventId, payload, link.etag);
  const saved = { ...link, etag: ownedVersion(updated, link), fingerprint: hash };
  store.record(subject, saved);
  return linkStatus(saved);
}

export async function remove(store: GoogleStore, api: CalendarApi, subject: string, id: string) {
  const link = requireLink(store, subject, id);
  try {
    const remote = await api.event(link.calendarId, link.eventId);
    if (remote.status !== "cancelled") {
      if (ownedVersion(remote, link) !== link.etag) conflict();
      await api.remove(link.calendarId, link.eventId, link.etag);
    } else {
      const meta = remote.extendedProperties?.private;
      if (meta && (meta.helio !== "1" || meta.helioId !== id)) conflict();
    }
  } catch (error) {
    if (!(error instanceof GoogleIntegrationError) || (error.status !== 404 && error.status !== 410)) throw error;
  }
  store.unlink(subject, link);
}
