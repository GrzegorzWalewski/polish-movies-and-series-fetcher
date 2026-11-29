import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// NOTE: index.js must be the first resolver import — the sibling resolvers
// (incl. iframe-wrapper) sit inside index.ts's import cycle, so loading one
// of them first would leave the registry's host arrays in the TDZ.
import { classifyStreamUrl, resolveEmbed } from '../src/utils/resolvers/index.js';
import { unpackPacker, findMediaUrl } from '../src/utils/resolvers/packer.js';
import { extractHlsUrl, resolveVidmoly } from '../src/utils/resolvers/vidmoly.js';
import {
  extractFileCode,
  extractSourcesUrl,
  resolveGenericPacker,
} from '../src/utils/resolvers/generic-packer.js';
import {
  extractIframeSrc,
  resolveIframeWrapper,
} from '../src/utils/resolvers/iframe-wrapper.js';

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

function b64urlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

describe('ad hosters classify as embeds', () => {
  it('covers streamlyplayero.online (wrapper), vidmoly.biz, lulu and savefiles', () => {
    expect(classifyStreamUrl('https://streamlyplayero.online/e/i7k0uzlczfvr/File?md5=x&expires=1')).toBe('embed');
    // prefix pattern also catches rotating siblings
    expect(classifyStreamUrl('https://streamlyplayer2.online/e/abc')).toBe('embed');
    expect(classifyStreamUrl('https://vidmoly.biz/e/k2lld1h5ulli')).toBe('embed');
    expect(classifyStreamUrl('https://lulustream.com/e/2a5jiqanu7y1?md5=x')).toBe('embed');
    expect(classifyStreamUrl('https://lplaygo.com/e/2a5jiqanu7y1?md5=x')).toBe('embed');
    expect(classifyStreamUrl('https://savefiles.com/e/3i726hrjbz0g')).toBe('embed');
    expect(classifyStreamUrl('https://savefiles.in/e/abc.html')).toBe('embed');
    expect(classifyStreamUrl('https://streamhls.to/e/abc')).toBe('embed');
  });
});

