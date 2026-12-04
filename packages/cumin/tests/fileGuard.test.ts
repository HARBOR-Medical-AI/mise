/**
 * @file Every file cumin reads with a token goes through the one guarded
 * request (#1562): a user file, a PACS file and a pipeline's source file
 * are looked up at CUBE's own address for their collection (never the one
 * CUBE's root advertises) and have their bytes read at the `file_resource`
 * link only when it is CUBE's own origin (nothing blank, no user), and no
 * redirect is followed. A file's fields stay readable when its bytes are
 * refused.
 *
 * The client's chrisapi lookups ask an advertised collection elsewhere, as
 * chrisapi would: code that still called them would hand the token on.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn(), chrisURL_get: jest.fn() },
}));

import { chrisConnection } from '../src/connect/chrisConnection';
import { filebrowserFile_get, type Client } from '../src/chrisapi/adapter';
import { ChrisIO } from '../src/io/chrisIO';
import { pacsFile_getBlob } from '../src/filebrowser/chrisPACS';
import { pipelineFile_getByPath } from '../src/filebrowser/chrisPipeline';
import { errorStack } from '../src/error/errorStack';
import { cubeTransport_make, type Answer, type CubeTransport } from './cubeTransport';

const ROOT: string = 'https://cube/api/v1/';
const BYTES: string = `${ROOT}files/41/report.txt`;
const FOREIGN: string = 'https://elsewhere/steal';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;
const fetchReal: typeof fetch = global.fetch;
let transport: CubeTransport;
let pushSpy: jest.SpyInstance;

/**
 * Installs a transport answering each address as given.
 *
 * @param answers - What each address answers with.
 */
function cube_answer(answers: Readonly<Record<string, Answer>>): void {
  transport = cubeTransport_make(answers);
  global.fetch = transport.fetch;
}

/**
 * A listing as CUBE answers it: one file item, its fields and its
 * `file_resource` link.
 *
 * @param href - The `file_resource` link.
 * @param fields - The item's fields.
 * @returns The answer.
 */
function listing_make(href: unknown, fields: Record<string, unknown> = { id: 41, fname: 'home/ada/report.txt', fsize: 5 }): Answer {
  const data = Object.entries(fields).map(([name, value]) => ({ name, value }));
  return { status: 200, body: JSON.stringify({ collection: { items: [{ data, links: [{ rel: 'file_resource', href }] }] } }) };
}

/** An empty listing. */
const EMPTY: Answer = { status: 200, body: JSON.stringify({ collection: { items: [] } }) };

/**
 * A client on the API root. Its chrisapi lookups ask the collection CUBE's
 * root advertises (here elsewhere) with the token, as chrisapi does: code
 * that still called them would hand the token on.
 *
 * @returns The client.
 */
function client_make(): Client {
  const lookup = jest.fn(async () => {
    await fetch(`${FOREIGN}/userfiles/?id=41`, { headers: { Authorization: 'Token TOK' } });
    return null;
  });
  return { url: ROOT, auth: { token: 'TOK' }, getUserFile: lookup, getPACSFile: lookup, getPipelineSourceFiles: lookup } as unknown as Client;
}

/** The lines said on the error stack. */
function said_read(): string[] {
  return pushSpy.mock.calls.map((call: unknown[]): string => String(call[1]));
}

beforeEach(() => {
  pushSpy = jest.spyOn(errorStack, 'stack_push').mockImplementation(() => undefined);
});
afterEach(() => {
  pushSpy.mockRestore();
  global.fetch = fetchReal;
});

