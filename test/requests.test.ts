import { describe, expect, it } from "vitest";
import { coreMigrations, migrate, openDb } from "../src/server/core/db.js";
import type { EmailMessage } from "../src/server/integrations/email.js";
import type { SeerrRequest, SeerrTitle } from "../src/server/integrations/seerr.js";
import { firstSeason, MAX_ATTEMPTS, runCheck } from "../src/tools/requests/check.js";
import { duration, timingSteps, timingText } from "../src/tools/requests/format.js";
import { buildMessage, firstName, readyLines } from "../src/tools/requests/message.js";
import type { RequestTiming } from "../src/tools/requests/shared.js";
import { migrations, RequestsStore } from "../src/tools/requests/store.js";
import { pickDownload, requestTiming } from "../src/tools/requests/timing.js";
import { tempDir } from "./helpers.js";

const movieRequest = (id: number, mediaStatus: number): SeerrRequest => ({
  id,
  status: 2,
  type: "movie",
  is4k: false,
  createdAt: "2026-11-01T00:00:00Z",
  media: { tmdbId: 100 + id, status: mediaStatus },
  requestedBy: { id: 7, email: "amy@example.com", displayName: "Amy" },
});

const showRequest = (id: number, seasons: number[], mediaStatus = 4): SeerrRequest => ({
  id,
  status: 2,
  type: "tv",
  is4k: false,
  createdAt: "2026-11-01T00:00:00Z",
  media: { tmdbId: 500, status: mediaStatus },
  seasons: seasons.map((seasonNumber) => ({ seasonNumber })),
  requestedBy: { id: 8, displayName: "Ben" },
});

function setup() {
  const db = openDb(tempDir());
  migrate(db, "core", coreMigrations);
  migrate(db, "tool:requests", migrations);
  const store = new RequestsStore(db);
  const state = {
    requests: [] as SeerrRequest[],
    movieStatus: new Map<number, number>(),
    seasonStatus: [{ seasonNumber: 1, status: 4 }] as { seasonNumber: number; status: number }[],
    plexEpisodes: [2, 3] as number[] | null,
    plexConfigured: true,
    sendError: null as Error | null,
  };
  const sent: EmailMessage[] = [];
  const seerr = {
    requests: async () => state.requests,
    userEmail: async (id: number) => (id === 8 ? "ben@example.com" : null),
    main: async () => ({ applicationUrl: "https://requests.example", applicationTitle: "Seerr" }),
    title: async (type: "movie" | "tv", tmdbId: number): Promise<SeerrTitle> =>
      type === "movie"
        ? {
            title: `Film ${tmdbId}`,
            year: "2025",
            posterPath: "/p.jpg",
            episodeCounts: new Map(),
            media: {
              status: state.movieStatus.get(tmdbId) ?? 5,
              seasons: [],
              ratingKey: "1",
              plexUrl: "https://app.plex.tv/x",
            },
          }
        : {
            title: "The Show",
            year: "2026",
            posterPath: null,
            episodeCounts: new Map([
              [1, 8],
              [2, 10],
            ]),
            media: { status: 4, seasons: state.seasonStatus, ratingKey: "55", plexUrl: null },
          },
  };
  const plex = {
    configured: () => state.plexConfigured,
    episodeNumbers: async () => state.plexEpisodes,
  };
  const email = {
    send: async (m: EmailMessage) => {
      if (state.sendError) throw state.sendError;
      sent.push(m);
    },
  };
  let now = Date.parse("2026-11-12T20:00:00Z");
  const check = () => {
    now += 5 * 60_000;
    return runCheck({ store, seerr, plex, email, now: () => now });
  };
  return { store, state, sent, check };
}

