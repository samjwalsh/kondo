import { useState } from "react";
import { api } from "../../web/api.js";
import { Card, JobList } from "../../web/components.js";
import { ago } from "../../web/format.js";
import { useApi } from "../../web/live.js";
import { Link } from "../../web/router.js";
import type { PlexUpdateStatus } from "./shared.js";

const changed = (event: { type: string; job?: { tool: string; state: string } }) =>
  (event.type === "job.updated" &&
    event.job?.tool === "plexupdate" &&
    event.job.state !== "queued" &&
    event.job.state !== "running") ||
  event.type === "settings.changed";

const short = (v: string) => (v.split("-")[0] ?? v).split(".").slice(0, 3).join(".");

export function PlexUpdatePage() {
  const { data: s } = useApi<PlexUpdateStatus>("/api/tools/plexupdate/status", changed);
  const [message, setMessage] = useState<string | null>(null);
  const post = async (path: string, note: string) => {
    setMessage(null);
    try {
      await api.post(`/api/tools/plexupdate/${path}`);
      setMessage(note);
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  return (
    <>
      <div className="page-head">
        <h1>Plex updates</h1>
        <button type="button" onClick={() => void post("check", "Checking…")}>
          Check now
        </button>
        {s?.available && (
          <button
            type="button"
            className="primary"
            onClick={() => void post("install", "Installing once nobody's watching…")}
          >
            Install now
          </button>
        )}
      </div>
      <p className="muted">
        Plex can't update itself on Linux. Kondo checks plex.tv for a new release every 6 hours and
        installs it in the night window once nobody has been watching for a while. Only the
        plexmediaserver package is upgraded, from Plex's own apt repo.
      </p>
      {message && <p className="muted small">{message}</p>}

      {s && (
        <Card title="Status" actions={<Link to="/settings">Settings</Link>}>
          {s.mode === "off" ? (
            <p>Switched off. Turn it on in Settings → Plex updates.</p>
          ) : !s.installed ? (
            <p>Not checked yet.</p>
          ) : (
            <>
              <p>
                Running <strong>{short(s.installed)}</strong>.{" "}
                {s.available ? (
                  <>
                    <strong>{short(s.available.version)}</strong> is out
                    {s.firstSeenAt && ` (seen ${ago(s.firstSeenAt)})`}. {s.next}.
                  </>
                ) : (
                  "Up to date."
                )}
              </p>
              <p className="muted small">
                {s.checkedAt ? `Last checked ${ago(s.checkedAt)}.` : ""}
                {s.checkError && ` ${s.checkError}`}
              </p>
              {s.mode === "auto" && !s.setup.ok && (
                <p>
                  Installing needs a one-time setup on the Plex VM, run as you (it asks for your
                  password): <code>sudo bash ~/kondo/current/plex-update/setup.sh</code>. It adds
                  Plex's apt repo and lets Kondo run one install helper as root, nothing else.{" "}
                  <span className="muted small">({s.setup.message})</span>
                </p>
              )}
            </>
          )}
        </Card>
      )}

      {s?.available && (
        <>
          <h2>What's new in {short(s.available.version)}</h2>
          <div className="card">
            <ul className="small">
              {[...s.available.added, ...s.available.fixed].map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </>
      )}

      <h2>Installs</h2>
      {s && s.attempts.length === 0 && <p className="muted">None yet.</p>}
      {s && s.attempts.length > 0 && (
        <div className="card history">
          <ul className="log-entries">
            {s.attempts.map((a) => (
              <li key={a.at}>
                <div className="log-line">
                  <span className="muted small">{ago(a.at)}</span>
                  <span className="log-name">
                    <strong>
                      {short(a.from)} → {short(a.to)}
                    </strong>
                  </span>
                  <span className="muted small">
                    {a.ok ? "installed" : a.notYet ? "not in the repo yet" : "failed"}
                  </span>
                </div>
                <p className="muted small log-detail">{a.message}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      <h2>Recent jobs</h2>
      <JobList tool="plexupdate" limit={5} empty="Nothing yet." />
    </>
  );
}
