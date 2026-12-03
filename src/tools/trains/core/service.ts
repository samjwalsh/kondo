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
}

export interface TrainServiceDeps {
  board?: (code: string, minutes: number) => Promise<Board>;
  movement?: (code: string, date: string) => Promise<Movement | null>;
  /** Minutes since midnight in Ireland. */
  now?: () => number;
}

/** Fresh enough to reuse. */
const FRESH_MS = 20_000;
/** How far ahead the terminus board looks: covers trains leaving the far end in the next hour. */
const TERMINUS_MINUTES = 120;
const FAR_MINUTES = 90;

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
      journeys: [],
      fetchedAt: new Date().toISOString(),
      error,
    });
    try {
      if (!c.terminus || !c.feeder || !c.far) throw new Error("Set the station codes in Settings");
      const [terminus, far] = await Promise.all([
        this.board(c.terminus, TERMINUS_MINUTES),
        this.board(c.far, FAR_MINUTES),
      ]);

      // Every train calling at the terminus soon, plus trains at the far end heading
      // away from the terminus that started beyond the stretch (they've left it).
      const awayFromTerminus = new Set(
        terminus.rows.filter((r) => r.locationType === "O").map((r) => r.direction),
      );
      const candidates = new Map<string, string>();
      for (const r of terminus.rows) candidates.set(r.code, r.date);
      for (const r of far.rows) {
        if (awayFromTerminus.has(r.direction) && !candidates.has(r.code)) {
          candidates.set(r.code, r.date);
        }
      }

      // One train failing to load shouldn't blank the board.
      const settled = await Promise.allSettled(
        [...candidates]
          .filter(([code, date]) => this.onStretch.get(`${code}|${date}`) !== false)
          .map(async ([code, date]) => {
            const m = await this.movement(code, date);
            const codes = new Set(m?.stops.map((s) => s.code));
            this.onStretch.set(`${code}|${date}`, codes.has(c.terminus) && codes.has(c.far));
            return m;
          }),
      );
      if (this.onStretch.size > 2000) this.onStretch.clear();
      const movements = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
      if (settled.length > 0 && movements.length === 0) {
        const failed = settled.find((s) => s.status === "rejected");
        throw failed?.reason ?? new Error("Couldn't read any trains");
      }

      const { stations, journeys } = predict({
        movements: movements.filter((m): m is Movement => m !== null),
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