describe('packer: lplaygo 4-arg blob', () => {
  const html = fixture('lplaygo-embed.html');

  it('unpacks the 4-arg blob (no ", 0, {}" tail) with raw quotes inside', () => {
    const unpacked = unpackPacker(html);
    expect(unpacked).not.toBe(html);
    // token 81→sources / 25→file / z→https: the raw `"` chars inside the
    // single-quoted packed string survived, sources entry came back plain
    expect(unpacked).toContain('sources:[{file:"https://');
  });

  it('yields the tnmr master m3u8 from the unpacked code', () => {
    const media = findMediaUrl(unpackPacker(html));
    expect(media).toMatch(/^https:\/\/lfab7yjt084r\.tnmr\.org\/hls2\//);
    expect(media).toMatch(/\.m3u8\?/);
    // sources:[{file:'…'}] extraction also sees it (double-quote delimiters)
    expect(extractSourcesUrl(unpackPacker(html))).toMatch(
      /^https:\/\/lfab7yjt084r\.tnmr\.org\/hls2\//
    );
  });

  it('still unpacks the legacy 6-arg (", 0, {}") blobs', () => {
    const packed =
      "eval(function(p,a,c,k,e,d){while(c--){if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c])}return p}('1 0=\\'2\\';3(0);',10,4,'file|var|https://v.x/s.m3u8|play'.split('|'),0,{}))";
    const unpacked = unpackPacker(packed);
    expect(unpacked).toContain("var file=\\'https://v.x/s.m3u8\\'");
    expect(findMediaUrl(unpacked)).toBe('https://v.x/s.m3u8');
  });

  it('unpacks a synthetic 4-arg blob without the tail', () => {
    // tokens (radix 62, count 4): 1→var 0→file 2→https 3→m3u8 — the raw `"`
    // chars live inside the single-quoted packed string, as on lplaygo
    const packed =
      "eval(function(p,a,c,k,e,d){while(c--){if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c])}return p}('1 0=\"2://v.x/s.3\";',62,4,'file|var|https|m3u8'.split('|')))";
    const unpacked = unpackPacker(packed);
    expect(unpacked).toBe('var file="https://v.x/s.m3u8";');
    expect(findMediaUrl(unpacked)).toBe('https://v.x/s.m3u8');
  });
});

describe('vidmoly .biz page', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('extractHlsUrl reads the single-quoted sources entry', () => {
    const url = extractHlsUrl(fixture('vidmoly-embed.html'));
    expect(url).toMatch(
      /^https:\/\/prx-1350-ant-d\.vmpx\.online\/hls2\/03\/02120\/k2lld1h5ulli_n\/master\.m3u8\?t=/
    );
    // double-quote vector (the .me/.to/.net shape) still works
    expect(extractHlsUrl('sources : [{file: "https://cdn.v/master.m3u8"}], other')).toBe(
      'https://cdn.v/master.m3u8'
    );
    expect(extractHlsUrl('<html></html>')).toBeNull();
  });

  it('upgrades to the highest-bandwidth variant off the master playlist', async () => {
    // the exact master URL the resolver extracts out of the fixture page
    const masterUrl =
      'https://prx-1350-ant-d.vmpx.online/hls2/03/02120/k2lld1h5ulli_n/master.m3u8?t=oAoE8qTZ89l_VtyTOkYktwPpappm2NS85u0LgYtVe7E=&s=1795952700&e=43200&v=&srv=box-1552-e&i=0.4&sp=0&asn=13110';
    const embedUrl = 'https://vidmoly.biz/e/k2lld1h5ulli';
    const fetchMock = vi.fn(async (u: string | URL) => {
      const url = u.toString();
      if (url === embedUrl) return htmlRes(fixture('vidmoly-embed.html'), url);
      if (url === masterUrl) {
        return htmlRes(
          [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
            'low/index.m3u8',
            '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080',
            'high/index.m3u8',
          ].join('\n'),
          url
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await resolveVidmoly(embedUrl, 5_000);
    expect(out).not.toBeNull();
    // the real master URL from the fixture page
    expect(out!.url).toBe(
      'https://prx-1350-ant-d.vmpx.online/hls2/03/02120/k2lld1h5ulli_n/high/index.m3u8'
    );
    expect(out!.headers).toEqual({ Referer: 'https://vidmoly.to/' });
  });
});

describe('generic packer pure helpers', () => {
  it('extractFileCode takes the last path segment and strips .html', () => {
    expect(extractFileCode('https://savefiles.com/e/k2lld1h5ulli')).toBe('k2lld1h5ulli');
    expect(extractFileCode('https://savefiles.com/e/abc123.html')).toBe('abc123');
    expect(extractFileCode('https://savefiles.com/e/abc-xyz.htm')).toBe('abc-xyz');
    expect(extractFileCode('https://savefiles.com/')).toBeNull();
    expect(extractFileCode('garbage')).toBeNull();
  });

  it('extractSourcesUrl accepts both quote styles and only http(s)', () => {
    expect(extractSourcesUrl("sources:[{file:'https://x/a.m3u8'}]")).toBe('https://x/a.m3u8');
    expect(extractSourcesUrl('sources: [{ file: "https://x/a.m3u8" }]')).toBe(
      'https://x/a.m3u8'
    );
    expect(extractSourcesUrl("sources:['ftp://x/a']")).toBeNull();
    expect(extractSourcesUrl('sources: [{ file: "not-a-url" }]')).toBeNull();
    expect(extractSourcesUrl('<html></html>')).toBeNull();
  });
});

describe('savefiles two-step (POST /dl)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('POSTs op=embed to {origin}/dl and resolves from the stage-2 player', async () => {
    const embedUrl = 'https://savefiles.com/e/3i726hrjbz0g';
    const fetchMock = vi.fn(async (u: string | URL) => {
      const url = u.toString();
      if (url === 'https://savefiles.com/dl') {
        return htmlRes(fixture('savefiles-dl-player.html'), url);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await resolveGenericPacker(embedUrl, 5_000);
    expect(out).not.toBeNull();
    expect(out!.url).toBe(
      'https://cdn-01.savefiles.com/hls2/03/02120/3i726hrjbz0g_n/master.m3u8?t=synthetic-token&oAoE8qTZ89l&s=1795952700&e=43200&sp=0&asn=13110'
    );
    expect(out!.headers).toEqual({ Referer: 'https://savefiles.com/' });

    // the POST request itself: {origin}/dl, form body, browser-ish headers
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [
      string | URL,
      RequestInit
    ];
    expect(calledUrl).toBe('https://savefiles.com/dl');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('op=embed&file_code=3i726hrjbz0g&auto=0&referer=');
    const headers = init.headers as Record<string, string>;
    expect(headers.Referer).toBe('https://savefiles.com/');
    expect(headers.Origin).toBe('https://savefiles.com');
    expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded');
  });

  it('returns null on the dead-file stage-2 page (real capture, honest limit)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string | URL) => htmlRes(fixture('savefiles-dl.html'), u.toString()))
    );
    expect(await resolveGenericPacker('https://savefiles.com/e/xyz', 5_000)).toBeNull();
  });
});

describe('lulustream → lplaygo packed chain', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('resolves via resolveEmbed and the 4-arg packer', async () => {
    const luluUrl = 'https://lplaygo.com/e/2a5jiqanu7y1?md5=3hzptW-Qs-U7ZBehZQ8xzg&expires=1795956297';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string | URL) => htmlRes(fixture('lplaygo-embed.html'), u.toString()))
    );
    const out = await resolveEmbed(luluUrl, 5_000);
    expect(out).not.toBeNull();
    expect(out!.url).toMatch(/^https:\/\/lfab7yjt084r\.tnmr\.org\/hls2\/.+\.m3u8\?/);
    // non-DL_POST family member: the embed page itself stays the Referer
    expect(out!.headers).toEqual({ Referer: luluUrl });
  });
});

