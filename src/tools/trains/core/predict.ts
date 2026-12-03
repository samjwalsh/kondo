// Turns Irish Rail train movements into journeys over one stretch of line, e.g.
// Dublin Pearse ↔ Greystones, with Kondo's own times where Irish Rail's are wrong:
//
// - A train starting at the terminus (Greystones) can't leave before the train
//   that forms it is in. Irish Rail shows the timetable until it moves, so Kondo
//   expects it at the later of the timetable and (incoming train in + turnaround),
//   and pushes its later stops back by the same amount.
// - A train coming in is expected at the terminus a fixed run after it leaves the
//   station before (Bray + 10 min); Irish Rail's estimate there is often off.

import type { Movement, MovementStop } from "./irishrail.js";
import type { Direction, IncomingTrain, Journey, Position, Station } from "./types.js";

export interface PredictOptions {
  movements: Movement[];
  /** Station codes, e.g. GSTNS, BRAY, PERSE. */
  terminus: string;
  feeder: string;
  far: string;
  /** Minutes from the feeder station to the terminus. */
  travelMinutes: number;
  /** Fewest minutes between coming in to the terminus and leaving again. */
  turnaroundMinutes: number;
  /** Minutes since midnight (with fractions), Irish time. */
  now: number;
}

/** How far before a departure its incoming train can be timetabled. */
const MAX_TURN = 60;

/** "HH:MM[:SS]" → minutes from midnight, moved by a day if that's nearer `now`. */
export function minutes(value: string, now: number): number | null {
  const m = value.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  let t = Number(m[1]) * 60 + Number(m[2]) + Number(m[3] ?? 0) / 60;
  if (t - now < -720) t += 1440;
  if (t - now > 720) t -= 1440;
  return t;
}

export const hhmm = (t: number) => {
  const d = ((Math.round(t) % 1440) + 1440) % 1440;
  return `${String(Math.floor(d / 60)).padStart(2, "0")}:${String(d % 60).padStart(2, "0")}`;
};

/** The stops a train calls at (no timing points), once each. */
function callingStops(m: Movement): MovementStop[] {
  const seen = new Set<string>();
  return m.stops.filter((s) => {
    if (s.type === "T" || seen.has(s.code)) return false;
    seen.add(s.code);
    return true;
  });
}

interface Raw {
  m: Movement;
  direction: Direction;
  /** Calling stops over the stretch, in the order the train runs. */
  stretch: MovementStop[];
  all: MovementStop[];
  start: MovementStop;
  end: MovementStop;
  startsAtTerminus: boolean;
}

function toRaw(m: Movement, o: PredictOptions): Raw | null {
  const all = callingStops(m);
  const t = all.findIndex((s) => s.code === o.terminus);
  const f = all.findIndex((s) => s.code === o.far);
  if (t < 0 || f < 0) return null;
  const direction: Direction = f < t ? "in" : "out";
  const stretch = all.slice(Math.min(t, f), Math.max(t, f) + 1);
  const start = stretch[0];
  const end = stretch.at(-1);
  if (!start || !end) return null;
  return {
    m,
    direction,
    stretch,
    all,
    start,
    end,
    startsAtTerminus: direction === "out" && start.type === "O",
  };
}

/** The stations of the stretch, far end first, from the train that calls at the most. */
export function stretchStations(raws: Raw[]): Station[] {
  const best = [...raws].sort((a, b) => b.stretch.length - a.stretch.length)[0];
  if (!best) return [];
  const stops = best.direction === "in" ? best.stretch : [...best.stretch].reverse();
  return stops.map((s) => ({ code: s.code, name: s.name }));
}

