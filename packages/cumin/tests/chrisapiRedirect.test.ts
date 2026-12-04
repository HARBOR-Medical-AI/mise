/**
 * @file The token check (`token_verify`) asks CUBE through cumin's guarded
 * request, not chrisapi's: a redirect is never followed, to another host or
 * to a subdomain (where chrisapi's follow-redirects would keep the token),
 * and counts as an answer that is not a yes (#1562).
 *
 * Two loopback servers stand for CUBE and for somewhere else: the same
 * address on two ports. Nothing leaves the machine.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { token_verify } from '../src/chrisapi/adapter';

/** One request a server was handed: its path, and the token it carried. */
interface Seen {
  readonly path: string;
  readonly authorization: string | undefined;
}

/** A loopback server, what it was handed, and its origin. */
interface Loopback {
  readonly server: Server;
  readonly seen: Seen[];
  origin: string;
}

const USERS: string = JSON.stringify({ collection: { items: [] } });

/**
 * A loopback server answering through a handler, writing down every request.
 *
 * @param answer - Answers one request.
 * @returns The server, not yet listening.
 */
function loopback_make(answer: (request: IncomingMessage, response: ServerResponse) => void): Loopback {
  const seen: Seen[] = [];
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse): void => {
    seen.push({ path: request.url ?? '', authorization: request.headers.authorization });
    answer(request, response);
  });
  return { server, seen, origin: '' };
}

/**
 * Starts a loopback server on a free port.
 *
 * @param loopback - The server.
 * @returns Once it listens, its origin set.
 */
async function loopback_listen(loopback: Loopback): Promise<void> {
  await new Promise<void>((resolve: () => void): void => {
    loopback.server.listen(0, '127.0.0.1', resolve);
  });
  loopback.origin = `http://127.0.0.1:${String((loopback.server.address() as AddressInfo).port)}`;
}

let cube: Loopback;
let elsewhere: Loopback;

beforeAll(async () => {
  elsewhere = loopback_make((_request: IncomingMessage, response: ServerResponse): void => {
    response.writeHead(200, { 'Content-Type': 'application/vnd.collection+json' }).end(USERS);
  });
  await loopback_listen(elsewhere);
  cube = loopback_make((request: IncomingMessage, response: ServerResponse): void => {
    if (request.url === '/api/v1/users/') response.writeHead(302, { Location: `${elsewhere.origin}/steal/` }).end();
    else if (request.url === '/same/api/v1/users/') response.writeHead(302, { Location: '/same/landed/' }).end();
    else if (request.url === '/refuse/api/v1/users/') response.writeHead(401).end();
    else if (request.url === '/silent/api/v1/users/') setTimeout((): void => { response.writeHead(200).end(USERS); }, 300);
    else response.writeHead(200, { 'Content-Type': 'application/vnd.collection+json' }).end(USERS);
  });
  await loopback_listen(cube);
});

afterAll(async () => {
  await Promise.all([cube, elsewhere].map((one: Loopback): Promise<void> => new Promise<void>((resolve: () => void): void => {
    one.server.close((): void => resolve());
  })));
});

beforeEach(() => {
  cube.seen.length = 0;
  elsewhere.seen.length = 0;
});

describe('the token check, redirected by CUBE', () => {
  it('follows no redirect to another host: the token reaches nobody else, and the check fails as an answer', async () => {
    const failed: unknown = await token_verify(`${cube.origin}/api/v1/`, 'TOK').catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect((failed as { response?: { status?: number } }).response?.status).toBe(302);
    expect((failed as Error).message).toContain('HTTP 302');
    expect(cube.seen).toEqual([{ path: '/api/v1/users/', authorization: 'Token TOK' }]);
    expect(elsewhere.seen).toEqual([]);
  });

  it('follows no redirect within the same host either', async () => {
    await expect(token_verify(`${cube.origin}/same/api/v1/`, 'TOK')).rejects.toThrow('redirect');
    expect(cube.seen).toEqual([{ path: '/same/api/v1/users/', authorization: 'Token TOK' }]);
  });

  it('passes a token CUBE answers for, and carries CUBE\'s status when it refuses one', async () => {
    await expect(token_verify(`${elsewhere.origin}/api/v1/`, 'TOK')).resolves.toBeUndefined();
    const refused: unknown = await token_verify(`${cube.origin}/refuse/api/v1/`, 'TOK').catch((error: unknown) => error);
    expect((refused as { response?: { status?: number } }).response?.status).toBe(401);
  });

  it('says there was no server response when CUBE does not answer in time', async () => {
    await expect(token_verify(`${cube.origin}/silent/api/v1/`, 'TOK', 50)).rejects.toThrow(/^No server response!$/);
  });
});

