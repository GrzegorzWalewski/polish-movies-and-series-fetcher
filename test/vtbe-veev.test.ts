import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// NOTE: index.js must be the first resolver import — the sibling resolvers
// (incl. vtbe/veev) sit inside index.ts's import cycle, so loading one of
// them first would leave the registry's host arrays in the TDZ.
import { classifyStreamUrl, resolveEmbed } from '../src/utils/resolvers/index.js';
import { voeEmbedHosts } from '../src/utils/resolvers/voe.js';
import { resolveDood, doodEmbedHosts } from '../src/utils/resolvers/dood.js';
import {
  extractVtbeSourceUrl,
  resolveVtbe,
  vtbeEmbedHosts,
} from '../src/utils/resolvers/vtbe.js';
import {
  extractVeevPayload,
  resolveVeev,
  veevEmbedHosts,
} from '../src/utils/resolvers/veev.js';

/**
 * curl (dood CF fallback) is disabled in tests — execFile rejects, so
 * resolveDood falls back to the stubbed global fetch. node builtins have no
 * import cycle, so child_process CAN be module-mocked (same shape as
 * resolver-chain.test.ts).
 */
const { execFileMock } = vi.hoisted(() => {
  const fn = vi.fn(
    (
      _cmd: string,
      _args: string[],
      _opts: unknown,
      cb: (e: Error | null, stdout?: string, stderr?: string) => void
    ) => {
      cb(new Error('curl disabled in tests'), '', '');
    }
  );
  // promisify(execFile) must resolve {stdout, stderr} — attach node's custom
  // promisify symbol, otherwise it resolves the bare stdout string
  (fn as unknown as Record<symbol, unknown>)[
    Symbol.for('nodejs.util.promisify.custom')
  ] = (cmd: string, args: string[], opts: unknown) =>
    new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      (
        fn as unknown as (
          c: string,
          a: string[],
          o: unknown,
          cb: (e: Error | null, stdout?: string, stderr?: string) => void
        ) => void
      )(cmd, args, opts, (err, stdout, stderr) => {
        if (err) reject(err);
        else resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
      });
    });
  return { execFileMock: fn };
});

vi.mock('node:child_process', () => ({ execFile: execFileMock }));

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixture = (name: string) => readFileSync(join(fixturesDir, name), 'utf-8');

/** Full response stand-in for redirect:'follow' fetches (fetchEmbedText). */
function htmlRes(text: string, url: string): Response {
  return {
    ok: true,
    status: 200,
    url,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/html' : null) },
    body: { cancel: async () => {} },
    text: async () => text,
  } as unknown as Response;
}

/** Headers-only stand-in for the vtbe ranged probe. */
function headersRes(status: number, headers: Record<string, string>): Response {
  return {
    status,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    body: { cancel: async () => {} },
  } as unknown as Response;
}

// --- registry mapping ------------------------------------------------------

describe('new hoster aliases route to their resolvers', () => {
  it('ogladaj.me / chuckle-tube.com / caseyseemavoid.com → voe', () => {
    expect(voeEmbedHosts).toContain('ogladaj.me');
    expect(voeEmbedHosts).toContain('chuckle-tube.com');
    expect(voeEmbedHosts).toContain('caseyseemavoid.com');
    expect(classifyStreamUrl('https://ogladaj.me/e/abc')).toBe('embed');
    expect(classifyStreamUrl('https://chuckle-tube.com/e/abc')).toBe('embed');
    expect(classifyStreamUrl('https://caseyseemavoid.com/access/abc?o=1')).toBe('embed');
  });

  it('do7go.com → dood', () => {
    expect(doodEmbedHosts).toContain('do7go.com');
    expect(classifyStreamUrl('https://do7go.com/e/abc')).toBe('embed');
  });

  it('vtbe.to (+www) → dedicated vtbe resolver (generic packer rejects its urls)', () => {
    expect(vtbeEmbedHosts).toContain('vtbe.to');
    expect(vtbeEmbedHosts).toContain('www.vtbe.to');
    expect(classifyStreamUrl('https://vtbe.to/e/abc')).toBe('embed');
    expect(classifyStreamUrl('https://www.vtbe.to/e/abc')).toBe('embed');
  });

  it('veev.to (+www) → dedicated veev resolver', () => {
    expect(veevEmbedHosts).toContain('veev.to');
    expect(veevEmbedHosts).toContain('www.veev.to');
    expect(classifyStreamUrl('https://veev.to/e/l33s68vffs8o')).toBe('embed');
    expect(classifyStreamUrl('https://www.veev.to/e/abc')).toBe('embed');
  });
});

// --- voe (caseyseemavoid.com alias page) ------------------------------------

