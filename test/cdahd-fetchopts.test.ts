import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// fetchPage + loadEnvFile are mocked: this file only verifies the options
// cda-hd builds from its env vars (CDA_HD_CC_COOKIE / CDA_HD_CC_UA).
vi.mock('../src/utils/fetcher.js', () => ({ fetchPage: vi.fn() }));
vi.mock('../src/utils/env.js', () => ({ loadEnvFile: () => {} }));

import { fetchPage } from '../src/utils/fetcher.js';
import { cdaHd } from '../src/providers/cda-hd.js';

const fetchMock = vi.mocked(fetchPage);

const PARAMS = {
  imdbId: null,
  type: 'movie' as const,
  title: 'test',
  originalTitle: 'test',
  year: '2020',
};

describe('cda-hd fetchOpts: manual env cookie/UA no longer pin identity headers', () => {
  beforeEach(() => {
    vi.stubEnv('CDA_HD_CC_COOKIE', 'cf_clearance=manual; PHPSESSID=s1');
    vi.stubEnv('CDA_HD_CC_UA', 'Mozilla/5.0 (ManualUA) Chrome/152.0.0.0');
    fetchMock.mockReset();
    // empty search page: parseSearchHtml finds no tiles, search returns []
    fetchMock.mockResolvedValue(new Response('<html></html>', { status: 200 }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('passes the manual cookie via opts.cookie, not headers.Cookie', async () => {
    await cdaHd.search(PARAMS);
    const opts = fetchMock.mock.calls[0][1];
    expect(opts?.cookie).toBe('cf_clearance=manual; PHPSESSID=s1');
    expect(opts?.headers?.Cookie).toBeUndefined();
  });

  it('passes the manual UA via opts.userAgent, not headers.User-Agent', async () => {
    await cdaHd.search(PARAMS);
    const opts = fetchMock.mock.calls[0][1];
    expect(opts?.userAgent).toBe('Mozilla/5.0 (ManualUA) Chrome/152.0.0.0');
    expect(opts?.headers?.['User-Agent']).toBeUndefined();
  });

  it('keeps site + cookieHint in the options', async () => {
    await cdaHd.search(PARAMS);
    const opts = fetchMock.mock.calls[0][1];
    expect(opts?.site).toBe('cda-hd.cc');
    expect(opts?.cookieHint).toContain('CDA_HD_CC_COOKIE=');
  });

  it('without env vars: no cookie/UA anywhere in the options', async () => {
    vi.stubEnv('CDA_HD_CC_COOKIE', '');
    vi.stubEnv('CDA_HD_CC_UA', '');
    await cdaHd.search(PARAMS);
    const opts = fetchMock.mock.calls[0][1];
    expect(opts?.cookie).toBeUndefined();
    expect(opts?.userAgent).toBeUndefined();
    expect(opts?.headers?.Cookie).toBeUndefined();
    expect(opts?.headers?.['User-Agent']).toBeUndefined();
  });
});
