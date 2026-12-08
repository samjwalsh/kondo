// Finds bad downloads among Sonarr's and Radarr's torrents:
// - fakes, which carry programs (e.g. "NCIS S24E04.exe") instead of a video. Sonarr refuses to
//   import them but doesn't look for another release, so the episode stays missing.
// - stuck downloads, which never get their file list or stop getting further (often a fake swarm
//   with thousands of "peers" and no real seed). Sonarr shows them as downloading forever.
// Either way Sonarr/Radarr are told the grab failed (blocklist + search again), then it's deleted.
// Stuck downloads from private trackers are replaced too, but stay in qBittorrent (hit-and-run).

import type { JobContext } from "../../server/core/jobs.js";
import type { ArrClient, GrabRecord } from "../../server/integrations/arr.js";
import { errorMessage } from "../../server/integrations/http.js";
import type {
  QbittorrentClient,
  Torrent,
  TorrentFile,
} from "../../server/integrations/qbittorrent.js";
import type { DownloadsMode, PrivateMode, ProblemKind, Replacement } from "./shared.js";
import type { DownloadsStore } from "./store.js";

export const DEFAULT_BLOCKED = ["exe", "scr", "com", "bat", "cmd", "msi", "lnk", "vbs"];

/** Files whose extension is blocked (case-insensitive), whether or not they were downloaded. */
export function blockedFiles(files: TorrentFile[], extensions: string[]): string[] {
  const blocked = new Set(extensions.map((e) => e.replace(/^\*?\./, "").toLowerCase()));
  return files
    .map((f) => f.name.split("/").pop() ?? f.name)
    .filter((name) => {
      const dot = name.lastIndexOf(".");
      return dot > 0 && blocked.has(name.slice(dot + 1).toLowerCase());
    });
}

/** qBittorrent states in which a download is meant to be getting somewhere. */
const ACTIVE = new Set(["downloading", "stalledDL", "forcedDL", "metaDL", "forcedMetaDL"]);
const NO_METADATA = new Set(["metaDL", "forcedMetaDL"]);

export interface StuckRules {
  mode: DownloadsMode;
  /** Running this long without getting the torrent's file list. */
  metadataMinutes: number;
  /** Running this long without downloading another byte. */
  noProgressHours: number;
  /** The same, for a public download with no seeds and too few pieces among its peers. */
  noSeedsHours: number;
  /** Private-tracker downloads are never deleted (hit-and-run rules). */
  privateMode: PrivateMode;
}

/** "3 hours", "4 days". */
export function span(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 120) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}

/**
 * Why a download counts as stuck, or null. Also records how far it has got, so the next check
 * can tell whether it moved; stopped and queued time doesn't count.
 */
export async function stuckReason(
  torrent: Torrent,
  store: Pick<CheckDeps["store"], "progress" | "saveProgress" | "setHopelessSince">,
  rules: StuckRules,
  now: number,
  trackerWorking: (hash: string) => Promise<boolean>,
): Promise<string | null> {
  if (torrent.progress >= 1 || !ACTIVE.has(torrent.state)) return null;
  if (NO_METADATA.has(torrent.state)) {
    const active = torrent.timeActive * 1000;
    return active >= rules.metadataMinutes * 60_000 ? `No file list after ${span(active)}` : null;
  }
  const seen = store.progress(torrent.hash);
  if (!seen || seen.downloaded !== torrent.downloaded) {
    store.saveProgress(torrent.hash, torrent.downloaded, new Date(now).toISOString());
    return null;
  }
  const still = now - Date.parse(seen.since);
  const at = `${Math.floor(torrent.progress * 100)}%`;
  if (still >= rules.noProgressHours * 3_600_000) return `No progress for ${span(still)} at ${at}`;

  // Nobody connected has the missing pieces. That has to last, with a tracker answering all along:
  // after a restart or while the VPN is down, every download looks like this.
  const hopeless =
    torrent.private !== true &&
    torrent.seeds === 0 &&
    torrent.availability >= 0 &&
    torrent.availability < 1 &&
    (await trackerWorking(torrent.hash));
  if (!hopeless) {
    if (seen.hopelessSince) store.setHopelessSince(torrent.hash, null);
    return null;
  }
  if (!seen.hopelessSince) {
    store.setHopelessSince(torrent.hash, new Date(now).toISOString());
    return null;
  }
  const without = now - Date.parse(seen.hopelessSince);
  if (without < rules.noSeedsHours * 3_600_000) return null;
  return `No seeds or full copy for ${span(without)} at ${at}`;
}

export interface CheckDeps {
  store: DownloadsStore;
  qbittorrent: Pick<QbittorrentClient, "torrents" | "files" | "trackerWorking" | "deleteWithFiles">;
  arrs: Pick<
    ArrClient,
    "app" | "name" | "configured" | "grabOf" | "markFailed" | "replaceKeepingDownload"
  >[];
  mode: DownloadsMode;
  categories: string[];
  extensions: string[];
  stuck: StuckRules;
  /** Called for each stuck download Sonarr/Radarr were told to replace. */
  onReplaced?: (replacement: Replacement, why: string, kept: boolean) => void;
  now?: () => number;
}

