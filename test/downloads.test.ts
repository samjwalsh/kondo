import { describe, expect, it } from "vitest";
import { coreMigrations, migrate, openDb } from "../src/server/core/db.js";
import type { JobContext } from "../src/server/core/jobs.js";
import type { GrabRecord } from "../src/server/integrations/arr.js";
import type { Torrent, TorrentFile } from "../src/server/integrations/qbittorrent.js";
import {
  blockedFiles,
  checkReplacements,
  DEFAULT_BLOCKED,
  runCheck,
  type StuckRules,
} from "../src/tools/downloads/check.js";
import type { DownloadsMode } from "../src/tools/downloads/shared.js";
import { DownloadsStore, migrations } from "../src/tools/downloads/store.js";
import { tempDir } from "./helpers.js";

const job = {
  id: 1,
  payload: {},
  signal: new AbortController().signal,
  progress: () => {},
  log: () => {},
  pausedMs: () => 0,
  checkpoint: async () => {},
  run: () => Promise.reject(new Error("no processes")),
} as JobContext<unknown>;

const file = (name: string, priority = 1): TorrentFile => ({ name, size: 1e9, priority });

const FAKE: Torrent = {
  hash: "f254d6c6aa",
  name: "NCIS S24E04 Like Subscribe 1080p WEB H264-FLUX",
  category: "sonarr",
  state: "uploading",
  size: 1.1e9,
  contentPath: "/plex/temp/NCIS S24E04 Like Subscribe 1080p WEB H264-FLUX",
  progress: 1,
  downloaded: 1.1e9,
  timeActive: 3600,
  private: false,
  seeds: 5,
  availability: 5,
};
const REAL: Torrent = { ...FAKE, hash: "aa11", name: "NCIS.S20.1080p.AMZN.WEB-DL" };
const MINE: Torrent = { ...FAKE, hash: "bb22", name: "Some installer", category: "" };

const OFF: StuckRules = {
  mode: "off",
  metadataMinutes: 60,
  noProgressHours: 6,
  noSeedsHours: 1,
  privateMode: "replace",
};

function setup(
  mode: DownloadsMode,
  options: {
    markFailedError?: Error;
    noGrab?: boolean;
    torrents?: Torrent[];
    stuck?: StuckRules;
    now?: () => number;
  } = {},
) {
  const db = openDb(tempDir());
  migrate(db, "core", coreMigrations);
  migrate(db, "tool:downloads", migrations);
  const store = new DownloadsStore(db);
  const calls: string[] = [];
  const files: Record<string, TorrentFile[]> = {
    [FAKE.hash]: [
      file("NCIS S24E04 Like Subscribe 1080p WEB H264-FLUX/NCIS S24E04.exe", 0),
      file("NCIS S24E04 Like Subscribe 1080p WEB H264-FLUX/vis/Countdown.S01E07.mkv"),
    ],
    [REAL.hash]: [file("NCIS.S20.1080p.AMZN.WEB-DL/NCIS.S20E01.mkv")],
    [MINE.hash]: [file("setup.exe")],
  };
  const grab: GrabRecord = {
    id: 77,
    sourceTitle: FAKE.name,
    what: "NCIS S24E04",
    indexer: "Nyaa.si (Prowlarr)",
    items: [501],
  };
  const deps = {
    store,
    qbittorrent: {
      torrents: async () => options.torrents ?? [FAKE, REAL, MINE],
      files: async (hash: string) => files[hash] ?? [],
      trackerWorking: async (_hash: string) => true,
      deleteWithFiles: async (hashes: string[]) => void calls.push(`delete ${hashes.join()}`),
    },
    arrs: [
      {
        app: "sonarr" as const,
        name: "Sonarr",
        configured: () => true,
        grabOf: async (hash: string) =>
          hash !== REAL.hash && !options.noGrab
            ? { ...grab, id: hash === FAKE.hash ? 77 : 88 }
            : null,
        markFailed: async (id: number) => {
          if (options.markFailedError) throw options.markFailedError;
          calls.push(`markFailed ${id}`);
        },
        replaceKeepingDownload: async (hash: string) => {
          calls.push(`replace ${hash}`);
          return true;
        },
      },
    ],
    mode,
    categories: ["sonarr", "radarr"],
    extensions: DEFAULT_BLOCKED,
    stuck: options.stuck ?? OFF,
    now: options.now,
  };
  return { store, calls, deps };
}

