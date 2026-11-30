/**
 * Library entry point for consumers embedding the fetcher as a dependency
 * (e.g. the Stremio addon). Import via `movies-series-fetcher/lib`.
 * The CLI keeps its own entry (dist/index.js) — do not import CLI code here.
 */

// types
export type {
  MediaResult,
  MediaType,
  StreamResult,
  ProviderSearchParams,
  Provider,
} from './types.js';
export { CloudflareBlockedError } from './types.js';

// tvp api — shared vod.tvp.pl plumbing (provider, embed resolver, addon)
export {
  TVP_API_BASE,
  TVP_COMMON_QUERY,
  TVP_CATEGORY_SERIES,
  TVP_CATEGORY_MOVIES,
  tvpSearchUrl,
  tvpSeasonsUrl,
  tvpEpisodesUrl,
  tvpPlaylistUrl,
  tvpCatalogUrl,
  tvpProductUrl,
  parseTvpPlaylist,
  type TvpSearchItem,
  type TvpSeason,
  type TvpEpisode,
  type TvpCatalogResponse,
} from './utils/tvp-api.js';

// tmdb
export {
  searchTmdbCandidates,
  resolveMediaDetails,
  resolveMediaDetailsFromImdb,
  mapTmdbDetails,
  resolveAbsoluteEpisode,
  TmdbAuthError,
  type TmdbSearchCandidate,
} from './tmdb.js';

// providers
export { providers } from './providers/registry.js';
export {
  safeProviderSearch,
  ProviderTimeoutError,
  type ProviderAttempt,
} from './utils/cloudflare.js';

// embed resolvers
export {
  resolveEmbed,
  classifyStreamUrl,
  type ResolvedMedia,
  type StreamUrlKind,
} from './utils/resolvers/index.js';

// env
export { loadEnvFile } from './utils/env.js';
