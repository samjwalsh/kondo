import { defineTool } from "../../server/core/tools.js";
import type { SettingsSection } from "../../shared/settings.js";
import { systemProbe } from "../ips/scan.js";
import { NotFound, WakeService } from "./service.js";

export const wakeSettings: SettingsSection = {
  scope: "wake",
  title: "Wake",
  group: "tool",
  description:
    "Computers Kondo can switch on with wake-on-LAN. They must be on Kondo's own network, with wake-on-LAN turned on in their BIOS and network settings.",
  fields: [
    {
      key: "devices",
      label: "Computers",
      type: "lines",
      default: "",
      placeholder: "Desktop, 30:56:0f:76:23:e7, 192.168.0.100",
      help: 'One per line: "Name, MAC address, IP address". The IP address is optional; Kondo pings it to show whether the computer is on.',
    },
    {
      key: "port",
      label: "Port",
      type: "number",
      default: 9,
      min: 1,
      max: 65535,
      help: "The UDP port the wake packet goes to. 9 works for almost everything; some devices want 7.",
    },
  ],
};

/** How often to check which computers are on while nobody is waking one. */
const CHECK_EVERY_MS = 60_000;

export default defineTool({
  id: "wake",
  name: "Wake",
  description: "Switches computers on over the network (wake-on-LAN).",
  settings: [wakeSettings],

  register(ctx) {
    const service = new WakeService({
      settings: () => {
        const values = ctx.settings.values("wake");
        return { devices: String(values.devices ?? ""), port: Number(values.port ?? 9) };
      },
      ping: (ip) => systemProbe.ping(ip),
    });

    ctx.every(
      () => CHECK_EVERY_MS,
      () => service.checkAll(),
      2_000,
    );

    ctx.routes((app) => {
      app.get("/devices", () => service.status());

      app.post<{ Params: { name: string } }>("/devices/:name/wake", async (request, reply) => {
        try {
          const { state, answered } = await service.wake(request.params.name);
          answered.catch((error) => ctx.log.warn({ error }, "Wake: watching for an answer failed"));
          if (state.lastWake?.outcome === "failed") {
            return reply
              .code(502)
              .send({ error: `Couldn't send the wake packet: ${state.lastWake.error}` });
          }
          ctx.log.info({ device: state.name }, "Wake: packet sent");
          return reply.code(202).send(state);
        } catch (error) {
          if (error instanceof NotFound) return reply.code(404).send({ error: error.message });
          throw error;
        }
      });
    });

    ctx.setCard(() => {
      const { devices, problems } = service.status();
      if (problems.length > 0)
        return { status: "warn", lines: ["Some computers in Settings couldn't be read."] };
      if (devices.length === 0)
        return { status: "ok", lines: ["Add a computer in Settings to wake it from here."] };
      return {
        status: "ok",
        lines: devices.map((d) => {
          const state = d.awake === null ? "unknown" : d.awake ? "on" : "off";
          return d.lastWake?.outcome === "waking" ? `${d.name}: waking…` : `${d.name}: ${state}`;
        }),
      };
    });
  },
});