describe('streamlyplayero wrapper → byse delegation', () => {
  afterEach(() => vi.unstubAllGlobals());

  function htmlWithoutIframe(): string {
    return '<!DOCTYPE html><html><body style="margin:0">ad shell without player</body></html>';
  }

  it('extractIframeSrc pulls the bysekoze target out of the ad shell', () => {
    const html = fixture('streamlyplayero-embed.html');
    const wrapperUrl =
      'https://streamlyplayero.online/e/i7k0uzlczfvr/Inception_2010_MULTi_1080p_BluRay_x264-DSiTE';
    expect(extractIframeSrc(html, wrapperUrl)).toBe(
      'https://bysekoze.com/e/i7k0uzlczfvr/Inception_2010_MULTi_1080p_BluRay_x264-DSiTE?md5=4jlSmo5jWO18mfvWBKxgvw&expires=1795956296'
    );
    expect(extractIframeSrc(htmlWithoutIframe(), wrapperUrl)).toBeNull();
  });

  it('chains wrapper → bysekoze PoW captcha → AES playback via resolveEmbed', async () => {
    // build the AES-GCM playback payload (same vector shape as the byse tests)
    const version = 3;
    const key = new Uint8Array(32);
    for (let i = 0; i < 32; i++) key[i] = (i * 7 + 1) & 255;
    const parts: string[] = new Array(31).fill('');
    parts[version - 1] = b64urlEncode(key.slice(0, 16));
    parts[31 - version - 1] = b64urlEncode(key.slice(16));
    const iv = new Uint8Array(12).fill(9);
    const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, [
      'encrypt',
    ]);
    const payload = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      cryptoKey,
      new TextEncoder().encode(
        JSON.stringify({
          sources: [{ url: 'https://edge.example/x/master.m3u8', label: '1080p' }],
        })
      )
    );
    const playback = {
      algorithm: 'AES-GCM',
      iv: b64urlEncode(iv),
      payload: b64urlEncode(new Uint8Array(payload)),
      key_parts: parts,
      version: String(version),
    };

    const wrapperUrl =
      'https://streamlyplayero.online/e/i7k0uzlczfvr/Inception_2010_MULTi_1080p_BluRay_x264-DSiTE?md5=4jlSmo5jWO18mfvWBKxgvw&expires=1795956296';
    const api = 'https://bysekoze.com';

    const fetchMock = vi.fn(async (u: string | URL, init?: RequestInit) => {
      const url = u.toString();
      if (url === wrapperUrl) {
        return htmlRes(fixture('streamlyplayero-embed.html'), url);
      }
      if (url === `${api}/api/videos/i7k0uzlczfvr/embed/captcha`) {
        // difficulty 0 → PoW short-circuits to '0', no mining
        return htmlRes(
          JSON.stringify({ pow_nonce: 'nonce123', pow_difficulty: 0, pow_token: 'pow-tok' }),
          url
        );
      }
      if (url === `${api}/api/videos/i7k0uzlczfvr/embed/captcha/verify`) {
        expect(JSON.parse(String(init?.body))).toEqual({
          pow_token: 'pow-tok',
          solution: '0',
        });
        return htmlRes(JSON.stringify({ token: 'access-token' }), url);
      }
      if (url === `${api}/api/videos/i7k0uzlczfvr/embed/playback`) {
        expect((init?.headers as Record<string, string>)['X-Captcha-Token']).toBe(
          'access-token'
        );
        return htmlRes(JSON.stringify({ playback }), url);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await resolveEmbed(wrapperUrl, 5_000);
    expect(out).not.toBeNull();
    expect(out!.url).toBe('https://edge.example/x/master.m3u8');
    expect(out!.quality).toBe('1080p');

    // the wrapper page fetch carried the maxvod site referer
    const wrapperCall = fetchMock.mock.calls.find(
      ([u]) => u.toString() === wrapperUrl
    ) as unknown as [string | URL, RequestInit];
    expect((wrapperCall[1].headers as Record<string, string>).Referer).toBe(
      'https://maxvod.tv/'
    );
  });

  it('returns null when the wrapper only iframes a plain page (no embed)', async () => {
    const wrapperUrl = 'https://streamlyplayero.online/e/i7k0uzlczfvr/File';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string | URL) =>
        htmlRes(
          `<body><iframe src="https://ekino-tv.pl/movie/show/x"></iframe></body>`,
          u.toString()
        )
      )
    );
    expect(await resolveIframeWrapper(wrapperUrl, 5_000)).toBeNull();
    expect(await resolveEmbed(wrapperUrl, 5_000)).toBeNull();
  });
});