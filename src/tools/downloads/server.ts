import { defineTool } from "../../server/core/tools.js";
import { errorMessage } from "../../server/integrations/http.js";
import type { SettingsSection } from "../../shared/settings.js";
import { type CheckResult, checkReplacements, DEFAULT_BLOCKED, runCheck } from "./check.js";
import type { DownloadsMode, DownloadsStatus, PrivateMode } from "./shared.js";
import { DownloadsStore, migrations } from "./store.js";

export const downloadsSettings: SettingsSection = {
  scope: "downloads",
  title: "Downloads",
  group: "tool",
  description:
    "Fake releases carry a program (e.g. “Episode.exe”) instead of the video; stuck downloads never get going. Sonarr and Radarr don't look for another release in either case, so the episode stays missing.",
  fields: [
    {
      key: "mode",
      label: "Fake downloads",
      type: "select",
      default: "report",
      options: [
        { value: "off", label: "Off: don't check" },
        { value: "report", label: "Report only: list them, change nothing" },
        {
          value: "remove",
          label: "Remove: blocklist in Sonarr/Radarr (which then search again) and delete",
        },
      ],
    },
    {
      key: "everyMinutes",
      label: "Check every (minutes)",
      type: "number",
      default: 10,
      min: 2,
      max: 1440,
    },
    {
      key: "categories",
      label: "qBittorrent categories to check",
      type: "lines",
      default: "sonarr\nradarr",
      help: "One per line. Downloads in other categories (your own) are never touched.",
    },
    {
      key: "extensions",
      label: "File types that mark a fake",
      type: "lines",
      default: DEFAULT_BLOCKED.join("\n"),
      help: "One per line, without the dot. A torrent containing any of these is treated as fake.",
    },
    {
      key: "stuckMode",
      label: "Stuck downloads",
      type: "select",
      default: "report",
      options: [
        { value: "off", label: "Off: don't check" },
        { value: "report", label: "Report only: list them, change nothing" },
        {
          value: "remove",
          label: "Remove: blocklist in Sonarr/Radarr (which then search again) and delete",
        },
      ],
    },
    {
      key: "stuckMetadataMinutes",
      label: "Stuck if no file list after (minutes)",
      type: "number",
      default: 60,
      min: 10,
      max: 10080,
      help: "A healthy magnet link gets its file list within minutes. Stopped and queued time doesn't count.",
    },
    {
      key: "stuckHours",
      label: "Stuck if no progress for (hours)",
      type: "number",
      default: 6,
      min: 1,
      max: 720,
      help: "Counted from when Kondo last saw the download get further; stopped and queued time doesn't count.",
    },
    {
      key: "stuckNoSeedsHours",
      label: "Stuck if no seeds and no full copy for (hours)",
      type: "number",
      default: 1,
      min: 1,
      max: 720,
      help: "Public downloads only: nobody connected has the missing pieces, and nothing was downloaded in that time.",
    },
    {
      key: "stuckPrivate",
      label: "Stuck downloads from private trackers",
      type: "select",
      default: "replace",
      options: [
        { value: "leave", label: "Leave alone" },
        {
          value: "replace",
          label: "Replace: blocklist and search again, but keep the torrent in qBittorrent",
        },
      ],
      help: "Never deleted, because of hit-and-run rules. Only applies when stuck downloads are set to Remove.",
    },
    {
      key: "importPacks",
      label: "Import single movies from collection packs",
      type: "boolean",
      default: true,
      help: "Radarr grabs “The Hunger Games Collection” for one film, then refuses to import it. Kondo imports the file named for that film and leaves the rest of the pack.",
    },
    {
      key: "stuckTexts",
      label: "Telegram message when a stuck download is replaced",
      type: "boolean",
      default: true,
      help: "And another if Sonarr/Radarr haven't grabbed a different release an hour later.",
    },
  ],
};