describe('voe caseyseemavoid.com page (ogladaj.me alias)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('loads the LUT loader off the FINAL page origin, not the input alias', async () => {
    const inputUrl = 'https://ogladaj.me/e/g4uc4i003cdi';
    // the alias 302s here before the HTML is served (redirect:'follow')
    const finalUrl = 'https://caseyseemavoid.com/access/tok123?o=1';
    // must be built off the FINAL origin — the input alias would 404 it
    const loaderUrl = 'https://caseyseemavoid.com/js/loader.a40897e.js';
    const fetchMock = vi.fn(async (u: string | URL) => {
      const url = u.toString();
      if (url === inputUrl) {
        return htmlRes(fixture('caseyseemavoid-access.html'), finalUrl);
      }
      if (url === loaderUrl) {
        // the live loader script's LUT array (verified 2026-11-29)
        return htmlRes("const MAP=['@$','^^','~@','%?','*~','!!','#&'];", loaderUrl);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await resolveEmbed(inputUrl, 5_000);
    expect(out).not.toBeNull();
    // decoded straight out of the fixture payload (LUT chain check-verified)
    expect(out!.url).toBe(
      'https://ugc-cdn-caching-n3jh5sxj3nhn9kw0e1.cloudwindow-route.com/engine/hls2-c/01/16223/g4uc4i003cdi_,n,.urlset/master.m3u8?t=eezbOnM-QJmIUW71rahBPZbydYk-gfx3EKCydcSPsSk&s=1795956273&e=14400&f=81116975&node=wa8Ql9lnVLagZwrgrT1uJogHHzSmAfeQ2u0q7/YfM7k=&i=109.173&sp=2500&asn=13110&q=n&rq=ANkmHqd3Ig57bbdPdhOwBueEGcTbd2G99YHEy6jg'
    );
    expect(out!.headers).toEqual({ Referer: inputUrl });
    // the loader went to the FINAL (post-302) origin
    expect(fetchMock.mock.calls[1]?.[0]).toBe(loaderUrl);
  });

  it('returns null when the page carries no payload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string | URL) =>
        htmlRes('<html><body>plain page</body></html>', u.toString())
      )
    );
    expect(await resolveEmbed('https://ogladaj.me/e/xyz', 5_000)).toBeNull();
  });
});

// --- dood (do7go.com alias) --------------------------------------------------

describe('dood do7go.com page (playmogo 301)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    execFileMock.mockClear();
  });

  it('sends pass_md5 to the final playmogo origin after the redirect', async () => {
    const inputUrl = 'https://do7go.com/e/168521997';
    // the alias 301s straight to playmogo.com/e/<same-id>
    const finalUrl = 'https://playmogo.com/e/168521997';
    // the live md5 path out of the fixture page
    const md5Path =
      '/pass_md5/168521997-109-173-1795956277-0f123565cabc696dfdaf0627807b33dd/hcn4tkrunhgm9uwhuxb2l9li';
    const fetchMock = vi.fn(async (u: string | URL) => {
      const url = u.toString();
      if (url === inputUrl) return htmlRes(fixture('playmogo-embed.html'), finalUrl);
      if (url === `https://playmogo.com${md5Path}`) {
        return htmlRes('https://v.doodcdn.la/hls/x/playlist\n', url);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await resolveEmbed(inputUrl, 5_000);
    expect(out).not.toBeNull();
    expect(out!.url).toMatch(
      /^https:\/\/v\.doodcdn\.la\/hls\/x\/playlist[A-Za-z0-9]{10}\?token=hcn4tkrunhgm9uwhuxb2l9li$/
    );
    expect(out!.headers).toEqual({ Referer: 'https://dood.la/' });
    // the md5 request went to the FINAL origin (playmogo), not the alias
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`https://playmogo.com${md5Path}`);
  });

  it('returns null on an embed page without pass_md5', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string | URL) =>
        htmlRes('<html><body>nothing</body></html>', u.toString())
      )
    );
    expect(await resolveDood('https://do7go.com/e/xyz', 5_000)).toBeNull();
  });
});

// --- vtbe ---------------------------------------------------------------------

