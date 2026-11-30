/**
 * Shared plumbing for the vod.tvp.pl JSON API — the TVP website SPA's own
 * backend. One source of truth for BOTH consumers in this repo:
 *   - src/providers/tvp.ts — direct registry provider (search → episodes)
 *   - src/utils/resolvers/tvpvod.ts — embed resolver for a single product id
 *
 * Verified by live probes (2026-11): every endpoint is a bare GET returning
 * JSON. A browser User-Agent (fetchPage's default) is all it takes — no
 * cookies, no Referer, no login for free content. Catalog calls all take
 * `platform=BROWSER&lang=pl`; stream URLs come back pre-signed (~1 day
 * expiry) and are playable bare. Abroad, some titles answer
 * 403 {"code":"GEOIP_FILTER_FAILED"} — callers must fail soft to [].
 */

export const TVP_API_BASE = 'https://vod.tvp.pl/api';

/** query the SPA appends to every catalog call (per its JS bundle) */
export const TVP_COMMON_QUERY = 'platform=BROWSER&lang=pl';

/** mainCategoryId[] values from the SPA's category tree: seriale / filmy */
export const TVP_CATEGORY_SERIES = 18;
export const TVP_CATEGORY_MOVIES = 136;

// --- endpoint builders (pure, for tests) ----------------------------------

/**
 * Ranked keyword search. The phrase is sent as-is — Polish diacritics
 * intact ("Wiedźmin", not "Wiedzmin"); TVP search handles them natively.
 *
 * searchType selects the endpoint segment, and it is NOT cosmetic (live
 * probe 2026-11-30): /search/VOD only ever returns type:"VOD" movie items —
 * serials never appear there — so serial lookups must use 'SERIAL'. A
 * /search/VOD_SERIAL union endpoint also exists; it is deliberately NOT
 * modeled (mixed-type results defeat the caller's type filter).
 */
export function tvpSearchUrl(
  keyword: string,
  searchType: 'VOD' | 'SERIAL' = 'VOD'
): string {
  return `${TVP_API_BASE}/products/vods/search/${searchType}?keyword=${encodeURIComponent(
    keyword
  )}&${TVP_COMMON_QUERY}`;
}

/**
 * Paged catalog listing for one category. The filter param is literally
 * `mainCategoryId[]` — the SPA sends bare brackets and the API rejects the
 * percent-encoded form, so they stay unencoded here.
 */
export function tvpCatalogUrl(
  mainCategoryId: number,
  firstResult: number,
  maxResults: number
): string {
  return `${TVP_API_BASE}/products/vods?mainCategoryId[]=${mainCategoryId}&firstResult=${firstResult}&maxResults=${maxResults}&${TVP_COMMON_QUERY}`;
}

/** seasons of a serial (serialId = the SERIAL item id from search) */
export function tvpSeasonsUrl(serialId: number | string): string {
  return `${TVP_API_BASE}/products/vods/serials/${serialId}/seasons?${TVP_COMMON_QUERY}`;
}

/**
 * Episodes of one season. Each episode's `webUrl` embeds an S/E label
 * ("…/odcinek-965,S10E965,3562379") — the only place episode numbering is
 * unambiguous: daily soaps are numbered continuously, regular shows
 * per-season.
 */
export function tvpEpisodesUrl(
  serialId: number | string,
  seasonId: number | string
): string {
  return `${TVP_API_BASE}/products/vods/serials/${serialId}/seasons/${seasonId}/episodes?${TVP_COMMON_QUERY}`;
}

/**
 * Rich detail object of any product id (EPISODE/SERIAL/VOD): title, lead,
 * description, genres, cast, images — the addon's meta source. Detail
 * bodies spell the type field `type_` (see TvpSearchItem).
 */
export function tvpProductUrl(id: number | string): string {
  return `${TVP_API_BASE}/products/vods/${id}?${TVP_COMMON_QUERY}`;
}

/**
 * Stream playlist of any product — movies AND episodes both use
 * videoType=MOVIE: it is the SPA's single playback path, not a
 * content-type statement. Deliberately NOT built from TVP_COMMON_QUERY —
 * the SPA sends exactly platform+videoType here (no lang).
 */
export function tvpPlaylistUrl(productId: number | string): string {
  return `${TVP_API_BASE}/products/${productId}/videos/playlist?platform=BROWSER&videoType=MOVIE`;
}

// --- typed response shapes (lean — the API returns many more fields) -------

export interface TvpSearchItem {
  id?: number | string;
  title?: string;
  /** shape drift between listings: detail objects use `type_`, some listings `type` */
  type?: string;
  type_?: string;
  year?: number | string;
  payable?: boolean;
  loginRequired?: boolean;
  /** catalog/detail extras the addon shapes metas from */
  lead?: string;
  description?: string;
  duration?: number | string;
  webUrl?: string;
  slug?: string;
  geoipManualLock?: boolean;
  genres?: Array<{ name?: string } | undefined>;
  mainCategory?: { id?: number | string; name?: string; slug?: string };
  /**
   * image maps keyed "16x9"/"3x4"; each value is an ARRAY of image objects
   * (live shape — never a single object). templateUrl holds literal
   * {width}/{height} placeholders.
   */
  images?: Record<
    string,
    Array<{ url?: string; source?: string; alt?: string; templateUrl?: string }> | undefined
  >;
  [k: string]: unknown;
}

/**
 * Catalog listing envelope (`tvpCatalogUrl`). All fields optional on
 * purpose — a malformed or error body must never crash a consumer paging
 * catalogs; `meta.totalCount` drives the loop only when present.
 */
export interface TvpCatalogResponse {
  meta?: { totalCount?: number; firstResult?: number; maxResults?: number };
  items?: TvpSearchItem[];
}

export interface TvpSeason {
  id?: number | string;
  number?: number;
  title?: string;
  [k: string]: unknown;
}

export interface TvpEpisode {
  id?: number | string;
  title?: string;
  /** TVP's own episode number — absolute on daily soaps, per-season elsewhere */
  number?: number;
  webUrl?: string;
  payable?: boolean;
  loginRequired?: boolean;
  [k: string]: unknown;
}

// --- playlist parsing -------------------------------------------------------

/**
 * Parse a playlist response into the best direct source URL: HLS first
 * (a .m3u8 is a probe-able direct row), DASH fallback. Null on a malformed
 * body, missing `sources`, or an empty playlist (a geo-403 body that slips
 * through with status 200 lands here too). Source entries appear both as
 * arrays and as single objects depending on endpoint age — handle both.
 */
export function parseTvpPlaylist(text: string): string | null {
  let data: { sources?: Record<string, { src?: string }[] | { src?: string }> };
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const sources = data.sources;
  if (!sources) return null;
  const pick = (k: string): string | null => {
    const s = sources[k];
    if (Array.isArray(s)) return s[0]?.src ?? null;
    return (s as { src?: string } | undefined)?.src ?? null;
  };
  return pick('HLS') ?? pick('DASH');
}
