/**
 * @file Whose client carries a transfer.
 *
 * The session's one file adapter (`chrisIO`) and its one connection are
 * driven as they are in use: a user connects, downloads; a second connects,
 * downloads; the first connects again, downloads. Each client the
 * connection makes is a double of the SDK's that records the file lookups
 * and the byte reads made of it. A download made after a change of user
 * must reach the client of whoever is connected then, and no other.
 */

jest.mock('../src/chrisapi/adapter', () => ({
  ...jest.requireActual('../src/chrisapi/adapter'),
  authToken_get: jest.fn(),
  client_create: jest.fn(),
  token_verify: jest.fn(),
}));
jest.mock('../src/config/config', () => ({
  config_init: jest.fn(),
  connectionConfig: {
    tokenFilepath: '/cfg/token',
    context_set: jest.fn(async () => undefined),
    chrisURL_load: jest.fn(async () => 'https://cube/api/v1/'),
  },
}));
jest.mock('../src/context/chrisContext', () => ({
  chrisContextURL_parse: jest.fn(),
  chrisContext: { current_set: jest.fn() },
  Context: { ChRISuser: 'user', ChRISURL: 'url', ChRISfolder: 'folder', ChRISfeed: 'feed', ChRISplugin: 'plugin' },
}));

import { authToken_get, client_create } from '../src/chrisapi/adapter';
import { chrisConnection } from '../src/connect/chrisConnection';
import { connectionConfig } from '../src/config/config';
import { chrisIO } from '../src/io/chrisIO';
import { IStorageProvider } from '../src/io/io';

const mockAuthToken: jest.Mock = authToken_get as unknown as jest.Mock;
const mockClientCreate: jest.Mock = client_create as unknown as jest.Mock;

/** A double of the SDK's client for one user: it records each file looked up and each read of bytes. */
interface ClientDouble {
  /** The API root the client was made with. */
  url: string;
  /** The client's token. */
  auth: { token: string };
  /** The ids of the files looked up through it. */
  looked: number[];
  /** The ids of the files whose bytes were read through it. */
  read: number[];
}

/** Every double made, by its token: the transport serves bytes as the double the token names. */
const doubles: Map<string, { who: string; double: ClientDouble }> = new Map();

/**
 * Makes a client double for a user.
 *
 * @param who - Whose client it is; the bytes it serves say so.
 * @param token - The token the client carries.
 * @returns The double.
 */
function double_make(who: string, token: string): ClientDouble {
  const looked: number[] = [];
  const read: number[] = [];
  const double: ClientDouble = {
    url: 'https://cube/api/v1/',
    auth: { token },
    looked,
    read,
  };
  doubles.set(token, { who, double });
  return double;
}

/**
 * CUBE's file lookups and bytes, served to whichever double's token asks:
 * a lookup (`userfiles/?id=N`) lists the file, its `file_resource` link on
 * CUBE's own origin.
 *
 * @param input - The address asked.
 * @param init - The request.
 * @returns The listing or the bytes, the bytes saying whom they were served to.
 */
async function bytes_serve(input: unknown, init?: RequestInit): Promise<Response> {
  const headers: Headers = new Headers(init?.headers);
  const token: string = (headers.get('Authorization') ?? '').replace(/^Token /, '');
  const asker: { who: string; double: ClientDouble } | undefined = doubles.get(token);
  const id: number = Number(/files\/(\d+)\//.exec(String(input))?.[1]);
  if (asker === undefined) return new Response('', { status: 401 });
  const lookup: RegExpExecArray | null = /userfiles\/\?id=(\d+)$/.exec(String(input));
  if (lookup !== null) {
    const asked: number = Number(lookup[1]);
    asker.double.looked.push(asked);
    const links = [{ rel: 'file_resource', href: `https://cube/api/v1/files/${String(asked)}/` }];
    return new Response(JSON.stringify({ collection: { items: [{ data: [{ name: 'id', value: asked }], links }] } }), { status: 200 });
  }
  asker.double.read.push(id);
  return new Response(`file ${String(id)} as served to ${asker.who}`, { status: 200 });
}

describe('a transfer is carried by the client of whoever is connected when it is made', () => {
  let errSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    doubles.clear();
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(bytes_serve);
    jest.clearAllMocks();
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    errSpy.mockRestore();
    logSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  it('first, then second, then first again: the last download reaches the first\'s new client, and the second\'s is asked nothing more', async () => {
    const files: Record<string, string> = {};
    const storage = {
      read: async (path: string): Promise<string> => { if (!(path in files)) throw new Error('ENOENT'); return files[path] as string; },
      write: async (path: string, data: string): Promise<void> => { files[path] = data; },
      remove: async (path: string): Promise<void> => { delete files[path]; },
    } as unknown as IStorageProvider;
    // The session's own connection and its own adapter: the instances every caller shares.
    chrisConnection.init(connectionConfig, storage);
    chrisConnection.loginProbe = async (): Promise<string | null> => null;
    const first: ClientDouble = double_make('the first', 'FIRST');
    const second: ClientDouble = double_make('the second', 'SECOND');
    const firstAgain: ClientDouble = double_make('the first, again', 'FIRST-AGAIN');
    mockClientCreate.mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValueOnce(firstAgain);
    const connect = async (user: string, token: string): Promise<void> => {
      mockAuthToken.mockResolvedValue(token);
      expect(await chrisConnection.connection_connect({ user, password: 'pw', url: 'https://cube/api/v1/' })).toBe(token);
    };

    await connect('first', 'FIRST');
    expect((await chrisIO.file_download(11))?.toString()).toBe('file 11 as served to the first');

    await connect('second', 'SECOND');
    expect((await chrisIO.file_download(22))?.toString()).toBe('file 22 as served to the second');
    const secondAsked: { looked: number[]; read: number[] } = { looked: [...second.looked], read: [...second.read] };

    await connect('first', 'FIRST-AGAIN');
    // The second's file, asked for as the first: the first's new client is the one asked.
    expect((await chrisIO.file_download(22))?.toString()).toBe('file 22 as served to the first, again');
    expect(firstAgain.looked).toEqual([22]);
    expect(firstAgain.read).toEqual([22]);
    // The second's client heard nothing after the first connected again; nor did the first's old one.
    expect({ looked: second.looked, read: second.read }).toEqual(secondAsked);
    expect(secondAsked).toEqual({ looked: [22], read: [22] });
    expect(first.looked).toEqual([11]);
    expect(first.read).toEqual([11]);
    expect(mockClientCreate.mock.calls.map((call: unknown[]): unknown => call[1])).toEqual(['FIRST', 'SECOND', 'FIRST-AGAIN']);
  });
});
