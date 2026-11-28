// When Kondo installs a Plex update, and when it tells Sam about one.

import type { PlexUpdateAttempt, PlexUpdateMode } from "./shared.js";

/** Compares "1.43.4.10903-e5521bd8c"-style versions by their numbers (the hash is ignored). */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => (v.split("-")[0] ?? "").split(".").map((n) => Number(n) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Real tries (not "nothing to install yet") per release before Kondo stops and asks Sam. */
export const MAX_TRIES = 2;
/** At most one try per release in this long (so a failed one is tried again the next night). */
export const RETRY_AFTER_MS = 12 * 3_600_000;
/** In automatic mode, a release still not installed after this long is reported. */
export const REPORT_AFTER_MS = 36 * 3_600_000;

export interface InstallInputs {
  mode: PlexUpdateMode;
  installed: string | null;
  available: string | null;
  setupOk: boolean;
  inWindow: boolean;
  paused: boolean;
  /** How long Plex has been idle (0 while someone's watching or Plex can't be asked). */
  quietMs: number;
  quietMinutes: number;
  attempts: PlexUpdateAttempt[];
  /** "Install now" from the page: skips the window, still waits for nobody watching. */
  now: number;
  force?: boolean;
}

const forRelease = (attempts: PlexUpdateAttempt[], version: string) =>
  attempts.filter((a) => a.to === version);

/** Null if Kondo should install now, else why not (for the page). */
export function installBlocker(i: InstallInputs): string | null {
  if (!i.installed || !i.available || compareVersions(i.available, i.installed) <= 0)
    return "Up to date";
  if (i.mode !== "auto" && !i.force) return "Automatic installs are off";
  if (!i.setupOk) return "The one-time sudo setup isn't done";
  const tries = forRelease(i.attempts, i.available);
  if (!i.force) {
    if (tries.filter((a) => !a.ok && !a.notYet).length >= MAX_TRIES)
      return `Tried ${MAX_TRIES} times; install it by hand`;
    const last = tries[0];
    if (last && i.now - Date.parse(last.at) < RETRY_AFTER_MS) return "Tries again tomorrow night";
    if (i.paused) return "Kondo is paused";
    if (!i.inWindow) return "Installs in the night window once nobody's watching";
  }
  if (i.quietMs < i.quietMinutes * 60_000)
    return `Waits until nobody has watched for ${i.quietMinutes} minutes`;
  return null;
}

/** The Needs a look entry for an update Sam should know about, or null. */
export function pendingNotice(i: {
  mode: PlexUpdateMode;
  installed: string | null;
  available: string | null;
  firstSeenAt: string | null;
  setupOk: boolean;
  attempts: PlexUpdateAttempt[];
  now: number;
}): { what: string; detail: string } | null {
  if (i.mode === "off" || !i.installed || !i.available) return null;
  if (compareVersions(i.available, i.installed) <= 0) return null;
  const what = `Plex update ${short(i.installed)} → ${short(i.available)}`;
  if (i.mode === "notify") return { what, detail: "Not installed yet" };
  if (!i.setupOk)
    return { what, detail: "Can't install it: run the one-time setup (see Plex updates page)" };
  const failed = forRelease(i.attempts, i.available).find((a) => !a.ok && !a.notYet);
  if (failed) return { what, detail: `Install failed: ${failed.message}` };
  const age = i.firstSeenAt ? i.now - Date.parse(i.firstSeenAt) : 0;
  if (age >= REPORT_AFTER_MS) return { what, detail: "Still not installed after a night" };
  return null;
}

/** "1.43.5.11079-b3b13e506" → "1.43.5" */
export function short(version: string): string {
  return (version.split("-")[0] ?? version).split(".").slice(0, 3).join(".");
}
