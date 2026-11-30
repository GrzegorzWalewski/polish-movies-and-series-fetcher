import { describe, expect, it } from 'vitest';

import * as lib from '../src/lib.js';
import {
  TVP_API_BASE,
  TVP_COMMON_QUERY,
  TVP_CATEGORY_MOVIES,
  TVP_CATEGORY_SERIES,
  tvpCatalogUrl,
  tvpProductUrl,
} from '../src/utils/tvp-api.js';

// ---------------------------------------------------------------------------
// tvpCatalogUrl / tvpProductUrl — pure builders, offline.
// (parseTvpPlaylist is covered in test/tvp.test.ts — not duplicated here)
// ---------------------------------------------------------------------------

describe('tvpCatalogUrl', () => {
  it('splices category/paging params with LITERAL brackets (seriale = 18)', () => {
    expect(tvpCatalogUrl(TVP_CATEGORY_SERIES, 0, 100)).toBe(
      'https://vod.tvp.pl/api/products/vods?mainCategoryId[]=18&firstResult=0&maxResults=100&platform=BROWSER&lang=pl'
    );
    // filmy variant + mid-list paging
    expect(tvpCatalogUrl(TVP_CATEGORY_MOVIES, 200, 100)).toBe(
      'https://vod.tvp.pl/api/products/vods?mainCategoryId[]=136&firstResult=200&maxResults=100&platform=BROWSER&lang=pl'
    );
  });

  it('never percent-encodes the brackets and appends the common query', () => {
    const url = tvpCatalogUrl(18, 0, 100);
    expect(url).toContain('mainCategoryId[]=18');
    // the SPA sends bare brackets — the API rejects the %5B/%5D form
    expect(url).not.toContain('%5B');
    expect(url).not.toContain('%5D');
    expect(url.startsWith(`${TVP_API_BASE}/products/vods?`)).toBe(true);
    expect(url.endsWith(`&${TVP_COMMON_QUERY}`)).toBe(true);
  });
});

describe('tvpProductUrl', () => {
  it('interpolates the id and pins platform/lang', () => {
    expect(tvpProductUrl(5407151)).toBe(
      'https://vod.tvp.pl/api/products/vods/5407151?platform=BROWSER&lang=pl'
    );
    // string ids (webUrl tails) take the same path
    expect(tvpProductUrl('3541283')).toBe(
      'https://vod.tvp.pl/api/products/vods/3541283?platform=BROWSER&lang=pl'
    );
  });
});

// ---------------------------------------------------------------------------
// lib re-export surface — the Stremio addon imports `movies-series-fetcher/lib`
// ---------------------------------------------------------------------------

describe('lib re-exports the tvp-api surface', () => {
  it('exposes every tvp-api constant and function', () => {
    expect(lib.TVP_API_BASE).toBe('https://vod.tvp.pl/api');
    expect(lib.TVP_COMMON_QUERY).toBe('platform=BROWSER&lang=pl');
    expect(lib.TVP_CATEGORY_SERIES).toBe(18);
    expect(lib.TVP_CATEGORY_MOVIES).toBe(136);
    const fns = [
      lib.tvpSearchUrl,
      lib.tvpSeasonsUrl,
      lib.tvpEpisodesUrl,
      lib.tvpPlaylistUrl,
      lib.tvpCatalogUrl,
      lib.tvpProductUrl,
      lib.parseTvpPlaylist,
    ];
    for (const fn of fns) expect(typeof fn).toBe('function');
    // re-exports are the same bindings the module itself exports
    expect(lib.tvpCatalogUrl).toBe(tvpCatalogUrl);
    expect(lib.tvpProductUrl).toBe(tvpProductUrl);
  });

  it('re-exports the response types (type-only — checked at compile time)', () => {
    const item: lib.TvpSearchItem = {
      id: 5407151,
      title: 'Kruk',
      lead: 'Krucze żniwa trwają',
      description: 'Kolejny odcinek popularnego serialu.',
      duration: 2700,
      webUrl: 'https://vod.tvp.pl/filmy,136/kruk,5407151',
      slug: 'kruk',
      geoipManualLock: false,
      genres: [{ name: 'Thriller' }],
      mainCategory: { id: TVP_CATEGORY_MOVIES, name: 'Filmy', slug: 'filmy' },
      images: {
        '16x9': [{ templateUrl: 'https://x.tvp.pl/{width}/{height}.jpg' }],
        '3x4': [{ templateUrl: 'https://x.tvp.pl/{width}/{height}.jpg' }],
      },
    };
    const season: lib.TvpSeason = { id: 2961927, number: 10, title: 'Sezon 10' };
    const episode: lib.TvpEpisode = {
      id: 3541283,
      number: 961,
      webUrl: 'https://vod.tvp.pl/x/odcinek-961,S10E961,3541283',
    };
    const catalog: lib.TvpCatalogResponse = {
      meta: { totalCount: 6657, firstResult: 0, maxResults: 100 },
      items: [item],
    };
    expect(catalog.meta?.totalCount).toBe(6657);
    expect(catalog.items?.[0]?.title).toBe('Kruk');
    expect([season.number, episode.number]).toEqual([10, 961]);
    // defensive optionals: a malformed body ({}) is a valid empty catalog
    const malformed: lib.TvpCatalogResponse = {};
    expect(malformed.items ?? []).toEqual([]);
  });
});
