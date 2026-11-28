// Keeps Plex Media Server up to date. Plex can't update itself on Linux, so Kondo asks Plex
// whether plex.tv has a newer release, and in the night window, once nobody has been watching
// for a while, runs a small root-owned helper (via one sudoers rule) that upgrades only the
// plexmediaserver package from Plex's apt repo. Then it waits for Plex to come back on the new
// version and says so on Telegram.

import { runProcess } from "../../server/core/process.js";
import { defineTool } from "../../server/core/tools.js";
import { errorMessage } from "../../server/integrations/http.js";
import type { SettingsSection } from "../../shared/settings.js";
import { compareVersions, installBlocker, pendingNotice, short } from "./logic.js";
import type { PlexUpdateMode, PlexUpdateStatus } from "./shared.js";
import { migrations, PlexUpdateStore } from "./store.js";

/** Installed by deploy/plex-update/setup.sh; Kondo may run it (and only it) with sudo. */
export const HELPER = "/usr/local/sbin/kondo-plex-update";
/** The helper's exit code when the repo has nothing newer yet. */
const NOTHING_TO_INSTALL = 10;
const HOUR = 3_600_000;

export const plexUpdateSettings: SettingsSection = {
  scope: "plexupdate",
  title: "Plex updates",
  group: "tool",
  description:
    "Plex can't update itself on Linux. Kondo checks for a new Plex release every 6 hours, lists it in Needs a look, and can install it in the night window when nobody's watching.",
  fields: [
    {
      key: "mode",
      label: "When there's a new Plex version",
      type: "select",
      default: "auto",
      options: [
        { value: "auto", label: "Install it in the night window" },
        { value: "notify", label: "Only tell me" },
        { value: "off", label: "Don't check" },
      ],
      help: "Installing needs the one-time sudo setup (see the Plex updates page). Only the plexmediaserver package is ever upgraded.",
    },
    {
      key: "quietMinutes",
      label: "Install only after nobody has watched for (minutes)",
      type: "number",
      default: 30,
      min: 5,
      max: 240,
    },
  ],
};

export function pendingPlexUpdate(
  db: ConstructorParameters<typeof PlexUpdateStore>[0],
  mode: PlexUpdateMode,
  now = Date.now(),
) {
  const store = new PlexUpdateStore(db);
  const m = store.meta();
  return pendingNotice({
    mode,
    installed: m.installed,
    available: m.available?.version ?? null,
    firstSeenAt: m.firstSeenAt,
    setupOk: m.setup.ok,
    attempts: store.attempts(),
    now,
  });
}

