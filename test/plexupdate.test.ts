import { describe, expect, it } from "vitest";
import { coreMigrations, migrate, openDb } from "../src/server/core/db.js";
import {
  compareVersions,
  type InstallInputs,
  installBlocker,
  pendingNotice,
  short,
} from "../src/tools/plexupdate/logic.js";
import type { PlexUpdateAttempt } from "../src/tools/plexupdate/shared.js";
import { migrations, PlexUpdateStore } from "../src/tools/plexupdate/store.js";
import { tempDir } from "./helpers.js";

const OLD = "1.43.4.10903-e5521bd8c";
const NEW = "1.43.5.11079-b3b13e506";
const NOW = Date.parse("2026-11-29T03:00:00Z");

const inputs = (over: Partial<InstallInputs> = {}): InstallInputs => ({
  mode: "auto",
  installed: OLD,
  available: NEW,
  setupOk: true,
  inWindow: true,
  paused: false,
  quietMs: 60 * 60_000,
  quietMinutes: 30,
  attempts: [],
  now: NOW,
  ...over,
});

const attempt = (over: Partial<PlexUpdateAttempt>): PlexUpdateAttempt => ({
  at: new Date(NOW - 60_000).toISOString(),
  from: OLD,
  to: NEW,
  ok: false,
  notYet: false,
  message: "apt failed",
  ...over,
});

describe("Plex updates", () => {
  it("compares versions by their numbers", () => {
    expect(compareVersions(NEW, OLD)).toBeGreaterThan(0);
    expect(compareVersions(OLD, NEW)).toBeLessThan(0);
    expect(compareVersions("1.43.4.10903-aaa", "1.43.4.10903-bbb")).toBe(0);
    expect(compareVersions("1.100.0.1-x", "1.99.9.9-x")).toBeGreaterThan(0);
    expect(short(NEW)).toBe("1.43.5");
  });

  it("installs only in the window, when nobody has been watching, with the setup done", () => {
    expect(installBlocker(inputs())).toBeNull();
    expect(installBlocker(inputs({ inWindow: false }))).toMatch(/night window/);
    expect(installBlocker(inputs({ quietMs: 5 * 60_000 }))).toMatch(/nobody has watched for 30/);
    expect(installBlocker(inputs({ setupOk: false }))).toMatch(/sudo setup/);
    expect(installBlocker(inputs({ paused: true }))).toMatch(/paused/);
    expect(installBlocker(inputs({ mode: "notify" }))).toMatch(/off/);
    expect(installBlocker(inputs({ available: OLD }))).toBe("Up to date");
  });

  it("Install now skips the window but still waits for nobody watching", () => {
    expect(installBlocker(inputs({ inWindow: false, mode: "notify", force: true }))).toBeNull();
    expect(installBlocker(inputs({ force: true, quietMs: 0 }))).toMatch(/nobody has watched/);
  });

  it("tries once a night, twice in all, and not again by itself after that", () => {
    expect(installBlocker(inputs({ attempts: [attempt({})] }))).toMatch(/tomorrow night/);
    const yesterday = attempt({ at: new Date(NOW - 24 * 3_600_000).toISOString() });
    expect(installBlocker(inputs({ attempts: [yesterday] }))).toBeNull();
    expect(installBlocker(inputs({ attempts: [yesterday, yesterday] }))).toMatch(/by hand/);
    // "Not in the repo yet" isn't a failure: it keeps trying each night.
    const notYet = attempt({ notYet: true, at: yesterday.at });
    expect(installBlocker(inputs({ attempts: [notYet, notYet, notYet] }))).toBeNull();
  });

  it("lists an update in Needs a look only when it needs Sam", () => {
    const base = {
      mode: "auto" as const,
      installed: OLD,
      available: NEW,
      firstSeenAt: new Date(NOW - 3_600_000).toISOString(),
      setupOk: true,
      attempts: [] as PlexUpdateAttempt[],
      now: NOW,
    };
    expect(pendingNotice(base)).toBeNull();
    expect(pendingNotice({ ...base, mode: "notify" })).toEqual({
      what: "Plex update 1.43.4 → 1.43.5",
      detail: "Not installed yet",
    });
    expect(pendingNotice({ ...base, setupOk: false })?.detail).toMatch(/one-time setup/);
    expect(pendingNotice({ ...base, attempts: [attempt({})] })?.detail).toBe(
      "Install failed: apt failed",
    );
    expect(
      pendingNotice({ ...base, firstSeenAt: new Date(NOW - 40 * 3_600_000).toISOString() })?.detail,
    ).toMatch(/after a night/);
    expect(pendingNotice({ ...base, mode: "off" })).toBeNull();
    expect(pendingNotice({ ...base, available: null })).toBeNull();
  });

  it("keeps state and attempts", () => {
    const db = openDb(tempDir());
    migrate(db, "core", coreMigrations);
    migrate(db, "tool:plexupdate", migrations);
    const store = new PlexUpdateStore(db);
    expect(store.meta().setup.ok).toBe(false);
    store.setMeta({ installed: OLD, setup: { ok: true, message: "ok" } });
    expect(store.meta()).toMatchObject({ installed: OLD, setup: { ok: true } });
    store.addAttempt(attempt({ at: "2026-11-28T03:00:00Z" }));
    store.addAttempt(attempt({ at: "2026-11-29T03:00:00Z", ok: true }));
    expect(store.attempts().map((a) => a.ok)).toEqual([true, false]);
    expect(store.attempts({ since: "2026-11-29T00:00:00Z" })).toHaveLength(1);
  });
});