describe("request emails", () => {
  it("picks the lowest requested season, specials only when alone", () => {
    expect(firstSeason(showRequest(1, [3, 2, 0]))).toBe(2);
    expect(firstSeason(showRequest(1, [0]))).toBe(0);
    expect(firstSeason(showRequest(1, []))).toBeNull();
  });

  it("emails nobody on the first check, only about what becomes ready afterwards", async () => {
    const t = setup();
    t.state.requests = [movieRequest(1, 5), movieRequest(2, 3)];
    const first = await t.check();
    expect(first).toMatchObject({ sent: 0, before: 1, waiting: 1 });
    expect(t.sent).toHaveLength(0);

    t.state.requests = [movieRequest(1, 5), movieRequest(2, 5)];
    expect(await t.check()).toMatchObject({ sent: 1, before: 0, waiting: 0 });
    expect(t.sent).toMatchObject([
      { to: "amy@example.com", subject: "Film 102 is ready to watch" },
    ]);
    expect(t.sent[0]?.html).toContain("https://app.plex.tv/x");

    await t.check();
    expect(t.sent).toHaveLength(1);
    expect(t.store.recent({ limit: 10 })).toMatchObject([
      { requestId: 2, status: "sent", user: "Amy" },
    ]);
  });

  it("waits for episode 1 of the first requested season", async () => {
    const t = setup();
    await t.check(); // first check, nothing requested yet
    t.state.requests = [showRequest(3, [1, 2])];
    expect(await t.check()).toMatchObject({ sent: 0, waiting: 1 });

    t.state.plexEpisodes = [1, 2, 3];
    expect(await t.check()).toMatchObject({ sent: 1 });
    // The request list had no address, so it was looked up.
    expect(t.sent[0]?.to).toBe("ben@example.com");
    expect(t.sent[0]?.text).toContain("3 of 8 episodes of season 1 so far");
    expect(t.sent[0]?.text).toContain("The other seasons you asked for will follow.");
    expect(t.sent[0]?.text).toContain("https://requests.example/tv/500");
  });

  it("counts a specials-only request as ready once any special is in Plex", async () => {
    const t = setup();
    await t.check();
    t.state.seasonStatus = [{ seasonNumber: 0, status: 4 }];
    t.state.plexEpisodes = [];
    t.state.requests = [showRequest(12, [0])];
    expect(await t.check()).toMatchObject({ sent: 0, waiting: 1 });
    t.state.plexEpisodes = [45, 46];
    expect(await t.check()).toMatchObject({ sent: 1 });
    expect(t.sent[0]?.text).toContain("2 episodes of the specials so far");
  });

  it("says why a request isn't ready", async () => {
    const t = setup();
    await t.check();
    t.state.requests = [movieRequest(13, 7), showRequest(14, [1])];
    await t.check();
    expect(JSON.parse(t.store.meta("waitingList") ?? "[]")).toMatchObject([
      { requestId: 13, title: "Film 113", reason: "Deleted from Plex" },
      { requestId: 14, title: "The Show", reason: "Season 1: no episode 1 in Plex (has 2, 3)" },
    ]);
  });

  it("counts a complete season as ready without asking Plex", async () => {
    const t = setup();
    await t.check();
    t.state.seasonStatus = [{ seasonNumber: 1, status: 5 }];
    t.state.plexEpisodes = null;
    t.state.requests = [showRequest(4, [1], 5)];
    expect(await t.check()).toMatchObject({ sent: 1 });
    expect(t.sent[0]?.text).toContain("is now on Plex: all 8 episodes of season 1.");
  });

  it("ignores pending, declined and 4K requests", async () => {
    const t = setup();
    await t.check();
    t.state.requests = [
      { ...movieRequest(5, 5), status: 1 },
      { ...movieRequest(6, 5), status: 3 },
      { ...movieRequest(7, 5), is4k: true },
    ];
    expect(await t.check()).toMatchObject({ sent: 0, waiting: 0 });
  });

  it("retries a failed email, then gives up", async () => {
    const t = setup();
    await t.check();
    t.state.requests = [movieRequest(8, 5)];
    t.state.sendError = new Error("Resend refused the email: HTTP 403");
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) await t.check();
    expect(t.store.get(8)).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });

    // A fresh failure that then succeeds.
    t.state.requests = [movieRequest(9, 5)];
    await t.check();
    t.state.sendError = null;
    await t.check();
    expect(t.store.get(9)).toMatchObject({ status: "sent", attempts: 2 });
    expect(t.sent).toHaveLength(1);
  });

  it("records requesters without an email address", async () => {
    const t = setup();
    await t.check();
    t.state.requests = [
      { ...movieRequest(10, 5), requestedBy: { id: 99, displayName: "Local user" } },
    ];
    await t.check();
    expect(t.store.get(10)).toMatchObject({ status: "skipped", user: "Local user" });
    expect(t.sent).toHaveLength(0);
  });

  it("greets people by the first word of their Seerr display name", async () => {
    expect(firstName("Amy Jones")).toBe("Amy");
    expect(firstName("  ajones92 ")).toBe("ajones92");
    const t = setup();
    await t.check();
    t.state.requests = [
      {
        ...movieRequest(11, 5),
        requestedBy: { id: 7, email: "a@example.com", displayName: "Amy Jones" },
      },
    ];
    await t.check();
    expect(t.sent[0]?.text).toMatch(/^Hi Amy,/);
    expect(t.store.get(11)).toMatchObject({ user: "Amy Jones" });
  });

  it("writes the email in plain words and escapes titles", () => {
    expect(readyLines({ type: "movie", title: "Heat", year: "1995", posterPath: null })).toEqual([
      "Heat (1995), which you requested, is now on Plex.",
    ]);
    const m = buildMessage(
      { type: "movie", title: "Tom & <Jerry>", year: null, posterPath: null },
      { userName: "Amy", plexUrl: null, seerrUrl: null, appTitle: "Seerr" },
    );
    expect(m.subject).toBe("Tom & <Jerry> is ready to watch");
    expect(m.html).toContain("Tom &amp; &lt;Jerry&gt;");
    expect(m.html).not.toContain("<Jerry>");
  });
});

