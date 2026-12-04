/**
 * @file Every file cumin reads with a token goes through the one guarded
 * request (#1562): a user file, a PACS file and a pipeline's source file
 * looked up through chrisapi have their bytes read at the `file_resource`
 * link only when it is CUBE's own origin (nothing blank, no user), and no
 * redirect is followed. A file's fields stay readable when its bytes are
 * refused.
 *
 * The chrisapi stand-ins read their bytes as chrisapi does: with the token,
 * at the link CUBE named, following redirects. Code that still asked them
 * would hand the token on; the guarded read never asks them.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn(), chrisURL_get: jest.fn() },
}));

import { chrisConnection } from '../src/connect/chrisConnection';
import { sdkFile_guard, type Client } from '../src/chrisapi/adapter';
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
 * A file resource as chrisapi hands one back: its fields, its item with the
 * `file_resource` link, and chrisapi's own byte reads, which follow the
 * link anywhere with the token.
 *
 * @param href - The `file_resource` link.
 * @returns The resource.
 */
function sdkFile_make(href: unknown): Record<string, unknown> {
  const read = async (): Promise<ArrayBuffer> => (await fetch(String(href), { headers: { Authorization: 'Token TOK' } })).arrayBuffer();
  return {
    data: { id: 41, fname: 'home/ada/report.txt', fsize: 5 },
    collection: { items: [{ data: [], links: [{ rel: 'file_resource', href }] }] },
    getFileBlob: read,
    getFileStream: async (): Promise<unknown> => ({ data: Buffer.from(await read()), headers: {} }),
  };
}

/**
 * A client on the API root whose lookups find the file in one collection.
 *
 * @param found - Where the file is found, and its resource.
 * @returns The client.
 */
function client_make(found: { userFile?: object; pacsFile?: object; pipelineFile?: object }): Client {
  return {
    url: ROOT,
    auth: { token: 'TOK' },
    getUserFile: jest.fn(async () => found.userFile ?? null),
    getPACSFile: jest.fn(async () => found.pacsFile ?? null),
    getPipelineSourceFiles: jest.fn(async () => ({ getItems: (): object[] => (found.pipelineFile ? [found.pipelineFile] : []) })),
  } as unknown as Client;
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
    cube_answer({ [BYTES]: { status: 200, body: 'hello' } });
    mockClientGet.mockResolvedValue(client_make({ userFile: sdkFile_make(BYTES) }));
    expect((await new ChrisIO().file_download(41))?.toString()).toBe('hello');
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('whose link is elsewhere is refused, and the token never goes there', async () => {
    cube_answer({ [FOREIGN]: { status: 200, body: 'hello' } });
    mockClientGet.mockResolvedValue(client_make({ userFile: sdkFile_make(FOREIGN) }));
    expect(await new ChrisIO().file_download(41)).toBeNull();
    expect((await new ChrisIO().file_downloadStream(41)).ok).toBe(false);
    expect(transport.seen).toEqual([]);
    expect(said_read().join('\n')).toContain('outside its own origin (https://cube)');
  });

  it('whose bytes answer with a 302 to another origin is refused, and the token never goes there', async () => {
    cube_answer({ [BYTES]: { status: 302, location: FOREIGN }, [FOREIGN]: { status: 200, body: 'hello' } });
    mockClientGet.mockResolvedValue(client_make({ userFile: sdkFile_make(BYTES) }));
    expect(await new ChrisIO().file_download(41)).toBeNull();
    expect(transport.origins('TOK')).toEqual(['https://cube']);
    expect(said_read().join('\n')).toContain('redirect (HTTP 302)');
  });

  it('keeps its size when its bytes cannot be read', async () => {
    cube_answer({});
    mockClientGet.mockResolvedValue(client_make({ userFile: sdkFile_make(FOREIGN) }));
    expect(await new ChrisIO().file_size(41)).toBe(5);
    expect(transport.seen).toEqual([]);
  });
});

