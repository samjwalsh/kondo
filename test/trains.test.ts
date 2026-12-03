import { describe, expect, it } from "vitest";
import { parseStation, predict, type StationRow } from "../src/tools/trains/logic.js";

const row = (r: Partial<StationRow>): StationRow => ({
  code: "",
  origin: "",
  destination: "",
  direction: "Northbound",
  locationType: "O",
  scheduledArrival: "00:00",
  scheduledDeparture: "00:00",
  expectedArrival: "00:00",
  expectedDeparture: "00:00",
  late: 0,
  status: "",
  lastLocation: "",
  ...r,
});

const out = (code: string, at: string, dest = "Howth") =>
  row({ code, destination: dest, scheduledDeparture: at, expectedDeparture: at });
const inbound = (code: string, at: string, exp: string, late: number, last = "") =>
  row({
    code,
    origin: "Howth",
    destination: "Greystones",
    direction: "Southbound",
    locationType: "D",
    scheduledArrival: at,
    expectedArrival: exp,
    late,
    lastLocation: last,
  });
const atBray = (code: string, exp: string) =>
  row({ code, direction: "Southbound", locationType: "S", expectedDeparture: exp });

const base = {
  terminusName: "Greystones",
  feederName: "Bray",
  travelMinutes: 10,
  turnaroundMinutes: 3,
  direction: "Northbound",
  now: 10 * 60 + 47,
};

describe("predict", () => {
  it("delays a departure until the train that forms it is in", () => {
    const d = predict({
      ...base,
      terminus: [
        out("E919", "11:03"),
        out("E818", "11:33", "Malahide"),
        out("E922", "12:01"),
        inbound("E108", "10:57", "11:17", 20, "Arrived Glenageary"),
        inbound("E109", "11:28", "11:42", 14),
        inbound("E110", "11:57", "11:57", 0),
      ],
      feeder: [atBray("E108", "11:05"), atBray("E109", "11:29"), atBray("E110", "11:44")],
    });
    expect(d.map((x) => [x.code, x.incoming?.code, x.predicted, x.late])).toEqual([
      ["E919", "E108", "11:18", 15],
      ["E818", "E109", "11:42", 9],
      ["E922", "E110", "12:01", 0],
    ]);
    expect(d[0]?.incoming?.basis).toBe("leaves Bray 11:05 + 10 min");
  });

  it("uses Irish Rail's estimate once the train has left Bray", () => {
    const [d] = predict({
      ...base,
      terminus: [out("E919", "11:03"), inbound("E108", "10:57", "11:17", 20, "Departed Bray")],
      feeder: [atBray("E108", "11:05")],
    });
    expect(d?.predicted).toBe("11:20");
  });

  it("treats a departure with no train due in as waiting at the platform", () => {
    const [d] = predict({ ...base, terminus: [out("E919", "11:03")], feeder: [] });
    expect(d?.incoming).toBeNull();
    expect(d?.late).toBe(0);
  });

  it("works across midnight", () => {
    const [d] = predict({
      ...base,
      now: 23 * 60 + 50,
      terminus: [out("E999", "00:10"), inbound("E998", "00:04", "00:14", 10)],
      feeder: [atBray("E998", "00:05")],
    });
    expect([d?.predicted, d?.late]).toEqual(["00:18", 8]);
  });
});

describe("parseStation", () => {
  it("reads rows and the station name", () => {
    const xml = `<ArrayOfObjStationData><objStationData><Servertime>2026-12-03T10:46:52.62</Servertime>
      <Traincode>E919 </Traincode><Stationfullname>Greystones</Stationfullname><Origin>Greystones</Origin>
      <Destination>Howth</Destination><Late>0</Late><Lastlocation /><Schdepart>11:03</Schdepart>
      <Locationtype>O</Locationtype></objStationData></ArrayOfObjStationData>`;
    const { rows, name } = parseStation(xml);
    expect(name).toBe("Greystones");
    expect(rows[0]).toMatchObject({ code: "E919", scheduledDeparture: "11:03", lastLocation: "" });
  });
});
