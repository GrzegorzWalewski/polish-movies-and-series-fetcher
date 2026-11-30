/**
 * veev.to embed resolver. The page ships NO plaintext media URL — the custom
 * player (static.veevcdn.co) reads `window._vvto.fc`, an obfuscated string
 * (the real value sprinkled with Latin Extended-A codepoints), and calls the
 * player data API:
 *
 *   GET {origin}/dl?op=player_api&cmd=gi&file_code=<id>
 *       &r=<encodeURIComponent(ref ?? '')>&ch=<fc>&<location.search.slice(1)>
 *       &ie=<ie ?? 0>
 *
 * For a plain /e/<id> page the sliced search is EMPTY, so the URL literally
 * ends "…&ch=<fc>&&ie=1" — appending the full page href instead makes the
 * API answer {"status":"error","message":"malformed request"} (live
 * 2026-11-29). The fc goes in RAW (unencoded) — junk codepoints INCLUDED:
 * the player's getInfo (veev-434b479.js) passes window._vvto.fc verbatim,
 * so the obfuscated string is sent exactly as planted. Only `r` is encoded.
 *
 * Success responses carry {status:'success', info:{videos:[{src,type}]}} and
 * info.videos[0].src is the direct media URL.
 */

import { fetchEmbedText, type ResolvedMedia } from './index.js';

export const veevEmbedHosts = ['veev.to', 'www.veev.to'];

/** `window._vvto` payload pieces the player API call needs. */
export interface VeevPayload {
  /** raw fc string exactly as the page plants it — junk codepoints INCLUDED (the player sends it verbatim) */
  fc: string;
  /** ie flag (the player_api &ie= param), 0 when absent */
  ie: number;
  /** referrer-ish r param (caller encodes it), '' when absent */
  ref: string;
}

/**
 * Pure — exported for tests. Reads the page's `window._vvto` payload: the
 * LAST `window._vvto[...] = "…"` / `window._vvto.fc = "…"` assignment holds
 * the fc — the page first plants plain decoy objects (…fc:"Gujal00…") and
 * only then overwrites the key with the obfuscated value; the ie/ref flags
 * come from the first `_vvto` object literal. The fc stays RAW (junk
 * codepoints kept) — the player's getInfo sends it verbatim. Null when the
 * page carries no payload.
 */
export function extractVeevPayload(html: string): VeevPayload | null {
  const fcRe = /window\._vvto\s*(?:\[[^\]]+\]|\.fc)\s*=\s*(['"])([^'"]+)\1/g;
  let m: RegExpExecArray | null;
  let rawFc: string | null = null;
  while ((m = fcRe.exec(html)) !== null) rawFc = m[2];
  if (rawFc === null) return null;

  const obj = /window\._vvto\s*=\s*\{([^{}]*)\}/.exec(html)?.[1] ?? '';
  const ie = Number(/\bie\s*:\s*(\d+)/.exec(obj)?.[1] ?? 0) || 0;
  const ref = /\bref\s*:\s*(['"])([^'"]*)\1/.exec(obj)?.[2] ?? '';

  return { fc: rawFc, ie, ref };
}

/** Pure — file_code off /e/<code> paths (last path segment, .html stripped). */
function extractFileCode(url: string): string | null {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
    const code = seg.replace(/\.html?$/i, '');
    return code || null;
  } catch {
    return null;
  }
}

export async function resolveVeev(
  url: string,
  timeoutMs: number
): Promise<ResolvedMedia | null> {
  const page = await fetchEmbedText(url, { timeoutMs });
  if (!page || !page.ok) return null;

  const payload = extractVeevPayload(page.text);
  if (!payload?.fc) return null;

  let pageUrl: URL;
  try {
    // the FINAL page URL (redirect:'follow') is the player's location —
    // the API call is built against it, not against the input URL
    pageUrl = new URL(page.url ?? url);
  } catch {
    return null;
  }
  const fileCode = extractFileCode(pageUrl.toString());
  if (!fileCode) return null;

  // same construction the player uses: RAW (unencoded) fc — junk codepoints
  // INCLUDED, getInfo passes window._vvto.fc verbatim — the page search
  // SLICED (empty for /e/<id> — the literal "&&ie=" shape), ie flag
  const apiUrl =
    `${pageUrl.origin}/dl?op=player_api&cmd=gi&file_code=${encodeURIComponent(fileCode)}` +
    `&r=${encodeURIComponent(payload.ref)}&ch=${payload.fc}` +
    `&${pageUrl.search.slice(1)}&ie=${payload.ie}`;

  const api = await fetchEmbedText(apiUrl, {
    headers: { Referer: pageUrl.toString() },
    timeoutMs,
  });
  if (!api || !api.ok) return null;

  try {
    const data = JSON.parse(api.text) as {
      status?: string;
      info?: { videos?: { src?: string }[] };
    };
    if (data.status !== 'success') return null;
    const src = data.info?.videos?.[0]?.src;
    if (!src || !/^https?:\/\//i.test(src)) return null;
    return { url: src, headers: { Referer: `${pageUrl.origin}/` } };
  } catch {
    return null;
  }
}