export interface CheckResult {
  torrents: number;
  fakes: number;
  stuck: number;
  removed: number;
  /** Blocklisted and searched for again, but left in qBittorrent (private trackers). */
  replaced: number;
  failed: number;
  /** Fakes and stuck downloads still in qBittorrent after the check. */
  left: { fakes: number; stuck: number };
}

async function findGrab(
  deps: CheckDeps,
  hash: string,
): Promise<{ arr: CheckDeps["arrs"][number]; grab: GrabRecord } | null> {
  for (const arr of deps.arrs) {
    if (!arr.configured()) continue;
    const grab = await arr.grabOf(hash);
    if (grab) return { arr, grab };
  }
  return null;
}

const NOUN: Record<ProblemKind, string> = { fake: "fake", stuck: "stuck download" };

/** Remembers a replaced download, so Kondo can check later that another release was grabbed. */
function noteReplaced(
  deps: CheckDeps,
  torrent: Torrent,
  found: { arr: CheckDeps["arrs"][number]; grab: GrabRecord },
  why: string,
  kept: boolean,
): void {
  const { arr, grab } = found;
  const replacement: Replacement = {
    hash: torrent.hash,
    app: arr.app,
    what: grab.items.length > 1 ? `${grab.what} and ${grab.items.length - 1} more` : grab.what,
    items: grab.items,
    at: new Date((deps.now ?? Date.now)()).toISOString(),
  };
  deps.store.addReplacement(replacement);
  deps.onReplaced?.(replacement, why, kept);
}

/** Replaces a stuck private-tracker download without deleting it. */
async function replacePrivate(
  job: JobContext<unknown>,
  deps: CheckDeps,
  torrent: Torrent,
  why: string,
): Promise<"replaced" | "failed" | "ignored"> {
  const last = deps.store.last(torrent.hash);
  const base = { hash: torrent.hash, name: torrent.name, kind: "stuck" as const, badFiles: [] };
  let found: Awaited<ReturnType<typeof findGrab>> = null;
  const entry = () => ({
    ...base,
    app: found?.arr.app ?? null,
    what: found?.grab.what ?? null,
    indexer: found?.grab.indexer ?? null,
    problem: why,
  });
  try {
    found = await findGrab(deps, torrent.hash);
    if (!found || !(await found.arr.replaceKeepingDownload(torrent.hash))) {
      if (last?.action !== "found") {
        const detail = "Not in the Sonarr/Radarr queue, so there was nothing to replace";
        deps.store.log({ ...entry(), action: "found", detail });
        job.log(`Stuck: ${torrent.name} (${why}). ${detail}`);
      }
      return "ignored";
    }
    const detail = `${found.arr.name} is looking for another release; this one stays in qBittorrent (private tracker)`;
    deps.store.log({ ...entry(), action: "replaced", detail });
    job.log(`Replaced ${torrent.name} (${why}). ${detail}`);
    noteReplaced(deps, torrent, found, why, true);
    return "replaced";
  } catch (error) {
    const detail = `Couldn't replace it: ${errorMessage(error)}`;
    if (last?.action !== "error" || last.detail !== detail) {
      deps.store.log({ ...entry(), action: "error", detail });
    }
    job.log(`${torrent.name}: ${detail}`, "warn");
    return "failed";
  }
}

/** Reports or removes one bad download; true if it was removed. */
async function handle(
  job: JobContext<unknown>,
  deps: CheckDeps,
  torrent: Torrent,
  problem: { kind: ProblemKind; mode: DownloadsMode; badFiles: string[]; why: string | null },
): Promise<boolean> {
  const last = deps.store.last(torrent.hash);
  const found = await findGrab(deps, torrent.hash).catch(() => null);
  const base = {
    hash: torrent.hash,
    name: torrent.name,
    kind: problem.kind,
    app: found?.arr.app ?? null,
    what: found?.grab.what ?? null,
    indexer: found?.grab.indexer ?? null,
    badFiles: problem.badFiles,
    problem: problem.why,
  };
  const what = problem.why ?? problem.badFiles.join(", ");

  if (problem.mode !== "remove") {
    if (last?.action !== "found" || last.kind !== problem.kind) {
      deps.store.log({ ...base, action: "found", detail: null });
      job.log(`${NOUN[problem.kind]}: ${torrent.name} (${what}); report-only, so it's left alone`);
    }
    return false;
  }

  try {
    // Blocklist it first (Sonarr/Radarr then search for another release); only then delete.
    if (found) await found.arr.markFailed(found.grab.id);
    await deps.qbittorrent.deleteWithFiles([torrent.hash]);
    const detail = found
      ? `Marked as failed in ${found.arr.name}, which is looking for another release`
      : "No Sonarr/Radarr record of it, so it was only removed from qBittorrent";
    deps.store.log({ ...base, action: "removed", detail });
    job.log(`Removed ${NOUN[problem.kind]} ${torrent.name} (${what}). ${detail}`);
    if (found && problem.kind === "stuck") noteReplaced(deps, torrent, found, what, false);
    return true;
  } catch (error) {
    const detail = `Couldn't remove it: ${errorMessage(error)}`;
    if (last?.action !== "error" || last.detail !== detail) {
      deps.store.log({ ...base, action: "error", detail });
    }
    job.log(`${torrent.name}: ${detail}`, "warn");
    return false;
  }
}

