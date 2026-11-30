import { afterEach, describe, expect, it, vi } from 'vitest';

import { tvp, pickSearchItem, pickEpisode } from '../src/providers/tvp.js';
import {
  parseTvpPlaylist,
  tvpEpisodesUrl,
  tvpPlaylistUrl,
  tvpSearchUrl,
  tvpSeasonsUrl,
} from '../src/utils/tvp-api.js';

// ---------------------------------------------------------------------------
// canned vod.tvp.pl API payloads (shapes verified against the live API)
// ---------------------------------------------------------------------------

const HLS_SRC =
  'https://sdt-1.tvp.pl/token/video/vod/x/20261130/a1b2c3/video.ism/video-fmp4.m3u8';
const DASH_SRC =
  'https://sdt-1.tvp.pl/token/video/vod/x/20261130/a1b2c3/video.ism/video.mpd';

const playlistBoth = {
  sources: { HLS: [{ src: HLS_SRC }], DASH: [{ src: DASH_SRC }] },
};

/**
 * movie keyword search (/search/VOD): live probes return ONLY type:"VOD"
 * movie items here — serials never appear on this endpoint. free VOD item
 * + payable/login VOD decoys + a wrong-type EPISODE decoy.
 */
const movieSearch = {
  meta: { totalCount: 4 },
  items: [
    { id: 5407151, title: 'Kruk', type_: 'VOD', year: 2022, payable: false, loginRequired: false },
    { id: 5409999, title: 'Kruk', type_: 'VOD', year: 2022, payable: true },
    { id: 5408888, title: 'Kruk', type_: 'VOD', year: 2022, loginRequired: true },
    { id: 3541283, title: 'Kruk', type: 'EPISODE' },
  ],
};

/**
 * serial keyword search (/search/SERIAL) — REAL live payload for keyword
 * "na sygnale" (probe 2026-11-30): every item is type:"SERIAL" with the
 * `type` key spelling.
 */
const serialSearch = {
  meta: { totalCount: 3 },
  items: [
    { id: 277715, title: 'Na sygnale', type: 'SERIAL' },
    { id: 1392769, title: 'Przed ekranem', type: 'SERIAL' },
    { id: 294622, title: 'Życie i pontyfikat Jana Pawła II', type: 'SERIAL' },
  ],
};

const naSygnaleSeasons = [
  { id: 2961926, number: 9, title: 'Sezon 9', type: 'SEASON' },
  { id: 2961927, number: 10, title: 'Sezon 10', type: 'SEASON' },
];

/** S10 of a daily soap — continuous numbering; prapremiery are payable */
const naSygnaleEpisodesS10 = [
  {
    id: 3541283,
    number: 961,
    title: 'Odcinek 961',
    webUrl:
      'https://vod.tvp.pl/seriale,18/na-sygnale-odcinki,277715/odcinek-961,S10E961,3541283',
    payable: false,
    loginRequired: false,
  },
  {
    id: 3562378,
    number: 964,
    title: 'Odcinek 964',
    webUrl:
      'https://vod.tvp.pl/seriale,18/na-sygnale-odcinki,277715/odcinek-964,S10E964,3562378',
    payable: true,
  },
];

/** regular show — per-season S/E labels */
const ojciecMateuszSearch = {
  meta: { totalCount: 1 },
  items: [{ id: 1527849, title: 'Ojciec Mateusz', type_: 'SERIAL' }],
};
const ojciecMateuszSeasons = [
  { id: 250001, number: 1, title: 'Sezon 1', type: 'SEASON' },
  { id: 250002, number: 2, title: 'Sezon 2', type: 'SEASON' },
];
const ojciecMateuszEpisodesS1 = [
  {
    id: 810001,
    number: 1,
    title: 'Poszukiwany',
    webUrl:
      'https://vod.tvp.pl/seriale,18/ojciec-mateusz-odcinki,1527849/odcinek-1,S1E1,810001',
    payable: false,
    loginRequired: false,
  },
  {
    id: 810002,
    number: 2,
    title: 'Przesłuchanie',
    webUrl:
      'https://vod.tvp.pl/seriale,18/ojciec-mateusz-odcinki,1527849/odcinek-2,S1E2,810002',
    payable: false,
    loginRequired: false,
  },
];

