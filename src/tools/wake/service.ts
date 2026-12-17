import { errorMessage } from "../../server/integrations/http.js";
import type { Device, DeviceState, WakeStatus } from "./shared.js";
import { parseDevices, type Sender, udpSender, wake } from "./wol.js";

export interface WakeDeps {
  /** The "devices" and "port" settings, read fresh each time. */
  settings(): { devices: string; port: number };
  ping(ip: string): Promise<boolean>;
  sender?: Sender;
  /** How long to wait for a device to answer after waking it. */
  waitMs?: number;
  /** How often to ping while waiting. */
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

type Live = Omit<DeviceState, keyof Device>;

/** Keeps each device's on/off state and wakes devices on request. */
export class WakeService {
  private readonly live = new Map<string, Live>();
  private readonly waiting = new Set<string>();
  readonly waitMs: number;
  private readonly pollMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly deps: WakeDeps) {
    this.waitMs = deps.waitMs ?? 180_000;
    this.pollMs = deps.pollMs ?? 5_000;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = deps.now ?? Date.now;
  }

  private parsed() {
    return parseDevices(this.deps.settings().devices);
  }

  private state(name: string): Live {
    let s = this.live.get(name);
    if (!s) {
      s = { awake: null, checkedAt: null, lastWake: null };
      this.live.set(name, s);
    }
    return s;
  }

  status(): WakeStatus {
    const { devices, problems } = this.parsed();
    return {
      devices: devices.map((d) => ({ ...d, ...this.state(d.name) })),
      problems,
      waitMs: this.waitMs,
    };
  }

  private async check(device: Device): Promise<boolean | null> {
    if (!device.ip) return null;
    let awake: boolean;
    try {
      awake = await this.deps.ping(device.ip);
    } catch {
      awake = false;
    }
    const s = this.state(device.name);
    s.awake = awake;
    s.checkedAt = new Date(this.now()).toISOString();
    return awake;
  }

  /** Pings every device with an IP. */
  async checkAll(): Promise<void> {
    await Promise.all(this.parsed().devices.map((d) => this.check(d)));
  }

  /**
   * Sends the wake packet. Resolves once it's sent (or failed to send); waiting for the
   * device to answer carries on in the background, returned as `answered` for tests.
   */
  async wake(name: string): Promise<{ state: DeviceState; answered: Promise<void> }> {
    const device = this.parsed().devices.find((d) => d.name === name);
    if (!device) throw new NotFound(`No device called ${name}`);
    const s = this.state(device.name);
    const at = new Date(this.now()).toISOString();
    try {
      await wake(device, this.deps.settings().port, this.deps.sender ?? udpSender);
    } catch (error) {
      s.lastWake = { at, outcome: "failed", tookMs: null, error: errorMessage(error) };
      return { state: { ...device, ...s }, answered: Promise.resolve() };
    }
    s.lastWake = { at, outcome: "waking", tookMs: null, error: null };
    const answered = this.waitForAnswer(device);
    return { state: { ...device, ...s }, answered };
  }

  private async waitForAnswer(device: Device): Promise<void> {
    const s = this.state(device.name);
    if (!device.ip) return; // Nothing to watch; it stays "waking" until the next press.
    // One watcher per device: a second press restarts the clock but reuses the loop.
    if (this.waiting.has(device.name)) return;
    this.waiting.add(device.name);
    try {
      while (true) {
        const latest = s.lastWake;
        if (latest?.outcome !== "waking") return;
        const since = Date.parse(latest.at);
        if (await this.check(device)) {
          latest.outcome = "woke";
          latest.tookMs = this.now() - since;
          return;
        }
        if (this.now() - since >= this.waitMs) {
          latest.outcome = "timeout";
          return;
        }
        await this.sleep(this.pollMs);
      }
    } finally {
      this.waiting.delete(device.name);
    }
  }
}

export class NotFound extends Error {}
