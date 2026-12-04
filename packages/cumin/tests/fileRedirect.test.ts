/**
 * @file A file read through the file browser sends the token to CUBE's own
 * origin alone (#1562): the bytes' address the listing names is refused when
 * it is elsewhere, and no request follows a redirect.
 *
 * The transport stands in for fetch and behaves as fetch does: a request
 * that does not ask for `redirect: 'manual'` is sent on to the `Location`,
 * its headers with it. Every request it is handed is written down, so a test
 * can say which origins ever saw the token.
 */

import { Readable } from 'node:stream';
import { filebrowserFile_get, type Client, type FileBytesSource } from '../src/chrisapi/adapter';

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
const LISTING: string = `${ROOT}filebrowser/files/41/`;
const BYTES: string = `${ROOT}files/41/report.txt`;

let seen: Seen[] = [];
const fetchReal: typeof fetch = global.fetch;

/**
 * A listing naming the file's bytes at an address.
 *
 * @param href - The `file_resource` link.
 * @returns The listing's body.
 */
function listing_make(href: string): string {
  return JSON.stringify({ collection: { items: [{ data: [{ name: 'fname', value: 'report.txt' }, { name: 'fsize', value: 5 }], links: [{ rel: 'file_resource', href }] }] } });
}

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
 * A client made on the API root.
 *
 * @returns The client.
 */
function client_make(): Client {
  return { url: ROOT, auth: { token: 'TOK' } } as unknown as Client;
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

describe('filebrowserFile_get', () => {
  it('reads the bytes from CUBE when the listing names its own origin and no redirect comes', async () => {
    global.fetch = transport_make({ [LISTING]: { status: 200, body: listing_make(BYTES) }, [BYTES]: { status: 200, body: 'hello' } });
    const file: FileBytesSource | null = await filebrowserFile_get(client_make(), 41);
    expect(file?.data).toEqual({ fname: 'report.txt', fsize: 5 });
    expect(Buffer.from((await file?.getFileBlob()) as ArrayBuffer).toString()).toBe('hello');
    const streamed = (await file?.getFileStream(0)) as { data: Readable };
    const chunks: Buffer[] = [];
    for await (const chunk of streamed.data) chunks.push(Buffer.from(chunk as Uint8Array));
    expect(Buffer.concat(chunks).toString()).toBe('hello');
    expect(tokenOrigins_read()).toEqual(['https://cube']);
  });

  it('refuses a file_resource outside the API root\'s origin, and the token never goes there', async () => {
    global.fetch = transport_make({ [LISTING]: { status: 200, body: listing_make('https://elsewhere/steal') }, 'https://elsewhere/steal': { status: 200, body: 'hello' } });
    await expect((async (): Promise<unknown> => (await filebrowserFile_get(client_make(), 41))?.getFileBlob())()).rejects.toThrow('outside its own origin (https://cube)');
    expect(tokenOrigins_read()).toEqual(['https://cube']);
    expect(seen.map((one: Seen): string => one.url)).toEqual([LISTING]);
  });

  it('refuses a file_resource naming a user, and the token never goes there', async () => {
    global.fetch = transport_make({ [LISTING]: { status: 200, body: listing_make('https://mallory@cube/api/v1/files/41/') } });
    await expect((async (): Promise<unknown> => (await filebrowserFile_get(client_make(), 41))?.getFileBlob())()).rejects.toThrow('outside its own origin');
    expect(seen.map((one: Seen): string => one.url)).toEqual([LISTING]);
  });

  it('the bytes answered with a 302 to another origin are refused, and the token never goes there', async () => {
    global.fetch = transport_make({ [LISTING]: { status: 200, body: listing_make(BYTES) }, [BYTES]: { status: 302, location: 'https://elsewhere/steal' }, 'https://elsewhere/steal': { status: 200, body: 'hello' } });
    const file: FileBytesSource | null = await filebrowserFile_get(client_make(), 41);
    await expect(file?.getFileBlob()).rejects.toThrow('redirect (HTTP 302)');
    await expect(file?.getFileStream(0)).rejects.toThrow('redirect (HTTP 302)');
    expect(tokenOrigins_read()).toEqual(['https://cube']);
  });

  it('the listing answered with a 302 to another origin is refused, and the token never goes there', async () => {
    global.fetch = transport_make({ [LISTING]: { status: 302, location: 'https://elsewhere/steal' }, 'https://elsewhere/steal': { status: 200, body: listing_make(BYTES) } });
    await expect(filebrowserFile_get(client_make(), 41)).rejects.toThrow('redirect (HTTP 302)');
    expect(seen.map((one: Seen): string => one.url)).toEqual([LISTING]);
  });

  it('a refusal carries CUBE\'s status, where the file lookup reads it', async () => {
    global.fetch = transport_make({ [LISTING]: { status: 403, body: '{"detail":"no"}' } });
    await expect(filebrowserFile_get(client_make(), 41)).rejects.toMatchObject({ status: 403 });
  });
});