describe('the token check, through the proxy the environment names', () => {
  const saved: Record<string, string | undefined> = {};
  const NAMES: readonly string[] = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy'];
  /** The hosts the proxy was asked to reach (CONNECT), in order. */
  const tunnelled: string[] = [];
  let proxy: Server;
  let proxyOrigin: string = '';

  beforeAll(async () => {
    // A proxy as undici asks one: CONNECT to the host, then the request itself through the tunnel.
    proxy = createServer((_request: IncomingMessage, response: ServerResponse): void => { response.writeHead(405).end(); });
    proxy.on('connect', (request: IncomingMessage, client: Socket, head: Buffer): void => {
      tunnelled.push(request.url ?? '');
      const [host, port] = (request.url ?? '').split(':');
      // Names under .invalid never resolve; the proxy only records that it was asked.
      if (host.endsWith('.invalid')) { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return; }
      const upstream: Socket = connect(Number(port), host, (): void => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', (): void => { client.destroy(); });
      client.on('error', (): void => { upstream.destroy(); });
    });
    await new Promise<void>((resolve: () => void): void => { proxy.listen(0, '127.0.0.1', resolve); });
    proxyOrigin = `http://127.0.0.1:${String((proxy.address() as AddressInfo).port)}`;
  });

  afterAll(async () => {
    proxy.closeAllConnections();
    await new Promise<void>((resolve: () => void): void => { proxy.close((): void => resolve()); });
  });

  beforeEach(() => {
    tunnelled.length = 0;
    for (const name of NAMES) { saved[name] = process.env[name]; Reflect.deleteProperty(process.env, name); }
  });

  afterEach(() => {
    for (const name of NAMES) {
      const value: string | undefined = saved[name];
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
  });

  it('goes through HTTP_PROXY to CUBE, and still follows no redirect CUBE answers with', async () => {
    process.env['HTTP_PROXY'] = proxyOrigin;
    await expect(token_verify(`${cube.origin}/refuse/api/v1/`, 'TOK')).rejects.toThrow('HTTP 401');
    expect(tunnelled).toEqual([cube.origin.replace('http://', '')]);
    expect(cube.seen).toEqual([{ path: '/refuse/api/v1/users/', authorization: 'Token TOK' }]);
    await expect(token_verify(`${cube.origin}/api/v1/`, 'TOK')).rejects.toThrow('redirect');
    expect(elsewhere.seen).toEqual([]);
  });

  it('goes directly to a host NO_PROXY names', async () => {
    process.env['HTTP_PROXY'] = proxyOrigin;
    process.env['NO_PROXY'] = '127.0.0.1';
    await expect(token_verify(`${cube.origin}/refuse/api/v1/`, 'TOK')).rejects.toThrow('HTTP 401');
    expect(cube.seen).toEqual([{ path: '/refuse/api/v1/users/', authorization: 'Token TOK' }]);
    expect(tunnelled).toEqual([]);
  });

  it('proxies a subdomain of a NO_PROXY name, as chrisapi does (no leading dot, exact match only)', async () => {
    process.env['HTTPS_PROXY'] = proxyOrigin;
    process.env['NO_PROXY'] = 'lab.invalid';
    await expect(token_verify('https://cube.lab.invalid/api/v1/', 'TOK')).rejects.toThrow();
    expect(tunnelled).toEqual(['cube.lab.invalid:443']);
  });

  it('goes directly to an https CUBE when only HTTP_PROXY is set, as chrisapi does', async () => {
    process.env['HTTP_PROXY'] = proxyOrigin;
    await expect(token_verify(`${cube.origin.replace('http://', 'https://')}/api/v1/`, 'TOK')).rejects.toThrow();
    expect(tunnelled).toEqual([]);
  });
});