// ---------------------------------------------------------------------------
// fetch stub: record every call, route by substring needle
// ---------------------------------------------------------------------------

type RecordedCall = { url: string; init?: RequestInit };
let calls: RecordedCall[] = [];

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function installFetch(route: (url: string) => Response | null): void {
  calls = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return Promise.resolve(route(url) ?? json({ code: 'NOT_STUBBED' }, 404));
  });
}

/** route table: [needle, response] — first hit wins */
function routes(table: Array<[string, Response]>): (url: string) => Response | null {
  return (url) => table.find(([needle]) => url.includes(needle))?.[1] ?? null;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// params
// ---------------------------------------------------------------------------

const movieParams = {
  imdbId: 'tt5180501',
  type: 'movie' as const,
  title: 'Kruk',
  originalTitle: 'Kruk',
  year: '2022',
};

const seriesParams = {
  imdbId: null,
  type: 'tv' as const,
  title: 'Na sygnale',
  originalTitle: 'Na sygnale',
  year: '2012',
};

// ---------------------------------------------------------------------------

describe('tvp url builders', () => {
  it('keyword-encodes the phrase and pins platform/lang on every catalog call', () => {
    expect(tvpSearchUrl('Na sygnale')).toBe(
      'https://vod.tvp.pl/api/products/vods/search/VOD?keyword=Na%20sygnale&platform=BROWSER&lang=pl'
    );
    // Polish diacritics stay intact in the keyword — TVP search is diacritic-aware
    expect(tvpSearchUrl('Wiedźmin')).toBe(
      'https://vod.tvp.pl/api/products/vods/search/VOD?keyword=Wied%C5%BAmin&platform=BROWSER&lang=pl'
    );
    expect(tvpSeasonsUrl(277715)).toBe(
      'https://vod.tvp.pl/api/products/vods/serials/277715/seasons?platform=BROWSER&lang=pl'
    );
    expect(tvpEpisodesUrl('277715', 2961927)).toBe(
      'https://vod.tvp.pl/api/products/vods/serials/277715/seasons/2961927/episodes?platform=BROWSER&lang=pl'
    );
    // playlist is the SPA's single playback path — no lang; videoType=MOVIE
    // covers episodes too
    expect(tvpPlaylistUrl(3541283)).toBe(
      'https://vod.tvp.pl/api/products/3541283/videos/playlist?platform=BROWSER&videoType=MOVIE'
    );
  });

  it('builds the SERIAL search variant — /search/VOD never returns serials', () => {
    // one-arg calls stay byte-identical to the historical VOD form (asserted
    // above); 'SERIAL' is the only endpoint serials ever come back from
    expect(tvpSearchUrl('na sygnale', 'SERIAL')).toBe(
      'https://vod.tvp.pl/api/products/vods/search/SERIAL?keyword=na%20sygnale&platform=BROWSER&lang=pl'
    );
    expect(tvpSearchUrl('Wiedźmin', 'SERIAL')).toBe(
      'https://vod.tvp.pl/api/products/vods/search/SERIAL?keyword=Wied%C5%BAmin&platform=BROWSER&lang=pl'
    );
  });
});

describe('tvp.parseTvpPlaylist', () => {
  it('picks HLS first, DASH as fallback', () => {
    expect(parseTvpPlaylist(JSON.stringify(playlistBoth))).toBe(HLS_SRC);
    expect(
      parseTvpPlaylist(JSON.stringify({ sources: { DASH: [{ src: DASH_SRC }] } }))
    ).toBe(DASH_SRC);
  });

  it('tolerates single-object (non-array) source entries', () => {
    expect(parseTvpPlaylist(JSON.stringify({ sources: { HLS: { src: HLS_SRC } } }))).toBe(
      HLS_SRC
    );
  });

  it('null on malformed json, missing sources or an empty playlist', () => {
    expect(parseTvpPlaylist('not-json{')).toBeNull();
    expect(parseTvpPlaylist('{"code":"GEOIP_FILTER_FAILED"}')).toBeNull();
    expect(parseTvpPlaylist(JSON.stringify({ sources: {} }))).toBeNull();
  });
});

describe('tvp.pickSearchItem', () => {
  it('year is a soft ranker, not a filter', () => {
    const items = [
      { id: 1, title: 'Kruk', type_: 'VOD', year: 2020 },
      { id: 2, title: 'Kruk', type_: 'VOD', year: 2022 },
    ];
    expect(pickSearchItem(items, { ...movieParams, year: '2022' })?.id).toBe(2);
    // no year match anywhere → still picks (stable order keeps the first)
    expect(pickSearchItem(items, { ...movieParams, year: '2030' })?.id).toBe(1);
  });

  it('accepts the `type` spelling variant, drops payable/login/wrong-type items', () => {
    // free SERIAL wins over the real live decoys; `type` (not type_) spelling
    expect(pickSearchItem(serialSearch.items, { ...seriesParams })?.id).toBe(277715);
    // `type_` spelling drift + longer-title decoy also handled on the tv path
    expect(
      pickSearchItem(
        [
          { id: 111222, title: 'Mikołaj na sygnale', type_: 'SERIAL' },
          { id: 277715, title: 'Na sygnale', type_: 'SERIAL' },
        ],
        { ...seriesParams }
      )?.id
    ).toBe(277715);
    // payable + loginRequired + wrong-type decoys never match a movie query
    expect(pickSearchItem(movieSearch.items, movieParams)?.id).toBe(5407151);
  });

  it('trims leading/trailing spaces off live titles before matching', () => {
    // live listings carry padded titles (" Ad Astra", " Nic się nie stało")
    const padded = [
      { id: 1, title: ' Ad Astra', type_: 'VOD' },
      { id: 2, title: 'Nic się nie stało   ', type_: 'VOD' },
    ];
    const picked = pickSearchItem(padded, {
      ...movieParams,
      title: 'Ad Astra',
      originalTitle: 'Ad Astra',
    });
    expect(picked?.id).toBe(1);
    expect(picked?.title).toBe('Ad Astra'); // trimmed, not the padded live form
    // whitespace-only titles are unusable — never fuzzy-match candidates
    expect(
      pickSearchItem([{ id: 3, title: '   ', type_: 'VOD' }], {
        ...movieParams,
        title: 'Ad Astra',
        originalTitle: 'Ad Astra',
      })
    ).toBeNull();
  });
});

describe('tvp.pickEpisode', () => {
  it('prefers the absolute-numbering interpretation when both conventions match', () => {
    const eps = [
      { id: 410001, number: 1, webUrl: 'https://vod.tvp.pl/x/odcinek-1,S10E1,410001', payable: false },
      { id: 3541283, number: 961, webUrl: 'https://vod.tvp.pl/x/odcinek-961,S10E961,3541283', payable: false },
    ];
    expect(pickEpisode(eps, { season: 10, episode: 1, absoluteEpisode: 961 })?.id).toBe(
      3541283
    );
  });

  it('requires the label season to match', () => {
    const eps = [
      { id: 1, number: 961, webUrl: 'https://vod.tvp.pl/x/odcinek-961,S9E961,1', payable: false },
    ];
    expect(pickEpisode(eps, { season: 10, episode: 961, absoluteEpisode: 961 })).toBeNull();
  });

  it('falls back to ep.number when webUrl has no S/E label', () => {
    const eps = [
      { id: 777001, number: 2, webUrl: 'https://vod.tvp.pl/x/odcinek-2,777001' },
      { id: 777002, number: 3, webUrl: 'https://vod.tvp.pl/x/odcinek-3,777002' },
    ];
    expect(pickEpisode(eps, { season: 1, episode: 3 })?.id).toBe(777002);
    expect(pickEpisode(eps, { season: 1, episode: 2, absoluteEpisode: 2 })?.id).toBe(777001);
  });

  it('skips payable episodes — null when the only match is a payable prapremiera', () => {
    expect(
      pickEpisode(naSygnaleEpisodesS10, { season: 10, episode: 964, absoluteEpisode: 964 })
    ).toBeNull();
    // 961 is free and matches
    expect(
      pickEpisode(naSygnaleEpisodesS10, { season: 10, episode: 961, absoluteEpisode: 961 })
        ?.id
    ).toBe(3541283);
  });

  it('skips loginRequired episodes too', () => {
    const eps = [
      { id: 1, number: 5, webUrl: 'https://vod.tvp.pl/x/odcinek-5,S2E5,1', loginRequired: true },
    ];
    expect(pickEpisode(eps, { season: 2, episode: 5 })).toBeNull();
  });
});

describe('tvp.search — movie flow', () => {
  it('search → VOD match → playlist → HLS row (payable/login/EPISODE decoys skipped)', async () => {
    installFetch(
      routes([
        ['search/VOD', json(movieSearch)],
        ['/videos/playlist', json(playlistBoth)],
      ])
    );
    const rows = await tvp.search(movieParams);
    expect(rows).toEqual([
      {
        provider: 'tvp',
        quality: null,
        language: 'PL',
        url: HLS_SRC,
        label: 'TVP VOD',
      },
    ]);
    // the FREE VOD item's id — not the payable/login decoys, not the EPISODE decoy
    expect(calls.map((c) => c.url)).toEqual([
      'https://vod.tvp.pl/api/products/vods/search/VOD?keyword=Kruk&platform=BROWSER&lang=pl',
      'https://vod.tvp.pl/api/products/5407151/videos/playlist?platform=BROWSER&videoType=MOVIE',
    ]);
  });

  it('falls back to DASH when the playlist has no HLS', async () => {
    installFetch(
      routes([
        ['search/VOD', json(movieSearch)],
        ['/videos/playlist', json({ sources: { DASH: [{ src: DASH_SRC }] } })],
      ])
    );
    expect((await tvp.search(movieParams))[0]?.url).toBe(DASH_SRC);
  });
});

describe('tvp.search — original title retry', () => {
  it('retries once with originalTitle when the Polish title search is empty', async () => {
    installFetch((url) => {
      if (url.includes('keyword=Raven')) {
        return json({
          meta: { totalCount: 1 },
          items: [{ id: 5407151, title: 'Raven', type_: 'VOD', year: 2022 }],
        });
      }
      if (url.includes('search/VOD')) return json({ meta: { totalCount: 0 }, items: [] });
      if (url.includes('/videos/playlist')) return json(playlistBoth);
      return null;
    });
    const rows = await tvp.search({ ...movieParams, title: 'Fan', originalTitle: 'Raven' });
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toBe(HLS_SRC);
    expect(calls.map((c) => c.url)).toEqual([
      'https://vod.tvp.pl/api/products/vods/search/VOD?keyword=Fan&platform=BROWSER&lang=pl',
      'https://vod.tvp.pl/api/products/vods/search/VOD?keyword=Raven&platform=BROWSER&lang=pl',
      'https://vod.tvp.pl/api/products/5407151/videos/playlist?platform=BROWSER&videoType=MOVIE',
    ]);
  });

  it('also retries when the Polish search only hits unrelated titles', async () => {
    installFetch((url) => {
      if (url.includes('keyword=Kruk')) {
        // word-boundary decoy — matchesQuery must reject it
        return json({
          meta: { totalCount: 1 },
          items: [{ id: 1, title: 'Krukowlski', type_: 'VOD' }],
        });
      }
      if (url.includes('keyword=Raven')) {
        return json({
          meta: { totalCount: 1 },
          items: [{ id: 5407151, title: 'Raven', type_: 'VOD', year: 2022 }],
        });
      }
      if (url.includes('/videos/playlist')) return json(playlistBoth);
      return null;
    });
    const rows = await tvp.search({ ...movieParams, originalTitle: 'Raven' });
    expect(rows).toHaveLength(1);
    expect(calls).toHaveLength(3); // search, retry, playlist
  });

  it('does not retry when originalTitle equals the Polish title', async () => {
    installFetch(routes([['search/VOD', json({ items: [] })]]));
    expect(await tvp.search(movieParams)).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('tv: the originalTitle retry also hits the SERIAL endpoint', async () => {
    installFetch((url) => {
      if (url.includes('keyword=Raven')) {
        return json({
          meta: { totalCount: 1 },
          items: [{ id: 277715, title: 'Raven', type: 'SERIAL' }],
        });
      }
      if (url.includes('search/SERIAL')) return json({ items: [] });
      if (url.includes('/seasons?platform')) return json(ojciecMateuszSeasons);
      if (url.includes('/episodes?platform')) return json(ojciecMateuszEpisodesS1);
      if (url.includes('/videos/playlist')) return json(playlistBoth);
      return null;
    });
    const rows = await tvp.search({
      ...seriesParams,
      title: 'Fan',
      originalTitle: 'Raven',
      season: 1,
      episode: 2,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toBe(HLS_SRC);
    // BOTH attempts (title, then the originalTitle retry) stay on /search/SERIAL
    expect(calls.map((c) => c.url).slice(0, 2)).toEqual([
      'https://vod.tvp.pl/api/products/vods/search/SERIAL?keyword=Fan&platform=BROWSER&lang=pl',
      'https://vod.tvp.pl/api/products/vods/search/SERIAL?keyword=Raven&platform=BROWSER&lang=pl',
    ]);
  });
});

describe('tvp.search — type filtering', () => {
  it('wrong-type (SERIAL/EPISODE) results never serve a movie query', async () => {
    // live /search/VOD only returns VOD movies, but the type filter must
    // hold even if a serial/episode item slips into the listing
    installFetch(
      routes([
        [
          'search/VOD',
          json({
            meta: { totalCount: 2 },
            items: [
              { id: 277715, title: 'Kruk', type: 'SERIAL' },
              { id: 3541283, title: 'Kruk', type: 'EPISODE' },
            ],
          }),
        ],
      ])
    );
    const rows = await tvp.search(movieParams);
    expect(rows).toEqual([]);
    expect(calls).toHaveLength(1); // no playlist call — nothing usable matched
    expect(calls[0].url).toBe(
      'https://vod.tvp.pl/api/products/vods/search/VOD?keyword=Kruk&platform=BROWSER&lang=pl'
    );
  });

  it('VOD-only results never serve a tv query', async () => {
    // a tv query hits /search/SERIAL; VOD-typed items there are unusable
    const vodOnlySearch = {
      meta: { totalCount: 1 },
      items: [{ id: 5407151, title: 'Kruk', type_: 'VOD', year: 2022 }],
    };
    installFetch(routes([['search/SERIAL', json(vodOnlySearch)]]));
    const rows = await tvp.search({
      ...seriesParams,
      title: 'Kruk',
      originalTitle: 'Kruk',
      season: 1,
      episode: 1,
    });
    expect(rows).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      'https://vod.tvp.pl/api/products/vods/search/SERIAL?keyword=Kruk&platform=BROWSER&lang=pl'
    );
  });
});

describe('tvp.search — series flow', () => {
  const naSygnaleRoutes = (episodes: unknown) =>
    routes([
      ['search/SERIAL', json(serialSearch)],
      ['/seasons?platform', json(naSygnaleSeasons)],
      ['/episodes?platform', json(episodes)],
      ['/videos/playlist', json(playlistBoth)],
    ]);

  it('daily soap: matches via the webUrl S/E label (absolute numbering)', async () => {
    installFetch(naSygnaleRoutes(naSygnaleEpisodesS10));
    const rows = await tvp.search({
      ...seriesParams,
      season: 10,
      episode: 1,
      absoluteEpisode: 961,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toBe(HLS_SRC);
    // full call chain with platform/lang pinned on every catalog call
    expect(calls.map((c) => c.url)).toEqual([
      'https://vod.tvp.pl/api/products/vods/search/SERIAL?keyword=Na%20sygnale&platform=BROWSER&lang=pl',
      'https://vod.tvp.pl/api/products/vods/serials/277715/seasons?platform=BROWSER&lang=pl',
      'https://vod.tvp.pl/api/products/vods/serials/277715/seasons/2961927/episodes?platform=BROWSER&lang=pl',
      'https://vod.tvp.pl/api/products/3541283/videos/playlist?platform=BROWSER&videoType=MOVIE',
    ]);
  });

  it('regular show: matches via the per-season label convention', async () => {
    installFetch(
      routes([
        ['search/SERIAL', json(ojciecMateuszSearch)],
        ['/seasons?platform', json(ojciecMateuszSeasons)],
        ['/episodes?platform', json(ojciecMateuszEpisodesS1)],
        ['/videos/playlist', json(playlistBoth)],
      ])
    );
    const rows = await tvp.search({
      ...seriesParams,
      title: 'Ojciec Mateusz',
      originalTitle: 'Ojciec Mateusz',
      season: 1,
      episode: 2,
    });
    expect(rows[0]?.url).toBe(HLS_SRC);
    expect(calls.some((c) => c.url.includes('/810002/videos/playlist'))).toBe(true);
  });

  it('[] when the only episode match is a payable prapremiera', async () => {
    const paidOnly = [
      naSygnaleEpisodesS10[1], // odcinek-964,S10E964 — payable
    ];
    installFetch(naSygnaleRoutes(paidOnly));
    const rows = await tvp.search({
      ...seriesParams,
      season: 10,
      episode: 964,
      absoluteEpisode: 964,
    });
    expect(rows).toEqual([]);
    // never even asks for the paid stream
    expect(calls.some((c) => c.url.includes('/videos/playlist'))).toBe(false);
  });

  it('picks the free per-season match when the absolute match is payable', async () => {
    const eps = [
      { id: 3541283, number: 961, webUrl: 'https://vod.tvp.pl/x/odcinek-961,S10E961,3541283', payable: true },
      { id: 410001, number: 1, webUrl: 'https://vod.tvp.pl/x/odcinek-1,S10E1,410001', payable: false },
    ];
    installFetch(naSygnaleRoutes(eps));
    const rows = await tvp.search({
      ...seriesParams,
      season: 10,
      episode: 1,
      absoluteEpisode: 961,
    });
    expect(rows[0]?.url).toBe(HLS_SRC);
    expect(calls.some((c) => c.url.includes('/410001/videos/playlist'))).toBe(true);
  });

  it('[] for a season the serial does not have (no episode/playlist calls)', async () => {
    installFetch(naSygnaleRoutes(naSygnaleEpisodesS10));
    const rows = await tvp.search({ ...seriesParams, season: 7, episode: 1 });
    expect(rows).toEqual([]);
    expect(calls.some((c) => c.url.includes('/episodes'))).toBe(false);
  });

  it('[] for tv without season/episode — before any request', async () => {
    installFetch(naSygnaleRoutes(naSygnaleEpisodesS10));
    expect(await tvp.search(seriesParams)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('tvp.search — fail soft', () => {
  it('geo 403 GEOIP_FILTER_FAILED on the playlist → []', async () => {
    installFetch(
      routes([
        ['search/VOD', json(movieSearch)],
        ['/videos/playlist', json({ code: 'GEOIP_FILTER_FAILED' }, 403)],
      ])
    );
    expect(await tvp.search(movieParams)).toEqual([]);
  });

  it('malformed search json → []', async () => {
    installFetch((url) =>
      url.includes('search/VOD') ? new Response('not-json{', { status: 200 }) : null
    );
    expect(await tvp.search(movieParams)).toEqual([]);
  });

  it('empty playlist sources → []', async () => {
    installFetch(
      routes([
        ['search/VOD', json(movieSearch)],
        ['/videos/playlist', json({ sources: {} })],
      ])
    );
    expect(await tvp.search(movieParams)).toEqual([]);
  });
});

describe('tvp.search — request hygiene', () => {
  it('sends no Referer/cookies — the TVP API is bare GETs', async () => {
    installFetch(
      routes([
        ['search/VOD', json(movieSearch)],
        ['/videos/playlist', json(playlistBoth)],
      ])
    );
    await tvp.search(movieParams);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const { init } of calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get('Referer')).toBeNull();
      expect(headers.get('Cookie')).toBeNull();
      expect(init?.credentials).not.toBe('include'); // no cookie jar either
      // fetchPage's default Chrome UA is exactly what TVP expects
      expect(headers.get('User-Agent') ?? '').toMatch(/^Mozilla\/5\.0/);
    }
  });
});
