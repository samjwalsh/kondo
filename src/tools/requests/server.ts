import { defineTool } from "../../server/core/tools.js";
import { errorMessage } from "../../server/integrations/http.js";
import type { SettingsSection } from "../../shared/settings.js";
import { type CheckResult, firstSeason, MAX_ATTEMPTS, runCheck } from "./check.js";
import { duration, timingText, totalMs } from "./format.js";
import type { RequestsStatus, WaitingRequest } from "./shared.js";
import { migrations, RequestsStore } from "./store.js";
import { requestTiming } from "./timing.js";

export const requestsSettings: SettingsSection = {
  scope: "requests",
  title: "Request emails",
  group: "tool",
  description:
    "Emails whoever requested a film or show in Seerr once they can start watching it: a film once it's in Plex, a show once episode 1 of the first season they asked for is. Needs Seerr (with its API key), Email and Plex set up. Turn off Seerr's own email notifications so nobody gets two.",
  fields: [
    { key: "enabled", label: "Send request emails", type: "boolean", default: false },
    {
      key: "timingTexts",
      label: "Text me how long each one took",
      type: "boolean",
      default: true,
      help: "After each email, a Telegram message with the time from the request to the email: waiting for the release, finding a download, downloading, then Plex and the email (times from Sonarr/Radarr).",
    },
  ],
};

const WEEK = 7 * 24 * 3_600_000;

