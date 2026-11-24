import { createHash, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyChanges, type Change, type Proposal } from "./contracts";
import { minutes, type PatternInput, type SubjectPattern } from "./schedules";
import type { Appointment } from "../events/schema";

export type Turn = { user: string; answer: string; references: string };
export class AssistantError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export const ownerKey = (token: string, account: string = "") =>
  createHash("sha256").update(JSON.stringify([token, account])).digest("hex");

export class AssistantStore {
  private db: DatabaseSync;
  constructor(mode: "disk" | "memory" = "disk") {
    if (mode === "disk") {
      mkdirSync(resolve(".helio-data"), { recursive: true, mode: 0o700 });
      closeSync(openSync(resolve(".helio-data/google.sqlite"), "a", 0o600));
    }
    this.db = new DatabaseSync(mode === "memory" ? ":memory:" : resolve(".helio-data/google.sqlite"));
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS assistant_history (owner TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS assistant_proposals (
        owner TEXT NOT NULL, id TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS assistant_patterns (
        owner TEXT NOT NULL, id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL
      );
    `);
  }
  close() { this.db.close(); }

  history(owner: string, now = Date.now()): Turn[] {
    const row = this.db.prepare("SELECT data FROM assistant_history WHERE owner=? AND expires>?").get(owner, now);
    return row ? JSON.parse(String(row.data)) : [];
  }

  append(owner: string, turn: Turn) {
    const now = Date.now();
    this.db.prepare("DELETE FROM assistant_history WHERE expires<=?").run(now);
    const history = [...this.history(owner, now), turn].slice(-4);
    this.db.prepare("INSERT OR REPLACE INTO assistant_history VALUES (?,?,?)").run(owner, JSON.stringify(history), now + 3600_000);
  }

  propose(owner: string, changes: Change[], now = Date.now()): Proposal {
    const proposal = { id: randomUUID(), changes, expires: now + 10 * 60_000 };
    this.db.prepare("DELETE FROM assistant_proposals WHERE expires<=?").run(now);
    this.db.prepare("INSERT INTO assistant_proposals VALUES (?,?,?,?,'pending')")
      .run(owner, proposal.id, JSON.stringify(changes), proposal.expires);
    return proposal;
  }

  accept(owner: string, id: string, snapshot: Appointment[], now = Date.now()) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("SELECT data,state FROM assistant_proposals WHERE owner=? AND id=? AND expires>?").get(owner, id, now);
      if (!row || row.state === "cancelled") throw new AssistantError(409, "Proposta expirada, cancelada ou indisponível.");
      const changes = JSON.parse(String(row.data)) as Change[];
      try {
        if (row.state === "pending" && changes.some((change) =>
          change.kind !== "create" && !snapshot.some(({ id }) => id === (change.kind === "delete" ? change.id : change.event.id)),
        )) throw new Error("O compromisso já saiu da agenda. Peça uma nova proposta.");
        applyChanges(snapshot, changes);
      } catch (error) {
        throw new AssistantError(409, error instanceof Error ? error.message : "O compromisso mudou.");
      }
      if (row.state === "pending") this.db.prepare("UPDATE assistant_proposals SET state='accepted' WHERE owner=? AND id=?").run(owner, id);
      this.db.exec("COMMIT");
      return changes;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  cancel(owner: string, id: string, now = Date.now()) {
    const result = this.db.prepare("UPDATE assistant_proposals SET state='cancelled' WHERE owner=? AND id=? AND state='pending' AND expires>?")
      .run(owner, id, now);
    if (!result.changes) throw new AssistantError(409, "A proposta já foi resolvida ou expirou.");
  }

  patterns(owner: string): SubjectPattern[] {
    return this.db.prepare("SELECT id,data,updated FROM assistant_patterns WHERE owner=? ORDER BY updated DESC").all(owner)
      .map((row) => {
        const pattern = JSON.parse(String(row.data)) as PatternInput;
        return { ...pattern, id: String(row.id), updated: Number(row.updated),
          durations: pattern.schedules.map((item) => minutes(item.end) - minutes(item.start)) };
      });
  }

  savePattern(owner: string, pattern: PatternInput, id?: string) {
    if (id) {
      const result = this.db.prepare("UPDATE assistant_patterns SET data=?,updated=? WHERE owner=? AND id=?")
        .run(JSON.stringify(pattern), Date.now(), owner, id);
      if (!result.changes) throw new AssistantError(404, "Padrão indisponível.");
    } else {
      if (this.patterns(owner).length >= 100) throw new AssistantError(400, "Exclua um padrão antigo antes de adicionar outro.");
      this.db.prepare("INSERT INTO assistant_patterns VALUES (?,?,?,?)").run(owner, randomUUID(), JSON.stringify(pattern), Date.now());
    }
    return this.patterns(owner);
  }

  deletePattern(owner: string, id: string) {
    const result = this.db.prepare("DELETE FROM assistant_patterns WHERE owner=? AND id=?").run(owner, id);
    if (!result.changes) throw new AssistantError(404, "Padrão indisponível.");
    return this.patterns(owner);
  }
}
