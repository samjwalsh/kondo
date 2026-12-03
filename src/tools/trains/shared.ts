// Types shared by the Trains tool's server code and its web page.

/** The train that has to come in before a departure from the terminus can leave. */
export interface IncomingTrain {
  code: string;
  origin: string;
  /** Timetabled arrival at the terminus, "HH:MM". */
  scheduled: string;
  /** When Kondo expects it in, "HH:MM". */
  expected: string;
  /** How `expected` was worked out, e.g. "leaves Bray 11:05 + 10 min". */
  basis: string;
  late: number;
  lastLocation: string | null;
}

export interface Departure {
  code: string;
  destination: string;
  /** Timetabled departure, "HH:MM". */
  scheduled: string;
  /** What Irish Rail says, "HH:MM". */
  irishRail: string;
  /** What Kondo expects, "HH:MM". */
  predicted: string;
  /** Minutes `predicted` is after `scheduled`. */
  late: number;
  /** Starts at the terminus (so it waits for a train to come in). */
  startsHere: boolean;
  incoming: IncomingTrain | null;
  /** Why there's no incoming train, when it starts here. */
  note: string | null;
}

export interface TrainBoard {
  station: string;
  feeder: string;
  departures: Departure[];
  /** Irish Rail's clock, ISO. */
  fetchedAt: string;
  error: string | null;
}
