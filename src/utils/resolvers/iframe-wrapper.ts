/**
 * Ad-gate wrapper resolver (streamlyplayero.online + rotating siblings).
 *
 * The maxvod play URL 302s here, but the page is not a player — it is a
 * bare ad shell (ad scripts + a full-viewport <iframe>) pointing at the
 * real hoster, currently a byse-family SPA front (bysekoze.com) reached
 * with the same md5/expires params. Extract the iframe src and delegate
 * to the embed registry — the same chaining pattern as resolveMaxvod.
 */

import {
  fetchEmbedText,
  classifyStreamUrl,
  resolveEmbed,
  type ResolvedMedia,
} from './index.js';

export const iframeWrapperEmbedHosts = ['streamlyplayer*'];

/** Pure — exported for tests. First <iframe src="…"> of the page, resolved
 * against the page URL, or null. */
export function extractIframeSrc(html: string, baseUrl: string): string | null {
  const m = /<iframe[^>]+src=["']([^"']+)["']/i.exec(html);
  if (!m) return null;
  try {
    return new URL(m[1], baseUrl).toString();
  } catch {
    return null;
  }
}

export async function resolveIframeWrapper(
  url: string,
  timeoutMs: number
): Promise<ResolvedMedia | null> {
  const page = await fetchEmbedText(url, {
    headers: { Referer: 'https://maxvod.tv/' },
    timeoutMs,
  });
  if (!page || !page.ok) return null;

  const target = extractIframeSrc(page.text, url);
  // only follow real embeds — a page/plain link can't be resolved further
  if (!target || classifyStreamUrl(target) !== 'embed') return null;
  return resolveEmbed(target, timeoutMs);
}