const lines = (v: unknown) =>
  String(v ?? "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

function waitingText(waiting: DownloadsStatus["waiting"]): string | null {
  const parts = [
    waiting.fakes > 0 ? `${waiting.fakes} fake` : null,
    waiting.stuck > 0 ? `${waiting.stuck} stuck` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join(" and ")} download(s)` : null;
}

export default defineTool({
  id: "downloads",
  name: "Downloads",
  description:
    "Clears fake and stuck releases out of Sonarr's and Radarr's downloads so they search again.",
  settings: [downloadsSettings],
  migrations,

  register(ctx) {
    const store = new DownloadsStore(ctx.db);
    const qb = ctx.integrations.qbittorrent;
    const mode = () => String(ctx.settings.values("downloads").mode) as DownloadsMode;
    const stuckMode = () => String(ctx.settings.values("downloads").stuckMode) as DownloadsMode;
    const enabled = () => mode() !== "off" || stuckMode() !== "off";
    const check = () => ctx.enqueue("check", {}, { dedupeKey: "downloads:check" });

    ctx.defineJob<Record<string, never>, CheckResult>("check", {
      slot: "general",
      title: () => "Look for fake and stuck downloads",
      run: async (job) => {
        const v = ctx.settings.values("downloads");
        const { sonarr, radarr, telegram } = ctx.integrations;
        const texts = v.stuckTexts !== false && telegram.configured();
        const replaced: string[] = [];
        const tellReplaced = async () => {
          if (!texts || replaced.length === 0) return;
          try {
            await telegram.send(replaced.join("\n\n"));
          } catch (error) {
            job.log(`Couldn't send the Telegram message: ${errorMessage(error)}`, "warn");
          }
        };
        try {
          const result = await runCheck(job, {
            store,
            qbittorrent: qb,
            arrs: [sonarr, radarr],
            mode: mode(),
            categories: lines(v.categories),
            extensions: lines(v.extensions),
            stuck: {
              mode: stuckMode(),
              metadataMinutes: Number(v.stuckMetadataMinutes),
              noProgressHours: Number(v.stuckHours),
              noSeedsHours: Number(v.stuckNoSeedsHours),
              privateMode: String(v.stuckPrivate) as PrivateMode,
            },
            onReplaced: (r, why, kept) => {
              const app = r.app === "sonarr" ? "Sonarr" : "Radarr";
              replaced.push(
                `🔁 ${r.what}: download stalled (${why}). ${app} is looking for another release.${
                  kept ? " The old one stays in qBittorrent (private tracker)." : ""
                }`,
              );
            },
          });
          if (mode() !== "off" && v.importPacks !== false) {
            try {
              for (const name of await radarr.importFromPacks()) {
                job.log(`Imported ${name} from a collection pack`);
              }
            } catch (error) {
              job.log(`Couldn't import from a collection pack: ${errorMessage(error)}`, "warn");
            }
          }
          await checkReplacements({
            store,
            arrs: [sonarr, radarr],
            tell: async (text) => {
              job.log(text, "warn");
              if (texts) await telegram.send(text);
            },
            warn: (text) => job.log(text, "warn"),
          });
          store.saveCheck({
            at: new Date().toISOString(),
            torrents: result.torrents,
            fakes: result.left.fakes,
            stuck: result.left.stuck,
            error: null,
          });
          return result;
        } catch (error) {
          store.saveCheck({
            at: new Date().toISOString(),
            torrents: 0,
            fakes: 0,
            error: errorMessage(error),
          });
          throw error;
        } finally {
          await tellReplaced();
        }
      },
    });

    ctx.every(
      () => Number(ctx.settings.values("downloads").everyMinutes) * 60_000,
      () => {
        if (enabled() && qb.configured()) check();
      },
      60_000,
    );
    ctx.events.subscribe((event) => {
      if (event.type === "settings.changed" && event.scope === "downloads" && enabled()) {
        if (qb.configured()) check();
      }
    });

    const status = (): DownloadsStatus => {
      const last = store.lastCheck();
      return {
        mode: mode(),
        stuckMode: stuckMode(),
        configured: qb.configured(),
        lastCheck: last,
        waiting: { fakes: last?.fakes ?? 0, stuck: last?.stuck ?? 0 },
        removed: store.countRemoved(),
      };
    };

    ctx.routes((app) => {
      app.get("/status", async () => status());
      app.get<{ Querystring: { limit?: string } }>("/log", async (request) =>
        store.entries({ limit: Math.min(Math.max(Number(request.query.limit) || 50, 1), 500) }),
      );
      app.post("/check", async (_request, reply) => {
        if (!qb.configured()) {
          return reply.code(409).send({ error: "Set up qBittorrent in Settings first" });
        }
        return reply.code(202).send(check());
      });
    });

    ctx.setCard(() => {
      const s = status();
      if (!s.configured) return { status: "warn", lines: ["Set up qBittorrent in Settings."] };
      if (s.mode === "off" && s.stuckMode === "off") {
        return { status: "ok", lines: ["Switched off."] };
      }
      const out: string[] = [];
      if (s.lastCheck?.error) {
        return { status: "warn", lines: [`Last check failed: ${s.lastCheck.error}`] };
      }
      out.push(
        s.lastCheck ? `${s.lastCheck.torrents} downloads checked` : "Waiting for the first check…",
      );
      const waiting = waitingText(s.waiting);
      if (waiting) out.push(`${waiting} left in qBittorrent; see Downloads`);
      if (s.removed > 0) out.push(`${s.removed} bad download(s) removed so far`);
      return { status: waiting ? "warn" : "ok", lines: out };
    });

    ctx.addSummary((since) => {
      const recent = store.entries({ since, limit: 1000 });
      const out: string[] = [];
      for (const kind of ["fake", "stuck"] as const) {
        const removed = recent.filter((e) => e.action === "removed" && e.kind === kind);
        if (removed.length === 0) continue;
        const names = removed.map((e) => e.what ?? e.name).slice(0, 5);
        const more = removed.length > 5 ? ` and ${removed.length - 5} more` : "";
        out.push(`Removed ${removed.length} ${kind}: ${names.join(", ")}${more}`);
      }
      const replaced = recent.filter((e) => e.action === "replaced");
      if (replaced.length > 0) {
        const names = replaced.map((e) => e.what ?? e.name).slice(0, 5);
        const more = replaced.length > 5 ? ` and ${replaced.length - 5} more` : "";
        out.push(
          `Replaced ${replaced.length} stuck (kept in qBittorrent): ${names.join(", ")}${more}`,
        );
      }
      const waiting = waitingText(status().waiting);
      if (waiting) out.push(`Still in qBittorrent: ${waiting}`);
      return out;
    });
  },
});
