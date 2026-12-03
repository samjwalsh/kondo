// Irish Rail's public realtime API (no key): station boards and train movements.
// Plain fetch + a small XML reader, so this file has no dependencies.

const API = "https://api.irishrail.ie/realtime/realtime.asmx";

/** One train on a station board. Times are "HH:MM" ("00:00" = none). */
export interface BoardRow {
  code: string;
  /** Irish Rail's date for the train, e.g. "03 Dec 2026" (needed for its movements). */
  date: string;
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
  lastLocation: string;
}

export interface Board {
  /** e.g. "Greystones"; null when no trains are listed. */
  station: string | null;
  rows: BoardRow[];
}

/** One stop or timing point of a train. Times are "HH:MM:SS" ("" = none). */
export interface MovementStop {
  code: string;
  name: string;
  order: number;
  /** O = origin, D = destination, S = stop, T = timing point (passes without stopping). */
  type: string;
  scheduledArrival: string;
  scheduledDeparture: string;
  expectedArrival: string;
  expectedDeparture: string;
  /** What really happened. On a train's origin, `arrival` is when the train forming it came in. */
  arrival: string;
  departure: string;
}

export interface Movement {
  code: string;
  origin: string;
  destination: string;
  stops: MovementStop[];
}

const field = (block: string, name: string): string =>
  block.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]?.trim() ?? "";

const blocks = (xml: string, tag: string) =>
  xml.match(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "g")) ?? [];

export function parseBoard(xml: string): Board {
  const all = blocks(xml, "objStationData");
  return {
    station: all[0] ? field(all[0], "Stationfullname") || null : null,
    rows: all.map((b) => ({
      code: field(b, "Traincode"),
      date: field(b, "Traindate"),
      origin: field(b, "Origin"),
      destination: field(b, "Destination"),
      direction: field(b, "Direction"),
      locationType: field(b, "Locationtype"),
      scheduledArrival: field(b, "Scharrival"),
      scheduledDeparture: field(b, "Schdepart"),
      expectedArrival: field(b, "Exparrival"),
      expectedDeparture: field(b, "Expdepart"),
      late: Number(field(b, "Late")) || 0,
      lastLocation: field(b, "Lastlocation"),
    })),
  };
}

/** "00:00:00" means "none" in this API. */
const time = (value: string) => (value === "00:00:00" ? "" : value);

export function parseMovement(xml: string): Movement | null {
  const all = blocks(xml, "objTrainMovements");
  const first = all[0];
  if (!first) return null;
  return {
    code: field(first, "TrainCode"),
    origin: field(first, "TrainOrigin"),
    destination: field(first, "TrainDestination"),
    stops: all
      .map((b) => ({
        code: field(b, "LocationCode"),
        name: field(b, "LocationFullName"),
        order: Number(field(b, "LocationOrder")),
        type: field(b, "LocationType"),
        scheduledArrival: time(field(b, "ScheduledArrival")),
        scheduledDeparture: time(field(b, "ScheduledDeparture")),
        expectedArrival: time(field(b, "ExpectedArrival")),
        expectedDeparture: time(field(b, "ExpectedDeparture")),
        arrival: field(b, "Arrival"),
        departure: field(b, "Departure"),
      }))
      .sort((a, b) => a.order - b.order),
  };
}

async function get(path: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${API}/${path}`, { signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new Error(timedOut ? "Irish Rail didn't answer in time" : "Couldn't reach Irish Rail");
  }
  if (!response.ok) throw new Error(`Irish Rail answered HTTP ${response.status}`);
  return response.text();
}

export async function fetchBoard(stationCode: string, minutes: number): Promise<Board> {
  const q = `StationCode=${encodeURIComponent(stationCode)}&NumMins=${minutes}`;
  return parseBoard(await get(`getStationDataByCodeXML_WithNumMins?${q}`));
}

export async function fetchMovement(trainCode: string, date: string): Promise<Movement | null> {
  const q = `TrainId=${encodeURIComponent(trainCode)}&TrainDate=${encodeURIComponent(date)}`;
  return parseMovement(await get(`getTrainMovementsXML?${q}`));
}
