import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const sessionSecrets = z.object({
  subject: z.string().min(1),
  email: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  accessExpiry: z.number(),
});

export type GoogleSecrets = z.infer<typeof sessionSecrets>;
export type GoogleLink = {
  localId: string;
  calendarId: string;
  eventId: string;
  etag: string | null;
  fingerprint: string | null;
};

export function seal(value: object, key: Buffer, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function unseal(value: string, key: Buffer, purpose: string): unknown {
  const data = Buffer.from(value, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(purpose));
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8"));
}

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export class GoogleStore {
  private db: DatabaseSync;

  constructor(mode: "disk" | "memory" = "disk") {
    if (mode === "disk") {
      mkdirSync(resolve(".helio-data"), { recursive: true, mode: 0o700 });
      closeSync(openSync(resolve(".helio-data/google.sqlite"), "a", 0o600));
    }
    this.db = new DatabaseSync(mode === "memory" ? ":memory:" : resolve(".helio-data/google.sqlite"));
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, payload TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS oauth_states (hash TEXT PRIMARY KEY, payload TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS event_generations (
        subject TEXT NOT NULL, localId TEXT NOT NULL, generation INTEGER NOT NULL, PRIMARY KEY (subject, localId)
      );
      CREATE TABLE IF NOT EXISTS event_links (
        subject TEXT NOT NULL, localId TEXT NOT NULL, calendarId TEXT NOT NULL, eventId TEXT NOT NULL,
        etag TEXT, fingerprint TEXT, PRIMARY KEY (subject, localId)
      );
    `);
  }

  close() { this.db.close(); }

  beginOAuth(state: string, payload: { verifier: string }, expiry: number, key: Buffer) {
    const hash = tokenHash(state);
    this.db.prepare("DELETE FROM oauth_states WHERE expires <= ?").run(Date.now());
    this.db.prepare("INSERT INTO oauth_states VALUES (?, ?, ?)").run(hash, seal(payload, key, hash), expiry);
  }

  consumeOAuth(state: string, key: Buffer, now = Date.now()) {
    const hash = tokenHash(state);
    const row = this.db.prepare("DELETE FROM oauth_states WHERE hash = ? RETURNING payload, expires").get(hash);
    if (!row || Number(row.expires) <= now) return null;
    return z.object({ verifier: z.string().min(43) }).parse(unseal(String(row.payload), key, hash));
  }

  createSession(secrets: GoogleSecrets, expiry: number, key: Buffer) {
    const token = randomBytes(32).toString("base64url");
    const hash = tokenHash(token);
    this.db.prepare("DELETE FROM sessions WHERE expires <= ?").run(Date.now());
    this.db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(hash, seal(secrets, key, hash), expiry);
    return token;
  }

  readSession(token: string, key: Buffer, now = Date.now()): GoogleSecrets | null {
    const hash = tokenHash(token);
    const row = this.db.prepare("SELECT payload FROM sessions WHERE hash = ? AND expires > ?").get(hash, now);
    if (!row) return null;
    try {
      return sessionSecrets.parse(unseal(String(row.payload), key, hash));
    } catch {
      return null;
    }
  }

  updateSession(token: string, secrets: GoogleSecrets, key: Buffer) {
    const hash = tokenHash(token);
    this.db.prepare("UPDATE sessions SET payload = ? WHERE hash = ?").run(seal(secrets, key, hash), hash);
  }

  deleteSession(token: string) {
    this.db.prepare("DELETE FROM sessions WHERE hash = ?").run(tokenHash(token));
  }

  link(subject: string, localId: string): GoogleLink | undefined {
    return this.db.prepare("SELECT localId, calendarId, eventId, etag, fingerprint FROM event_links WHERE subject = ? AND localId = ?")
      .get(subject, localId) as GoogleLink | undefined;
  }

  links(subject: string): GoogleLink[] {
    return this.db.prepare("SELECT localId, calendarId, eventId, etag, fingerprint FROM event_links WHERE subject = ?")
      .all(subject) as GoogleLink[];
  }

  reserve(subject: string, localId: string, calendarId: string, externalId: (generation: number) => string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.link(subject, localId);
      if (previous) {
        this.db.exec("COMMIT");
        return previous;
      }
      const generation = this.db.prepare("SELECT generation FROM event_generations WHERE subject = ? AND localId = ?")
        .get(subject, localId)?.generation;
      const eventId = externalId(Number(generation ?? 0));
      this.db.prepare("INSERT INTO event_links (subject, localId, calendarId, eventId) VALUES (?, ?, ?, ?)")
        .run(subject, localId, calendarId, eventId);
      this.db.exec("COMMIT");
      return { localId, calendarId, eventId, etag: null, fingerprint: null } satisfies GoogleLink;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  record(subject: string, link: GoogleLink) {
    this.db.prepare("UPDATE event_links SET etag = ?, fingerprint = ? WHERE subject = ? AND localId = ? AND eventId = ? AND calendarId = ?")
      .run(link.etag, link.fingerprint, subject, link.localId, link.eventId, link.calendarId);
  }

  unlink(subject: string, link: GoogleLink) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const deleted = this.db.prepare("DELETE FROM event_links WHERE subject = ? AND localId = ? AND eventId = ?")
        .run(subject, link.localId, link.eventId);
      if (deleted.changes) {
        this.db.prepare(`INSERT INTO event_generations VALUES (?, ?, 1)
          ON CONFLICT (subject, localId) DO UPDATE SET generation = generation + 1`)
          .run(subject, link.localId);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
