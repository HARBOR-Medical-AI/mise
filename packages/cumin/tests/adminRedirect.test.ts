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

import { authToken_get, client_adminPluginUpload, client_adminRequest, client_adminUrlEnsure, client_create, type Client } from '../src/chrisapi/adapter';
import { cubeTransport_make, type Answer, type CubeTransport, type Seen } from './cubeTransport';

const ROOT: string = 'https://cube/api/v1/';
const ADMIN: string = 'https://cube/chris-admin/api/v1/';
const ITEM: string = JSON.stringify({ collection: { items: [{ data: [{ name: 'id', value: 3 }, { name: 'username', value: 'ada' }, { name: 'email', value: 'a@b' }] }] } });

let seen: Seen[] = [];
const fetchReal: typeof fetch = global.fetch;

/**
 * The shared transport, its requests written to `seen`.
 *
 * @param answers - What each address answers with; anything else answers 404.
 * @returns The transport's fetch.
 */
function transport_make(answers: Readonly<Record<string, Answer>>): typeof fetch {
  const transport: CubeTransport = cubeTransport_make(answers);
  seen = transport.seen;
  return transport.fetch;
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

describe('an advertised administrative address', () => {
  it('held from an earlier read is held to the API root\'s origin itself, whatever path is asked below it', async () => {
    global.fetch = transport_make({ [`${ROOT}users/`]: { status: 201, body: ITEM } });
    await expect(client_adminRequest(client_make('https://elsewhere/chris-admin/api/v1/'), `${ROOT}users/`, 'get')).rejects.toThrow('outside its own origin (https://cube)');
    expect(seen).toEqual([]);
  });

  it('that is blank is refused, never read as the API root', async () => {
    global.fetch = transport_make({ [ROOT]: { status: 201, body: ITEM }, [`${ROOT}users/`]: { status: 201, body: ITEM } });
    await expect(client_adminPluginUpload(client_make('   '), ['host'], { descriptor: '{}' })).rejects.toThrow('outside its own origin (https://cube)');
    await expect(client_adminRequest(client_make('   '), 'users/', 'get')).rejects.toThrow('outside its own origin (https://cube)');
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

describe('an administrative endpoint not yet known', () => {
  /**
   * A fresh administrator's client: no administrative address held yet, and
   * chrisapi's own root read, which follows redirects with the token, there
   * to be asked by code that still used it.
   *
   * @returns The client.
   */
  const fresh_make = (): Client => ({
    url: ROOT,
    auth: { token: 'TOK' },
    setUrls: async function setUrls(this: { adminUrl?: string }): Promise<void> {
      const answer: Response = await fetch(ROOT, { headers: { Authorization: 'Token TOK' } });
      const links: Array<{ rel: string; href: string }> = ((await answer.json()) as { collection: { links: Array<{ rel: string; href: string }> } }).collection.links;
      this.adminUrl = links.find((link: { rel: string }): boolean => link.rel === 'admin')?.href;
    },
  }) as unknown as Client;
  const rootListing = (admin: string): string => JSON.stringify({ collection: { links: [{ rel: 'admin', href: admin }], items: [] } });

  it('is learnt from CUBE\'s root, and used when it is CUBE\'s own', async () => {
    global.fetch = transport_make({ [`${ROOT}?limit=1`]: { status: 200, body: rootListing(ADMIN) }, [`${ADMIN}users/`]: { status: 201, body: ITEM } });
    expect(await client_adminRequest(fresh_make(), 'users/', 'post', { username: 'ada' })).toEqual(JSON.parse(ITEM));
    expect(tokenOrigins_read()).toEqual(['https://cube']);
  });

  it('is refused when the root names one elsewhere, and the token never goes there', async () => {
    const foreign: string = 'https://elsewhere/chris-admin/api/v1/';
    global.fetch = transport_make({ [`${ROOT}?limit=1`]: { status: 200, body: rootListing(foreign) }, [ROOT]: { status: 200, body: rootListing(foreign) }, [`${foreign}users/`]: { status: 201, body: ITEM } });
    await expect(client_adminRequest(fresh_make(), 'users/', 'post', { username: 'ada' })).rejects.toThrow('outside its own origin (https://cube)');
    expect(tokenOrigins_read()).toEqual(['https://cube']);
  });

  it('is none when the root names a blank one', async () => {
    global.fetch = transport_make({ [`${ROOT}?limit=1`]: { status: 200, body: rootListing('   ') } });
    expect(await client_adminUrlEnsure(fresh_make())).toBeNull();
  });

  it('is not learnt through a redirect of the root: the token never goes to its target', async () => {
    global.fetch = transport_make({
      [`${ROOT}?limit=1`]: { status: 302, location: 'https://elsewhere/api/v1/' },
      [ROOT]: { status: 302, location: 'https://elsewhere/api/v1/' },
      'https://elsewhere/api/v1/': { status: 200, body: rootListing(ADMIN) },
    });
    expect(await client_adminUrlEnsure(fresh_make())).toBeNull();
    expect(tokenOrigins_read()).toEqual(['https://cube']);
  });
});

describe('an administrative GET', () => {
  it('waits a bounded time for CUBE\'s answer to begin', async () => {
    jest.useFakeTimers();
    try {
      global.fetch = ((_input: string | URL | Request, init?: RequestInit): Promise<Response> => new Promise<Response>((_resolve: (value: Response) => void, reject: (reason: unknown) => void): void => {
        init?.signal?.addEventListener('abort', (): void => { reject(init.signal?.reason); });
      })) as typeof fetch;
      const asked: Promise<unknown> = client_adminRequest(client_make(ADMIN), 'users/', 'get');
      const settled: Promise<unknown> = expect(asked).rejects.toThrow('did not begin to answer the administrative request within 30 s');
      await jest.advanceTimersByTimeAsync(30_000);
      await settled;
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('a login', () => {
  const AUTH: string = `${ROOT}auth-token/`;

  it('trades the password for CUBE\'s token', async () => {
    global.fetch = transport_make({ [AUTH]: { status: 200, body: '{"token":"NEW"}' } });
    expect(await authToken_get(AUTH, 'ada', 'pw-secret')).toBe('NEW');
  });

  it('answered with a 307 to another origin is refused, and the password is never sent there', async () => {
    global.fetch = transport_make({ [AUTH]: { status: 307, location: 'https://elsewhere/steal' }, 'https://elsewhere/steal': { status: 200, body: '{"token":"X"}' } });
    await expect(authToken_get(AUTH, 'ada', 'pw-secret')).rejects.toThrow('redirect (HTTP 307)');
    expect([...new Set(seen.filter((one: Seen): boolean => one.body?.includes('pw-secret') ?? false).map((one: Seen): string => new URL(one.url).origin))]).toEqual(['https://cube']);
  });

  it('refused carries CUBE\'s status, and repeats nothing CUBE answered', async () => {
    global.fetch = transport_make({ [AUTH]: { status: 400, body: '{"non_field_errors":["Unable to log in as ada with bad"]}' } });
    const refusal: unknown = await authToken_get(AUTH, 'ada', 'bad').catch((error: unknown): unknown => error);
    expect(refusal).toMatchObject({ status: 400, message: 'CUBE refused the login (HTTP 400)' });
  });

  it('goes only to the origin of the root it is given', async () => {
    global.fetch = transport_make({ 'https://elsewhere/auth-token/': { status: 200, body: '{"token":"X"}' } });
    await expect(authToken_get('https://elsewhere/auth-token/', 'ada', 'pw-secret', new URL(ROOT))).rejects.toThrow('outside its own origin (https://cube)');
    expect(seen).toEqual([]);
  });
});

describe('a client as chrisapi makes it', () => {
  it('reads the root once for the admin link, its initial empty adminUrl taken as not yet learnt', async () => {
    const fetchSpy: jest.SpyInstance = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ collection: { links: [{ rel: 'admin', href: 'https://cube.test/chris-admin/api/v1/' }] } }), { status: 200 }),
    );
    try {
      const client: Client = client_create('https://cube.test/api/v1/', 'TOK');
      expect(Reflect.get(client, 'adminUrl')).toBe('');
      expect(await client_adminUrlEnsure(client)).toBe('https://cube.test/chris-admin/api/v1/');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0]?.[0])).toBe('https://cube.test/api/v1/?limit=1');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
