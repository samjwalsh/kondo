// The trains page. Plain React + ./trains.css, no Kondo imports: the host page
// passes the board in and gets refresh requests out.
//
// Layout: a toggle for the direction; "your train" when one is pinned; a big card
// for the next train you can catch (with when to leave home, for the terminus);
// then a list of the next few and of trains already on the way.

import { type ReactNode, useEffect, useState } from "react";
import type { Direction, Journey, Position, Station, TrainBoard } from "../core/types.js";
import "./trains.css";

const PIN_KEY = "trains.pinned";
const PIN_HOURS = 4;

/** Minutes since midnight in Ireland. */
function irishNow(): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Dublin",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return get("hour") * 60 + get("minute") + get("second") / 60;
}

/** irishNow(), ticking every 15 s. */
function useIrishNow(): number {
  const [now, setNow] = useState(irishNow);
  useEffect(() => {
    const id = window.setInterval(() => setNow(irishNow()), 15_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** "HH:MM" → minutes, moved by a day if that's nearer `now`. */
function mins(hhmm: string, now: number): number {
  const [h, m] = hhmm.split(":").map(Number);
  let t = (h ?? 0) * 60 + (m ?? 0);
  if (t - now < -720) t += 1440;
  if (t - now > 720) t -= 1440;
  return t;
}

const hhmm = (t: number) => {
  const d = ((Math.round(t) % 1440) + 1440) % 1440;
  return `${String(Math.floor(d / 60)).padStart(2, "0")}:${String(d % 60).padStart(2, "0")}`;
};

/** "in 5 min", "now", "2 min ago". */
function until(t: number, now: number): string {
  const d = Math.round(t - now);
  if (d === 0) return "now";
  if (d < 0) return `${-d} min ago`;
  if (d < 60) return `in ${d} min`;
  return `in ${Math.floor(d / 60)} h ${d % 60} min`;
}

const short = (name: string) => name.replace(/^Dublin /, "");
const lateClass = (late: number) => (late >= 5 ? "bad" : late > 0 ? "warn" : "good");
const lateText = (late: number) =>
  late > 0 ? `${late} min late` : late < 0 ? `${-late} min early` : "on time";

/** A position label as part of a sentence: "is at Dalkey", "is between Bray and Greystones". */
function where(p: Position): string {
  const m = p.label.match(/^Not at (.+) yet(?: · (left|at) (.+))?$/);
  if (m) {
    return m[2]
      ? `${m[2] === "left" ? "has left" : "is at"} ${short(m[3] ?? "")}`
      : `isn't at ${short(m[1] ?? "")} yet`;
  }
  const s = p.label.replace(/Dublin /g, "");
  return `is ${s.charAt(0).toLowerCase()}${s.slice(1)}`;
}

// ---------------------------------------------------------------- line strip

function Strip({
  stations,
  from,
  to,
  marker,
  markerLabel,
}: {
  stations: Station[];
  /** Index range of `stations` to draw, in travel order (left → right). */
  from: number;
  to: number;
  /** Where the train is, on `stations`' indexes. */
  marker: number | null;
  markerLabel?: string;
}) {
  const lo = Math.max(0, Math.min(from, to));
  const hi = Math.min(stations.length - 1, Math.max(from, to));
  const shown = stations.slice(lo, hi + 1);
  if (shown.length < 2) return null;
  const reversed = from > to;
  const pos = (i: number) => {
    const f = (i - lo) / (hi - lo);
    return `${(reversed ? 1 - f : f) * 100}%`;
  };
  const nearest = marker === null ? null : Math.round(marker);
  const labelled = new Set([lo, hi]);
  if (shown.length <= 4) for (let i = lo; i <= hi; i++) labelled.add(i);
  else if (nearest !== null) {
    // Only where it won't run into the end labels.
    const f = (nearest - lo) / (hi - lo);
    if (f >= 0.3 && f <= 0.7) labelled.add(nearest);
  }
  const edge = (i: number) => {
    const left = reversed ? hi : lo;
    const right = reversed ? lo : hi;
    return i === left ? "start" : i === right ? "end" : "";
  };
  return (
    <div className="trains-strip">
      <div className="trains-strip-line" />
      {shown.map((s, k) => {
        const i = lo + k;
        return (
          <div key={s.code}>
            <span className="trains-strip-dot" style={{ left: pos(i) }} title={short(s.name)} />
            {labelled.has(i) && (
              <span className={`trains-strip-name ${edge(i)}`} style={{ left: pos(i) }}>
                {short(s.name)}
              </span>
            )}
          </div>
        );
      })}
      {marker !== null && marker >= lo - 0.01 && marker <= hi + 0.01 && (
        <span className="trains-strip-train" style={{ left: pos(marker) }} title={markerLabel} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- pieces

function Status({ j, board }: { j: Journey; board: TrainBoard }) {
  const terminus = short(board.terminus);
  if (j.leaves.done) return <>It {where(j.position)}.</>;
  if (!j.startsAtTerminus) {
    return (
      <>
        It {where(j.position)}
        {j.position.label.includes(short(j.origin)) ? "" : ` (from ${short(j.origin)})`}.
        {j.fewerStops ? " Doesn't stop everywhere." : ""}
      </>
    );
  }
  const i = j.incoming;
  if (!i) return <>{j.note ?? `Its train should already be in ${terminus}.`}</>;
  if (i.stage === "in") return <>Its train is in the platform at {terminus}.</>;
  const running = i.late > 0 ? `, ${i.late} min late` : "";
  if (i.stage === "left-feeder") {
    return (
      <>
        Its train has left {short(board.feeder)}
        {running} and is due in at {i.expected}. This time is firm.
      </>
    );
  }
  return (
    <>
      Its train (from {short(i.origin ?? "")}){" "}
      {i.position ? where(i.position) : "isn't on the board yet"}
      {running}, due in at about {i.expected}. Firm once it leaves {short(board.feeder)}.
    </>
  );
}

function NextCard({ j, board, now }: { j: Journey; board: TrainBoard; now: number }) {
  const leave = mins(j.leaves.expected, now);
  const leaveHome = leave - board.driveMinutes;
  const fromTerminus = j.direction === "out";
  const i = j.incoming;
  const terminusIndex = board.stations.length - 1;
  return (
    <section className="trains-card trains-next">
      <p className="trains-muted trains-small">
        The {j.leaves.scheduled} to {short(j.destination)}
        {j.fewerStops ? " · fewer stops" : ""}
      </p>
      {fromTerminus && board.driveMinutes > 0 ? (
        <>
          <p className="trains-big">
            {leaveHome - now <= 0 ? (
              "Leave home now"
            ) : (
              <>
                Leave home by <span className={lateClass(j.lateLeaving)}>{hhmm(leaveHome)}</span>
              </>
            )}
          </p>
          <p className="trains-muted">
            {leaveHome - now > 0 ? `${until(leaveHome, now)} · ` : ""}train leaves about{" "}
            {j.leaves.expected} ({lateText(j.lateLeaving)}) · {short(j.arrives.station)} about{" "}
            {j.arrives.expected}
          </p>
        </>
      ) : (
        <>
          <p className="trains-big">
            Leaves {short(j.leaves.station)}{" "}
            <span className={lateClass(j.lateLeaving)}>{j.leaves.expected}</span>
          </p>
          <p className="trains-muted">
            {until(leave, now)} · {lateText(j.lateLeaving)} · {short(j.arrives.station)} about{" "}
            {j.arrives.expected}
          </p>
        </>
      )}
      {fromTerminus && i?.position && (
        <Strip
          stations={board.stations}
          from={Math.min(Math.floor(i.position.index), terminusIndex - 3)}
          to={terminusIndex}
          marker={i.position.index}
          markerLabel={`Its train ${where(i.position)}`}
        />
      )}
      <p className="trains-small">
        <Status j={j} board={board} />
      </p>
    </section>
  );
}

function YourTrain({ j, board, onUnpin }: { j: Journey; board: TrainBoard; onUnpin: () => void }) {
  const [all, setAll] = useState(false);
  const left = j.stops.filter((s) => !s.passed);
  const folded = !all && left.length > 4;
  const shown = folded ? [...left.slice(0, 3), ...left.slice(-1)] : left;
  const last = board.stations.length - 1;
  return (
    <section className="trains-card trains-yours">
      <p className="trains-muted trains-small">
        Your train · the {j.leaves.scheduled} from {short(j.leaves.station)}
      </p>
      <p className="trains-big">
        {short(j.arrives.station)} about{" "}
        <span className={lateClass(j.late)}>{j.arrives.expected}</span>
      </p>
      <p className="trains-muted">
        {lateText(j.late)} · it {where(j.position)}
      </p>
      <Strip
        stations={board.stations}
        from={j.direction === "in" ? 0 : last}
        to={j.direction === "in" ? last : 0}
        marker={j.leaves.done || j.position.state !== "waiting" ? j.position.index : null}
      />
      <ul className="trains-stops">
        {shown.map((s, k) => (
          <li key={s.code} className={k === shown.length - 1 ? "end" : ""}>
            {folded && k === shown.length - 1 && <span className="trains-gap">⋮</span>}
            <span>{short(s.name)}</span>
            <span>{s.expected}</span>
          </li>
        ))}
      </ul>
      <div className="trains-actions">
        {left.length > 4 && (
          <button type="button" onClick={() => setAll(!all)}>
            {all ? "Fewer stops" : "All stops"}
          </button>
        )}
        <button type="button" onClick={onUnpin}>
          I'm off
        </button>
      </div>
    </section>
  );
}

function List({
  title,
  journeys,
  board,
  now,
  open,
  setOpen,
  onPin,
  showLeaveHome,
  running,
}: {
  title: string;
  journeys: Journey[];
  board: TrainBoard;
  now: number;
  open: string | null;
  setOpen: (code: string | null) => void;
  onPin: (code: string) => void;
  showLeaveHome: boolean;
  running: boolean;
}) {
  if (journeys.length === 0) return null;
  const end = short(journeys[0]?.arrives.station ?? "");
  const cols = 3 + (showLeaveHome ? 1 : 0);
  return (
    <section className="trains-card">
      <h2>{title}</h2>
      <table className="trains-table">
        <thead>
          <tr>
            <th>Train</th>
            <th>{running ? "Now" : "Leaves"}</th>
            {showLeaveHome && <th>Leave home</th>}
            <th>{end}</th>
          </tr>
        </thead>
        <tbody>
          {journeys.flatMap((j) => {
            const leaveHome = mins(j.leaves.expected, now) - board.driveMinutes;
            const isOpen = open === j.code;
            const rows = [
              <tr
                key={j.code}
                className={isOpen ? "open" : ""}
                onClick={() => setOpen(isOpen ? null : j.code)}
              >
                <td>
                  {j.leaves.scheduled}
                  <span className="trains-muted trains-small"> {short(j.destination)}</span>
                </td>
                <td>
                  {running ? (
                    <span className="trains-small">
                      {short(j.position.label.replace(/^(At|Between) /, ""))}
                    </span>
                  ) : (
                    <span className={lateClass(j.lateLeaving)}>
                      {j.lateLeaving > 0 ? j.leaves.expected : "On time"}
                    </span>
                  )}
                </td>
                {showLeaveHome && (
                  <td className={leaveHome < now ? "trains-muted" : ""}>
                    {leaveHome < now ? "Too late" : hhmm(leaveHome)}
                  </td>
                )}
                <td className={lateClass(j.late)}>{j.arrives.expected}</td>
              </tr>,
            ];
            if (isOpen) {
              rows.push(
                <tr key={`${j.code}-detail`} className="trains-detail-row">
                  <td colSpan={cols}>
                    <p className="trains-small">
                      <Status j={j} board={board} />{" "}
                      {j.incoming && !j.incoming.arrived && (
                        <span className="trains-muted">({j.incoming.basis}.)</span>
                      )}
                    </p>
                    <button type="button" onClick={() => onPin(j.code)}>
                      I'm on this train
                    </button>
                  </td>
                </tr>,
              );
            }
            return rows;
          })}
        </tbody>
      </table>
    </section>
  );
}

const LINE_ROW = 28;
const LINE_OPEN_KEY = "trains.lineOpen";

/**
 * The whole stretch for one direction, top to bottom in the direction of travel,
 * with each train on it labelled by when it left ("17:26 +8").
 */
function Line({
  board,
  direction,
  now,
  pinned,
  onPin,
}: {
  board: TrainBoard;
  direction: Direction;
  now: number;
  pinned: string | null;
  onPin: (code: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const last = board.stations.length - 1;
  // Station index → row from the top: travel order.
  const row = (index: number) => (direction === "in" ? index : last - index);
  const stations = direction === "in" ? board.stations : [...board.stations].reverse();
  const mine = board.journeys.filter((j) => j.direction === direction);
  const moving = mine.filter((j) => j.leaves.done || j.position.state !== "waiting");
  const nextUp = mine.filter((j) => !j.leaves.done && j.position.state === "waiting").slice(0, 2);
  const detail = mine.find((j) => j.code === picked) ?? null;

  const chip = (j: Journey, top?: number) => (
    <button
      type="button"
      key={j.code}
      className={[
        "trains-line-chip",
        lateClass(j.late),
        j.code === pinned ? "pinned" : "",
        j.code === picked ? "picked" : "",
      ].join(" ")}
      style={top === undefined ? undefined : { top }}
      onClick={() => setPicked(picked === j.code ? null : j.code)}
    >
      {j.leaves.scheduled}
      {j.late > 0 ? ` +${j.late}` : ""}
      {j.code === pinned ? " · yours" : ""}
    </button>
  );

  return (
    <div>
      {nextUp.length > 0 && (
        <p className="trains-small trains-muted">
          Next from {short(stations[0]?.name ?? "")}:{" "}
          {nextUp.map((j, k) => (
            <span key={j.code}>
              {k > 0 && ", "}
              {chip(j)} {until(mins(j.leaves.expected, now), now)}
            </span>
          ))}
        </p>
      )}
      <div className="trains-line" style={{ height: stations.length * LINE_ROW }}>
        <div
          className="trains-line-track"
          style={{ top: LINE_ROW / 2, height: (stations.length - 1) * LINE_ROW }}
        />
        {stations.map((s, k) => (
          <div
            key={s.code}
            className="trains-line-station"
            style={{ top: k * LINE_ROW, height: LINE_ROW }}
          >
            <span className="trains-line-dot" />
            <span>{short(s.name)}</span>
          </div>
        ))}
        {moving.map((j) => {
          const top = row(j.position.index) * LINE_ROW + LINE_ROW / 2;
          return (
            <span key={j.code}>
              <span className="trains-line-train" style={{ top }} />
              {chip(j, top)}
            </span>
          );
        })}
      </div>
      {moving.length === 0 && (
        <p className="trains-small trains-muted">No trains on the way right now.</p>
      )}
      {detail && (
        <div className="trains-line-detail">
          <p className="trains-small">
            <strong>
              The {detail.leaves.scheduled} from {short(detail.leaves.station)}
            </strong>{" "}
            · {short(detail.arrives.station)} about {detail.arrives.expected} (
            {lateText(detail.late)})
          </p>
          <p className="trains-small">
            <Status j={detail} board={board} />
          </p>
          {detail.code !== pinned && (
            <button type="button" onClick={() => onPin(detail.code)}>
              I'm on this train
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- page

function readPin(): string | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PIN_KEY) ?? "null") as {
      code: string;
      at: number;
    } | null;
    if (raw && Date.now() - raw.at < PIN_HOURS * 3_600_000) return raw.code;
  } catch {
    // Nothing stored, or not ours.
  }
  return null;
}

function writePin(code: string | null) {
  if (code) window.localStorage.setItem(PIN_KEY, JSON.stringify({ code, at: Date.now() }));
  else window.localStorage.removeItem(PIN_KEY);
}

export function TrainsView({
  board,
  error,
  onRefresh,
  settings,
}: {
  board: TrainBoard | null;
  error: string | null;
  onRefresh: () => void;
  /** A link to the settings, if the host has them. */
  settings?: ReactNode;
}) {
  const now = useIrishNow();
  // Mornings towards the far end (Pearse), afternoons back.
  const [direction, setDirection] = useState<Direction>(() => (now < 14 * 60 ? "out" : "in"));
  const [pinned, setPinned] = useState<string | null>(readPin);
  const [open, setOpen] = useState<string | null>(null);
  const [lineOpen, setLineOpen] = useState(
    () => window.localStorage.getItem(LINE_OPEN_KEY) === "1",
  );

  const pin = (code: string | null) => {
    writePin(code);
    setPinned(code);
    setOpen(null);
  };

  const yours = board?.journeys.find((j) => j.code === pinned) ?? null;
  // Once a pinned train has arrived it drops off the board: let it go.
  const gone = !!pinned && !!board && !board.error && !yours;
  useEffect(() => {
    if (gone) {
      writePin(null);
      setPinned(null);
    }
  }, [gone]);

  const terminus = short(board?.terminus ?? "");
  const far = short(board?.far ?? "");
  const mine = board?.journeys.filter((j) => j.direction === direction) ?? [];
  const waiting = mine.filter((j) => !j.leaves.done);
  const onTheWay = mine.filter((j) => j.leaves.done && j.code !== pinned);
  const drive = board?.driveMinutes ?? 0;
  const homeLeg = direction === "out" && drive > 0;
  // The next train you can still catch (from the terminus: by when you'd leave home).
  const next =
    waiting.find((j) => !homeLeg || mins(j.leaves.expected, now) - drive >= now) ?? waiting[0];

  return (
    <div className="trains">
      <div className="trains-head">
        <h1>Trains</h1>
        <button type="button" onClick={onRefresh}>
          Refresh
        </button>
      </div>

      {error && <p className="bad">{error}</p>}
      {board?.error && <p className="bad">{board.error}</p>}
      {!board && !error && <p className="trains-muted">Loading…</p>}

      {board && !board.error && (
        <>
          {yours && <YourTrain j={yours} board={board} onUnpin={() => pin(null)} />}

          <fieldset className="trains-toggle">
            {(["out", "in"] as const).map((d) => (
              <button
                type="button"
                key={d}
                aria-pressed={direction === d}
                className={direction === d ? "on" : ""}
                onClick={() => {
                  setDirection(d);
                  setOpen(null);
                }}
              >
                To {d === "out" ? far : terminus}
              </button>
            ))}
          </fieldset>

          {next ? (
            <NextCard j={next} board={board} now={now} />
          ) : (
            <p className="trains-muted">
              No trains to {direction === "out" ? far : terminus} in the next 90 minutes.
            </p>
          )}

          <List
            title="Next trains"
            journeys={waiting}
            board={board}
            now={now}
            open={open}
            setOpen={setOpen}
            onPin={pin}
            showLeaveHome={homeLeg}
            running={false}
          />
          <List
            title="On the way"
            journeys={onTheWay}
            board={board}
            now={now}
            open={open}
            setOpen={setOpen}
            onPin={pin}
            showLeaveHome={false}
            running
          />
          <details
            className="trains-card trains-line-card"
            open={lineOpen}
            onToggle={(e) => {
              const isOpen = (e.currentTarget as HTMLDetailsElement).open;
              setLineOpen(isOpen);
              window.localStorage.setItem(LINE_OPEN_KEY, isOpen ? "1" : "0");
            }}
          >
            <summary>
              <h2>The line</h2>
            </summary>
            {lineOpen && (
              <Line board={board} direction={direction} now={now} pinned={pinned} onPin={pin} />
            )}
          </details>
        </>
      )}

      {board && (
        <details className="trains-muted trains-small trains-about">
          <summary>
            Updated {new Date(board.fetchedAt).toLocaleTimeString("en-IE", { timeStyle: "short" })},
            every 30 seconds
          </summary>
          <p>
            Live data from Irish Rail, up to 90 minutes ahead. Trains starting at {terminus} can't
            leave until the train that forms them is in, so Kondo takes that train's time leaving{" "}
            {short(board.feeder)}, adds the run and a turnaround. "Leave home" allows{" "}
            {board.driveMinutes} min from your door to the platform. {settings}
          </p>
        </details>
      )}
    </div>
  );
}
