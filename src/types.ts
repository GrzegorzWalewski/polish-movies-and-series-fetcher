export type MediaType = 'movie' | 'tv';

/** Resolved media from TMDB search + details */
export interface MediaResult {
  type: 'movie' | 'tv';
  tmdbId: number;
  imdbId: string | null;
  plTitle: string;
  originalTitle: string;
  year: string;
  runtimeMinutes: number | null;
}

/** A single stream link found on a provider site */
export interface StreamResult {
  provider: string;
  quality: string | null; // "720p", "1080p", "HD", "Auto"...
  language: string | null; // "PL", "Lektor PL", "PL napisy"...
  url: string; // direct m3u8/mp4 or embed URL
  label?: string | null; // host/player name, e.g. "Cda (Lektor PL)"
  /** headers the player must send with the URL (Referer/UA) — advisory */
  headers?: Record<string, string>;
}

/** Provider search params — Polish sites search by title+year, not imdb_id */
export interface ProviderSearchParams {
  imdbId: string | null;
  type: 'movie' | 'tv';
  title: string; // Polish title from TMDB
  originalTitle: string;
  year: string;
  season?: number;
  episode?: number;
  /** season+episode flattened to the show's absolute episode number (TMDB) */
  absoluteEpisode?: number;
  /** TMDB runtime (movie length or episode length, minutes) — lets providers
   * drop uploads of the wrong video (cda junk uploads match by title only) */
  runtimeMinutes?: number | null;
}

export interface Provider {
  name: string;
  baseUrl: string;
  search(params: ProviderSearchParams): Promise<StreamResult[]>;
}

/** Error thrown when a site is behind a Cloudflare challenge we cannot pass */
export class CloudflareBlockedError extends Error {
  constructor(
    public site: string,
    cookieHint?: string,
    /** reason when a FlareSolverr solve was attempted and failed */
    flaresolverrNote?: string,
    /** reason the automatic FlareSolverr solve was not attempted although
     * the solver is configured (e.g. provider identity headers are set) */
    solveSkippedNote?: string
  ) {
    const hint = cookieHint
      ? `set ${cookieHint} to access it`
      : 'set FLARESOLVERR_URL (e.g. http://localhost:8191) to auto-bypass, or copy cf_clearance cookies manually';
    let message: string;
    if (flaresolverrNote) {
      // A solve was attempted and failed — that IS the incident, so lead
      // with it; the manual-cookie hint is only the fallback plan.
      message = `${site} is protected by Cloudflare — FlareSolverr solve failed: ${flaresolverrNote}${
        cookieHint ? ` — alternatively set ${cookieHint} to access it` : ''
      }`;
    } else if (solveSkippedNote) {
      // Solver configured but no solve ran for this request — keep the hint
      // first and explain why nothing was solved automatically.
      message = `${site} is protected by Cloudflare — ${hint} (automatic FlareSolverr solve skipped: ${solveSkippedNote})`;
    } else {
      message = `${site} is protected by Cloudflare — ${hint}`;
    }
    super(message);
    this.name = 'CloudflareBlockedError';
  }
}