describe('vtbe resolver', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('extracts the comma-bearing urlset master, ignoring the tracks/logo decoys', () => {
    const mediaUrl =
      'https://str12.vtube.network/hls/,x5s4zc35ijyki6cgao34rmviov4kgmrw6565qmfg6p4w3xqyhvsfaqdm27uq,.urlset/master.m3u8';
    expect(extractVtbeSourceUrl(fixture('vtbe-embed.html'))).toBe(mediaUrl);
    // relative thumbnails in tracks:/logo: never count (no absolute http(s))
    expect(
      extractVtbeSourceUrl(
        'tracks: [{file: "/dl?op=get_slides&length=3697.24", kind: "thumbnails"}]'
      )
    ).toBeNull();
    expect(extractVtbeSourceUrl('logo: {file:"/images/vtube-vip.svg"}')).toBeNull();
    expect(extractVtbeSourceUrl('sources: [{file: "/relative/master.m3u8"}]')).toBeNull();
    expect(extractVtbeSourceUrl('<html><body>no player</body></html>')).toBeNull();
    // quote style agnostic (vidmoly-style backreference)
    expect(
      extractVtbeSourceUrl("sources : [{ file: 'https://x.example/a/master.m3u8' }]")
    ).toBe('https://x.example/a/master.m3u8');
  });

  it('range-probes the extracted URL and accepts only media content types', async () => {
    const embedUrl = 'https://vtbe.to/e/x5s4zc35ijyki6cgao34rmviov4kgmrw6565qmfg6p4w3xqyhvsfaqdm27uq';
    const mediaUrl =
      'https://str12.vtube.network/hls/,x5s4zc35ijyki6cgao34rmviov4kgmrw6565qmfg6p4w3xqyhvsfaqdm27uq,.urlset/master.m3u8';
    const fetchMock = vi.fn(async (u: string | URL, init?: RequestInit) => {
      const url = u.toString();
      if (url === embedUrl) return htmlRes(fixture('vtbe-embed.html'), url);
      if (url === mediaUrl) {
        // the probe is a headers-only ranged GET
        expect((init?.headers as Record<string, string>).Range).toBe('bytes=0-1');
        return headersRes(206, { 'content-type': 'application/vnd.apple.mpegurl' });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await resolveVtbe(embedUrl, 5_000);
    expect(out).toEqual({ url: mediaUrl });
  });

  it('rejects probe targets that answer html (not media)', async () => {
    const embedUrl = 'https://vtbe.to/e/abc';
    const fetchMock = vi.fn(async (u: string | URL) => {
      const url = u.toString();
      if (url === embedUrl) return htmlRes(fixture('vtbe-embed.html'), url);
      return headersRes(200, { 'content-type': 'text/html' });
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await resolveVtbe(embedUrl, 5_000)).toBeNull();
  });

  it('returns null on a page without sources (throws caught → null)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string | URL) =>
        htmlRes('<html><body>nothing</body></html>', u.toString())
      )
    );
    expect(await resolveEmbed('https://vtbe.to/e/xyz', 5_000)).toBeNull();
  });
});

// --- veev ---------------------------------------------------------------------

describe('veev resolver', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('extracts the _vvto payload: raw fc (junk codepoints included), ie, ref', () => {
    const payload = extractVeevPayload(fixture('veev-embed.html'));
    expect(payload).not.toBeNull();
    // decoy objects ("Gujal00_…", "411002…") are skipped — the LAST
    // _vvto assignment wins; fc stays RAW, junk codepoints
    // (ā Ā Ă ă ċ ě ğ Đ ĳ) INCLUDED — the player's getInfo sends it verbatim
    expect(payload!.fc).toBe('400103ā0ĀĂ1-ă9-l33s68vffs8oċ73ě95ğ9277-f218Đ07e81d9adabb67ĳaeĳ125bf8');
    expect(payload!.ie).toBe(1);
    expect(payload!.ref).toBe('');
    expect(extractVeevPayload('<html><body>no payload</body></html>')).toBeNull();
  });

  it('calls player_api with the sliced (empty) search, not the page href', async () => {
    const embedUrl = 'https://veev.to/e/l33s68vffs8o';
    // the exact URL the player reconstructs: raw fc — junk codepoints
    // INCLUDED, getInfo passes window._vvto.fc verbatim — empty sliced
    // search → the literal "&&ie=" tail (the full-href variant answers
    // {"status":"error","message":"malformed request"} — live 2026-11-29)
    const apiUrl =
      'https://veev.to/dl?op=player_api&cmd=gi&file_code=l33s68vffs8o&r=&ch=400103ā0ĀĂ1-ă9-l33s68vffs8oċ73ě95ğ9277-f218Đ07e81d9adabb67ĳaeĳ125bf8&&ie=1';
    const mediaUrl = 'https://media.example/hls/master.m3u8';
    const fetchMock = vi.fn(async (u: string | URL) => {
      const url = u.toString();
      if (url === embedUrl) return htmlRes(fixture('veev-embed.html'), url);
      if (url === apiUrl) {
        return htmlRes(
          JSON.stringify({
            status: 'success',
            info: { videos: [{ src: mediaUrl, type: 'hls' }] },
          }),
          url
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await resolveEmbed(embedUrl, 5_000);
    expect(out).not.toBeNull();
    expect(out!.url).toBe(mediaUrl);
    expect(out!.headers).toEqual({ Referer: 'https://veev.to/' });
    // the API URL was built exactly like the player builds it
    expect(fetchMock.mock.calls[1]?.[0]).toBe(apiUrl);
  });

  it('returns null on a player_api error (malformed-request shape)', async () => {
    const embedUrl = 'https://veev.to/e/l33s68vffs8o';
    const fetchMock = vi.fn(async (u: string | URL) => {
      const url = u.toString();
      if (url === embedUrl) return htmlRes(fixture('veev-embed.html'), url);
      return htmlRes(
        JSON.stringify({ status: 'error', message: 'malformed request', hashcheck: 1 }),
        url
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await resolveVeev(embedUrl, 5_000)).toBeNull();
  });

  it('returns null on a page without the _vvto payload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string | URL) =>
        htmlRes('<html><body>nothing</body></html>', u.toString())
      )
    );
    expect(await resolveEmbed('https://veev.to/e/xyz', 5_000)).toBeNull();
  });
});