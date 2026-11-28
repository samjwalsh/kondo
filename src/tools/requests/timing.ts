// How long a request took, from the request in Seerr to the "ready to watch" email, split into
// steps from Sonarr/Radarr's history: waiting for the release (or for episode 1 to air), finding
// a download, downloading it, then Plex and the email. Sent to Sam on Telegram.

import type { ArrClient } from "../../server/integrations/arr.js";
import { errorMessage } from "../../server/integrations/http.js";
import type { SeerrRequest } from "../../server/integrations/seerr.js";
import type { RequestTiming } from "./shared.js";

type Arr = Pick<ArrClient, "configured" | "get">;

interface HistoryRecord {
  date: string;
  eventType: string;
  downloadId?: string;
  episodeId?: number;
}

interface RadarrMovie {
  id: number;
  inCinemas?: string;
  digitalRelease?: string;
  physicalRelease?: string;
}

interface SonarrSeries {
  id: number;
  tvdbId?: number;
  tmdbId?: number;
}

interface SonarrEpisode {
  id: number;
  episodeNumber: number;
  airDateUtc?: string;
}

const IMPORTED = new Set(["downloadFolderImported"]);
const GRABBED = "grabbed";

/** When a film could first be downloaded: its digital or disc release, else its cinema date. */
function movieRelease(m: RadarrMovie): string | null {
  const home = [m.digitalRelease, m.physicalRelease].filter((d): d is string => !!d).sort();
  return home[0] ?? m.inCinemas ?? null;
}

/**
 * Picks the download that made the request watchable from an item's history: the first import
 * after the request, the grab with the same download id, and how many other grabs since the
 * request went nowhere (fakes, stalled ones). History from before the request (an old copy
 * deleted since, say) is ignored.
 */
export function pickDownload(
  records: HistoryRecord[],
  requestedAt: string,
): Pick<RequestTiming, "grabbedAt" | "importedAt" | "failedGrabs" | "alreadyHad"> {
  const since = Date.parse(requestedAt);
  const sorted = [...records].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const imported = sorted.find((r) => IMPORTED.has(r.eventType) && Date.parse(r.date) >= since);
  if (!imported) {
    const before = sorted.some((r) => IMPORTED.has(r.eventType));
    return { grabbedAt: null, importedAt: null, failedGrabs: 0, alreadyHad: before };
  }
  const grabs = sorted.filter(
    (r) => r.eventType === GRABBED && Date.parse(r.date) >= since - 60_000,
  );
  const grab = grabs.find((r) => r.downloadId && r.downloadId === imported.downloadId) ?? null;
  const failedGrabs = grabs.filter(
    (r) => r !== grab && Date.parse(r.date) <= Date.parse(imported.date),
  ).length;
  return {
    grabbedAt: grab?.date ?? null,
    importedAt: imported.date,
    failedGrabs,
    alreadyHad: false,
  };
}

async function movieTiming(r: SeerrRequest, radarr: Arr) {
  const [movie] = await radarr.get<RadarrMovie[]>(`/movie?tmdbId=${r.media.tmdbId}`);
  if (!movie) return null;
  const history = await radarr.get<HistoryRecord[]>(`/history/movie?movieId=${movie.id}`);
  const release = movieRelease(movie);
  return {
    ...pickDownload(history, r.createdAt),
    release: release ? { at: release, what: "release" as const } : null,
  };
}

async function showTiming(r: SeerrRequest, season: number, sonarr: Arr) {
  let series: SonarrSeries | undefined;
  if (r.media.tvdbId)
    [series] = await sonarr.get<SonarrSeries[]>(`/series?tvdbId=${r.media.tvdbId}`);
  if (!series) {
    const all = await sonarr.get<SonarrSeries[]>("/series");
    series = all.find((s) => s.tmdbId === r.media.tmdbId);
  }
  if (!series) return null;
  const episodes = await sonarr.get<SonarrEpisode[]>(
    `/episode?seriesId=${series.id}&seasonNumber=${season}`,
  );
  // The email waits for episode 1 (specials: any one), so time that episode.
  const first = season === 0 ? null : episodes.find((e) => e.episodeNumber === 1);
  const ids = new Set(first ? [first.id] : episodes.map((e) => e.id));
  const history = await sonarr.get<HistoryRecord[]>(
    `/history/series?seriesId=${series.id}&seasonNumber=${season}`,
  );
  return {
    ...pickDownload(
      history.filter((h) => h.episodeId === undefined || ids.has(h.episodeId)),
      r.createdAt,
    ),
    release: first?.airDateUtc ? { at: first.airDateUtc, what: "air" as const } : null,
  };
}

/** The timing of a request that was just emailed. Never throws: problems go in `error`. */
export async function requestTiming(
  r: SeerrRequest,
  season: number | null,
  sentAt: string,
  arrs: { sonarr: Arr; radarr: Arr },
): Promise<RequestTiming> {
  const base: RequestTiming = {
    requestedAt: r.createdAt,
    sentAt,
    release: null,
    grabbedAt: null,
    importedAt: null,
    failedGrabs: 0,
    alreadyHad: false,
    error: null,
  };
  const arr = r.type === "movie" ? arrs.radarr : arrs.sonarr;
  if (!arr.configured()) return base;
  try {
    const found =
      r.type === "movie"
        ? await movieTiming(r, arr)
        : season === null
          ? null
          : await showTiming(r, season, arr);
    if (!found)
      return { ...base, error: `Not found in ${r.type === "movie" ? "Radarr" : "Sonarr"}` };
    return { ...base, ...found };
  } catch (error) {
    return { ...base, error: errorMessage(error) };
  }
}
