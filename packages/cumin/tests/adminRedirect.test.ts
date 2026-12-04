/**
 * @file The administrator's token goes to CUBE's own origin alone (#1562):
 * an administrative request never follows a redirect, and an advertised
 * administrative address outside the API root's origin is refused before
 * anything is sent.
 *
 * The transport stands in for fetch and behaves as fetch does: a request
 * that does not ask for `redirect: 'manual'` is sent on to the `Location`,
 * its headers with it. Every request it is handed is written down, so a test
 * can say which origins ever saw the token.
 */

import { client_adminPluginUpload, client_adminRequest, type Client } from '../src/chrisapi/adapter';

/** One request the transport was handed: where it went, and the token it carried. */
interface Seen {
  readonly url: string;
  readonly authorization: string | null;
}

/** What one address answers with. */
interface Answer {
  readonly status: number;
  readonly location?: string;
  readonly body?: string;
}

const ROOT: string = 'https://cube/api/v1/';
const ADMIN: string = 'https://cube/chris-admin/api/v1/';
const ITEM: string = JSON.stringify({ collection: { items: [{ data: [{ name: 'id', value: 3 }, { name: 'username', value: 'ada' }, { name: 'email', value: 'a@b' }] }] } });

let seen: Seen[] = [];
const fetchReal: typeof fetch = global.fetch;

/**
 * A transport answering each address as given, following a redirect as fetch does unless asked not to.
 *
 * @param answers - What each address answers with; anything else answers 404.
 * @returns The transport.
 */
function transport_make(answers: Readonly<Record<string, Answer>>): typeof fetch {
  const send = async (url: string, init: RequestInit = {}, hops: number = 0): Promise<Response> => {
    const headers: Headers = new Headers(init.headers);
    seen.push({ url, authorization: headers.get('Authorization') });
    const answer: Answer = answers[url] ?? { status: 404, body: '{"detail":"Not found."}' };
    if (answer.location !== undefined && init.redirect !== 'manual' && hops < 5) {
      return send(new URL(answer.location, url).href, init, hops + 1);
    }
    return new Response(answer.body ?? null, { status: answer.status, headers: answer.location === undefined ? {} : { Location: answer.location } });
  };
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => send(String(input), init)) as typeof fetch;
}

/**
 * A client made on the API root, whose root advertised an administrative address.
 *
 * @param adminUrl - The address advertised.
 * @returns The client.
 */
function client_make(adminUrl: string): Client {
  return { url: ROOT, adminUrl, auth: { token: 'TOK' }, setUrls: async (): Promise<void> => undefined } as unknown as Client;
}

/**
 * The origins that ever saw the token.
 *
 * @returns Each origin once.
 */
function tokenOrigins_read(): string[] {
  return [...new Set(seen.filter((one: Seen): boolean => one.authorization === 'Token TOK').map((one: Seen): string => new URL(one.url).origin))];
}

beforeEach(() => {
  seen = [];
});
afterAll(() => {
  global.fetch = fetchReal;
});

describe('client_adminRequest', () => {
  it('answers from CUBE when no redirect comes', async () => {
    global.fetch = transport_make({ [`${ADMIN}users/`]: { status: 201, body: ITEM } });
    expect(await client_adminRequest(client_make(ADMIN), 'users/', 'post', { username: 'ada' })).toEqual(JSON.parse(ITEM));
    expect(tokenOrigins_read()).toEqual(['https://cube']);
  });

  it('a POST answered with a 302 to another origin is refused, and the token never goes there', async () => {
    global.fetch = transport_make({ [`${ADMIN}users/`]: { status: 302, location: 'https://elsewhere/steal' }, 'https://elsewhere/steal': { status: 201, body: ITEM } });
    await expect(client_adminRequest(client_make(ADMIN), 'users/', 'post', { username: 'ada' })).rejects.toThrow('redirect (HTTP 302)');
    expect(tokenOrigins_read()).toEqual(['https://cube']);
    expect(seen.map((one: Seen): string => one.url)).toEqual([`${ADMIN}users/`]);
  });

  it('a GET answered with a 302 to another origin is refused, and the token never goes there', async () => {
    global.fetch = transport_make({ [`${ADMIN}users/?username=ada`]: { status: 302, location: 'https://elsewhere/steal' }, 'https://elsewhere/steal': { status: 200, body: ITEM } });
    await expect(client_adminRequest(client_make(ADMIN), 'users/?username=ada', 'get')).rejects.toThrow('redirect (HTTP 302)');
    expect(tokenOrigins_read()).toEqual(['https://cube']);
  });

  it('refuses an advertised administrative address outside the API root\'s origin, sending nothing', async () => {
    global.fetch = transport_make({ 'https://elsewhere/chris-admin/api/v1/users/': { status: 201, body: ITEM } });
    await expect(client_adminRequest(client_make('https://elsewhere/chris-admin/api/v1/'), 'users/', 'post', { username: 'ada' }))
      .rejects.toThrow("outside its own origin (https://cube)");
    await expect(client_adminRequest(client_make('https://elsewhere/chris-admin/api/v1/'), 'users/', 'get')).rejects.toThrow('outside its own origin');
    expect(seen).toEqual([]);
  });

  it('refuses a path that leaves the origin, and a client with no API root, sending nothing', async () => {
    global.fetch = transport_make({});
    await expect(client_adminRequest(client_make(ADMIN), 'https://elsewhere/users/', 'get')).rejects.toThrow('outside its own origin');
    const rootless: Client = { adminUrl: ADMIN, auth: { token: 'TOK' } } as unknown as Client;
    await expect(client_adminRequest(rootless, 'users/', 'get')).rejects.toThrow('no API root');
    expect(seen).toEqual([]);
  });
});

describe('client_adminPluginUpload', () => {
  it('a 302 to another origin is refused, and the token never goes there', async () => {
    global.fetch = transport_make({ [ADMIN]: { status: 302, location: 'https://elsewhere/steal' }, 'https://elsewhere/steal': { status: 201, body: ITEM } });
    await expect(client_adminPluginUpload(client_make(ADMIN), ['host'], { descriptor: '{}' })).rejects.toThrow('redirect (HTTP 302)');
    expect(tokenOrigins_read()).toEqual(['https://cube']);
    expect(seen.map((one: Seen): string => one.url)).toEqual([ADMIN]);
  });

  it('refuses an advertised administrative address outside the API root\'s origin, sending nothing', async () => {
    global.fetch = transport_make({ 'https://elsewhere/chris-admin/api/v1/': { status: 201, body: ITEM } });
    await expect(client_adminPluginUpload(client_make('https://elsewhere/chris-admin/api/v1/'), ['host'], { descriptor: '{}' }))
      .rejects.toThrow('outside its own origin (https://cube)');
    expect(seen).toEqual([]);
  });
});
