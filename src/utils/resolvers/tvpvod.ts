/**
 * TVP VOD (vod.tvp.pl) resolver — official Telewizja Polska catalog.
 *
 * URLs (from sitemap / provider output) end with the product id after the
 * last comma:
 *   /seriale,18/ranczo-odcinki,316445/odcinek-1,S00E01,<episodeId>
 *   /filmy-fabularne,136/<slug>,<movieId>
 *
 * Stream endpoint (Vue SPA's own API):
 *   GET /api/products/{id}?platform=ANDROID            -> details (existence/DRM check)
 *   GET /api/products/{id}/videos/playlist
 *       ?platform=BROWSER&videoType=MOVIE              -> {sources:{HLS:[{src}],DASH:[...]},drm,...}
 * The tokenized HLS master URL is playable bare (signed, ~1 day expiry).
 */

// API base + playlist parsing are shared with the direct tvp provider —
// one source of truth for the vod.tvp.pl JSON API contract.
import { TVP_API_BASE, parseTvpPlaylist, tvpPlaylistUrl } from '../tvp-api.js';

import { fetchEmbedText, type ResolvedMedia } from './index.js';

export const tvpVodEmbedHosts = ['vod.tvp.pl', 'www.vod.tvp.pl'];

/** Product id = trailing segment after the last comma (pure, for tests). */
export function extractTvpProductId(url: string): string | null {
  try {
    const path = new URL(url).pathname;
    const m = /,(\d+)$/.exec(path);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

export async function resolveTvpVod(
  url: string,
  timeoutMs: number
): Promise<ResolvedMedia | null> {
  const productId = extractTvpProductId(url);
  if (!productId) return null;

  // existence check (also rejects premium/DRM-gated items cheaply)
  const detail = await fetchEmbedText(
    `${TVP_API_BASE}/products/${productId}?platform=ANDROID`,
    { timeoutMs }
  );
  if (!detail || !detail.ok) return null;

  const playlist = await fetchEmbedText(tvpPlaylistUrl(productId), { timeoutMs });
  if (!playlist || !playlist.ok) return null;
  // HLS-first/DASH-fallback pick + malformed-body handling live in the
  // shared module — same semantics as the direct tvp provider's rows
  const src = parseTvpPlaylist(playlist.text);
  return src ? { url: src } : null;
}
