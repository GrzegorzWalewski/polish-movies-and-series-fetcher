/**
 * vod.tvp.pl provider — the official Telewizja Polska VOD catalog.
 *
 * Unlike the embed-scraping providers, TVP exposes its SPA backend as a
 * plain JSON API, so this provider emits DIRECT, pre-signed HLS/DASH rows
 * (no embed indirection, no headers needed — URLs are bare-playable).
 * Registered ahead of iitv.info, which serves the same official TVP
 * content via embed links.
 *
 * Flow:
 *   keyword search → title/type match → [tv: serial → seasons → episodes]
 *   → playlist → signed HLS src
 *
 * Every miss (search, title, season/episode, payable-only, geo 403) fails
 * soft to [] — never throw; other providers may still serve the title.
 */

import { fetchPage } from '../utils/fetcher.js';
import type { Provider, ProviderSearchParams, StreamResult } from '../types.js';
import { cleanTitle, matchesQuery } from './match.js';
import {
  parseTvpPlaylist,
  tvpEpisodesUrl,
  tvpPlaylistUrl,
  tvpSearchUrl,
  tvpSeasonsUrl,
  type TvpEpisode,
  type TvpSearchItem,
  type TvpSeason,
} from '../utils/tvp-api.js';

const BASE_URL = 'https://vod.tvp.pl';

/**
 * TVP is a plain JSON API with no Cloudflare wall, so a miss (most titles
 * simply aren't on VOD) should fail fast: no default retry+backoff, and a
 * snappier timeout — the pipeline fail-softs to [] either way.
 */
const fetchOpts = {
  site: 'vod.tvp.pl',
  timeoutMs: 10_000,
  retries: 0,
};

/** search item narrowed to the fields the provider actually needs */
export type TvpCatalogItem = TvpSearchItem & { id: number | string; title: string };

/**
 * Pick the catalog item matching the requested title/type.
 *
 * Type filter: tv wants the SERIAL item, movies the VOD one — search
 * results also contain episodes and other product types, which are ignored
 * (`type_` is the detail-object spelling, some listings use `type` — drift).
 * Live titles can carry leading/trailing spaces (" Ad Astra") — they are
 * trimmed before matching so the fuzzy match and length ranking see
 * clean text.
 * Payable/loginRequired items are dropped up front: paid TVP content is
 * never playable free, so let other providers serve the title instead.
 * Year is a soft ranker, NOT a filter (TVP years drift from TMDB's).
 */
export function pickSearchItem(
  items: TvpSearchItem[],
  params: Pick<ProviderSearchParams, 'title' | 'originalTitle' | 'year' | 'type'>
): TvpCatalogItem | null {
  const wantType = params.type === 'tv' ? 'SERIAL' : 'VOD';
  const qPl = cleanTitle(params.title);
  const qOrig = cleanTitle(params.originalTitle);
  const isUsable = (it: TvpSearchItem): it is TvpCatalogItem =>
    it.id != null &&
    typeof it.title === 'string' &&
    it.title.trim().length > 0 &&
    (it.type_ ?? it.type ?? '') === wantType &&
    it.payable !== true &&
    it.loginRequired !== true;
  const candidates = items
    .filter(isUsable)
    // live titles carry padding (" Ad Astra") — trim before fuzzy matching
    .map((it) => ({ ...it, title: it.title.trim() }))
    .filter((it) => matchesQuery(it.title, qPl) || matchesQuery(it.title, qOrig));
  if (candidates.length === 0) return null;
  const yearRank = (it: TvpSearchItem): number =>
    it.year != null && String(it.year) === params.year ? 0 : 1;
  return (
    [...candidates].sort(
      (a, b) => yearRank(a) - yearRank(b) || a.title.length - b.title.length
    )[0] ?? null
  );
}

export interface TvpEpisodeTarget {
  season: number;
  episode: number;
  /** TMDB's continuous (absolute) episode number — the daily-soap convention */
  absoluteEpisode?: number;
}

/**
 * Pick the requested episode from one season's episode list.
 *
 * TVP numbers episodes BOTH ways: continuously on daily soaps (Na sygnale
 * S10E961 carries number 961) and per-season on regular shows. The S/E
 * label inside webUrl ("odcinek-965,S10E965,3562379") disambiguates: the
 * label's season must match, then either numbering convention is accepted.
 * When both conventions match different episodes, the absolute
 * interpretation wins (TMDB flattens daily soaps to absolute numbers).
 *
 * Payable (prapremiera) / loginRequired episodes are dropped BEFORE
 * ranking, so the first FREE match wins; if every match is paid there is
 * nothing free to play → null → the caller fails soft to [].
 */