export default defineTool({
  id: "requests",
  name: "Request emails",
  description: "Tells people by email when the film or show they requested is ready to watch.",
  settings: [requestsSettings],
  migrations,

  register(ctx) {
    const store = new RequestsStore(ctx.db);
    const { seerr, email, plex, sonarr, radarr, telegram } = ctx.integrations;
    const names = new Map<string, string>();
    const enabled = () => ctx.settings.values("requests").enabled === true;
    const missing = () => [
      ...(seerr.configured() ? [] : ["Seerr address and API key"]),
      ...(email.configured() ? [] : ["Email (Resend) API key and From address"]),
    ];

    ctx.defineJob<{ afterPlex?: boolean }, CheckResult>("check", {
      slot: "general",
      title: (p) =>
        p.afterPlex
          ? "Plex added something: email people whose requests are ready"
          : "Email people whose requests are ready",
      run: async (job) => {
        if (job.payload.afterPlex) {
          // Seerr only notices Plex's new items on its 5-minute scan; run it now instead.
          try {
            await seerr.syncRecentlyAdded();
          } catch (error) {
            job.log(`Couldn't run Seerr's Plex scan: ${errorMessage(error)}`, "warn");
          }
        }
        const result = await runCheck({ store, seerr, plex, email, names });
        for (const e of result.errors) job.log(e, "warn");
        // Time each one from Sonarr/Radarr's history, and text Sam how long it took.
        for (const { request, notice } of result.emailed) {
          const season = request.type === "tv" ? firstSeason(request) : null;
          const timing = await requestTiming(request, season, notice.at, { sonarr, radarr });
          store.setTiming(notice.requestId, timing);
          const name =
            season === null
              ? notice.title
              : `${notice.title} ${season === 0 ? "specials" : `season ${season}`}`;
          const text = timingText(name, notice.user, timing);
          job.log(text.replaceAll("\n", " "));
          if (ctx.settings.values("requests").timingTexts !== false && telegram.configured()) {
            try {
              await telegram.send(text);
            } catch (error) {
              job.log(`Couldn't send the Telegram message: ${errorMessage(error)}`, "warn");
            }
          }
        }
        if (result.before > 0)
          job.log(`First check: ${result.before} request(s) were already ready, so no emails.`);
        return result;
      },
    });
    const ready = () => enabled() && missing().length === 0;
    const check = () => ctx.enqueue("check", {}, { dedupeKey: "requests:check" });

    // The safety net: also catches anything the Plex notifications below miss.
    ctx.every(
      () => 5 * 60_000,
      () => {
        if (ready()) check();
      },
      60_000,
    );

    // As soon as Plex finishes adding a film or episode, sync Seerr and check. Plex sends a few
    // notifications per item (and one per episode of a season pack), so wait for a quiet
    // moment: 5 s after the last one, or 30 s after the first at most.
    const QUIET_MS = 5_000;
    const MAX_WAIT_MS = 30_000;
    let timer: NodeJS.Timeout | null = null;
    let firstAt = 0;
    let again = false;
    const afterPlex = () => {
      timer = null;
      if (!ready()) return;
      // One already queued or running: run another when it's done, so nothing just added is missed.
      if (ctx.activeJobs("check") > 0) again = true;
      else ctx.enqueue("check", { afterPlex: true }, { dedupeKey: "requests:check" });
    };
    ctx.events.subscribe((event) => {
      if (event.type === "plex.library.changed") {
        const now = Date.now();
        if (!timer) firstAt = now;
        else clearTimeout(timer);
        timer = setTimeout(afterPlex, Math.max(0, Math.min(QUIET_MS, firstAt + MAX_WAIT_MS - now)));
      } else if (
        again &&
        event.type === "job.updated" &&
        event.job.tool === "requests" &&
        event.job.state !== "queued" &&
        event.job.state !== "running" &&
        ctx.activeJobs("check") === 0
      ) {
        again = false;
        afterPlex();
      }
    });

    const status = (): RequestsStatus => ({
      enabled: enabled(),
      missing: missing(),
      checkedAt: store.meta("checkedAt"),
      lastError: store.meta("lastError"),
      waiting: Number(store.meta("waiting") ?? 0),
    });

    ctx.routes((app) => {
      app.get("/status", async () => status());
      app.get<{ Querystring: { limit?: string } }>("/notices", async (request) =>
        store.recent({ limit: Math.min(Math.max(Number(request.query.limit) || 30, 1), 200) }),
      );
      app.get(
        "/waiting",
        async () => JSON.parse(store.meta("waitingList") ?? "[]") as WaitingRequest[],
      );
      app.post("/check", async (_request, reply) => {
        const gaps = missing();
        if (gaps.length > 0) {
          return reply.code(409).send({ error: `Set up ${gaps.join(" and ")} in Settings first` });
        }
        return reply.code(202).send(check());
      });
    });

    ctx.setCard(() => {
      const s = status();
      if (!s.enabled) return { status: "ok", lines: ["Switched off."] };
      if (s.missing.length > 0)
        return { status: "warn", lines: [`Needs ${s.missing.join(" and ")} in Settings.`] };
      if (!s.checkedAt) return { status: "ok", lines: ["Waiting for the first check…"] };
      const week = store.recent({ since: new Date(Date.now() - WEEK).toISOString(), limit: 500 });
      const sent = week.filter((n) => n.status === "sent").length;
      const gaveUp = week.filter((n) => n.status === "failed" && n.attempts >= MAX_ATTEMPTS);
      const lines = [`${sent} sent in the last 7 days; ${s.waiting} request(s) not ready yet.`];
      if (gaveUp.length > 0) lines.push(`${gaveUp.length} couldn't be sent: see Request emails.`);
      if (s.lastError) lines.push(`Last check: ${s.lastError}`);
      return { status: gaveUp.length > 0 || s.lastError ? "warn" : "ok", lines };
    });

    ctx.addSummary((since) => {
      const notices = store.recent({ since, limit: 500 });
      const sent = notices.filter((n) => n.status === "sent");
      const failed = notices.filter((n) => n.status === "failed").length;
      const out: string[] = [];
      const took = (n: (typeof sent)[number]) =>
        n.timing ? ` (${duration(totalMs(n.timing))})` : "";
      if (sent.length > 0)
        out.push(`Ready to watch: ${sent.map((n) => `${n.title}${took(n)}`).join(", ")}`);
      if (failed > 0) out.push(`${failed} ${failed === 1 ? "email" : "emails"} failed`);
      return out;
    });
  },
});
