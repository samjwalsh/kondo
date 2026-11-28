// Words for a request's timing: the Telegram message, the morning summary and the page.
// No server imports, so the web page can use it too.

import type { RequestTiming } from "./shared.js";

/** e.g. "4s", "2m 28s", "1h 5m", "3 days 4h", "41 days". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const days = `${d} ${d === 1 ? "day" : "days"}`;
  return d < 14 && h % 24 ? `${days} ${h % 24}h` : days;
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IE", { day: "numeric", month: "short", timeZone: "UTC" });

/** A wait for a release only counts if it was at least this long. */
const MIN_RELEASE_WAIT_MS = 60 * 60_000;
/** Finding a download slower than this (with no release to wait for) is called out. */
const SLOW_FIND_MS = 60 * 60_000;

export function totalMs(t: RequestTiming): number {
  return Date.parse(t.sentAt) - Date.parse(t.requestedAt);
}

/** The steps, in order, e.g. ["found in 4s", "downloaded in 2m 28s", "in Plex and emailed 40s later"]. */
export function timingSteps(t: RequestTiming): string[] {
  const at = (iso: string) => Date.parse(iso);
  if (!t.importedAt) {
    if (t.alreadyHad) return ["it was already downloaded before the request"];
    return t.error ? [`no breakdown: ${t.error}`] : ["no download recorded since the request"];
  }
  const steps: string[] = [];
  let start = at(t.requestedAt);
  // Only a wait if it came out after the request and before the grab (a grab before the
  // official date was an early release, so nothing was waited for).
  const waited =
    t.release &&
    t.grabbedAt &&
    at(t.release.at) - start >= MIN_RELEASE_WAIT_MS &&
    at(t.release.at) <= at(t.grabbedAt)
      ? at(t.release.at) - start
      : 0;
  if (t.release && waited > 0) {
    const what = t.release.what === "air" ? "episode 1 to air" : "the release";
    steps.push(`waited ${duration(waited)} for ${what} (${day(t.release.at)})`);
    start += waited;
  }
  const bad =
    t.failedGrabs > 0
      ? ` (${t.failedGrabs} bad download${t.failedGrabs === 1 ? "" : "s"} first)`
      : "";
  if (t.grabbedAt) {
    const find = at(t.grabbedAt) - start;
    const after =
      waited > 0 ? (t.release?.what === "air" ? " after it aired" : " after it came out") : "";
    steps.push(
      waited === 0 && find >= SLOW_FIND_MS
        ? `took ${duration(find)} to find a download${bad}`
        : after
          ? `found ${duration(find)}${after}${bad}`
          : `found in ${duration(find)}${bad}`,
    );
    steps.push(`downloaded in ${duration(at(t.importedAt) - at(t.grabbedAt))}`);
  } else {
    steps.push(`found and downloaded in ${duration(at(t.importedAt) - start)}${bad}`);
  }
  steps.push(`in Plex and emailed ${duration(at(t.sentAt) - at(t.importedAt))} later`);
  return steps;
}

/** The Telegram message: a headline and one line per step. Plain text. */
export function timingText(name: string, user: string, t: RequestTiming): string {
  return [
    `📬 ${name}: emailed ${user} ${duration(totalMs(t))} after the request`,
    ...timingSteps(t).map((s) => `• ${s}`),
  ].join("\n");
}
