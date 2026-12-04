/**
 * @file chrisapi's own requests (axios, with the follow-redirects bundled in
 * chrisapi) drop the token when CUBE redirects them to another host (#1562).
 *
 * Two loopback servers stand for CUBE and for somewhere else: the same
 * address on two ports, which follow-redirects counts as two hosts (it
 * compares `host`, the port with it). Nothing leaves the machine.
 *
 * follow-redirects keeps the token on a redirect to a subdomain of the
 * current host (cube.example to evil.cube.example), which loopback cannot
 * stand for; that is written down, not proved here.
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

describe('chrisapi requests redirected by CUBE', () => {
  it('a redirect to another host reaches it without the token', async () => {
    await token_verify(`${cube.origin}/api/v1/`, 'TOK');
    expect(cube.seen).toEqual([{ path: '/api/v1/users/', authorization: 'Token TOK' }]);
    expect(elsewhere.seen).toEqual([{ path: '/steal/', authorization: undefined }]);
  });

  it('a redirect within the same host keeps the token, so the test above would see one sent', async () => {
    await token_verify(`${cube.origin}/same/api/v1/`, 'TOK');
    expect(cube.seen).toEqual([
      { path: '/same/api/v1/users/', authorization: 'Token TOK' },
      { path: '/same/landed/', authorization: 'Token TOK' },
    ]);
  });
});
