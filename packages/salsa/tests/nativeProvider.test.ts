/**
 * Boundary-only tests for NativeVfsProvider. The provider's real logic (item
 * mapping, sorting) runs; its
 * collaborator salsa/files (which bottoms out in cumin's network-coupled
 * embedded resource group) is stubbed. files/index has its own tests.
 */
const stackPush = jest.fn();
jest.mock('@fnndsc/cumin', () => {
  const actual = jest.requireActual<typeof import('@fnndsc/cumin')>('@fnndsc/cumin');
  return { ...actual, errorStack: { ...actual.errorStack, stack_push: stackPush } };
});

const mockListAll = jest.fn();

jest.mock('../src/files/index', () => ({
  path_isProjection: (): boolean => false,
  files_listAll: mockListAll,
  // The provider asks for the typed outcome now: an empty folder, a missing
  // one and a refusal are told apart (#462). The stub keeps answering as
  // `files_listAll` did and the shim classifies it, so the cases these tests
  // pin are unchanged.
  files_listOutcome: async (options: unknown, asset: string, path?: string) => {
    try {
      const data = await mockListAll(options, asset, path);
      if (data === null || data === undefined) return { kind: 'empty' };
      return { kind: 'listing', data };
    } catch (error: unknown) {
      return { kind: 'refused', error: error instanceof Error ? error : new Error(String(error)) };
    }
  },
}));

import { NativeVfsProvider } from '../src/vfs/providers/native';

const provider = new NativeVfsProvider();

beforeEach(() => jest.clearAllMocks());

/** files_listAll(options, assetName, path) -> route by assetName. */
function listByAsset(map: Record<string, unknown>): void {
  mockListAll.mockImplementation(async (_o: unknown, asset: string) => map[asset] ?? null);
}

describe('a listing says what it could not read', () => {
  it('names the refused sub-listing and still shows what it read', async () => {
    // The home-root shape: folders answer, files 500. Rendering the folders
    // alone as the answer is the listing lying about the store (#462).
    listByAsset({
      dirs: { tableData: [{ fname: 'sub', fsize: 0, owner_username: 'chris', creation_date: 'd1' }] },
      links: null,
    });
    mockListAll.mockImplementation(async (_o: unknown, asset: string) => {
      if (asset === 'files') throw new Error('Internal server error');
      if (asset === 'dirs') {
        return { tableData: [{ fname: 'sub', fsize: 0, owner_username: 'chris', creation_date: 'd1' }] };
      }
      return null;
    });
    const r = await provider.list('/home/chris');
    expect(r.ok).toBe(true);
    const items = r.ok ? r.value : [];
    expect(items.map((i) => i.name)).toEqual(['sub']);
    expect(stackPush).toHaveBeenCalledWith(
      'error',
      expect.stringContaining('could not read files (Internal server error)'),
    );
  });
});

describe('NativeVfsProvider.list', () => {
  it('maps dirs/files/links into VFS items and sorts by name', async () => {
    listByAsset({
      dirs: { tableData: [{ fname: 'sub', fsize: 0, owner_username: 'chris', creation_date: 'd1' }] },
      files: { tableData: [{ path: '/home/chris/a.txt', fsize: 100, owner_username: 'chris', creation_date: 'd2' }] },
      links: { tableData: [{ fname: 'ln.chrislink', path: 'target/x' }] },
    });

    const r = await provider.list('/home/chris');
    expect(r.ok).toBe(true);
    const items = r.ok ? r.value : [];

    const dir = items.find((i) => i.type === 'dir');
    const file = items.find((i) => i.type === 'file');
    const link = items.find((i) => i.type === 'link');

    expect(dir).toMatchObject({ name: 'sub', size: 0, owner: 'chris' });
    expect(file).toMatchObject({ name: 'a.txt', size: 100 }); // basename of path
    expect(link).toMatchObject({ name: 'ln', target: '/target/x' }); // .chrislink stripped, / prepended
    // sorted by name ascending
    expect(items.map((i) => i.name)).toEqual([...items.map((i) => i.name)].sort((a, b) => a.localeCompare(b)));
  });

  it('defaults missing fields and empties', async () => {
    listByAsset({
      dirs: { tableData: [{}] }, // no fname/path/size/owner/date
      files: null,
      links: null,
    });
    const r = await provider.list('');
    const item = r.ok ? r.value[0] : undefined;
    expect(item).toMatchObject({ name: '', size: 0, owner: 'unknown', date: '', target: undefined });
  });

  it('sorts by size and honours reverse', async () => {
    listByAsset({
      dirs: null,
      files: {
        tableData: [
          { fname: 'big', fsize: 30 },
          { fname: 'small', fsize: 10 },
          { fname: 'mid', fsize: 20 },
        ],
      },
      links: null,
    });
    const asc = await provider.list('/p', { sort: 'size' });
    expect(asc.ok && asc.value.map((i) => i.size)).toEqual([10, 20, 30]);

    const desc = await provider.list('/p', { sort: 'size', reverse: true });
    expect(desc.ok && desc.value.map((i) => i.size)).toEqual([30, 20, 10]);
  });

  it('skips a rejected asset request', async () => {
    mockListAll.mockImplementation(async (_o: unknown, asset: string) => {
      if (asset === 'links') throw new Error('links down');
      if (asset === 'files') return { tableData: [{ fname: 'ok.txt', fsize: 1 }] };
      return null;
    });
    const r = await provider.list('/p');
    expect(r.ok && r.value.map((i) => i.name)).toEqual(['ok.txt']);
  });

  it('returns Err when list throws synchronously', async () => {
    mockListAll.mockImplementation(() => {
      throw new Error('boom');
    });
    expect((await provider.list('/p')).ok).toBe(false);
  });
});