export function predict(o: PredictOptions): { stations: Station[]; journeys: Journey[] } {
  const t = (value: string) => (value ? minutes(value, o.now) : null);
  const raws = o.movements.map((m) => toRaw(m, o)).filter((r): r is Raw => r !== null);
  const stations = stretchStations(raws);
  const terminusName = stations.at(-1)?.name ?? o.terminus;
  const feederName = raws.flatMap((r) => r.all).find((s) => s.code === o.feeder)?.name ?? o.feeder;

  // When each train coming in reaches the terminus.
  type Stage = IncomingTrain["stage"];
  const eta = new Map<Raw, { at: number; arrived: boolean; basis: string; stage: Stage }>();
  for (const r of raws.filter((x) => x.direction === "in")) {
    const actual = t(r.end.arrival);
    if (actual !== null) {
      eta.set(r, { at: actual, arrived: true, basis: `in at ${hhmm(actual)}`, stage: "in" });
      continue;
    }
    const feeder = r.all.find((s) => s.code === o.feeder);
    const left = feeder ? t(feeder.departure) : null;
    const due = feeder ? (t(feeder.expectedDeparture) ?? t(feeder.scheduledDeparture)) : null;
    if (left !== null) {
      eta.set(r, {
        at: left + o.travelMinutes,
        arrived: false,
        basis: `left ${feederName} ${hhmm(left)} + ${o.travelMinutes} min`,
        stage: "left-feeder",
      });
    } else if (due !== null) {
      eta.set(r, {
        at: due + o.travelMinutes,
        arrived: false,
        basis: `due to leave ${feederName} ${hhmm(due)} + ${o.travelMinutes} min`,
        stage: "before-feeder",
      });
    } else {
      const own = t(r.end.expectedArrival) ?? t(r.end.scheduledArrival) ?? o.now;
      eta.set(r, {
        at: own,
        arrived: false,
        basis: "Irish Rail's estimate",
        stage: "before-feeder",
      });
    }
  }

  // Pair each train starting at the terminus with the train that forms it: the last
  // one due in after the previous departure left. Trains already in drop off.
  const comingIn = raws
    .filter((r) => r.direction === "in" && r.end.type === "D" && !eta.get(r)?.arrived)
    .map((r) => ({ r, sched: t(r.end.scheduledArrival) ?? 0 }))
    .sort((a, b) => a.sched - b.sched);
  const starting = raws
    .filter((r) => r.startsAtTerminus)
    .map((r) => ({ r, sched: t(r.start.scheduledDeparture) ?? 0 }))
    .sort((a, b) => a.sched - b.sched);
  const index = new Map(stations.map((s, i) => [s.code, i]));
  const used = new Set<Raw>();
  const formedBy = new Map<Raw, IncomingTrain | null>();
  const shift = new Map<Raw, number>();
  let previous = Number.NEGATIVE_INFINITY;
  for (const { r, sched } of starting) {
    const from = Math.max(previous, sched - MAX_TURN);
    previous = sched;
    if (t(r.start.departure) !== null) continue;
    const unitIn = t(r.start.arrival);
    let incoming: IncomingTrain | null = null;
    let inAt: number | null = null;
    if (unitIn !== null) {
      inAt = unitIn;
      incoming = {
        code: null,
        origin: null,
        expected: hhmm(unitIn),
        arrived: true,
        basis: "in the platform",
        stage: "in",
        late: 0,
        position: null,
      };
    } else {
      const match = comingIn
        .filter((a) => !used.has(a.r) && a.sched >= from && a.sched < sched)
        .at(-1);
      const e = match && eta.get(match.r);
      if (match && e) {
        used.add(match.r);
        inAt = e.at;
        incoming = {
          code: match.r.m.code,
          origin: match.r.m.origin,
          expected: hhmm(e.at),
          arrived: false,
          basis: e.basis,
          stage: e.stage,
          late: Math.round(e.at - match.sched),
          position: position(match.r, index, stations, terminusName, e.at, t, o.now),
        };
      }
    }
    formedBy.set(r, incoming);
    const irish = t(r.start.expectedDeparture) ?? sched;
    if (inAt !== null) {
      const leave = Math.max(sched, irish, inAt + o.turnaroundMinutes, o.now);
      shift.set(r, leave - irish);
    }
  }

  const journeys = raws.map((r): Journey => {
    const push = shift.get(r) ?? 0;
    const startSched = t(r.start.scheduledDeparture) ?? 0;
    const leftAt = t(r.start.departure);
    const irishLeave = t(r.start.expectedDeparture) ?? startSched;
    const leave = leftAt ?? irishLeave + push;

    const endSched = t(r.end.scheduledArrival) ?? 0;
    const arrivedAt = t(r.end.arrival);
    let arrive: number;
    if (arrivedAt !== null) arrive = arrivedAt;
    else if (r.direction === "in") arrive = eta.get(r)?.at ?? endSched;
    else arrive = (t(r.end.expectedArrival) ?? endSched) + push;
    arrive = Math.max(arrive, leave);

    const stops = r.stretch.map((s) => {
      const sched = t(s.scheduledArrival) ?? t(s.scheduledDeparture) ?? 0;
      const actual = t(s.arrival) ?? t(s.departure);
      let expected = actual ?? (t(s.expectedArrival) ?? t(s.expectedDeparture) ?? sched) + push;
      if (s === r.end) expected = arrive;
      if (s === r.start) expected = leave;
      return {
        code: s.code,
        name: s.name,
        scheduled: hhmm(sched),
        expected: hhmm(expected),
        passed: actual !== null && !(s === r.start && leftAt === null),
      };
    });

    let note: string | null = null;
    if (r.startsAtTerminus && leftAt === null && !formedBy.get(r)) {
      note = "No train due in before it, so it should be in the platform already";
    }

    return {
      code: r.m.code,
      origin: r.m.origin,
      destination: r.m.destination,
      direction: r.direction,
      leaves: {
        station: r.start.name,
        scheduled: hhmm(startSched),
        expected: hhmm(leave),
        done: leftAt !== null,
      },
      arrives: {
        station: r.end.name,
        scheduled: hhmm(endSched),
        expected: hhmm(arrive),
        done: arrivedAt !== null,
      },
      late: Math.round(arrive - endSched),
      lateLeaving: Math.round(leave - startSched),
      startsAtTerminus: r.startsAtTerminus,
      irishRailLeaves:
        leftAt === null && hhmm(irishLeave) !== hhmm(leave) ? hhmm(irishLeave) : null,
      incoming: formedBy.get(r) ?? null,
      note,
      stops,
      fewerStops: r.stretch.length < stations.length,
      position: position(r, index, stations, terminusName, arrive, t, o.now),
    };
  });

  return {
    stations,
    journeys: journeys
      .filter((j) => !j.arrives.done)
      .sort(
        (a, b) =>
          (minutes(a.leaves.expected, o.now) ?? 0) - (minutes(b.leaves.expected, o.now) ?? 0),
      ),
  };
}

