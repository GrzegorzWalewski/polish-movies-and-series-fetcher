/**
 * Generic "packed player page" resolver for the filemoon / savefiles /
 * luluvdo / bigwarp family: fetch the embed page, unpack P.A.C.K.E.R. if
 * present, then take the first direct m3u8/mp4 URL (commonly inside
 * `file: "…"`, `sources: [...]` or `src:` setups).
 *
 * Two family variants (live 2026-11-29):
 *  - savefiles.com (+ .in / streamhls.to mirror): /e/<id> is a click-wrapper
 *    form whose play button POSTs `op=embed&file_code=<id>&auto=0&referer=`
 *    to /dl — the POST response is the real player page
 *    (`sources:[{file:'…'}]`, sometimes still packed).
 *  - lulustream.com: 301s to lplaygo.com, a plain packed-page member whose
 *    blob uses the 4-arg packer variant (see packer.ts).
 *
 * (byse has its own resolver — SPA + PoW captcha, see byse.ts)
 */

import { fetchEmbedText, type ResolvedMedia } from './index.js';
import { unpackPacker, findMediaUrl } from './packer.js';

const GENERIC_HOSTS = [
  'filemoon.sx', 'filemoon.to', 'filemoon.nl', 'moonplayer.com',
  'savefiles.com', 'savefiles.in', 'streamhls.to',
  'lulustream.com', 'lplaygo.com',
  'luluvdo.com', 'luluvdo.ru', 'd000d.com',
  'bigwarp.io', 'bigwarp.cc',
  'strmup.to', 'strmup.net',
  'fsst.online',
];

/** savefiles-family hosts: /e/<id> is a form wrapper — the player page
 * only comes from POSTing /dl (op=embed), never from a plain GET. */
const DL_POST_HOSTS = new Set(['savefiles.com', 'savefiles.in', 'streamhls.to']);

export const genericPackerEmbedHosts = [...GENERIC_HOSTS];

function matchesHost(host: string): boolean {
  return GENERIC_HOSTS.includes(host);
}

/** Pure — exported for tests. file_code from /e/<code> or /<code>.html. */
export function extractFileCode(url: string): string | null {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
    const code = seg.replace(/\.html?$/i, '');
    return code || null;
  } catch {
    return null;
  }
}

/** Pure — exported for tests. First quoted http(s) URL in a
 * `sources:[{file:…` / `sources:['…'` player config — the unpacked
 * filemoon-family stage-2 shape. findMediaUrl covers the rest. */
export function extractSourcesUrl(text: string): string | null {
  return /sources\s*:\s*\[\s*(?:\{\s*file\s*:\s*)?(['"])(https?:\/\/[^'"]+)\1/.exec(
    text
  )?.[2] ?? null;
}

export async function resolveGenericPacker(
  url: string,
  timeoutMs: number
): Promise<ResolvedMedia | null> {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!matchesHost(host)) return null;

  let page: Awaited<ReturnType<typeof fetchEmbedText>>;
  if (DL_POST_HOSTS.has(host)) {
    // savefiles two-step: POST /dl with the code parsed out of /e/<code>
    const code = extractFileCode(url);
    if (!code) return null;
    const origin = new URL(url).origin;
    page = await fetchEmbedText(`${origin}/dl`, {
      headers: {
        Referer: `${origin}/`,
        Origin: origin,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      method: 'POST',
      body: `op=embed&file_code=${encodeURIComponent(code)}&auto=0&referer=`,
      timeoutMs,
    });
  } else {
    page = await fetchEmbedText(url, {
      headers: { Referer: url },
      timeoutMs,
    });
  }
  if (!page || !page.ok) return null;

  const unpacked = page.text.includes('eval(function(p,a,c,k,')
    ? unpackPacker(page.text)
    : page.text;

  const media = extractSourcesUrl(unpacked) ?? findMediaUrl(unpacked);
  // Reject junk "file" values: some players (e.g. fsst embedding DLE
  // playlists) put a multi-quality string in the file field —
  // "https://…360p.mp4/,[720p]https://…720p.mp4" — which is not a fetchable
  // media URL even though it ends in .mp4.
  if (media && /^https?:\/\/[^"',\s]+$/.test(media)) {
    // savefiles' CDN wants the site origin (not the /e/ URL) as Referer
    const referer = DL_POST_HOSTS.has(host) ? `${new URL(url).origin}/` : url;
    return { url: media, headers: { Referer: referer } };
  }
  return null;
}