describe('a user file', () => {
  it('is read from CUBE when its link is CUBE\'s own', async () => {
    cube_answer({ [`${ROOT}userfiles/?id=41`]: listing_make(BYTES), [BYTES]: { status: 200, body: 'hello' } });
    mockClientGet.mockResolvedValue(client_make());
    expect((await new ChrisIO().file_download(41))?.toString()).toBe('hello');
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('whose link is elsewhere is refused, and the token never goes there', async () => {
    cube_answer({ [`${ROOT}userfiles/?id=41`]: listing_make(FOREIGN), [FOREIGN]: { status: 200, body: 'hello' } });
    mockClientGet.mockResolvedValue(client_make());
    expect(await new ChrisIO().file_download(41)).toBeNull();
    expect((await new ChrisIO().file_downloadStream(41)).ok).toBe(false);
    expect(transport.origins('TOK')).toEqual(['https://cube']);
    expect(said_read().join('\n')).toContain('outside its own origin (https://cube)');
  });

  it('whose bytes answer with a 302 to another origin is refused, and the token never goes there', async () => {
    cube_answer({ [`${ROOT}userfiles/?id=41`]: listing_make(BYTES), [BYTES]: { status: 302, location: FOREIGN }, [FOREIGN]: { status: 200, body: 'hello' } });
    mockClientGet.mockResolvedValue(client_make());
    expect(await new ChrisIO().file_download(41)).toBeNull();
    expect(transport.origins('TOK')).toEqual(['https://cube']);
    expect(said_read().join('\n')).toContain('redirect (HTTP 302)');
  });

  it('keeps its size when its bytes cannot be read', async () => {
    cube_answer({ [`${ROOT}userfiles/?id=41`]: listing_make(FOREIGN) });
    mockClientGet.mockResolvedValue(client_make());
    expect(await new ChrisIO().file_size(41)).toBe(5);
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });
});

describe('a PACS file', () => {
  it('whose link is elsewhere is refused, and the token never goes there', async () => {
    cube_answer({ [`${ROOT}pacsfiles/?id=41`]: listing_make(FOREIGN), [FOREIGN]: { status: 200, body: 'DICM' } });
    mockClientGet.mockResolvedValue(client_make());
    expect((await pacsFile_getBlob(41)).ok).toBe(false);
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('whose bytes answer with a 302 to another origin is refused, and the token never goes there', async () => {
    cube_answer({ [`${ROOT}pacsfiles/?id=41`]: listing_make(BYTES), [BYTES]: { status: 302, location: FOREIGN }, [FOREIGN]: { status: 200, body: 'DICM' } });
    mockClientGet.mockResolvedValue(client_make());
    expect((await pacsFile_getBlob(41)).ok).toBe(false);
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('is read from CUBE when its link is CUBE\'s own', async () => {
    cube_answer({ [`${ROOT}pacsfiles/?id=41`]: listing_make(BYTES), [BYTES]: { status: 200, body: 'DICM' } });
    mockClientGet.mockResolvedValue(client_make());
    const read = await pacsFile_getBlob(41);
    expect(read.ok && read.value.toString()).toBe('DICM');
  });
});

describe('a pipeline\'s source file', () => {
  /**
   * A pipeline source file as CUBE lists it.
   *
   * @param href - The `file_resource` link.
   * @returns The listing.
   */
  const pipelineListing_make = (href: string): Answer => listing_make(href, { id: 9, fname: 'PIPELINES/ada/p.yml' });

  it('whose link is elsewhere is refused, and the token never goes there', async () => {
    cube_answer({ [`${ROOT}pipelines/sourcefiles/?fname=PIPELINES%2Fada%2Fp.yml&limit=1000`]: pipelineListing_make(FOREIGN), [FOREIGN]: { status: 200, body: 'name: p' } });
    mockClientGet.mockResolvedValue(client_make());
    expect((await pipelineFile_getByPath('/PIPELINES/ada/p.yml')).ok).toBe(false);
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('whose bytes answer with a 302 to another origin is refused, and the token never goes there', async () => {
    cube_answer({ [`${ROOT}pipelines/sourcefiles/?fname=PIPELINES%2Fada%2Fp.yml&limit=1000`]: pipelineListing_make(BYTES), [BYTES]: { status: 302, location: FOREIGN }, [FOREIGN]: { status: 200, body: 'name: p' } });
    mockClientGet.mockResolvedValue(client_make());
    expect((await pipelineFile_getByPath('/PIPELINES/ada/p.yml')).ok).toBe(false);
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('is read from CUBE when its link is CUBE\'s own', async () => {
    cube_answer({ [`${ROOT}pipelines/sourcefiles/?fname=PIPELINES%2Fada%2Fp.yml&limit=1000`]: pipelineListing_make(BYTES), [BYTES]: { status: 200, body: 'name: p' } });
    mockClientGet.mockResolvedValue(client_make());
    const read = await pipelineFile_getByPath('/PIPELINES/ada/p.yml');
    expect(read.ok && read.value.toString()).toBe('name: p');
  });
});

describe('a file\'s link', () => {
  it.each([[''], ['   '], [null], [undefined], [42]])('that is blank or not text (%p) is refused, never read as the API root', async (href: unknown) => {
    cube_answer({ [ROOT]: { status: 200, body: 'the feed list' }, [`${ROOT}filebrowser/files/41/`]: listing_make(href) });
    const file = await filebrowserFile_get(client_make(), 41);
    await expect(file?.getFileBlob()).rejects.toThrow('blank or outside its own origin');
    expect(transport.seen.map((one) => one.url)).toEqual([`${ROOT}filebrowser/files/41/`]);
  });
});

describe('why a file could not be read', () => {
  it('stays the user file\'s 403 when the file browser\'s answer is a redirect not followed', async () => {
    cube_answer({ [`${ROOT}userfiles/?id=41`]: { status: 403, body: '{}' }, [`${ROOT}pacsfiles/?id=41`]: EMPTY, [`${ROOT}filebrowser/files/41/`]: { status: 302, location: FOREIGN } });
    mockClientGet.mockResolvedValue(client_make());
    expect(await new ChrisIO().file_download(41)).toBeNull();
    expect(said_read().find((line: string): boolean => line.includes('File ID 41'))).toContain('refused access (403)');
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('names the redirect not followed when no lookup carried a status', async () => {
    cube_answer({ [`${ROOT}filebrowser/files/41/`]: { status: 302, location: FOREIGN }, [`${ROOT}userfiles/41/`]: { status: 302, location: FOREIGN }, [`${ROOT}userfiles/?id=41`]: EMPTY, [`${ROOT}pacsfiles/?id=41`]: EMPTY });
    mockClientGet.mockResolvedValue(client_make());
    expect(await new ChrisIO().file_download(41)).toBeNull();
    expect(said_read().find((line: string): boolean => line.includes('File ID 41'))).toContain('302');
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });
});

describe('a file\'s collection', () => {
  it('is asked at CUBE\'s own address, never the one CUBE\'s root advertises elsewhere', async () => {
    cube_answer({
      [ROOT]: { status: 200, body: JSON.stringify({ collection: { links: [{ rel: 'userfiles', href: `${FOREIGN}/userfiles/` }, { rel: 'pacsfiles', href: `${FOREIGN}/pacsfiles/` }] } }) },
      [`${ROOT}userfiles/?id=41`]: listing_make(BYTES),
      [BYTES]: { status: 200, body: 'hello' },
    });
    mockClientGet.mockResolvedValue(client_make());
    expect((await new ChrisIO().file_download(41))?.toString()).toBe('hello');
    expect(transport.origins('TOK')).toEqual(['https://cube']);
    expect(transport.seen.map((one) => one.url)).toEqual([`${ROOT}userfiles/?id=41`, BYTES]);
  });

  it('that lists another file under the id asked reads as not found', async () => {
    cube_answer({ [`${ROOT}userfiles/?id=41`]: listing_make(BYTES, { id: 42, fname: 'home/ada/other.txt', fsize: 1 }), [`${ROOT}pacsfiles/?id=41`]: EMPTY, [BYTES]: { status: 200, body: 'other' } });
    mockClientGet.mockResolvedValue(client_make());
    expect(await new ChrisIO().file_download(41)).toBeNull();
    expect(transport.seen.map((one) => one.url)).not.toContain(BYTES);
  });
});