export default defineTool({
  id: "plexupdate",
  name: "Plex updates",
  description: "Finds new Plex Media Server releases and installs them at night.",
  settings: [plexUpdateSettings],
  migrations,

  register(ctx) {
    const store = new PlexUpdateStore(ctx.db);
    const { plex, telegram } = ctx.integrations;
    const values = () => ctx.settings.values("plexupdate");
    const mode = () => String(values().mode ?? "auto") as PlexUpdateMode;
    const quietMinutes = () => Number(values().quietMinutes ?? 30);

    const tell = async (text: string, log: (line: string, level?: "warn") => void) => {
      if (!telegram.configured()) return;
      try {
        await telegram.send(text);
      } catch (error) {
        log(`Couldn't send the Telegram message: ${errorMessage(error)}`, "warn");
      }
    };

    const setupCheck = async (): Promise<{ ok: boolean; message: string }> => {
      try {
        const r = await runProcess("sudo", ["-n", "-l", HELPER], { timeoutMs: 15_000 });
        return r.code === 0
          ? { ok: true, message: "Kondo may run the install helper" }
          : {
              ok: false,
              message: "Not set up: on the VM run sudo bash ~/kondo/current/plex-update/setup.sh",
            };
      } catch (error) {
        return { ok: false, message: errorMessage(error) };
      }
    };

    const blocker = (force = false) => {
      const m = store.meta();
      const schedule = ctx.scheduler.info();
      return installBlocker({
        mode: mode(),
        installed: m.installed,
        available: m.available?.version ?? null,
        setupOk: m.setup.ok,
        inWindow: schedule.inWindow,
        paused: schedule.paused,
        quietMs: ctx.plex.quietForMs(),
        quietMinutes: quietMinutes(),
        attempts: store.attempts(),
        now: Date.now(),
        force,
      });
    };

    ctx.defineJob<Record<string, never>, { installed: string; available: string | null }>("check", {
      slot: "general",
      title: () => "Check for a new Plex version",
      run: async (job) => {
        const setup = await setupCheck();
        try {
          const installed = await plex.serverVersion();
          const release = await plex.latestRelease();
          const newer = release && compareVersions(release.version, installed) > 0 ? release : null;
          const before = store.meta();
          store.setMeta({
            installed,
            available: newer,
            firstSeenAt: newer
              ? before.available?.version === newer.version && before.firstSeenAt
                ? before.firstSeenAt
                : new Date().toISOString()
              : null,
            checkedAt: new Date().toISOString(),
            checkError: null,
            setup,
          });
          job.log(
            newer
              ? `Plex ${short(installed)} is running; ${short(newer.version)} is out.`
              : `Plex ${short(installed)} is up to date.`,
          );
          if (!setup.ok) job.log(setup.message, "warn");
          return { installed, available: newer?.version ?? null };
        } catch (error) {
          store.setMeta({
            checkError: errorMessage(error),
            checkedAt: new Date().toISOString(),
            setup,
          });
          throw error;
        }
      },
    });

    ctx.defineJob<{ force?: boolean }, { ok: boolean; version: string }>("install", {
      slot: "general",
      title: (p) => (p.force ? "Install the new Plex version now" : "Install the new Plex version"),
      run: async (job) => {
        const why = blocker(job.payload.force === true);
        const m = store.meta();
        if (why || !m.available || !m.installed) throw new Error(why ?? "Nothing to install");
        const from = m.installed;
        const to = m.available.version;
        const record = (ok: boolean, notYet: boolean, message: string) =>
          store.addAttempt({ at: new Date().toISOString(), from, to, ok, notYet, message });

        job.log(`Upgrading Plex ${short(from)} → ${short(to)}.`);
        const r = await runProcess("sudo", ["-n", HELPER], {
          timeoutMs: 15 * 60_000,
          onStdoutLine: (line) => job.log(line),
          onStderrLine: (line) => job.log(line, "warn"),
        });
        if (r.code === NOTHING_TO_INSTALL) {
          record(false, true, "Plex's apt repo doesn't have it yet");
          job.log("Plex's apt repo doesn't have it yet; trying again tomorrow night.");
          return { ok: false, version: from };
        }
        if (r.code !== 0) {
          const message = r.timedOut
            ? "the install helper took over 15 minutes"
            : (r.stderrTail.at(-1) ?? `the install helper stopped with code ${r.code}`);
          record(false, false, message);
          await tell(`⚠️ Kondo couldn't update Plex to ${short(to)}: ${message}`, job.log);
          throw new Error(message);
        }

        // Plex restarts itself during the upgrade; wait for it to answer on the new version.
        let version = from;
        for (let waited = 0; waited < 5 * 60_000; waited += 5000) {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          try {
            version = await plex.serverVersion();
            if (compareVersions(version, to) >= 0) break;
          } catch {
            // Still starting.
          }
        }
        if (compareVersions(version, to) < 0) {
          const message = `Plex is on ${short(version)} 5 minutes after the upgrade`;
          record(false, false, message);
          await tell(`⚠️ Kondo upgraded Plex, but ${message}. Check it's running.`, job.log);
          throw new Error(message);
        }
        record(true, false, `Plex is back on ${short(version)}`);
        store.setMeta({ installed: version, available: null, firstSeenAt: null });
        job.log(`Plex is back on ${version}.`);
        await tell(`✅ Plex updated ${short(from)} → ${short(version)}`, job.log);
        return { ok: true, version };
      },
    });

    const check = () => ctx.enqueue("check", {}, { dedupeKey: "plexupdate:check" });
    ctx.every(
      () => 6 * HOUR,
      () => {
        if (mode() !== "off" && plex.configured()) check();
      },
      90_000,
    );
    // Every 5 minutes: install if it's time (window open, nobody watching, not tried lately).
    ctx.every(
      () => 5 * 60_000,
      () => {
        if (blocker() === null && ctx.activeJobs("install") === 0)
          ctx.enqueue("install", {}, { dedupeKey: "plexupdate:install" });
      },
      3 * 60_000,
    );

    const status = (): PlexUpdateStatus => {
      const m = store.meta();
      return {
        mode: mode(),
        installed: m.installed,
        available: m.available,
        firstSeenAt: m.firstSeenAt,
        checkedAt: m.checkedAt,
        checkError: m.checkError,
        setup: m.setup,
        next: blocker() ?? "Installing now",
        attempts: store.attempts({ limit: 20 }),
      };
    };

    ctx.routes((app) => {
      app.get("/status", async () => status());
      app.post("/check", async (_request, reply) => reply.code(202).send(check()));
      app.post("/install", async (_request, reply) => {
        const why = blocker(true);
        if (why) return reply.code(409).send({ error: why });
        return reply
          .code(202)
          .send(ctx.enqueue("install", { force: true }, { dedupeKey: "plexupdate:install" }));
      });
    });

    ctx.setCard(() => {
      const s = status();
      if (s.mode === "off") return { status: "ok", lines: ["Switched off."] };
      if (!s.installed) return { status: "ok", lines: ["Waiting for the first check…"] };
      const lines = s.available
        ? [`Plex ${short(s.installed)} → ${short(s.available.version)} available. ${s.next}.`]
        : [`Plex ${short(s.installed)} is up to date.`];
      if (s.mode === "auto" && !s.setup.ok) lines.push(s.setup.message);
      if (s.checkError) lines.push(`Last check: ${s.checkError}`);
      return { status: !s.setup.ok && s.mode === "auto" ? "warn" : "ok", lines };
    });

    ctx.addSummary((since) =>
      store
        .attempts({ since })
        .filter((a) => !a.notYet)
        .reverse()
        .map((a) =>
          a.ok
            ? `Updated Plex ${short(a.from)} → ${short(a.to)}`
            : `Plex update to ${short(a.to)} failed: ${a.message}`,
        ),
    );
  },
});
