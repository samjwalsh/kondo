// Works out when trains that start at a terminus (e.g. Greystones) will really
// leave. Irish Rail shows the timetabled time until the train sets off, but it
// can't leave before the train that forms it has come in: that train's time at
// the station before (e.g. Bray) plus the run between them, plus a turnaround.

import type { Departure, IncomingTrain } from "./shared.js";

export interface StationRow {
  code: string;
  origin: string;
  destination: string;
  direction: string;
  /** O = starts here, D = ends here, S = stops here. */
  locationType: string;
  scheduledArrival: string;
  scheduledDeparture: string;
  expectedArrival: string;
  expectedDeparture: string;
  late: number;
  status: string;
  lastLocation: string;
}

const field = (block: string, name: string): string =>
  block.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]?.trim() ?? "";

/** Parses getStationDataByCode XML (one <objStationData> per train). */
export function parseStation(xml: string): {
  rows: StationRow[];
  name: string | null;
  serverTime: string | null;
} {
  const blocks = xml.match(/<objStationData>[\s\S]*?<\/objStationData>/g) ?? [];
  const rows = blocks.map((b) => ({
    code: field(b, "Traincode"),
    origin: field(b, "Origin"),
    destination: field(b, "Destination"),
    direction: field(b, "Direction"),
    locationType: field(b, "Locationtype"),
    scheduledArrival: field(b, "Scharrival"),
    scheduledDeparture: field(b, "Schdepart"),
    expectedArrival: field(b, "Exparrival"),
    expectedDeparture: field(b, "Expdepart"),
    late: Number(field(b, "Late")) || 0,
    status: field(b, "Status"),
    lastLocation: field(b, "Lastlocation"),
  }));
  const serverTime = blocks[0] ? field(blocks[0], "Servertime") || null : null;
  const name = blocks[0] ? field(blocks[0], "Stationfullname") || null : null;
  return { rows, name, serverTime };
}

/** "HH:MM" → minutes from `now` (minutes since midnight), across midnight either way. */
function rel(hhmm: string, now: number): number | null {
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m || hhmm === "00:00") return null;
  let t = Number(m[1]) * 60 + Number(m[2]);
  if (t - now < -720) t += 1440;
  if (t - now > 720) t -= 1440;
  return t;
}

const fmt = (t: number) => {
  const d = ((t % 1440) + 1440) % 1440;
  return `${String(Math.floor(d / 60)).padStart(2, "0")}:${String(d % 60).padStart(2, "0")}`;
};

export interface PredictOptions {
  terminus: StationRow[];
  feeder: StationRow[];
  terminusName: string;
  feederName: string;
  /** Minutes from the feeder station to the terminus. */
  travelMinutes: number;
  /** Fewest minutes between coming in and leaving again. */
  turnaroundMinutes: number;
  /** Only departures in this direction ("" = all). */
  direction: string;
  /** Minutes since midnight, Irish time. */
  now: number;
}

/** How far before a departure its incoming train can be timetabled. */
const MAX_TURN = 60;

export function predict(o: PredictOptions): Departure[] {
  const arrivals = o.terminus
    .filter((r) => r.locationType === "D")
    .map((r) => ({ row: r, sched: rel(r.scheduledArrival, o.now) }))
    .filter((a): a is { row: StationRow; sched: number } => a.sched !== null)
    .filter((a) => !a.row.lastLocation.startsWith(`Arrived ${o.terminusName}`))
    .sort((a, b) => a.sched - b.sched);

  const leaving = o.terminus
    .filter((r) => r.locationType !== "D")
    .filter((r) => !o.direction || r.direction === o.direction)
    .map((r) => ({ row: r, sched: rel(r.scheduledDeparture, o.now) }))
    .filter((d): d is { row: StationRow; sched: number } => d.sched !== null)
    .sort((a, b) => a.sched - b.sched);

  // Departures starting here, in order: each is formed by the latest train due in
  // after the one before it left (and not more than an hour before it).
  const used = new Set<StationRow>();
  let previousStart = Number.NEGATIVE_INFINITY;

  return leaving.map(({ row, sched }) => {
    const own = rel(row.expectedDeparture, o.now) ?? sched;
    const startsHere = row.locationType === "O";
    let incoming: IncomingTrain | null = null;
    let note: string | null = null;
    let predicted = Math.max(sched, own);

    if (startsHere) {
      const from = Math.max(previousStart, sched - MAX_TURN);
      const match = arrivals
        .filter((a) => !used.has(a.row) && a.sched >= from && a.sched < sched)
        .at(-1);
      previousStart = sched;
      if (match) {
        used.add(match.row);
        const a = match.row;
        const atFeeder = o.feeder.find((f) => f.code === a.code);
        const feederOut = atFeeder ? rel(atFeeder.expectedDeparture, o.now) : null;
        const ownGuess = rel(a.expectedArrival, o.now) ?? match.sched;
        const passedFeeder =
          a.lastLocation.includes(o.feederName) && a.lastLocation.startsWith("Departed");
        let expected: number;
        let basis: string;
        if (feederOut !== null && !passedFeeder) {
          expected = feederOut + o.travelMinutes;
          basis = `leaves ${o.feederName} ${fmt(feederOut)} + ${o.travelMinutes} min`;
        } else {
          expected = ownGuess;
          basis = `Irish Rail's estimate`;
        }
        incoming = {
          code: a.code,
          origin: a.origin,
          scheduled: fmt(match.sched),
          expected: fmt(expected),
          basis,
          late: a.late,
          lastLocation: a.lastLocation || null,
        };
        predicted = Math.max(predicted, expected + o.turnaroundMinutes);
      } else {
        note = "No train due in before it, so it should be waiting at the platform";
      }
    }

    return {
      code: row.code,
      destination: row.destination,
      scheduled: fmt(sched),
      irishRail: fmt(own),
      predicted: fmt(predicted),
      late: predicted - sched,
      startsHere,
      incoming,
      note,
    };
  });
}

/** Minutes since midnight in Ireland. */
export function irishMinutes(date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Dublin",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return get("hour") * 60 + get("minute");
}
