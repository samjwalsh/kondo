// Fetches what a TrainBoard needs from Irish Rail, with caching so an open page
// refreshing every 30 s stays light on their API. No Kondo dependencies.

import { type Board, fetchBoard, fetchMovement, type Movement } from "./irishrail.js";
import { predict } from "./predict.js";
import type { TrainBoard } from "./types.js";

export interface TrainsConfig {
  /** Irish Rail station codes. */
  terminus: string;
  feeder: string;
  far: string;
  travelMinutes: number;
  turnaroundMinutes: number;
  /** Door to the terminus's platform. */
  driveMinutes: number;
}

export interface TrainServiceDeps {
  board?: (code: string, minutes: number) => Promise<Board>;
  movement?: (code: string, date: string) => Promise<Movement | null>;
  /** Minutes since midnight in Ireland. */
  now?: () => number;
}

/** Fresh enough to reuse. */
const FRESH_MS = 20_000;
/** How far ahead boards look. Irish Rail caps this at 90 whatever is asked. */
const BOARD_MINUTES = 90;
/** Movements fetched at once, to be gentle with Irish Rail. */
const PARALLEL = 6;

/** Runs `task` over `items`, at most `limit` at a time; failures come back as errors. */
async function pool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>) {
  const results: (R | Error)[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = await task(items[i] as T);
      } catch (error) {
        results[i] = error instanceof Error ? error : new Error(String(error));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function irishMinutes(date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Dublin",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return get("hour") * 60 + get("minute") + get("second") / 60;
}

export class TrainService {
  private latest: TrainBoard | null = null;
  private inFlight: Promise<TrainBoard> | null = null;
  /** Train code + date → whether it runs the whole stretch (a route doesn't change). */
  private onStretch = new Map<string, boolean>();
  private readonly board: NonNullable<TrainServiceDeps["board"]>;
  private readonly movement: NonNullable<TrainServiceDeps["movement"]>;
  private readonly now: () => number;

  constructor(
    private readonly config: () => TrainsConfig,
    deps: TrainServiceDeps = {},
  ) {
    this.board = deps.board ?? fetchBoard;
    this.movement = deps.movement ?? fetchMovement;
    this.now = deps.now ?? (() => irishMinutes());
  }

  /** The last board, without fetching. */
  peek(): TrainBoard | null {
    return this.latest;
  }

  isFresh(): boolean {
    return !!this.latest && Date.now() - Date.parse(this.latest.fetchedAt) < FRESH_MS;
  }

  get(): Promise<TrainBoard> {
    if (this.latest && this.isFresh()) return Promise.resolve(this.latest);
    this.inFlight ??= this.load().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async load(): Promise<TrainBoard> {
    const c = this.config();
    const empty = (error: string | null): TrainBoard => ({
      terminus: c.terminus,
      feeder: c.feeder,
      far: c.far,
      stations: [],
      driveMinutes: c.driveMinutes,
      journeys: [],
      fetchedAt: new Date().toISOString(),
      error,
    });
    try {
      if (!c.terminus || !c.feeder || !c.far) throw new Error("Set the station codes in Settings");
      const [terminus, far] = await Promise.all([
        this.board(c.terminus, BOARD_MINUTES),
        this.board(c.far, BOARD_MINUTES),
      ]);

      // Every train on either board; only those calling at both ends are kept (a
      // train's route is looked up once a day).
      const candidates = new Map<string, string>();
      for (const r of [...terminus.rows, ...far.rows]) candidates.set(r.code, r.date);
      const wanted = [...candidates].filter(
        ([code, date]) => this.onStretch.get(`${code}|${date}`) !== false,
      );
      const results = await pool(wanted, PARALLEL, async ([code, date]) => {
        const m = await this.movement(code, date);
        const codes = new Set(m?.stops.map((s) => s.code));
        this.onStretch.set(`${code}|${date}`, codes.has(c.terminus) && codes.has(c.far));
        return m;
      });
      if (this.onStretch.size > 5000) this.onStretch.clear();
      const movements = results.filter((m): m is Movement => m !== null && !(m instanceof Error));
      const failed = results.find((m): m is Error => m instanceof Error);
      // One train failing to load shouldn't blank the board; all of them failing should.
      if (failed && !results.some((m) => !(m instanceof Error))) throw failed;

      const { stations, journeys } = predict({
        movements: movements.filter((m) =>
          this.onStretch.get(`${m.code}|${candidates.get(m.code)}`),
        ),
        terminus: c.terminus,
        feeder: c.feeder,
        far: c.far,
        travelMinutes: c.travelMinutes,
        turnaroundMinutes: c.turnaroundMinutes,
        now: this.now(),
      });
      const name = (code: string) => stations.find((s) => s.code === code)?.name;
      this.latest = {
        ...empty(null),
        terminus: name(c.terminus) ?? terminus.station ?? c.terminus,
        far: name(c.far) ?? far.station ?? c.far,
        feeder: name(c.feeder) ?? c.feeder,
        stations,
        journeys,
      };
    } catch (error) {
      this.latest = empty(error instanceof Error ? error.message : String(error));
    }
    return this.latest;
  }
}