describe("fake downloads", () => {
  it("spots programs among a torrent's files, even ones qBittorrent skipped", () => {
    expect(blockedFiles([file("a/Episode.EXE", 0), file("a/vis/x.mkv")], DEFAULT_BLOCKED)).toEqual([
      "Episode.EXE",
    ]);
    expect(blockedFiles([file("Show.S01E01.mkv"), file("Show.nfo")], DEFAULT_BLOCKED)).toEqual([]);
    expect(blockedFiles([file("a/run.lnk")], ["*.lnk"])).toEqual(["run.lnk"]);
  });

  it("only reports in report mode, once, and leaves other categories alone", async () => {
    const t = setup("report");
    const result = await runCheck(job, t.deps);
    expect(result).toEqual({
      torrents: 2,
      fakes: 1,
      stuck: 0,
      removed: 0,
      replaced: 0,
      failed: 0,
      left: { fakes: 1, stuck: 0 },
    });
    expect(t.calls).toEqual([]);
    await runCheck(job, t.deps);
    expect(t.store.entries({ limit: 10 })).toMatchObject([
      { action: "found", what: "NCIS S24E04", app: "sonarr", badFiles: ["NCIS S24E04.exe"] },
    ]);
  });

  it("blocklists in Sonarr first, then deletes the torrent", async () => {
    const t = setup("remove");
    const result = await runCheck(job, t.deps);
    expect(result).toMatchObject({ fakes: 1, removed: 1 });
    expect(t.calls).toEqual(["markFailed 77", `delete ${FAKE.hash}`]);
    expect(t.store.entries({ limit: 10 })[0]).toMatchObject({
      action: "removed",
      indexer: "Nyaa.si (Prowlarr)",
      detail: expect.stringMatching(/looking for another release/),
    });
  });

  it("keeps the torrent if Sonarr can't be told, and says so only once", async () => {
    const t = setup("remove", { markFailedError: new Error("Sonarr is down") });
    await runCheck(job, t.deps);
    await runCheck(job, t.deps);
    expect(t.calls).toEqual([]);
    const entries = t.store.entries({ limit: 10 });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: "error",
      detail: "Couldn't remove it: Sonarr is down",
    });
  });

  it("still removes a fake that Sonarr has no record of", async () => {
    const t = setup("remove", { noGrab: true });
    await runCheck(job, t.deps);
    expect(t.calls).toEqual([`delete ${FAKE.hash}`]);
    expect(t.store.entries({ limit: 1 })[0]?.detail).toMatch(/only removed from qBittorrent/);
  });
});

const HOUR = 3_600_000;
const NO_FILE_LIST: Torrent = {
  ...REAL,
  hash: "cc33",
  name: "South.Park.S29E05.1080p.AMZN.WEB-DL.DDP5.1.H.264-RARBG",
  state: "metaDL",
  size: 0,
  progress: 0,
  downloaded: 0,
  timeActive: 4 * 24 * 3600,
  private: null,
};
const STALLED: Torrent = {
  ...REAL,
  hash: "dd44",
  name: "MobLand.S02E09.1080p",
  state: "stalledDL",
  progress: 0.42,
  downloaded: 4e8,
  timeActive: 3 * 24 * 3600,
};
const RULES: StuckRules = {
  mode: "remove",
  metadataMinutes: 60,
  noProgressHours: 6,
  noSeedsHours: 1,
  privateMode: "replace",
};

