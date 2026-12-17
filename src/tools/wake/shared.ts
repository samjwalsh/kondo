// Types shared by the Wake tool's server code and its web page.

export interface Device {
  name: string;
  /** Lower case, colon separated. */
  mac: string;
  /** Used only to tell whether it's on; null when not given. */
  ip: string | null;
}

/**
 * waking: a packet went out and Kondo is waiting for the device to answer.
 * woke: it answered after the packet. failed: sending failed. timeout: it never answered.
 */
export type WakeOutcome = "waking" | "woke" | "failed" | "timeout";

export interface DeviceState extends Device {
  /** Whether it answers ping; null when it has no IP or hasn't been checked yet. */
  awake: boolean | null;
  checkedAt: string | null;
  lastWake: {
    at: string;
    outcome: WakeOutcome;
    /** How long it took to answer, for "woke". */
    tookMs: number | null;
    error: string | null;
  } | null;
}

export interface WakeStatus {
  devices: DeviceState[];
  /** Lines in Settings that couldn't be read. */
  problems: string[];
  /** How long Kondo waits for a device to answer after waking it. */
  waitMs: number;
}
