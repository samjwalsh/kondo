import { defineTool } from "../../server/core/tools.js";
import { errorMessage, request } from "../../server/integrations/http.js";
import type { SettingsSection } from "../../shared/settings.js";
import { irishMinutes, parseStation, predict } from "./logic.js";
import type { TrainBoard } from "./shared.js";

export const trainsSettings: SettingsSection = {
  scope: "trains",
  title: "Trains",
  group: "tool",
  description:
    "Live departures from a terminus, with the real leaving time of trains that start there: they can't leave before the train that forms them comes in from the station before.",
  fields: [
    {
      key: "station",
      label: "Station code",
      type: "string",
      default: "GSTNS",
      help: "Irish Rail's code for the terminus, e.g. GSTNS for Greystones.",
    },
    {
      key: "feeder",
      label: "Station before",
      type: "string",
      default: "BRAY",
      help: "Code of the station trains come in from, e.g. BRAY.",
    },
    {
      key: "travelMinutes",
      label: "Minutes between them",
      type: "number",
      default: 10,
      min: 1,
      max: 120,
    },
    {
      key: "turnaroundMinutes",
      label: "Turnaround",
      type: "number",
      default: 3,
      min: 0,
      max: 60,
      help: "Fewest minutes between a train coming in and leaving again.",
    },
    {
      key: "direction",
      label: "Direction",
      type: "select",
      default: "Northbound",
      options: [
        { value: "Northbound", label: "Northbound" },
        { value: "Southbound", label: "Southbound" },
        { value: "", label: "Both" },
      ],
    },
  ],
};

const API = "https://api.irishrail.ie/realtime/realtime.asmx/getStationDataByCodeXML_WithNumMins";
const FRESH_MS = 20_000;

async function station(code: string) {
  const url = `${API}?StationCode=${encodeURIComponent(code)}&NumMins=90`;
  return parseStation(await (await request(url, { timeoutMs: 15_000 })).text());
}

export default defineTool({
  id: "trains",
  name: "Trains",
  description:
    "Live departures from a terminus, corrected for the train that has to come in first.",
  settings: [trainsSettings],

  register(ctx) {
    let latest: TrainBoard | null = null;
    let inFlight: Promise<TrainBoard> | null = null;

    const load = (): Promise<TrainBoard> => {
      inFlight ??= (async () => {
        const v = ctx.settings.values("trains");
        const code = String(v.station ?? "")
          .trim()
          .toUpperCase();
        const feederCode = String(v.feeder ?? "")
          .trim()
          .toUpperCase();
        try {
          if (!code || !feederCode) throw new Error("Set the station codes in Settings → Trains");
          const [terminus, feeder] = await Promise.all([station(code), station(feederCode)]);
          const name = terminus.name ?? code;
          const feederName = feeder.name ?? feederCode;
          latest = {
            station: name,
            feeder: feederName,
            departures: predict({
              terminus: terminus.rows,
              feeder: feeder.rows,
              terminusName: name,
              feederName,
              travelMinutes: Number(v.travelMinutes),
              turnaroundMinutes: Number(v.turnaroundMinutes),
              direction: String(v.direction ?? ""),
              now: irishMinutes(),
            }),
            fetchedAt: new Date().toISOString(),
            error: null,
          };
        } catch (error) {
          latest = {
            station: code,
            feeder: feederCode,
            departures: [],
            fetchedAt: new Date().toISOString(),
            error: `Couldn't read Irish Rail: ${errorMessage(error)}`,
          };
        }
        return latest;
      })().finally(() => {
        inFlight = null;
      });
      return inFlight;
    };

    const current = () =>
      latest && Date.now() - Date.parse(latest.fetchedAt) < FRESH_MS ? latest : load();

    ctx.routes((app) => {
      app.get("/board", async () => current());
    });

    // Never waits on Irish Rail: shows the last board and refreshes it in the background.
    ctx.setCard(() => {
      const board = latest;
      if (!board || Date.now() - Date.parse(board.fetchedAt) >= FRESH_MS) void current();
      if (!board) return { status: "ok", lines: ["Open the page to see departures."] };
      if (board.error) return { status: "warn", lines: [board.error] };
      const next = board.departures.find((d) => d.startsHere) ?? board.departures[0];
      if (!next)
        return { status: "ok", lines: [`No trains from ${board.station} in the next 90 min`] };
      return {
        status: "ok",
        lines: [
          `${next.scheduled} to ${next.destination}: ${
            next.late > 0 ? `leaves ~${next.predicted} (${next.late} min late)` : "on time"
          }`,
        ],
      };
    });
  },
});