export async function runCheck(job: JobContext<unknown>, deps: CheckDeps): Promise<CheckResult> {
  const now = deps.now ?? Date.now;
  const categories = new Set(deps.categories);
  const torrents = (await deps.qbittorrent.torrents()).filter((t) => categories.has(t.category));
  const result: CheckResult = {
    torrents: torrents.length,
    fakes: 0,
    stuck: 0,
    removed: 0,
    replaced: 0,
    failed: 0,
    left: { fakes: 0, stuck: 0 },
  };
  const count = (kind: ProblemKind, removed: boolean, mode: DownloadsMode) => {
    if (removed) result.removed++;
    else {
      result.left[kind === "fake" ? "fakes" : "stuck"]++;
      if (mode === "remove") result.failed++;
    }
  };

  for (const [i, torrent] of torrents.entries()) {
    await job.checkpoint();
    job.progress(i / torrents.length, `Looking inside ${i + 1} of ${torrents.length}`);

    if (deps.mode !== "off") {
      const bad = blockedFiles(await deps.qbittorrent.files(torrent.hash), deps.extensions);
      if (bad.length > 0) {
        result.fakes++;
        const removed = await handle(job, deps, torrent, {
          kind: "fake",
          mode: deps.mode,
          badFiles: bad,
          why: null,
        });
        count("fake", removed, deps.mode);
        continue;
      }
    }

    if (deps.stuck.mode === "off") continue;
    const isPrivate = torrent.private === true;
    if (isPrivate && deps.stuck.privateMode === "leave") continue;
    // Already replaced: it only stays in qBittorrent for the tracker's sake.
    if (isPrivate && deps.store.last(torrent.hash)?.action === "replaced") continue;
    const why = await stuckReason(torrent, deps.store, deps.stuck, now(), (hash) =>
      deps.qbittorrent.trackerWorking(hash),
    );
    if (!why) continue;
    result.stuck++;
    if (isPrivate && deps.stuck.mode === "remove") {
      const outcome = await replacePrivate(job, deps, torrent, why);
      if (outcome === "replaced") result.replaced++;
      if (outcome === "failed") count("stuck", false, "remove");
      continue;
    }
    const removed = await handle(job, deps, torrent, {
      kind: "stuck",
      mode: deps.stuck.mode,
      badFiles: [],
      why,
    });
    count("stuck", removed, deps.stuck.mode);
  }

  // Downloads that finished, stopped or went away start their clock again next time.
  deps.store.keepProgress(
    torrents.filter((t) => t.progress < 1 && ACTIVE.has(t.state)).map((t) => t.hash),
  );
  return result;
}

/** How long Sonarr/Radarr get to grab another release before Kondo says they haven't. */
const REPLACEMENT_MS = 3_600_000;

/**
 * Checks, an hour after each replacement, that another release was grabbed (or the file is there
 * anyway). If not, `tell` is called; one that can't be checked or told is tried again next time.
 */
export async function checkReplacements(deps: {
  store: Pick<DownloadsStore, "replacements" | "dropReplacement">;
  arrs: Pick<ArrClient, "app" | "name" | "configured" | "stillMissing">[];
  tell: (text: string) => Promise<void>;
  warn: (text: string) => void;
  now?: number;
}): Promise<void> {
  const now = deps.now ?? Date.now();
  for (const r of deps.store.replacements()) {
    if (now - Date.parse(r.at) < REPLACEMENT_MS) continue;
    try {
      const arr = deps.arrs.find((a) => a.app === r.app && a.configured());
      const missing = arr ? await arr.stillMissing(r.items) : [];
      if (arr && missing.length > 0) {
        const part = r.items.length > 1 ? ` (${missing.length} of ${r.items.length} missing)` : "";
        await deps.tell(
          `⚠️ ${r.what}: ${arr.name} hasn't found another release after an hour${part}. You may need to pick one yourself.`,
        );
      }
      deps.store.dropReplacement(r.hash);
    } catch (error) {
      deps.warn(`Couldn't check the replacement for ${r.what}: ${errorMessage(error)}`);
    }
  }
}