describe('a PACS file', () => {
  it('whose link is elsewhere is refused, and the token never goes there', async () => {
    cube_answer({ [FOREIGN]: { status: 200, body: 'DICM' } });
    mockClientGet.mockResolvedValue(client_make({ pacsFile: sdkFile_make(FOREIGN) }));
    expect((await pacsFile_getBlob(41)).ok).toBe(false);
    expect(transport.seen).toEqual([]);
  });

  it('whose bytes answer with a 302 to another origin is refused, and the token never goes there', async () => {
    cube_answer({ [BYTES]: { status: 302, location: FOREIGN }, [FOREIGN]: { status: 200, body: 'DICM' } });
    mockClientGet.mockResolvedValue(client_make({ pacsFile: sdkFile_make(BYTES) }));
    expect((await pacsFile_getBlob(41)).ok).toBe(false);
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('is read from CUBE when its link is CUBE\'s own', async () => {
    cube_answer({ [BYTES]: { status: 200, body: 'DICM' } });
    mockClientGet.mockResolvedValue(client_make({ pacsFile: sdkFile_make(BYTES) }));
    const read = await pacsFile_getBlob(41);
    expect(read.ok && read.value.toString()).toBe('DICM');
  });
});

describe('a pipeline\'s source file', () => {
  /**
   * A pipeline source file as chrisapi lists it.
   *
   * @param href - The `file_resource` link.
   * @returns The resource.
   */
  const pipelineFile_make = (href: string): Record<string, unknown> => ({ ...sdkFile_make(href), data: { fname: 'PIPELINES/ada/p.yml' } });

  it('whose link is elsewhere is refused, and the token never goes there', async () => {
    cube_answer({ [FOREIGN]: { status: 200, body: 'name: p' } });
    mockClientGet.mockResolvedValue(client_make({ pipelineFile: pipelineFile_make(FOREIGN) }));
    expect((await pipelineFile_getByPath('/PIPELINES/ada/p.yml')).ok).toBe(false);
    expect(transport.seen).toEqual([]);
  });

  it('whose bytes answer with a 302 to another origin is refused, and the token never goes there', async () => {
    cube_answer({ [BYTES]: { status: 302, location: FOREIGN }, [FOREIGN]: { status: 200, body: 'name: p' } });
    mockClientGet.mockResolvedValue(client_make({ pipelineFile: pipelineFile_make(BYTES) }));
    expect((await pipelineFile_getByPath('/PIPELINES/ada/p.yml')).ok).toBe(false);
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('is read from CUBE when its link is CUBE\'s own', async () => {
    cube_answer({ [BYTES]: { status: 200, body: 'name: p' } });
    mockClientGet.mockResolvedValue(client_make({ pipelineFile: pipelineFile_make(BYTES) }));
    const read = await pipelineFile_getByPath('/PIPELINES/ada/p.yml');
    expect(read.ok && read.value.toString()).toBe('name: p');
  });
});

describe('a file\'s link', () => {
  it.each([[''], ['   '], [null], [undefined], [42]])('that is blank or not text (%p) is refused, never read as the API root', async (href: unknown) => {
    cube_answer({ [ROOT]: { status: 200, body: 'the feed list' } });
    const file = sdkFile_guard(client_make({}), sdkFile_make(href));
    await expect(file.getFileBlob()).rejects.toThrow('blank or outside its own origin');
    expect(transport.seen).toEqual([]);
  });
});

describe('why a file could not be read', () => {
  it('stays the user file\'s 403 when the file browser\'s answer is a redirect not followed', async () => {
    cube_answer({ [`${ROOT}filebrowser/files/41/`]: { status: 302, location: FOREIGN } });
    const client: Client = client_make({});
    (client as unknown as { getUserFile: jest.Mock }).getUserFile.mockRejectedValue(Object.assign(new Error('403'), { response: { status: 403 } }));
    mockClientGet.mockResolvedValue(client);
    expect(await new ChrisIO().file_download(41)).toBeNull();
    expect(said_read().find((line: string): boolean => line.includes('File ID 41'))).toContain('refused access (403)');
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });

  it('names the redirect not followed when no lookup carried a status', async () => {
    cube_answer({ [`${ROOT}filebrowser/files/41/`]: { status: 302, location: FOREIGN }, [`${ROOT}userfiles/41/`]: { status: 302, location: FOREIGN } });
    mockClientGet.mockResolvedValue(client_make({}));
    expect(await new ChrisIO().file_download(41)).toBeNull();
    expect(said_read().find((line: string): boolean => line.includes('File ID 41'))).toContain('302');
    expect(transport.origins('TOK')).toEqual(['https://cube']);
  });
});
