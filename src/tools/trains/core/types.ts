// What the trains service hands to a page. Times are "HH:MM" in Irish time.

/** Towards the terminus (e.g. Pearse → Greystones) or away from it (Greystones → Pearse). */
export type Direction = "in" | "out";

/** The train that has to come in before a train starting at the terminus can leave. */
export interface IncomingTrain {
  /** Null once it's in: Irish Rail then only says when the train came in, not which. */
  code: string | null;
  origin: string | null;
  /** When Kondo expects it in, or when it came in. */
  expected: string;
  arrived: boolean;
  /** How `expected` was worked out, e.g. "left Bray 16:52 + 10 min". */
  basis: string;
  /** in: it's in. left-feeder: it has left the station before, so the time is firm. */
  stage: "in" | "left-feeder" | "before-feeder";
  /** Minutes late getting in. */
  late: number;
  /** Where it is now, on the same line as the board's stations; null once it's in. */
  position: Position | null;
}

export interface Position {
  /**
   * waiting: hasn't reached the stretch yet (or is in the platform at its start).
   * at: stopped at a station. moving: between two stations.
   */
  state: "waiting" | "at" | "moving";
  /** Place on the line: 0 = the far end (Pearse), stations.length - 1 = the terminus. */
  index: number;
  /** e.g. "At Dalkey", "Between Bray and Greystones", "Not at Pearse yet". */
  label: string;
}

export interface Journey {
  code: string;
  origin: string;
  destination: string;
  direction: Direction;
  /** Where this stretch starts for it (Pearse or Greystones) and when it leaves there. */
  leaves: { station: string; scheduled: string; expected: string; done: boolean };
  /** Where this stretch ends for it and when it gets there. */
  arrives: { station: string; scheduled: string; expected: string; done: boolean };
  /** Minutes late getting to `arrives` (negative = early). */
  late: number;
  /** Minutes late leaving `leaves`. */
  lateLeaving: number;
  /** Starts at the terminus, so it waits for a train to come in first. */
  startsAtTerminus: boolean;
  /** What Irish Rail says for leaving, when Kondo's prediction differs. */
  irishRailLeaves: string | null;
  incoming: IncomingTrain | null;
  /** Why there's no incoming train, when it starts at the terminus. */
  note: string | null;
  /** Its stops over the stretch, in the order it runs. */
  stops: StopTime[];
  /** Skips some stations of the stretch (e.g. a Rosslare train). */
  fewerStops: boolean;
  position: Position;
}

export interface StopTime {
  code: string;
  name: string;
  scheduled: string;
  /** Actual once it has been there, else expected. */
  expected: string;
  passed: boolean;
}

export interface Station {
  code: string;
  name: string;
}

export interface TrainBoard {
  /** e.g. Greystones. */
  terminus: string;
  /** e.g. Bray. */
  feeder: string;
  /** e.g. Dublin Pearse. */
  far: string;
  /** Far end first, terminus last. Empty when no train runs the whole stretch right now. */
  stations: Station[];
  /** Door to the terminus's platform, for "leave home by". */
  driveMinutes: number;
  /** Trains on or about to run the stretch, both ways, soonest first. Gone once they arrive. */
  journeys: Journey[];
  fetchedAt: string;
  error: string | null;
}
