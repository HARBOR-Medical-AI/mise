/**
 * @file Tests for the filebrowser cluster: browser binding, inode creation,
 * PACS file download and pipeline source file download. Connection mocked
 * at the client boundary.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import { chrisConnection } from '../src/connect/chrisConnection';
import { ChRISFileBrowser, BrowserType } from '../src/filebrowser/chrisFileBrowser';
import { ChRISinode, ChRISinode_create } from '../src/filebrowser/chrisFiles';
import { PACS_FILE_FETCH_MS, pacsFile_getBlob, pacsFile_getText } from '../src/filebrowser/chrisPACS';
import { pipelineFile_getByPath, pipelineFile_getTextByPath } from '../src/filebrowser/chrisPipeline';
import { errorStack } from '../src/error/errorStack';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;

const folder_make = (): Record<string, jest.Mock> => ({
  getFiles: jest.fn(),
  getLinkFiles: jest.fn(),
  getChildren: jest.fn(),
});

let pushSpy: jest.SpyInstance;
let errSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  pushSpy = jest.spyOn(errorStack, 'stack_push').mockImplementation(() => undefined);
  errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  pushSpy.mockRestore();
  errSpy.mockRestore();
});

describe('ChRISFileBrowser', () => {
  it.each([
    [BrowserType.Files, 'getFiles'],
    [BrowserType.Links, 'getLinkFiles'],
    [BrowserType.Dirs, 'getChildren'],
  ])('binds the %s variant', (variant: BrowserType, method: string) => {
    const browser: ChRISFileBrowser = new ChRISFileBrowser(variant, folder_make() as never);
    expect(browser.bindOp_get.status).toBe(true);
    expect(browser.bindOp_get.message).toContain(method);
    expect(browser.resource_get).not.toBeNull();
    expect(browser.fileBrowserFolder_get).not.toBeNull();
  });

  it('exposes the shared client accessor', async () => {
    mockClientGet.mockResolvedValue({ me: true });
    const browser: ChRISFileBrowser = new ChRISFileBrowser(BrowserType.Files, folder_make() as never);
    expect(await browser.client_get()).toEqual({ me: true });
  });
});

describe('ChRISinode', () => {
  it('creates an inode with all three browsers bound', async () => {
    mockClientGet.mockResolvedValue({
      getFileBrowserFolderByPath: jest.fn(async () => folder_make()),
    });
    const inode: ChRISinode = await ChRISinode.inode_create('/home/chris');
    expect(inode.path_get).toBe('/home/chris');
    expect(inode.fileBrowser_get?.bindOp_get.status).toBe(true);
    expect(inode.linkBrowser_get?.bindOp_get.status).toBe(true);
    expect(inode.dirBrowser_get?.bindOp_get.status).toBe(true);
    expect(inode.fileBrowserFolder_get).not.toBeNull();
  });

  it('throws when not connected', async () => {
    mockClientGet.mockResolvedValue(null);
    await expect(ChRISinode.inode_create('/x')).rejects.toThrow('Could not access ChRIS');
  });

  it('throws when the folder lookup fails or yields nothing', async () => {
    mockClientGet.mockResolvedValue({
      getFileBrowserFolderByPath: jest.fn(async () => { throw new Error('404'); }),
    });
    await expect(ChRISinode.inode_create('/x')).rejects.toThrow('Failed to get FileBrowserFolder');

    mockClientGet.mockResolvedValue({ getFileBrowserFolderByPath: jest.fn(async () => null) });
    await expect(ChRISinode.inode_create('/x')).rejects.toThrow('Failed to initialize');
  });

  it('ChRISinode_create wraps failures into null', async () => {
    mockClientGet.mockResolvedValue(null);
    expect(await ChRISinode_create('/x')).toBeNull();
    expect(errSpy).toHaveBeenCalled();
  });
});

/** The stand-in CUBE's fetch, while a test has one. */
let fetchSpy: jest.SpyInstance | undefined;
afterEach(() => {
  fetchSpy?.mockRestore();
  fetchSpy = undefined;
});

/**
 * Stands CUBE in at its own address: a lookup (a PACS file, a pipeline search) is
 * answered with `files`, and a file's bytes with `body`.
 *
 * @param body - The bytes, or null for CUBE answering 500.
 * @param files - The files listed, by their fields; null for CUBE answering 404.
 * @param href - Each file's `file_resource` link.
 * @returns The addresses asked.
 */
