import { describe, expect, it } from "vitest";
import type { Movement, MovementStop } from "../../src/tools/trains/core/irishrail.js";
import { parseBoard, parseMovement } from "../../src/tools/trains/core/irishrail.js";
import { predict } from "../../src/tools/trains/core/predict.js";

type S = [code: string, schArr: string, schDep: string, act?: [string, string?]];

/** A train calling at `stops` in order; act = [actual arrival, actual departure]. */
function train(
  code: string,
  origin: string,
  destination: string,
  stops: S[],
  expectedShift = 0,
): Movement {
  const plus = (v: string) => {
    if (!v) return "";
    const [h, m] = v.split(":").map(Number);
    const t = (h ?? 0) * 60 + (m ?? 0) + expectedShift;
    return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}:00`;
  };
  return {
    code,
    origin,
    destination,
    stops: stops.map(
      ([c, a, d, act], i): MovementStop => ({
        code: c,
        name:
          { PERSE: "Dublin Pearse", DLKEY: "Dalkey", BRAY: "Bray", GSTNS: "Greystones" }[c] ?? c,
        order: i + 1,
        type: i === 0 ? "O" : i === stops.length - 1 ? "D" : "S",
        scheduledArrival: a ? `${a}:00` : "",
        scheduledDeparture: d ? `${d}:00` : "",
        expectedArrival: plus(a),
        expectedDeparture: plus(d),
        arrival: act?.[0] ? `${act[0]}:00` : "",
        departure: act?.[1] ? `${act[1]}:00` : "",
      }),
    ),
  };
}

const base = {
  terminus: "GSTNS",
  feeder: "BRAY",
  far: "PERSE",
  travelMinutes: 10,
  turnaroundMinutes: 4,
};
const at = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

// E120 runs 9 min late towards Greystones; E937 starts there at 17:01 and goes back.
const e120 = (bray: [string, string?] | undefined, gstns?: [string]) =>
  train(
    "E120",
    "Malahide",
    "Greystones",
    [
      ["PERSE", "15:56", "15:57", ["16:06", "16:07"]],
      ["DLKEY", "16:20", "16:21", ["16:30", "16:31"]],
      ["BRAY", "16:40", "16:42", bray],
      ["GSTNS", "16:54", "", gstns],
    ],
    9,
  );
const e937 = (gstns?: [string, string?]) =>
  train("E937", "Greystones", "Howth", [
    ["GSTNS", "", "17:01", gstns],
    ["BRAY", "17:12", "17:13"],
    ["DLKEY", "17:30", "17:31"],
    ["PERSE", "17:56", "17:57"],
    ["HOWTH", "18:25", ""],
  ]);

describe("predict", () => {
  it("holds a Greystones departure until the train forming it is in, after it left Bray", () => {
    const { stations, journeys } = predict({
      ...base,
      now: at("16:55"),
      movements: [e120(["16:51", "16:52"]), e937()],
    });
    expect(stations.map((s) => s.code)).toEqual(["PERSE", "DLKEY", "BRAY", "GSTNS"]);
    const out = journeys.find((j) => j.code === "E937");
    expect(out?.incoming).toMatchObject({
      code: "E120",
      expected: "17:02",
      basis: "left Bray 16:52 + 10 min",
    });
    expect(out?.leaves).toMatchObject({ scheduled: "17:01", expected: "17:06", done: false });
    expect(out?.irishRailLeaves).toBe("17:01");
    // Everything after is pushed back too.
    expect(out?.arrives).toMatchObject({ station: "Dublin Pearse", expected: "18:01" });
    const inbound = journeys.find((j) => j.code === "E120");
    expect(inbound?.position).toMatchObject({
      state: "moving",
      label: "Between Bray and Greystones",
    });
    expect(inbound?.arrives.expected).toBe("17:02");
    expect(out?.incoming).toMatchObject({ stage: "left-feeder", late: 8 });
    expect(out?.incoming?.position?.label).toBe("Between Bray and Greystones");
    // Stops over the stretch, pushed back with the departure.
    expect(out?.stops.map((s) => [s.code, s.expected, s.passed])).toEqual([
      ["GSTNS", "17:06", false],
      ["BRAY", "17:17", false],
      ["DLKEY", "17:35", false],
      ["PERSE", "18:01", false],
    ]);
    expect(inbound?.stops.map((s) => [s.code, s.expected, s.passed])).toEqual([
      ["PERSE", "16:07", true],
      ["DLKEY", "16:30", true],
      ["BRAY", "16:51", true],
      ["GSTNS", "17:02", false],
    ]);
  });

  it("uses Bray's expected departure before the train gets there", () => {
    const { journeys } = predict({
      ...base,
      now: at("16:35"),
      movements: [e120(undefined), e937()],
    });
    const out = journeys.find((j) => j.code === "E937");
    expect(out?.incoming?.basis).toBe("due to leave Bray 16:51 + 10 min");
    expect(out?.incoming?.stage).toBe("before-feeder");
    expect(out?.leaves.expected).toBe("17:05");
    expect(journeys.find((j) => j.code === "E120")?.position.label).toBe("Between Dalkey and Bray");
  });

  it("goes by when the train really came in once it's in the platform", () => {
    const { journeys } = predict({
      ...base,
      now: at("17:04"),
      movements: [e120(["16:51", "16:52"], ["17:03"]), e937(["17:03"])],
    });
    expect(journeys.map((j) => j.code)).toEqual(["E937"]);
    expect(journeys[0]?.incoming).toMatchObject({ arrived: true, expected: "17:03" });
    expect(journeys[0]?.leaves.expected).toBe("17:07");
    expect(journeys[0]?.position.label).toBe("In the platform at Greystones");
  });

  it("leaves on time when its train is in early, and drops trains that arrived", () => {
    const { journeys } = predict({
      ...base,
      now: at("16:58"),
      movements: [e937(["16:50"])],
    });
    expect(journeys[0]).toMatchObject({ lateLeaving: 0, irishRailLeaves: null });
  });

  it("says a departure with no train due in should be waiting", () => {
    const { journeys } = predict({ ...base, now: at("16:30"), movements: [e937()] });
    expect(journeys[0]?.incoming).toBeNull();
    expect(journeys[0]?.note).toMatch(/in the platform already/);
  });

  it("ignores trains that don't run the whole stretch", () => {
    const bray = train("E218", "Malahide", "Bray", [
      ["PERSE", "16:00", "16:01"],
      ["BRAY", "16:40", ""],
    ]);
    expect(predict({ ...base, now: at("16:00"), movements: [bray] }).journeys).toEqual([]);
  });

  it("works across midnight", () => {
    const late = train("E999", "Howth", "Greystones", [
      ["PERSE", "23:20", "23:21", ["23:20", "23:21"]],
      ["BRAY", "23:58", "23:59", ["23:58", "00:03"]],
      ["GSTNS", "00:10", ""],
    ]);
    const { journeys } = predict({ ...base, now: at("00:05") + 1440 - 1440, movements: [late] });
    expect(journeys[0]?.arrives).toMatchObject({ expected: "00:13" });
    expect(journeys[0]?.late).toBe(3);
  });
});

describe("parsers", () => {
  it("read a station board", () => {
    const b =
      parseBoard(`<objStationData><Traincode>E919 </Traincode><Traindate>03 Dec 2026</Traindate>
      <Stationfullname>Greystones</Stationfullname><Late>2</Late><Lastlocation /><Locationtype>O</Locationtype>
      </objStationData>`);
    expect(b.station).toBe("Greystones");
    expect(b.rows[0]).toMatchObject({
      code: "E919",
      date: "03 Dec 2026",
      late: 2,
      lastLocation: "",
    });
  });

  it("read train movements, with 00:00:00 as no time", () => {
    const m =
      parseMovement(`<objTrainMovements><TrainCode>E818 </TrainCode><TrainOrigin>Greystones</TrainOrigin>
      <TrainDestination>Malahide</TrainDestination><LocationCode>GSTNS</LocationCode>
      <LocationFullName>Greystones</LocationFullName><LocationOrder>1</LocationOrder><LocationType>O</LocationType>
      <ScheduledArrival>00:00:00</ScheduledArrival><ScheduledDeparture>11:33:00</ScheduledDeparture>
      <Arrival>11:42:54</Arrival><Departure /></objTrainMovements>`);
    expect(m?.code).toBe("E818");
    expect(m?.stops[0]).toMatchObject({
      scheduledArrival: "",
      scheduledDeparture: "11:33:00",
      arrival: "11:42:54",
      departure: "",
    });
    expect(parseMovement("<ArrayOfObjTrainMovements />")).toBeNull();
  });
});
