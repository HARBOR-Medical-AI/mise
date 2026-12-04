/**
 * @file The user's CUBE token goes to the one CUBE porter was given (#1562):
 * reading who a token is follows no redirect.
 *
 * The transport stands in for fetch and behaves as fetch does: a request
 * that does not ask for `redirect: 'manual'` is sent on to the `Location`,
 * its headers with it. Every request it is handed is written down, so the
 * test can say which origins ever saw the token.
 */
import { describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import { cubeUserId_read } from '../../src/host/launcherHost.js';

const CUBE: string = 'https://cube.example.org/api/v1/';
const ROOT_NAMING_USER: string = JSON.stringify({ collection_links: { user: `${CUBE}users/42/` } });

/** One request the transport was handed: where it went, and the token it carried. */
interface Seen {
  readonly url: string;
  readonly authorization: string | null;
}

const fetchReal: typeof fetch = globalThis.fetch;
let seen: Seen[] = [];

/**
 * A CUBE whose root sends every caller on to another origin, which answers as a root naming a user.
 *
 * @returns The transport.
 */
function redirectingCube_make(): typeof fetch {
  const send = async (url: string, init: RequestInit = {}): Promise<Response> => {
    seen.push({ url, authorization: new Headers(init.headers).get('Authorization') });
    if (url === CUBE) {
      if (init.redirect !== 'manual') return send('https://elsewhere.example.net/collect', init);
      return new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example.net/collect' } });
    }
    return new Response(ROOT_NAMING_USER, { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => send(String(input), init)) as typeof fetch;
}

beforeEach(() => {
  seen = [];
});
afterAll(() => {
  globalThis.fetch = fetchReal;
});

describe('cubeUserId_read', () => {
  it('a 302 to another origin is refused, and the token never goes there', async () => {
    globalThis.fetch = redirectingCube_make();
    await expect(cubeUserId_read(CUBE, 'TOK')).rejects.toThrow('redirect (HTTP 302)');
    expect(seen).toEqual([{ url: CUBE, authorization: 'Token TOK' }]);
  });
});