export function pickEpisode(
  episodes: TvpEpisode[],
  params: TvpEpisodeTarget
): TvpEpisode | null {
  const free = episodes.filter(
    (ep) => ep.payable !== true && ep.loginRequired !== true
  );
  for (const wanted of [params.absoluteEpisode, params.episode]) {
    if (wanted === undefined) continue;
    for (const ep of free) {
      const label = /S(\d+)E(\d+)/.exec(ep.webUrl ?? '');
      if (label) {
        if (
          parseInt(label[1], 10) === params.season &&
          parseInt(label[2], 10) === wanted
        ) {
          return ep;
        }
      } else if (ep.number === wanted) {
        // no S/E label in webUrl — trust the episode's own number field
        // (the list is already season-scoped by the endpoint)
        return ep;
      }
    }
  }
  return null;
}

/** GET a TVP API url and parse its JSON — null on any error (never throw) */
async function fetchApiJson(url: string): Promise<unknown> {
  const res = await fetchPage(url, fetchOpts);
  // fetchPage only resolves ok responses by contract, but keep the guard
  // local so a future allowStatuses opt-in can never sneak a body through
  if (!res.ok) return null;
  try {
    return JSON.parse(await res.text());
  } catch {
    return null;
  }
}

async function searchVods(
  keyword: string,
  searchType: 'VOD' | 'SERIAL'
): Promise<TvpSearchItem[]> {
  const data = await fetchApiJson(tvpSearchUrl(keyword, searchType));
  const items = (data as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? (items as TvpSearchItem[]) : [];
}

async function fetchSeasons(serialId: number | string): Promise<TvpSeason[]> {
  const data = await fetchApiJson(tvpSeasonsUrl(serialId));
  return Array.isArray(data) ? (data as TvpSeason[]) : [];
}

async function fetchEpisodes(
  serialId: number | string,
  seasonId: number | string
): Promise<TvpEpisode[]> {
  const data = await fetchApiJson(tvpEpisodesUrl(serialId, seasonId));
  return Array.isArray(data) ? (data as TvpEpisode[]) : [];
}

/**
 * Playlist → direct stream row. The signed HLS/DASH src is bare-playable
 * (the addon probes and proxies it downstream), so — mirroring the tvpvod
 * resolver — NO Referer/cookie headers are attached. Every miss (empty
 * playlist, abroad 403 GEOIP_FILTER_FAILED, expired ids) is [].
 */
async function playlistRows(productId: number | string): Promise<StreamResult[]> {
  const res = await fetchPage(tvpPlaylistUrl(productId), fetchOpts);
  if (!res.ok) return [];
  const src = parseTvpPlaylist(await res.text());
  if (!src) return [];
  return [
    {
      provider: 'tvp',
      quality: null, // adaptive master (224p→1080p) — the addon probe decides
      language: 'PL', // TVP VOD serves Polish audio (native or lektor)
      url: src,
      label: 'TVP VOD',
    },
  ];
}

export const tvp: Provider = {
  name: 'tvp',
  baseUrl: BASE_URL,

  async search(params: ProviderSearchParams): Promise<StreamResult[]> {
    try {
      // TV needs a concrete episode to stream — without season/episode there
      // is nothing playable (whole-serial rows are not stream URLs). Fail
      // before spending any request.
      if (params.type === 'tv' && (!params.season || !params.episode)) return [];

      // /search/VOD never returns serials (live probe 2026-11-30) — tv
      // queries must hit /search/SERIAL; movies stay on /search/VOD.
      const searchType = params.type === 'tv' ? 'SERIAL' : 'VOD';
      const match = async (keyword: string) =>
        pickSearchItem(await searchVods(keyword, searchType), params);

      // Polish title is TVP's catalog language; when it misses (or the title
      // isn't listed under that name), retry ONCE with the original title —
      // TVP also keeps some foreign titles untranslated.
      let item = await match(params.title);
      if (!item && params.originalTitle && params.originalTitle !== params.title) {
        item = await match(params.originalTitle);
      }
      if (!item) return [];

      if (params.type === 'tv') {
        // re-narrow season/episode for the type checker (the guard above
        // sits on a control-flow path TS cannot track through here)
        const seasonNo = params.season;
        const episodeNo = params.episode;
        if (seasonNo == null || episodeNo == null) return [];

        const seasons = await fetchSeasons(item.id);
        const season = seasons.find((s) => s.number === seasonNo);
        if (season?.id == null) return [];

        const episode = pickEpisode(await fetchEpisodes(item.id, season.id), {
          season: seasonNo,
          episode: episodeNo,
          absoluteEpisode: params.absoluteEpisode,
        });
        if (!episode || episode.id == null) return [];
        return await playlistRows(episode.id);
      }
      return await playlistRows(item.id);
    } catch {
      // network/parse/geo errors — fail soft; other providers may serve it
      return [];
    }
  },
};
