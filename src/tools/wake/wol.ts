import dgram from "node:dgram";
import { isIPv4 } from "node:net";
import { splitLines } from "../../shared/settings.js";
import type { Device } from "./shared.js";

/** "aa:bb:cc:dd:ee:ff", "AA-BB-CC-DD-EE-FF" or "aabb.ccdd.eeff" → "aa:bb:cc:dd:ee:ff", else null. */
export function normaliseMac(text: string): string | null {
  const hex = text
    .trim()
    .toLowerCase()
    .replace(/[:.\-\s]/g, "");
  if (!/^[0-9a-f]{12}$/.test(hex)) return null;
  return hex.match(/../g)?.join(":") ?? null;
}

/** The wake-on-LAN "magic packet": six 0xff bytes, then the MAC sixteen times. */
export function magicPacket(mac: string): Buffer {
  const normal = normaliseMac(mac);
  if (!normal) throw new Error(`Not a MAC address: ${mac}`);
  const bytes = Buffer.from(normal.replace(/:/g, ""), "hex");
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => bytes)]);
}

/**
 * Devices from the settings, one per line: "Name, MAC, IP" (the IP is optional and
 * only used to tell whether the device is on). Bad lines come back as problems.
 */
export function parseDevices(value: string | number | boolean | undefined): {
  devices: Device[];
  problems: string[];
} {
  const devices: Device[] = [];
  const problems: string[] = [];
  for (const line of splitLines(value)) {
    const [name = "", macText = "", ip = "", ...rest] = line.split(",").map((p) => p.trim());
    const mac = normaliseMac(macText);
    if (!name || !mac || rest.length > 0) {
      problems.push(
        `"${line}": use "Name, MAC address, IP address", e.g. "Desktop, 30:56:0f:76:23:e7, 192.168.0.100"`,
      );
    } else if (ip && !isIPv4(ip)) {
      problems.push(`"${line}": ${ip} isn't an IPv4 address`);
    } else if (devices.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
      problems.push(`"${line}": there's already a device called ${name}`);
    } else {
      devices.push({ name, mac, ip: ip || null });
    }
  }
  return { devices, problems };
}

/**
 * Where to send the packet: the device's own /24 broadcast address when its IP is
 * known (the same /24 assumption as the Free IPs tool), and the all-hosts broadcast.
 */
export function broadcastAddresses(ip: string | null): string[] {
  const out = ["255.255.255.255"];
  if (ip) out.unshift(`${ip.split(".").slice(0, 3).join(".")}.255`);
  return out;
}

export interface Sender {
  send(packet: Buffer, address: string, port: number): Promise<void>;
}

/** Sends UDP broadcasts from a fresh socket per call. */
export const udpSender: Sender = {
  send(packet, address, port) {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket("udp4");
      socket.once("error", (error) => {
        socket.close();
        reject(error);
      });
      socket.bind(() => {
        socket.setBroadcast(true);
        socket.send(packet, port, address, (error) => {
          socket.close();
          if (error) reject(error);
          else resolve();
        });
      });
    });
  },
};

/**
 * Sends the magic packet to every broadcast address, a few times over (it's UDP, so
 * one can get lost). Resolves if at least one send went out; throws the last error otherwise.
 */
export async function wake(
  device: Device,
  port: number,
  sender: Sender = udpSender,
  repeats = 3,
): Promise<void> {
  const packet = magicPacket(device.mac);
  let sent = 0;
  let lastError: unknown = null;
  for (let i = 0; i < repeats; i++) {
    for (const address of broadcastAddresses(device.ip)) {
      try {
        await sender.send(packet, address, port);
        sent++;
      } catch (error) {
        lastError = error;
      }
    }
  }
  if (sent === 0) throw lastError ?? new Error("Couldn't send the wake packet");
}