function position(
  r: Raw,
  index: Map<string, number>,
  stations: Station[],
  terminusName: string,
  endEta: number,
  t: (v: string) => number | null,
  now: number,
): Position {
  const stops = r.stretch.filter((s) => index.has(s.code));
  const at = (s: MovementStop) => index.get(s.code) ?? 0;
  let k = -1;
  stops.forEach((s, i) => {
    if (s.arrival || s.departure) k = i;
  });
  const first = stops[0];
  if (k < 0 || !first) {
    const where = first ? first.name : (stations[0]?.name ?? "");
    const seen = r.all.filter((x) => x.arrival || x.departure).at(-1);
    const last = seen ? ` · ${seen.departure ? "left" : "at"} ${seen.name}` : "";
    return { state: "waiting", index: first ? at(first) : 0, label: `Not at ${where} yet${last}` };
  }
  const s = stops[k] as MovementStop;
  const next = stops[k + 1];
  const left = t(s.departure);
  if (left === null || !next) {
    const platform = r.startsAtTerminus && k === 0;
    return {
      state: platform ? "waiting" : "at",
      index: at(s),
      label: platform ? `In the platform at ${terminusName}` : `At ${s.name}`,
    };
  }
  const due =
    next === r.end && r.direction === "in"
      ? endEta
      : (t(next.expectedArrival) ?? t(next.scheduledArrival) ?? left + 2);
  const span = Math.max(due - left, 0.5);
  const fraction = Math.min(Math.max((now - left) / span, 0.05), 0.95);
  return {
    state: "moving",
    index: at(s) + fraction * (at(next) - at(s)),
    label: `Between ${s.name} and ${next.name}`,
  };
}
