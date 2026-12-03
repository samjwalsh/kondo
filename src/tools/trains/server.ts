// Kondo adapter for the trains code in ./core (which knows nothing of Kondo).
import { defineTool } from "../../server/core/tools.js";
import type { SettingsSection } from "../../shared/settings.js";
import { TrainService } from "./core/service.js";

export const trainsSettings: SettingsSection = {
  scope: "trains",
  title: "Trains",
  group: "tool",
  description:
    "Live trains between two stations, both ways. Trains starting at the terminus can't leave before the train that forms them comes in from the station before, so Kondo works out when they'll really leave.",
  fields: [
    {
      key: "station",
      label: "Terminus",
      type: "string",
      default: "GSTNS",
      help: "Irish Rail's station code, e.g. GSTNS for Greystones.",
    },
    {
      key: "feeder",
      label: "Station before",
      type: "string",
      default: "BRAY",
      help: "Code of the station trains come in from, e.g. BRAY.",
    },
    {
      key: "far",
      label: "Other end",
      type: "string",
      default: "PERSE",
      help: "Code of the station at the other end, e.g. PERSE for Dublin Pearse.",
    },
    {
      key: "travelMinutes",
      label: "Minutes from the station before",
      type: "number",
      default: 9,
      help: "Bray to Greystones on 3 Dec 2026: 9.2 min median over 16 trains (8.4–13.8).",
      min: 1,
      max: 120,
    },
    {
      key: "turnaroundMinutes",
      label: "Turnaround",
      type: "number",
      default: 4,
      min: 0,
      max: 60,
      help: "Fewest minutes between a train coming in and leaving again. Greystones on 3 Dec 2026: 3–9, usually 4.",
    },
    {
      key: "driveMinutes",
      label: "Door to platform",
      type: "number",
      default: 25,
      min: 0,
      max: 240,
      help: "Minutes from home to the terminus's platform, for “leave home by”.",
    },
  ],
};

export default defineTool({
  id: "trains",
  name: "Trains",
  description:
    "Live trains between two stations, corrected for the train that has to come in first.",
  settings: [trainsSettings],

  register(ctx) {
    const code = (v: unknown) =>
      String(v ?? "")
        .trim()
        .toUpperCase();
    const service = new TrainService(() => {
      const v = ctx.settings.values("trains");
      return {
        terminus: code(v.station),
        feeder: code(v.feeder),
        far: code(v.far),
        travelMinutes: Number(v.travelMinutes),
        turnaroundMinutes: Number(v.turnaroundMinutes),
        driveMinutes: Number(v.driveMinutes),
      };
    });

    ctx.routes((app) => {
      app.get("/board", () => service.get());
    });

    // Never waits on Irish Rail: shows the last board and refreshes it in the background.
    ctx.setCard(() => {
      if (!service.isFresh()) void service.get();
      const board = service.peek();
      if (!board) return { status: "ok", lines: ["Open the page to see trains."] };
      if (board.error) return { status: "warn", lines: [board.error] };
      const next = board.journeys.find((j) => j.direction === "out" && !j.leaves.done);
      if (!next) return { status: "ok", lines: [`No trains from ${board.terminus} soon`] };
      return {
        status: "ok",
        lines: [
          `${next.leaves.scheduled} to ${next.destination}: ${
            next.lateLeaving > 0
              ? `leaves ~${next.leaves.expected} (${next.lateLeaving} min late)`
              : "on time"
          }`,
        ],
      };
    });
  },
});
