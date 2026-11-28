import type { Db, Migration } from "../../server/core/db.js";
import type { PlexUpdateAttempt } from "./shared.js";

export const migrations: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE plexupdate_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        from_version TEXT NOT NULL,
        to_version TEXT NOT NULL,
        ok INTEGER NOT NULL,
        not_yet INTEGER NOT NULL,
        message TEXT NOT NULL
      );
      CREATE TABLE plexupdate_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `,
  },
];

export interface PlexUpdateMeta {
  installed: string | null;
  available: { version: string; added: string[]; fixed: string[] } | null;
  firstSeenAt: string | null;
  checkedAt: string | null;
  checkError: string | null;
  setup: { ok: boolean; message: string };
}

const EMPTY: PlexUpdateMeta = {
  installed: null,
  available: null,
  firstSeenAt: null,
  checkedAt: null,
  checkError: null,
  setup: { ok: false, message: "Not checked yet" },
};

export class PlexUpdateStore {
  constructor(private readonly db: Db) {}

  meta(): PlexUpdateMeta {
    const row = this.db.prepare("SELECT value FROM plexupdate_meta WHERE key = 'state'").get();
    return row ? { ...EMPTY, ...(JSON.parse(String(row.value)) as PlexUpdateMeta) } : EMPTY;
  }

  setMeta(changes: Partial<PlexUpdateMeta>): PlexUpdateMeta {
    const next = { ...this.meta(), ...changes };
    this.db
      .prepare("INSERT OR REPLACE INTO plexupdate_meta (key, value) VALUES ('state', ?)")
      .run(JSON.stringify(next));
    return next;
  }

  addAttempt(a: PlexUpdateAttempt): void {
    this.db
      .prepare(
        "INSERT INTO plexupdate_attempts (at, from_version, to_version, ok, not_yet, message) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(a.at, a.from, a.to, a.ok ? 1 : 0, a.notYet ? 1 : 0, a.message);
  }

  /** Newest first. */
  attempts(options: { since?: string; limit?: number } = {}): PlexUpdateAttempt[] {
    return this.db
      .prepare("SELECT * FROM plexupdate_attempts WHERE at >= ? ORDER BY id DESC LIMIT ?")
      .all(options.since ?? "", options.limit ?? 20)
      .map((r) => ({
        at: String(r.at),
        from: String(r.from_version),
        to: String(r.to_version),
        ok: Number(r.ok) === 1,
        notYet: Number(r.not_yet) === 1,
        message: String(r.message),
      }));
  }
}
