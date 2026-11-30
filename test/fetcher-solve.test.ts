import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type Mock,
} from 'vitest';

// The FlareSolverr client is replaced wholesale: these tests drive fetchPage
// through challenge pages and observe the solve / merged-header behavior.
vi.mock('../src/utils/flaresolverr.js', () => ({
  configured: () => true,
  getSolvedContext: () => null,
  storeSolvedContext: () => {},
  buildSolvedContext: () => ({
    userAgent: 'Mozilla/5.0 (X11; Linux) Chrome/152.0.0.0',
    cookieHeader: 'cf_clearance=solved',
    expiresAt: Infinity,
  }),
  solveForHost: vi.fn(),
}));

import { fetchPage } from '../src/utils/fetcher.js';
import { solveForHost } from '../src/utils/flaresolverr.js';
import type { FlareSolution } from '../src/utils/flaresolverr.js';
import { CloudflareBlockedError } from '../src/types.js';

const solveMock = vi.mocked(solveForHost);

const CHALLENGE = '<html><head><title>Just a moment...</title></head></html>';
const REAL_PAGE = '<html><head><title>Film online</title></head></html>';
const SOLVED_PAGE = '<html><body>solved-anonymous-session</body></html>';

function solutionFor(html: string): FlareSolution {
  return {
    url: 'https://cda-hd.cc/',
    status: 200,
    html,
    userAgent: 'Mozilla/5.0 (X11; Linux) Chrome/152.0.0.0',
    cookies: [{ name: 'cf_clearance', value: 'solved' }],
  };
}

/** the options cda-hd's fetchOpts() builds when CDA_HD_CC_COOKIE / CDA_HD_CC_UA are set */
const manualOpts = {
  headers: { 'Accept-Language': 'pl,en;q=0.8' },
  cookie: 'cf_clearance=manual; PHPSESSID=manual-session',
  userAgent: 'Mozilla/5.0 (ManualUA) Chrome/152.0.0.0',
  site: 'cda-hd.cc',
  cookieHint: 'CDA_HD_CC_COOKIE=... and CDA_HD_CC_UA=...',
};

let fetchMock: Mock;

beforeEach(() => {
  solveMock.mockReset();
  solveMock.mockResolvedValue(solutionFor(SOLVED_PAGE));
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchPage: manual cookie/UA opts keep the FlareSolverr solve enabled', () => {
  it('solves the challenge; the merged re-fetch prefers the manual cookie and UA', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(CHALLENGE, { status: 403 }))
      .mockResolvedValueOnce(new Response(REAL_PAGE, { status: 200 }));

    const res = await fetchPage('https://cda-hd.cc/?s=x', manualOpts);

    expect(solveMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const merged = fetchMock.mock.calls[1][1].headers as Record<
      string,
      string
    >;
    expect(merged.Cookie).toBe('cf_clearance=manual; PHPSESSID=manual-session');
    expect(merged['User-Agent']).toBe('Mozilla/5.0 (ManualUA) Chrome/152.0.0.0');
    expect(await res.text()).toContain('Film online');
  });

  it('anonymous fetches get the solved HTML without a re-fetch', async () => {
    fetchMock.mockResolvedValueOnce(new Response(CHALLENGE, { status: 403 }));

    const res = await fetchPage('https://cda-hd.cc/?s=x', {
      site: 'cda-hd.cc',
    });

    expect(solveMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await res.text()).toContain('solved-anonymous-session');
  });
});

describe('fetchPage: challenge error messages', () => {
  it('solver unreachable: message leads with the FlareSolverr failure, cookie hint is the fallback', async () => {
    fetchMock.mockResolvedValueOnce(new Response(CHALLENGE, { status: 403 }));
    solveMock.mockRejectedValueOnce(
      new Error('connect ECONNREFUSED 127.0.0.1:8191')
    );

    let err: unknown;
    try {
      await fetchPage('https://cda-hd.cc/?s=x', manualOpts);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CloudflareBlockedError);
    expect((err as CloudflareBlockedError).message).toBe(
      'cda-hd.cc is protected by Cloudflare — FlareSolverr solve failed: connect ECONNREFUSED 127.0.0.1:8191 — alternatively set CDA_HD_CC_COOKIE=... and CDA_HD_CC_UA=... to access it'
    );
  });

  it('identity-pinned headers.Cookie: no solve attempted, message explains the skip', async () => {
    fetchMock.mockResolvedValueOnce(new Response(CHALLENGE, { status: 403 }));

    let err: unknown;
    try {
      await fetchPage('https://cda-hd.cc/?s=x', {
        headers: { Cookie: 'cf_clearance=pinned' },
        site: 'cda-hd.cc',
        cookieHint: 'CDA_HD_CC_COOKIE=...',
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CloudflareBlockedError);
    expect((err as CloudflareBlockedError).message).toBe(
      'cda-hd.cc is protected by Cloudflare — set CDA_HD_CC_COOKIE=... to access it (automatic FlareSolverr solve skipped: provider identity headers (Cookie/User-Agent) are set)'
    );
    expect(solveMock).not.toHaveBeenCalled();
  });
});