describe("Seerr settings move", () => {
  it("moves the Seerr address from Needs a look to the Seerr integration", () => {
    const db = openDb(tempDir());
    migrate(db, "core", coreMigrations.slice(0, 2));
    db.prepare("INSERT INTO settings (scope, key, value) VALUES ('attention', 'seerrUrl', ?)").run(
      JSON.stringify("http://seerr:5055"),
    );
    migrate(db, "core", coreMigrations);
    const rows = db.prepare("SELECT scope, key, value FROM settings").all();
    expect(rows).toEqual([{ scope: "seerr", key: "url", value: '"http://seerr:5055"' }]);
  });
});

describe("request timing", () => {
  const timing = (over: Partial<RequestTiming>): RequestTiming => ({
    requestedAt: "2026-11-28T15:26:00Z",
    sentAt: "2026-11-28T15:31:12Z",
    release: { at: "2026-11-17T00:00:00Z", what: "release" },
    grabbedAt: "2026-11-28T15:26:18Z",
    importedAt: "2026-11-28T15:28:46Z",
    failedGrabs: 0,
    alreadyHad: false,
    error: null,
    ...over,
  });

  it("writes durations short", () => {
    expect(duration(4_000)).toBe("4s");
    expect(duration(148_000)).toBe("2m 28s");
    expect(duration(3_900_000)).toBe("1h 5m");
    expect(duration((3 * 24 + 4) * 3_600_000)).toBe("3 days 4h");
    expect(duration(41 * 24 * 3_600_000 + 5_000)).toBe("41 days");
  });

  it("breaks a quick film down into finding, downloading and emailing", () => {
    expect(timingText("The Odyssey", "Amy", timing({}))).toBe(
      [
        "📬 The Odyssey: emailed Amy 5m 12s after the request",
        "• found in 18s",
        "• downloaded in 2m 28s",
        "• in Plex and emailed 2m 26s later",
      ].join("\n"),
    );
  });

  it("says when the time went on waiting for the release or for episode 1 to air", () => {
    const film = timing({
      requestedAt: "2026-11-01T12:00:00Z",
      grabbedAt: "2026-11-17T02:00:00Z",
      importedAt: "2026-11-17T02:04:00Z",
      sentAt: "2026-11-17T02:04:30Z",
    });
    expect(timingSteps(film)).toEqual([
      "waited 15 days for the release (17 Nov)",
      "found 2h after it came out",
      "downloaded in 4m",
      "in Plex and emailed 30s later",
    ]);
    const show = timing({
      requestedAt: "2026-10-01T12:00:00Z",
      release: { at: "2026-10-17T02:00:00Z", what: "air" },
      grabbedAt: "2026-10-17T02:30:00Z",
      importedAt: "2026-10-17T02:33:00Z",
      sentAt: "2026-10-17T02:33:20Z",
    });
    expect(timingSteps(show)[0]).toBe("waited 15 days for episode 1 to air (17 Oct)");
    expect(timingSteps(show)[1]).toBe("found 30m after it aired");
  });

  it("calls out a slow search and bad downloads when nothing was waited for", () => {
    const t = timing({
      grabbedAt: "2026-11-29T09:26:00Z",
      importedAt: "2026-11-29T09:30:00Z",
      sentAt: "2026-11-29T09:30:15Z",
      failedGrabs: 2,
    });
    expect(timingSteps(t)[0]).toBe("took 18h to find a download (2 bad downloads first)");
  });

  it("ignores downloads from before the request and counts grabs that never imported", () => {
    const picked = pickDownload(
      [
        { date: "2026-09-28T15:20:31Z", eventType: "downloadFolderImported", downloadId: "OLD" },
        { date: "2026-09-28T15:10:46Z", eventType: "grabbed", downloadId: "OLD" },
        { date: "2026-11-28T15:26:05Z", eventType: "grabbed", downloadId: "FAKE" },
        { date: "2026-11-28T15:26:18Z", eventType: "grabbed", downloadId: "GOOD" },
        { date: "2026-11-28T15:28:46Z", eventType: "downloadFolderImported", downloadId: "GOOD" },
      ],
      "2026-11-28T15:26:00Z",
    );
    expect(picked).toEqual({
      grabbedAt: "2026-11-28T15:26:18Z",
      importedAt: "2026-11-28T15:28:46Z",
      failedGrabs: 1,
      alreadyHad: false,
    });
    expect(
      pickDownload(
        [{ date: "2026-09-28T15:20:31Z", eventType: "downloadFolderImported" }],
        "2026-11-28T15:26:00Z",
      ),
    ).toMatchObject({ importedAt: null, alreadyHad: true });
  });

  it("finds a show's episode 1 in Sonarr and times it", async () => {
    const calls: string[] = [];
    const sonarr = {
      configured: () => true,
      get: async <T>(path: string): Promise<T> => {
        calls.push(path);
        const replies: Record<string, unknown> = {
          "/series?tvdbId=900": [{ id: 547, tvdbId: 900 }],
          "/episode?seriesId=547&seasonNumber=2": [
            { id: 2, episodeNumber: 2, airDateUtc: "2026-10-24T02:00:00Z" },
            { id: 1, episodeNumber: 1, airDateUtc: "2026-10-17T02:00:00Z" },
          ],
          "/history/series?seriesId=547&seasonNumber=2": [
            { date: "2026-10-17T03:00:00Z", eventType: "grabbed", downloadId: "A", episodeId: 1 },
            {
              date: "2026-10-17T03:05:00Z",
              eventType: "downloadFolderImported",
              downloadId: "A",
              episodeId: 1,
            },
            {
              date: "2026-10-24T03:05:00Z",
              eventType: "downloadFolderImported",
              downloadId: "B",
              episodeId: 2,
            },
          ],
        };
        return replies[path] as T;
      },
    };
    const radarr = { configured: () => false, get: sonarr.get };
    const request: SeerrRequest = {
      ...showRequest(3, [2]),
      media: { tmdbId: 500, tvdbId: 900, status: 4 },
      createdAt: "2026-10-01T00:00:00Z",
    };
    const t = await requestTiming(request, 2, "2026-10-17T03:05:30Z", { sonarr, radarr });
    expect(t).toMatchObject({
      release: { at: "2026-10-17T02:00:00Z", what: "air" },
      grabbedAt: "2026-10-17T03:00:00Z",
      importedAt: "2026-10-17T03:05:00Z",
      error: null,
    });
    expect(calls).toHaveLength(3);
  });

  it("keeps the timing with the sent email", async () => {
    const t = setup();
    t.state.requests = [];
    await t.check();
    t.state.requests = [movieRequest(1, 5)];
    const result = await t.check();
    expect(result.emailed).toHaveLength(1);
    t.store.setTiming(1, timing({}));
    expect(t.store.get(1)?.timing).toMatchObject({ importedAt: "2026-11-28T15:28:46Z" });
  });
});
