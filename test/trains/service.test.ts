import { describe, expect, it } from "vitest";
import type { Board, Movement } from "../../src/tools/trains/core/irishrail.js";
import { TrainService } from "../../src/tools/trains/core/service.js";

const row = (code: string) => ({
  code,
  date: "03 Dec 2026",
  origin: "",
  destination: "",
  direction: "",
  locationType: "S",
  scheduledArrival: "",
  scheduledDeparture: "",
  expectedArrival: "",
  expectedDeparture: "",
  late: 0,
  lastLocation: "",
});

const stop = (code: string, order: number, type: string, sched: string) => ({
  code,
  name: code,
  order,
  type,
  scheduledArrival: type === "O" ? "" : sched,
  scheduledDeparture: type === "D" ? "" : sched,
  expectedArrival: "",
  expectedDeparture: "",
  arrival: "",
  departure: "",
});

const routes: Record<string, Movement> = {
  E1: {
    code: "E1",
    origin: "Howth",
    destination: "GSTNS",
    stops: [
      stop("PERSE", 1, "O", "10:00:00"),
      stop("BRAY", 2, "S", "10:40:00"),
      stop("GSTNS", 3, "D", "10:52:00"),
    ],
  },
  E2: {
    code: "E2",
    origin: "Howth",
    destination: "BRAY",
    stops: [stop("PERSE", 1, "O", "10:05:00"), stop("BRAY", 2, "D", "10:45:00")],
  },
};

const config = () => ({
  terminus: "GSTNS",
  feeder: "BRAY",
  far: "PERSE",
  travelMinutes: 9,
  turnaroundMinutes: 4,
  driveMinutes: 25,
});

describe("TrainService", () => {
  it("keeps trains calling at both ends and looks a route up once a day", async () => {
    const asked: string[] = [];
    const service = new TrainService(config, {
      board: async (code): Promise<Board> =>
        code === "PERSE"
          ? { station: "Pearse", rows: [row("E1"), row("E2")] }
          : { station: "Greystones", rows: [row("E1")] },
      movement: async (code) => {
        asked.push(code);
        return routes[code] ?? null;
      },
      now: () => 9 * 60 + 50,
    });
    const board = await service.get();
    expect(board.error).toBeNull();
    expect(board.journeys.map((j) => j.code)).toEqual(["E1"]);
    expect(board.driveMinutes).toBe(25);
    expect(board.stations.map((s) => s.code)).toEqual(["PERSE", "BRAY", "GSTNS"]);

    // Not fresh any more: E2 isn't on the stretch, so it isn't asked for again.
    (service as unknown as { latest: null }).latest = null;
    await service.get();
    expect(asked.sort()).toEqual(["E1", "E1", "E2"]);
  });

  it("shows an error when Irish Rail can't be read", async () => {
    const service = new TrainService(config, {
      board: async () => {
        throw new Error("Couldn't reach Irish Rail");
      },
    });
    expect((await service.get()).error).toBe("Couldn't reach Irish Rail");
  });

  it("keeps the board when one train fails to load", async () => {
    const service = new TrainService(config, {
      board: async () => ({ station: null, rows: [row("E1"), row("E9")] }),
      movement: async (code) => {
        if (code === "E9") throw new Error("boom");
        return routes[code] ?? null;
      },
      now: () => 9 * 60 + 50,
    });
    const board = await service.get();
    expect(board.error).toBeNull();
    expect(board.journeys.map((j) => j.code)).toEqual(["E1"]);
  });
});