function cube_serve(body: string | null, files: Array<Record<string, unknown>> | null, href: string = 'https://cube/api/v1/files/1/f'): string[] {
  const asked: string[] = [];
  fetchSpy?.mockRestore();
  fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (input: string | URL | Request): Promise<Response> => {
    asked.push(String(input));
    if (/\/(pacs\/files\/\d+|pipelines\/sourcefiles\/search)\//.test(String(input))) {
      if (files === null) return new Response(null, { status: 404 });
      const items = files.map((fields: Record<string, unknown>) =>
        ({ data: Object.entries(fields).map(([name, value]) => ({ name, value })), links: [{ rel: 'file_resource', href }] }));
      return new Response(JSON.stringify({ collection: { items } }), { status: 200 });
    }
    return body === null ? new Response('no', { status: 500 }) : new Response(Buffer.from(body, 'binary'), { status: 200 });
  });
  return asked;
}

/** A client on CUBE's API root. */
const fileClient_make = (): Record<string, unknown> => ({ url: 'https://cube/api/v1/', auth: { token: 'T' } });

describe('pacsFile_getBlob / pacsFile_getText', () => {
  const withPacsBytes = (body: string | null): string[] => {
    mockClientGet.mockResolvedValue(fileClient_make());
    return cube_serve(body, [{ id: 1 }]);
  };

  it('preserves binary content, the file looked up at CUBE\'s own address', async () => {
    const asked: string[] = withPacsBytes('DICM\x00\x01\xff');
    const result = await pacsFile_getBlob(1);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.toString('binary')).toBe('DICM\x00\x01\xff');
    expect(asked).toEqual(['https://cube/api/v1/pacs/files/1/', 'https://cube/api/v1/files/1/f']);
  });

  it('gives CUBE ten minutes to begin sending a PACS file, not the client\'s 30 s', () => {
    expect(PACS_FILE_FETCH_MS).toBe(600_000);
  });

  it('errors on a refused read, missing files and disconnects', async () => {
    withPacsBytes(null);
    expect((await pacsFile_getBlob(1)).ok).toBe(false);

    cube_serve('x', []);
    expect((await pacsFile_getBlob(1)).ok).toBe(false);

    mockClientGet.mockResolvedValue(null);
    expect((await pacsFile_getBlob(1)).ok).toBe(false);
  });

  it('renders the bytes as UTF-8 text', async () => {
    withPacsBytes('report text');
    const result = await pacsFile_getText(1);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe('report text');
  });

  it('propagates blob failure to the text variant', async () => {
    mockClientGet.mockResolvedValue(null);
    expect((await pacsFile_getText(1)).ok).toBe(false);
  });
});

describe('pipelineFile_getByPath / pipelineFile_getTextByPath', () => {
  const withSources = (fnames: string[], href?: string): string[] => {
    mockClientGet.mockResolvedValue(fileClient_make());
    return cube_serve('yaml: content', fnames.map((fname: string) => ({ fname })), href);
  };

  it('finds the file by full fname and returns its content', async () => {
    const asked: string[] = withSources(['PIPELINES/u/other.yml', 'PIPELINES/u/target.yml']);
    const result = await pipelineFile_getByPath('/PIPELINES/u/target.yml');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.toString()).toBe('yaml: content');
    expect(asked[0]).toBe('https://cube/api/v1/pipelines/sourcefiles/search/?fname_exact=PIPELINES%2Fu%2Ftarget.yml');
  });

  it('errors when no fname matches', async () => {
    withSources(['PIPELINES/u/other.yml']);
    expect((await pipelineFile_getByPath('/PIPELINES/u/missing.yml')).ok).toBe(false);
    expect(pushSpy).toHaveBeenCalledWith('error', expect.stringContaining('not found'));
  });

  it('errors on a null list, a blank link or disconnect', async () => {
    mockClientGet.mockResolvedValue(fileClient_make());
    cube_serve('x', null);
    expect((await pipelineFile_getByPath('/x.yml')).ok).toBe(false);

    withSources(['x.yml'], '');
    expect((await pipelineFile_getByPath('x.yml')).ok).toBe(false);

    mockClientGet.mockResolvedValue(null);
    expect((await pipelineFile_getByPath('/x.yml')).ok).toBe(false);
  });

  it('returns the content as text', async () => {
    withSources(['PIPELINES/u/t.yml']);
    const result = await pipelineFile_getTextByPath('/PIPELINES/u/t.yml');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toContain('yaml');
  });
});
