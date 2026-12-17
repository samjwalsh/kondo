import dgram from "node:dgram";
import { describe, expect, it } from "vitest";
import { WakeService } from "../src/tools/wake/service.js";
import {
  broadcastAddresses,
  magicPacket,
  normaliseMac,
  parseDevices,
  type Sender,
  udpSender,
  wake,
} from "../src/tools/wake/wol.js";

const DESKTOP = { name: "Desktop", mac: "30:56:0f:76:23:e7", ip: "192.168.0.100" };

function recordingSender(fail = false) {
  const sent: { address: string; port: number; packet: Buffer }[] = [];
  const sender: Sender = {
    async send(packet, address, port) {
      if (fail) throw new Error("EACCES");
      sent.push({ address, port, packet });
    },
  };
  return { sent, sender };
}

describe("normaliseMac", () => {
  it("accepts the usual spellings", () => {
    expect(normaliseMac("30:56:0F:76:23:E7")).toBe("30:56:0f:76:23:e7");
    expect(normaliseMac("30-56-0f-76-23-e7")).toBe("30:56:0f:76:23:e7");
    expect(normaliseMac("3056.0f76.23e7")).toBe("30:56:0f:76:23:e7");
    expect(normaliseMac("30560f7623e7")).toBe("30:56:0f:76:23:e7");
  });
  it("rejects anything else", () => {
    expect(normaliseMac("30:56:0f:76:23")).toBeNull();
    expect(normaliseMac("zz:56:0f:76:23:e7")).toBeNull();
    expect(normaliseMac("")).toBeNull();
  });
});

describe("magicPacket", () => {
  it("is six 0xff bytes then the MAC sixteen times", () => {
    const packet = magicPacket("30:56:0f:76:23:e7");
    expect(packet.length).toBe(102);
    expect([...packet.subarray(0, 6)]).toEqual([255, 255, 255, 255, 255, 255]);
    for (let i = 0; i < 16; i++) {
      expect(packet.subarray(6 + i * 6, 12 + i * 6).toString("hex")).toBe("30560f7623e7");
    }
  });
});

describe("parseDevices", () => {
  it("reads good lines and reports bad ones", () => {
    const { devices, problems } = parseDevices(
      [
        "Desktop, 30:56:0F:76:23:E7, 192.168.0.100",
        "Laptop, aa-bb-cc-dd-ee-ff",
        "Broken, not-a-mac, 192.168.0.9",
        "Bad IP, aa:bb:cc:dd:ee:01, 192.168.0",
        "desktop, aa:bb:cc:dd:ee:02",
      ].join("\n"),
    );
    expect(devices).toEqual([DESKTOP, { name: "Laptop", mac: "aa:bb:cc:dd:ee:ff", ip: null }]);
    expect(problems).toHaveLength(3);
    expect(problems[1]).toContain("isn't an IPv4 address");
    expect(problems[2]).toContain("already a device called desktop");
  });
});

describe("wake", () => {
  it("broadcasts on the device's /24 and to everyone, a few times", async () => {
    expect(broadcastAddresses("192.168.0.100")).toEqual(["192.168.0.255", "255.255.255.255"]);
    expect(broadcastAddresses(null)).toEqual(["255.255.255.255"]);
    const { sent, sender } = recordingSender();
    await wake(DESKTOP, 9, sender);
    expect(sent.map((s) => s.address)).toEqual([
      "192.168.0.255",
      "255.255.255.255",
      "192.168.0.255",
      "255.255.255.255",
      "192.168.0.255",
      "255.255.255.255",
    ]);
    expect(sent.every((s) => s.port === 9 && s.packet.length === 102)).toBe(true);
  });

  it("really sends over UDP", async () => {
    const listener = dgram.createSocket("udp4");
    const received = new Promise<Buffer>((resolve) => listener.once("message", resolve));
    await new Promise<void>((resolve) => listener.bind(0, "127.0.0.1", resolve));
    try {
      await udpSender.send(magicPacket(DESKTOP.mac), "127.0.0.1", listener.address().port);
      expect((await received).equals(magicPacket(DESKTOP.mac))).toBe(true);
    } finally {
      listener.close();
    }
  });

  it("throws when nothing could be sent", async () => {
    await expect(wake(DESKTOP, 9, recordingSender(true).sender)).rejects.toThrow("EACCES");
  });
});

describe("WakeService", () => {
  function service(options: { answersAfter?: number; fail?: boolean; waitMs?: number }) {
    let clock = Date.parse("2026-12-17T08:00:00Z");
    let pings = 0;
    const { sent, sender } = recordingSender(options.fail);
    const s = new WakeService({
      settings: () => ({ devices: "Desktop, 30:56:0f:76:23:e7, 192.168.0.100", port: 9 }),
      ping: async () => ++pings > (options.answersAfter ?? Number.POSITIVE_INFINITY),
      sender,
      waitMs: options.waitMs ?? 60_000,
      pollMs: 5_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    return { s, sent };
  }

  it("shows a device as woken once it answers", async () => {
    const { s, sent } = service({ answersAfter: 3 });
    const { state, answered } = await s.wake("Desktop");
    expect(state.lastWake?.outcome).toBe("waking");
    expect(sent.length).toBeGreaterThan(0);
    await answered;
    const [desktop] = s.status().devices;
    expect(desktop?.awake).toBe(true);
    expect(desktop?.lastWake).toMatchObject({ outcome: "woke", tookMs: 15_000 });
  });

  it("gives up after the wait", async () => {
    const { s } = service({ waitMs: 20_000 });
    await (await s.wake("Desktop")).answered;
    const [desktop] = s.status().devices;
    expect(desktop?.awake).toBe(false);
    expect(desktop?.lastWake?.outcome).toBe("timeout");
  });

  it("records a failed send", async () => {
    const { s } = service({ fail: true });
    const { state } = await s.wake("Desktop");
    expect(state.lastWake).toMatchObject({ outcome: "failed", error: "EACCES" });
  });

  it("refuses an unknown device", async () => {
    await expect(service({}).s.wake("Nope")).rejects.toThrow("No device called Nope");
  });
});
