/**
 * vTube (vtbe.to) embed resolver: a JWPlayer page whose `sources:` entry
 * holds a plaintext master m3u8 on str*.vtube.network.
 *
 * NOT the generic packer resolver: the urlset URL carries commas
 * (…/hls/,<hash>,.urlset/master.m3u8) which generic-packer's junk filter
 * (`^https?://…[^"',\s]+$`) rejects outright — this dedicated extractor
 * takes it as-is. The page also plants decoy `tracks:`/`logo:` file entries
 * (relative `/dl?op=get_slides…` thumbnails, an svg logo), so only an
 * ABSOLUTE http(s) URL ending in a media extension counts.
 *
 * The extracted URL is range-probed (bytes=0-1, headers only) and accepted
 * only when it answers a media content type — no Referer needed.
 */

import { fetchEmbedText, DEFAULT_EMBED_UA, type ResolvedMedia } from './index.js';

export const vtbeEmbedHosts = ['vtbe.to', 'www.vtbe.to'];

/**
 * Pure — exported for tests. First `sources:` file URL that is absolute
 * http(s) and ends in a media extension (optional query tail), quote-agnostic
 * via the vidmoly-style backreference. Relative tracks:/logo: decoys and
 * non-media files never match.
 */
export function extractVtbeSourceUrl(html: string): string | null {
  return (
    /sources\s*:\s*\[\s*\{\s*file\s*:\s*(['"])(https?:\/\/[^'"]+\.(?:m3u8|mpd|mp4|webm|mkv|avi|ts)(?:\?[^'"]*)?)\1/i.exec(
      html
    )?.[2] ?? null
  );
}

/** Media content types a probe response may carry — resolveMaxvod's set. */
function isMediaContentType(ct: string): boolean {
  return (
    /^video\//i.test(ct) ||
    /^application\/(?:vnd\.apple\.mpegurl|x-mpegurl|octet-stream)/i.test(ct)
  );
}

export async function resolveVtbe(
  url: string,
  timeoutMs: number
): Promise<ResolvedMedia | null> {
  const page = await fetchEmbedText(url, { timeoutMs });
  if (!page || !page.ok) return null;

  const mediaUrl = extractVtbeSourceUrl(page.text);
  if (!mediaUrl) return null;

  // only accept targets that actually serve media (ranged probe, headers
  // only — never download the body)
  try {
    const probe = await fetch(mediaUrl, {
      headers: {
        'User-Agent': DEFAULT_EMBED_UA,
        Range: 'bytes=0-1',
      },
      signal: AbortSignal.timeout(Math.min(timeoutMs, 8_000)),
    });
    // drain + close without downloading the body
    try {
      await probe.body?.cancel();
    } catch {
      /* ignore */
    }
    const ct = probe.headers.get('content-type') ?? '';
    if (!isMediaContentType(ct)) return null;
    return { url: mediaUrl };
  } catch {
    return null;
  }
}