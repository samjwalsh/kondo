import { useEffect, useState } from "react";
import { api } from "../../web/api.js";
import { Card, Dot } from "../../web/components.js";
import { ago, duration } from "../../web/format.js";
import { useApi } from "../../web/live.js";
import { Link } from "../../web/router.js";
import type { DeviceState, WakeStatus } from "./shared.js";

/** How often the page re-reads while a computer is waking. */
const POLL_MS = 3_000;

function stateText(d: DeviceState): string {
  if (d.ip === null) return "No IP address set, so Kondo can't tell whether it's on.";
  if (d.awake === null) return "Not checked yet.";
  return `${d.awake ? "On" : "Off or asleep"} · checked ${ago(d.checkedAt)}`;
}

function wakeText(d: DeviceState, waitMs: number): { text: string; className: string } | null {
  const w = d.lastWake;
  if (!w) return null;
  switch (w.outcome) {
    case "waking":
      return d.ip
        ? {
            text: `Wake packet sent ${ago(w.at)}; waiting for it to answer (up to ${duration(waitMs)}).`,
            className: "muted",
          }
        : { text: `Wake packet sent ${ago(w.at)}.`, className: "muted" };
    case "woke":
      return { text: `Woke up ${ago(w.at)}, after ${duration(w.tookMs ?? 0)}.`, className: "good" };
    case "timeout":
      return {
        text: `Sent the wake packet ${ago(w.at)}, but it hadn't answered after ${duration(waitMs)}. Check wake-on-LAN is on in its BIOS (and ErP is off) and in its network settings.`,
        className: "bad",
      };
    case "failed":
      return { text: `Couldn't send the wake packet ${ago(w.at)}: ${w.error}`, className: "bad" };
  }
}

export function WakePage() {
  const { data, error, reload } = useApi<WakeStatus>("/api/tools/wake/devices");
  const [busy, setBusy] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const waking = data?.devices.some((d) => d.lastWake?.outcome === "waking") ?? false;

  // While something is waking, keep re-reading so "woke" shows up on its own.
  useEffect(() => {
    if (!waking) return;
    const timer = window.setInterval(() => void reload(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [waking, reload]);

  const wake = async (name: string) => {
    setBusy(name);
    setSendError(null);
    try {
      await api.post(`/api/tools/wake/devices/${encodeURIComponent(name)}/wake`);
    } catch (e) {
      setSendError((e as Error).message);
    } finally {
      setBusy(null);
      await reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <h1>Wake</h1>
      </div>
      <p className="muted">
        Switches computers on with wake-on-LAN. Kondo sends the wake packet on its own network, so
        this works from anywhere you can open Kondo.
      </p>
      {error && <p className="bad">{error}</p>}
      {sendError && <p className="bad">{sendError}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data?.problems.map((p) => (
        <p key={p} className="warn">
          {p}
        </p>
      ))}
      {data && data.devices.length === 0 && (
        <p className="muted">
          No computers yet. Add one in <Link to="/settings">Settings → Wake</Link>.
        </p>
      )}
      {data?.devices.map((d) => {
        const last = wakeText(d, data.waitMs);
        const isWaking = d.lastWake?.outcome === "waking";
        return (
          <Card
            key={d.name}
            title={
              <>
                <Dot status={d.awake ? "ok" : "warn"} /> {d.name}
              </>
            }
            actions={
              <button
                type="button"
                className="primary"
                disabled={busy === d.name || d.awake === true}
                title={d.awake ? "It's already on" : undefined}
                onClick={() => void wake(d.name)}
              >
                {busy === d.name ? "Sending…" : isWaking ? "Send again" : "Wake"}
              </button>
            }
          >
            <p>{stateText(d)}</p>
            {last && <p className={last.className}>{last.text}</p>}
            <p className="muted small">
              {d.mac}
              {d.ip ? ` · ${d.ip}` : ""}
            </p>
          </Card>
        );
      })}
      {data && data.devices.length > 0 && (
        <p className="muted small">
          <Link to="/settings">Change computers in Settings</Link>
        </p>
      )}
    </>
  );
}
