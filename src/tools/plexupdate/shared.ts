// Types shared by the Plex updates tool's server code and its web page.

/** off: no checks · notify: only tell Sam · auto: also install in the night window. */
export type PlexUpdateMode = "off" | "notify" | "auto";

export interface PlexUpdateAttempt {
  at: string;
  from: string;
  to: string;
  /** true: Plex came back on the new version. */
  ok: boolean;
  /** Nothing to install yet (plex.tv announced it before the apt repo had it): not a failure. */
  notYet: boolean;
  message: string;
}

export interface PlexUpdateStatus {
  mode: PlexUpdateMode;
  installed: string | null;
  /** The newest release plex.tv knows of, if newer than what's installed. */
  available: { version: string; added: string[]; fixed: string[] } | null;
  /** When Kondo first saw this release. */
  firstSeenAt: string | null;
  checkedAt: string | null;
  checkError: string | null;
  /** Whether Kondo may run its install helper (the one-time sudo setup). */
  setup: { ok: boolean; message: string };
  /** What happens next, e.g. "Installs in the night window once nobody's watching". */
  next: string;
  attempts: PlexUpdateAttempt[];
}