describe("stuck downloads", () => {
  it("removes a download that never got its file list, after blocklisting it", async () => {
    const t = setup("remove", { torrents: [NO_FILE_LIST], stuck: RULES });
    const result = await runCheck(job, t.deps);
    expect(result).toMatchObject({ stuck: 1, removed: 1, left: { stuck: 0 } });
    expect(t.calls).toEqual(["markFailed 88", `delete ${NO_FILE_LIST.hash}`]);
    expect(t.store.entries({ limit: 1 })[0]).toMatchObject({
      kind: "stuck",
      action: "removed",
      problem: "No file list after 4 days",
      badFiles: [],
    });
  });

  it("gives a new magnet link time to get its file list", async () => {
    const t = setup("remove", {
      torrents: [{ ...NO_FILE_LIST, timeActive: 20 * 60 }],
      stuck: RULES,
    });
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 0 });
    expect(t.calls).toEqual([]);
  });

  it("counts hours without progress from when Kondo saw it move, not stopped time", async () => {
    let now = Date.parse("2026-11-10T00:00:00Z");
    let torrent = STALLED;
    const t = setup("remove", { torrents: [], stuck: RULES, now: () => now });
    t.deps.qbittorrent.torrents = async () => [torrent];

    await runCheck(job, t.deps); // first sighting starts the clock
    now += 5 * HOUR;
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 0 });

    torrent = { ...STALLED, downloaded: STALLED.downloaded + 1e6 }; // moved: clock restarts
    now += 2 * HOUR;
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 0 });

    torrent = { ...torrent, state: "stoppedDL" }; // stopped: forgotten
    now += 10 * HOUR;
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 0 });
    torrent = { ...torrent, state: "stalledDL" };
    await runCheck(job, t.deps);
    now += 5 * HOUR;
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 0 });

    now += 2 * HOUR;
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 1, removed: 1 });
    expect(t.store.entries({ limit: 1 })[0]?.problem).toBe("No progress for 7 hours at 42%");
  });

  it("can leave private-tracker downloads alone, and always leaves finished ones and queued ones alone", async () => {
    const t = setup("remove", {
      torrents: [
        { ...NO_FILE_LIST, hash: "p1", private: true },
        { ...NO_FILE_LIST, hash: "q1", state: "queuedDL" },
        { ...NO_FILE_LIST, hash: "s1", state: "stalledUP", progress: 1 },
      ],
      stuck: { ...RULES, privateMode: "leave" },
    });
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 0 });
    expect(t.calls).toEqual([]);
  });

  it("only reports in report mode, once, and keeps fakes on their own setting", async () => {
    const t = setup("off", {
      torrents: [FAKE, NO_FILE_LIST],
      stuck: { ...RULES, mode: "report" },
    });
    await runCheck(job, t.deps);
    const result = await runCheck(job, t.deps);
    expect(result).toMatchObject({ fakes: 0, stuck: 1, removed: 0, left: { stuck: 1 } });
    expect(t.calls).toEqual([]);
    expect(t.store.entries({ limit: 10 })).toMatchObject([{ kind: "stuck", action: "found" }]);
  });

  it("replaces a stuck private download once, without ever deleting it", async () => {
    let now = Date.parse("2026-12-08T00:00:00Z");
    const t = setup("remove", {
      torrents: [{ ...STALLED, private: true, seeds: 0, availability: 0.42 }],
      stuck: RULES,
      now: () => now,
    });
    await runCheck(job, t.deps);
    now += 5 * HOUR; // the one-hour rule is for public downloads
    await runCheck(job, t.deps);
    expect(t.calls).toEqual([]);
    now += HOUR;
    expect(await runCheck(job, t.deps)).toMatchObject({
      replaced: 1,
      removed: 0,
      left: { stuck: 0 },
    });
    now += 12 * HOUR;
    await runCheck(job, t.deps);
    expect(t.calls).toEqual([`replace ${STALLED.hash}`]);
    expect(t.store.replacements()).toMatchObject([{ what: "NCIS S24E04", items: [501] }]);
  });

  it("gives up after an hour when nobody has the missing pieces", async () => {
    let now = Date.parse("2026-12-08T00:00:00Z");
    let torrent: Torrent = STALLED;
    let working = true;
    const t = setup("remove", { stuck: RULES, now: () => now });
    t.deps.qbittorrent.torrents = async () => [torrent];
    t.deps.qbittorrent.trackerWorking = async () => working;
    await runCheck(job, t.deps);

    // Seeds gone after two quiet hours: the hour starts now, not back then.
    now += 2 * HOUR;
    torrent = { ...STALLED, seeds: 0, availability: 0.99 };
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 0 });

    // No tracker answers either: our connection may be down, so the hour starts again after it.
    now += HOUR;
    working = false;
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 0 });
    working = true;
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 0 });

    now += HOUR;
    expect(await runCheck(job, t.deps)).toMatchObject({ stuck: 1, removed: 1 });
    expect(t.calls).toEqual(["markFailed 88", `delete ${STALLED.hash}`]);
  });

  it("says once when no other release was grabbed within an hour", async () => {
    const t = setup("remove");
    const at = Date.parse("2026-12-08T00:00:00Z");
    for (const [hash, item] of [
      ["a", 1],
      ["b", 2],
    ] as const) {
      t.store.addReplacement({
        hash,
        app: "radarr",
        what: `Film ${item}`,
        items: [item],
        at: new Date(at).toISOString(),
      });
    }
    const told: string[] = [];
    let down = true;
    const check = (now: number) =>
      checkReplacements({
        store: t.store,
        arrs: [
          {
            app: "radarr",
            name: "Radarr",
            configured: () => true,
            stillMissing: async (ids) => ids.filter((id) => id === 2),
          },
        ],
        tell: async (text) => {
          if (down) throw new Error("Telegram is down");
          told.push(text);
        },
        warn: () => {},
        now,
      });
    await check(at + HOUR / 2);
    expect(t.store.replacements()).toHaveLength(2);
    await check(at + HOUR);
    expect(t.store.replacements()).toMatchObject([{ hash: "b" }]);
    down = false;
    await check(at + HOUR);
    await check(at + 2 * HOUR);
    expect(told).toEqual([expect.stringMatching(/^⚠️ Film 2: Radarr hasn't found another/)]);
  });
});

describe("collection packs", () => {
  it("picks the one file named for the movie, and nothing when it's unclear", async () => {
    const { pickMovieFile } = await import("../src/server/integrations/arr.js");
    const files = [
      { path: "/p/The.Hunger.Games.Catching.Fire.2013.1080p.mp4" },
      { path: "/p/The.Hunger.Games.2012.1080p.mp4" },
      { path: "/p/The.Hunger.Games.Mockingjay.Part.1.2014.1080p.mp4" },
    ];
    expect(pickMovieFile(files, "The Hunger Games", 2012)?.path).toBe(files[1]?.path);
    expect(pickMovieFile(files, "The Hunger Games", 2020)).toBeNull();
    expect(pickMovieFile([files[1]!, files[1]!], "The Hunger Games", 2012)).toBeNull();
    expect(pickMovieFile(files, "The Hunger Games", undefined)).toBeNull();
  });
});
