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
import type { AddressInfo } from 'node:net';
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
    expect((failed as { response?: unknown }).response).toBeDefined();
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
