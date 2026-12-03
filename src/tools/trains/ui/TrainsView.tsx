// The trains page. Plain React + ./trains.css, no Kondo imports: the host page
// passes the board in and gets refresh requests out.

import { type ReactNode, useState } from "react";
import type { Direction, Journey, TrainBoard } from "../core/types.js";
import "./trains.css";

type Filter = "both" | Direction;

const lateClass = (late: number) => (late >= 5 ? "bad" : late > 0 ? "warn" : "good");
const lateText = (late: number) =>
  late > 0 ? `${late} min late` : late < 0 ? `${-late} min early` : "on time";

/** "Dublin Pearse" → "Pearse", to keep labels short. */
const short = (name: string) => name.replace(/^Dublin /, "");

function Section({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="trains-card">
      <header>
        <h2>{title}</h2>
        {actions}
      </header>
      {children}
    </section>
  );
}

function Toggle<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="trains-toggle">
      {options.map((o) => (
        <button
          type="button"
          key={o.value}
          aria-pressed={o.value === value}
          className={o.value === value ? "on" : ""}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}

function Why({ j, board }: { j: Journey; board: TrainBoard }) {
  if (!j.startsAtTerminus) {
    return (
      <>
        Through train from {j.origin} · {j.position.label}
      </>
    );
  }
  const i = j.incoming;
  if (!i) return <>{j.note ?? j.position.label}</>;
  if (i.arrived) return <>Its train came in at {i.expected}</>;
  return (
    <>
      Waiting for {i.code} from {i.origin}: in {short(board.terminus)} ~{i.expected} ({i.basis})
    </>
  );
}

function Departures({ board, direction }: { board: TrainBoard; direction: Direction }) {
  const list = board.journeys.filter((j) => j.direction === direction && !j.leaves.done);
  if (list.length === 0)
    return <p className="trains-muted">Nothing due to leave in the next hour or so.</p>;
  return (
    <ul className="trains-departures">
      {list.map((j) => (
        <li key={j.code}>
          <div className="trains-time">
            <strong className={lateClass(j.lateLeaving)}>{j.leaves.expected}</strong>
            {j.leaves.expected !== j.leaves.scheduled && <s>{j.leaves.scheduled}</s>}
          </div>
          <div>
            <div>
              <strong>{j.destination}</strong>{" "}
              <span className={lateClass(j.lateLeaving)}>{lateText(j.lateLeaving)}</span>
              {j.irishRailLeaves && (
                <span className="trains-muted"> · Irish Rail says {j.irishRailLeaves}</span>
              )}
            </div>
            <div className="trains-small">
              {short(j.arrives.station)} ~{j.arrives.expected}
              <span className="trains-muted">
                {" "}
                · <Why j={j} board={board} />
              </span>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

const ROW = 30;

function Line({ board, filter }: { board: TrainBoard; filter: Filter }) {
  const [picked, setPicked] = useState<string | null>(null);
  const shown = board.journeys.filter((j) => filter === "both" || j.direction === filter);
  const onLine = shown.filter((j) => j.position.state !== "waiting");
  const nextOut = shown
    .filter((j) => j.direction === "out" && j.position.state === "waiting")
    .slice(0, 2);
  const nextIn = shown
    .filter((j) => j.direction === "in" && j.position.state === "waiting")
    .slice(0, 2);
  const detail = board.journeys.find((j) => j.code === picked) ?? null;
  const last = board.stations.length - 1;

  const chip = (j: Journey, waiting = false) => (
    <button
      type="button"
      key={j.code}
      className={[
        "trains-chip",
        waiting ? "" : `trains-pin ${j.direction}`,
        lateClass(j.late),
        picked === j.code ? "picked" : "",
      ].join(" ")}
      style={waiting ? undefined : { top: j.position.index * ROW + ROW / 2 }}
      title={`${j.code} ${j.origin} → ${j.destination}: ${j.position.label}`}
      onClick={() => setPicked(picked === j.code ? null : j.code)}
    >
      <span className="trains-arrow">{j.direction === "out" ? "▲" : "▼"}</span>
      {short(j.destination)}{" "}
      <span className="trains-eta">
        {j.arrives.expected}
        {j.late > 0 ? ` +${j.late}` : ""}
      </span>
    </button>
  );

  return (
    <>
      {nextIn.length > 0 && (
        <div className="trains-next">
          <span className="trains-muted">Next from {short(board.far)}:</span>
          {nextIn.map((j) => (
            <span key={j.code}>
              {chip(j, true)}{" "}
              <span className="trains-muted trains-small">leaves {j.leaves.expected}</span>
            </span>
          ))}
        </div>
      )}
      <div className="trains-line" style={{ height: board.stations.length * ROW }}>
        <div className="trains-track" style={{ top: ROW / 2, height: last * ROW }} />
        {board.stations.map((s, i) => (
          <div key={s.code} className="trains-station" style={{ top: i * ROW, height: ROW }}>
            <span className="trains-dot" />
            <span className="trains-name">{short(s.name)}</span>
          </div>
        ))}
        <div className="trains-lanes">{onLine.map((j) => chip(j))}</div>
      </div>
      {nextOut.length > 0 && (
        <div className="trains-next">
          <span className="trains-muted">Next from {short(board.terminus)}:</span>
          {nextOut.map((j) => (
            <span key={j.code}>
              {chip(j, true)}{" "}
              <span className="trains-muted trains-small">leaves ~{j.leaves.expected}</span>
            </span>
          ))}
        </div>
      )}
      <p className="trains-muted trains-small">
        Times are when each train gets to {short(board.far)} (▲) or {short(board.terminus)} (▼), +
        minutes late. Click a train for more.
      </p>
      {detail && (
        <p className="trains-detail">
          <strong>
            {detail.code} {detail.origin} → {detail.destination}
          </strong>
          <br />
          {detail.position.label}. Leaves {short(detail.leaves.station)}{" "}
          {detail.leaves.done ? "left" : "~"}
          {detail.leaves.expected} (timetable {detail.leaves.scheduled}),{" "}
          {short(detail.arrives.station)} ~{detail.arrives.expected} (timetable{" "}
          {detail.arrives.scheduled},{" "}
          <span className={lateClass(detail.late)}>{lateText(detail.late)}</span>).
        </p>
      )}
    </>
  );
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
  const [leaving, setLeaving] = useState<Direction>("out");
  const [filter, setFilter] = useState<Filter>("both");
  const terminus = short(board?.terminus ?? "terminus");
  const far = short(board?.far ?? "the other end");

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
        <div className="trains-columns">
          <Section
            title="Leaving"
            actions={
              <Toggle
                value={leaving}
                onChange={setLeaving}
                options={[
                  { value: "out", label: `${terminus} → ${far}` },
                  { value: "in", label: `${far} → ${terminus}` },
                ]}
              />
            }
          >
            <Departures board={board} direction={leaving} />
            <p className="trains-muted trains-small">
              Trains starting at {terminus} can't leave until the train that forms them is in: Kondo
              takes that train's time leaving {short(board.feeder)}, adds the run and a turnaround.
            </p>
          </Section>

          <Section
            title="On the line"
            actions={
              <Toggle
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "both", label: "Both" },
                  { value: "out", label: `▲ ${far}` },
                  { value: "in", label: `▼ ${terminus}` },
                ]}
              />
            }
          >
            {board.stations.length === 0 ? (
              <p className="trains-muted">
                No trains running between {far} and {terminus} right now.
              </p>
            ) : (
              <Line board={board} filter={filter} />
            )}
          </Section>
        </div>
      )}
      {board && (
        <p className="trains-muted trains-small">
          Updated {new Date(board.fetchedAt).toLocaleTimeString("en-IE", { timeStyle: "short" })},
          every 30 seconds. Times from Irish Rail's live data. {settings}
        </p>
      )}
    </div>
  );
}
