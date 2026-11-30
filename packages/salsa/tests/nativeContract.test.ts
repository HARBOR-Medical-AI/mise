/**
 * @file CUBE's native mount holds the filesystem contract.
 *
 * salsa's file functions are replaced by a CUBE held in memory that answers
 * the way CUBE does: a folder lists its folders, files and links as three
 * collections; making a folder already there is a success; a file or a
 * folder is deleted and moved by its id, a folder takes what it holds with
 * it, and whether a deleted thing is gone is asked of it by its id. The
 * native mount, unchanged, runs fond's contract over it, its writes made
 * through salsa's own proved create and replace on the bound client.
 */
import * as path from 'path';
import { VFS_CONTRACT, type VfsContractDriver, type MemorySeed, errorStack, Ok, Err, type Result } from '@fnndsc/fond';

interface CubeEntry { type: 'dir' | 'file'; id: number; content: Buffer }

/** A CUBE held in memory. */
class MockCube {
  private entries: Map<string, CubeEntry> = new Map();
  /** Files whose path a folder also holds: CUBE allows it; a disk cannot. */
  private twins: Map<string, CubeEntry> = new Map();
  private nextId: number = 1;
  /** Every delete CUBE was asked for. */
  deletes: number = 0;

  constructor(seed: MemorySeed) {
    this.entries.set('/', { type: 'dir', id: 0, content: Buffer.alloc(0) });
    for (const [where, text] of Object.entries(seed)) {
      if (text === null) this.folder_make(where);
      else this.file_put(where, Buffer.from(text, 'utf-8'));
    }
  }

  /** CUBE makes a folder and any parents, and calls a folder already there a success. */
  folder_make(where: string): void {
    let walked: string = '';
    for (const part of where.split('/').filter(Boolean)) {
      walked += `/${part}`;
      if (!this.entries.has(walked)) this.entries.set(walked, { type: 'dir', id: this.nextId++, content: Buffer.alloc(0) });
    }
  }

  file_put(where: string, content: Buffer): void {
    this.folder_make(path.posix.dirname(where));
    this.entries.set(where, { type: 'file', id: this.nextId++, content });
  }

  /** A file at a folder's own path, the way the old mkdir over a file left one. */
  twin_put(where: string, content: Buffer): void {
    this.twins.set(where, { type: 'file', id: this.nextId++, content });
  }

  twin_get(where: string): CubeEntry | undefined {
    return this.twins.get(where);
  }

  get(where: string): CubeEntry | undefined {
    return this.entries.get(where);
  }

  children(folder: string, type: 'dir' | 'file'): Array<[string, CubeEntry]> {
    const prefix: string = folder === '/' ? '/' : `${folder}/`;
    const held = ([key, entry]: [string, CubeEntry]): boolean =>
      entry.type === type && key !== folder && key.startsWith(prefix) && !key.slice(prefix.length).includes('/');
    return [...this.entries.entries(), ...this.twins.entries()].filter(held);
  }

  /** Where the entry of an id is, if any. */
  path_ofId(id: number): string | undefined {
    return [...this.entries.entries()].find(([, entry]) => entry.id === id)?.[0];
  }

  delete_byId(id: number): boolean {
    this.deletes += 1;
    const found: string | undefined = this.path_ofId(id);
    if (found === undefined) return false;
    const entry: CubeEntry = this.entries.get(found) as CubeEntry;
    if (entry.type === 'dir' && mockState.lingerReads > 0) mockState.ghosts.set(id, { reads: mockState.lingerReads });
    for (const key of [...this.entries.keys()]) {
      if (key === found || key.startsWith(`${found}/`)) this.entries.delete(key);
    }
    mockState.afterDelete?.(found);
    return true;
  }

  move(src: string, dest: string): boolean {
    if (!this.entries.has(src)) return false;
    for (const key of [...this.entries.keys()]) {
      if (key === src || key.startsWith(`${src}/`)) {
        const entry: CubeEntry = this.entries.get(key) as CubeEntry;
        this.entries.delete(key);
        this.entries.set(dest + key.slice(src.length), entry);
      }
    }
    return true;
  }
}

/**
 * CUBE accepts a folder's DELETE (202) and removes it after: a ghost is a
 * removed folder that still answers its id for so many more asks.
 */
const mockState: {
  cube: MockCube;
  ghosts: Map<number, { reads: number }>;
  lingerReads: number;
  faults: Map<string, Listing>;
  afterDelete?: (where: string) => void;
} = { cube: new MockCube({}), ghosts: new Map(), lingerReads: 0, faults: new Map() };

type Listing =
  | { kind: 'listing'; data: { tableData: Array<Record<string, unknown>>; incomplete?: { gathered: number; reason: string } } }
  | { kind: 'empty' }
  | { kind: 'missing' }
  | { kind: 'refused'; error: Error };

/** Makes one listing of one folder answer as given, whatever the folder holds. */
function mockFault_set(asset: 'dirs' | 'files' | 'links', folder: string, answer: Listing): void {
  mockState.faults.set(`${asset} ${folder}`, answer);
}

/** A listing cut short at its bound: the rows it has, and the word that there were more. */
function mockListing_cutShort(rows: Array<Record<string, unknown>>): Listing {
  return { kind: 'listing', data: { tableData: rows, incomplete: { gathered: rows.length, reason: 'stopped at 1000' } } };
}

/** CUBE's listing of one kind in a folder. */
function mockCube_list(asset: string, folder: string): Listing {
  const fault: Listing | undefined = mockState.faults.get(`${asset} ${folder}`);
  if (fault !== undefined) return fault;
  const at: CubeEntry | undefined = mockState.cube.get(folder);
  if (at === undefined || at.type !== 'dir') return { kind: 'missing' };
  if (asset === 'links') return { kind: 'empty' };
  const rows = mockState.cube.children(folder, asset === 'dirs' ? 'dir' : 'file').map(([key, entry]: [string, CubeEntry]) =>
    asset === 'dirs' ? { id: entry.id, path: key.slice(1) } : { id: entry.id, fname: key.slice(1), fsize: entry.content.length });
  return rows.length === 0 ? { kind: 'empty' } : { kind: 'listing', data: { tableData: rows } };
}

/** CUBE's file read: the bytes, or its own refusal on the stack. */
function mockCube_read(where: string): Result<Buffer> {
  const entry: CubeEntry | undefined = mockState.cube.get(where);
  if (entry === undefined || entry.type !== 'file') {
    errorStack.stack_push('error', `File not found: ${path.posix.basename(where)} in ${path.posix.dirname(where)}`);
    return Err();
  }
  return Ok(Buffer.from(entry.content));
}

/** CUBE's requests by id, on the client the proof was made with: a delete, a move, a file's and a folder's place, and whether a deleted thing still answers. */
const mockIO = {
  current_is: jest.fn(async () => true),
  folder_pathById: jest.fn(async (id: number) => Ok(mockState.cube.path_ofId(id) ?? null)),
  folder_deleteById: jest.fn(async (id: number) => Ok(mockState.cube.path_ofId(id) !== undefined && mockState.cube.delete_byId(id) ? 'accepted' : 'absent')),
  file_deleteById: jest.fn(async (id: number) => (mockState.cube.delete_byId(id) ? Ok('accepted') : Err())),
  link_deleteById: jest.fn(async () => Err()),
  holder_isGone: jest.fn(async (holder: { id: number }) => {
    const ghost: { reads: number } | undefined = mockState.ghosts.get(holder.id);
    if (ghost !== undefined && ghost.reads > 0) {
      ghost.reads -= 1;
      return Ok(false);
    }
    return Ok(mockState.cube.path_ofId(holder.id) === undefined);
  }),
  folder_moveById: jest.fn(async (id: number, proved: string, dest: string) => {
    const at: string | undefined = mockState.cube.path_ofId(id);
    if (at !== undefined && at !== proved) return Err();
    return Ok(at !== undefined && mockState.cube.move(at, dest));
  }),
  file_moveById: jest.fn(async (id: number, dest: string) => {
    const at: string | undefined = mockState.cube.path_ofId(id);
    return at !== undefined && mockState.cube.move(at, dest) ? Ok(true) : Err();
  }),
  file_locate: jest.fn(async (id: number) => Ok(mockState.cube.path_ofId(id) ?? null)),
  folder_isEmptyById: jest.fn(async (id: number) => mockCube_isEmpty(id)),
  // CUBE makes a folder and its parents, and says a folder already there is there.
  folder_create: jest.fn(async (where: string) => {
    const there: boolean = mockState.cube.get(where)?.type === 'dir';
    mockState.cube.folder_make(where);
    return Ok(there ? 'existed' : 'made');
  }),
  // An upload lands at the name asked for, and CUBE answers where it stored it.
  file_uploadReceipted: jest.fn(async (content: Blob, dir: string, name: string) => {
    const where: string = path.posix.join(dir, name);
    mockState.cube.file_put(where, Buffer.from(await content.arrayBuffer()));
    return Ok({ id: mockState.cube.get(where)?.id ?? -1, path: where });
  }),
  // A proof an act is made on finds the parent fresh: the same CUBE, its listings read whole (a refusal thrown, as the walk throws one).
  folder_openFresh: jest.fn(async (folderPath: string) => {
    const at: CubeEntry | undefined = mockState.cube.get(folderPath);
    if (at === undefined || at.type !== 'dir') return { kind: 'missing' };
    return {
      kind: 'found',
      folder: {
        id: at.id,
        listing_readWhole: async (asset: string) => {
          const listed: Listing = mockCube_list(asset, folderPath);
          if (listed.kind === 'refused') throw listed.error;
          if (listed.kind === 'missing') throw new Error(`${asset}: CUBE answered 404`);
          return listed.kind === 'listing' ? { selectedFields: [], ...listed.data } : { tableData: [], selectedFields: [] };
        },
      },
    };
  }),
};

/** CUBE's three collections of a folder, asked by its id, as cumin reads them: whole and empty, or a row, or an open question (stacked). */
function mockCube_isEmpty(id: number): Result<boolean> {
  const folder: string | undefined = mockState.cube.path_ofId(id);
  for (const [asset, word] of [['dirs', 'folders'], ['files', 'files'], ['links', 'links']] as const) {
    const listed: Listing = folder === undefined ? { kind: 'missing' } : mockCube_list(asset, folder);
    if (listed.kind === 'empty') continue;
    if (listed.kind === 'listing' && listed.data.incomplete === undefined) return Ok(false);
    const why: string = listed.kind === 'refused' ? `could not be read (${listed.error.message})` : listed.kind === 'missing' ? 'could not be read (CUBE answered 404)' : `were not all read (${listed.data.incomplete?.reason ?? ''})`;
    errorStack.stack_push('error', `Cannot tell whether folder ID ${String(id)} is empty: its ${word} ${why}`);
    return Err();
  }
  return Ok(true);
}
jest.mock('@fnndsc/cumin', () => ({ ...jest.requireActual('@fnndsc/cumin'), chrisIO: { holderClient_bind: async () => Ok(mockIO) } }));

jest.mock('../src/files/index', () => ({
  path_isProjection: (): boolean => false,
  files_listOutcome: async (_opts: unknown, asset: string, folder: string) => mockCube_list(asset, folder),
  files_listWhole: async (asset: string, folder: string) => mockCube_list(asset, folder),
  files_listAll: async (_opts: unknown, asset: string, folder: string) => {
    const listed: Listing = mockCube_list(asset, folder);
    return listed.kind === 'listing' ? listed.data : null;
  },
  fileContent_get: async (where: string) => {
    const bytes: Result<Buffer> = mockCube_read(where);
    return bytes.ok ? Ok(bytes.value.toString('utf-8')) : bytes;
  },
  fileContent_getBinary: async (where: string) => mockCube_read(where),
}));

import { NativeVfsProvider } from '../src/vfs/providers/native';

const cubeDriver: VfsContractDriver = {
  mount_make: async (seed: MemorySeed) => {
    mockState.cube = new MockCube(seed);
    mockState.ghosts = new Map();
    mockState.lingerReads = 0;
    mockState.faults = new Map();
    mockState.afterDelete = undefined;
    return new NativeVfsProvider();
  },
};

beforeEach(() => { jest.clearAllMocks(); });

describe('the filesystem contract, held by the native CUBE mount', () => {
  for (const contractCase of VFS_CONTRACT) {
    it(contractCase.name, async () => {
      await expect(contractCase.run(cubeDriver)).resolves.toBeUndefined();
    });
  }
});

describe('what the native mount says beyond an errno', () => {
  it('refuses a rename onto a file with CUBE\'s reason, never overwriting it', async () => {
    const mount = await cubeDriver.mount_make({ '/home/a.txt': 'alpha', '/home/b.txt': 'beta' });
    expect(await mount.rename!('/home/a.txt', '/home/b.txt')).toEqual({
      ok: false, errno: 'EEXIST', reason: 'Destination exists: /home/b.txt — mise cannot overwrite a file; remove it first',
    });
    expect(mockState.cube.get('/home/b.txt')?.content.toString()).toBe('beta');
  });

  it('keeps CUBE\'s own words for a file that is not there', async () => {
    const mount = await cubeDriver.mount_make({ '/home/a.txt': 'alpha' });
    expect(await mount.read!('/home/nope.txt')).toEqual({ ok: false, errno: 'ENOENT', reason: 'File not found: nope.txt in /home' });
  });

  it('removes nothing where a folder and a file share a path, since CUBE\'s delete of either damages the other', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null });
    mockState.cube.twin_put('/home/x', Buffer.from('rows', 'utf-8'));
    const refusal = { ok: false, errno: 'EPERM', reason: 'a folder and a file share /home/x, and removing either would damage the other in CUBE' };
    expect(await mount.rm!('/home/x')).toEqual(refusal);
    expect(await mount.rmdir!('/home/x')).toEqual(refusal);
    expect(await mount.rmTree!('/home/x')).toEqual(refusal);
    expect(mockState.cube.deletes).toBe(0);
    expect(mockState.cube.get('/home/x')?.type).toBe('dir');
    expect(mockState.cube.twin_get('/home/x')?.content.toString()).toBe('rows');
  });

  it('rm -r returns once CUBE has finished removing the folder, not when it accepted the removal', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null, '/home/x/a.txt': 'alpha' });
    // The folder goes on answering its id for two more asks after the DELETE.
    mockState.lingerReads = 2;
    const id: number = mockState.cube.get('/home/x')?.id ?? -1;
    expect(await mount.rmTree!('/home/x')).toEqual({ ok: true, value: true });
    expect(mockState.ghosts.get(id)?.reads).toBe(0);
    expect(mockIO.holder_isGone).toHaveBeenCalledTimes(3);
  });

  it('asks for exactly one DELETE, and answers "accepted, not confirmed", when the folder never answers gone', async () => {
    jest.useFakeTimers();
    try {
      const mount = await cubeDriver.mount_make({ '/home/x': null });
      mockState.lingerReads = Number.POSITIVE_INFINITY;
      const removal = mount.rmTree!('/home/x');
      await jest.advanceTimersByTimeAsync(20_000);
      expect(await removal).toEqual({
        ok: false, errno: 'EINPROGRESS', reason: 'CUBE accepted the removal of /home/x, and it was not seen gone within 15s (it still answers): not counted as removed',
      });
      expect(mockState.cube.deletes).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('is confirmed by the removed folder\'s own id, and leaves alone a new folder made at the name meanwhile', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null });
    const removedId: number = mockState.cube.get('/home/x')?.id ?? -1;
    mockState.afterDelete = (where: string): void => { mockState.cube.folder_make(where); };
    expect(await mount.rmTree!('/home/x')).toEqual({ ok: true, value: true });
    expect(mockIO.holder_isGone).toHaveBeenCalledWith({ kind: 'dir', id: removedId, href: null }, expect.any(AbortSignal));
    expect(mockState.cube.get('/home/x')?.id).not.toBe(removedId);
    expect(mockState.cube.deletes).toBe(1);
  });

  it('makes no folder and writes no file where the other already is', async () => {
    const mount = await cubeDriver.mount_make({ '/home/a.txt': 'alpha', '/home/d': null });
    expect(await mount.mkdir!('/home/a.txt')).toEqual({ ok: false, errno: 'EEXIST' });
    expect(await mount.mkdir!('/home/a.txt/sub')).toEqual({ ok: false, errno: 'ENOTDIR', reason: 'Cannot check /home/a.txt/sub: a file holds /home/a.txt, where a folder is needed' });
    expect(await mount.write!('/home/d', 'over')).toEqual({ ok: false, errno: 'EISDIR', reason: 'Could not write /home/d: a dir holds that path. Nothing was written.' });
    expect(mockState.cube.get('/home/a.txt')?.type).toBe('file');
    expect(mockState.cube.get('/home/d')?.type).toBe('dir');
  });

  it('says a folder read as a file is a directory, not CUBE\'s words for a missing file', async () => {
    const mount = await cubeDriver.mount_make({ '/home/docs': null });
    expect(await mount.read!('/home/docs')).toEqual({ ok: false, errno: 'EISDIR' });
    expect(await mount.readBinary!('/home/docs')).toEqual({ ok: false, errno: 'EISDIR' });
  });
});

describe('rmdir removes a folder only on proof that it is a folder, alone at its path, and empty', () => {
  const eio = (reason: string): unknown => ({ ok: false, errno: 'EIO', reason });

  it('removes a folder whose three listings all answer, and hold nothing', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null });
    expect(await mount.rmdir!('/home/x')).toEqual({ ok: true, value: true });
    expect(mockState.cube.deletes).toBe(1);
    expect(mockState.cube.get('/home/x')).toBeUndefined();
  });

  it('removes nothing when the folder holds a file', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null, '/home/x/a.txt': 'alpha' });
    expect(await mount.rmdir!('/home/x')).toEqual({ ok: false, errno: 'ENOTEMPTY' });
    expect(mockState.cube.deletes).toBe(0);
  });

  it('removes nothing when the files of the folder are refused, though its folders and links read as empty', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null, '/home/x/a.txt': 'alpha' });
    mockFault_set('files', '/home/x', { kind: 'refused', error: new Error('500 Internal Server Error') });
    expect(await mount.rmdir!('/home/x')).toEqual(eio(`Cannot tell whether folder ID ${String(mockState.cube.get('/home/x')?.id)} is empty: its files could not be read (500 Internal Server Error)`));
    expect(mockState.cube.deletes).toBe(0);
    expect(mockState.cube.get('/home/x/a.txt')?.content.toString()).toBe('alpha');
  });

  it('removes nothing when a listing of the folder was cut short, even with no row in it', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null });
    mockFault_set('files', '/home/x', mockListing_cutShort([]));
    expect(await mount.rmdir!('/home/x')).toEqual(eio(`Cannot tell whether folder ID ${String(mockState.cube.get('/home/x')?.id)} is empty: its files were not all read (stopped at 1000)`));
    expect(mockState.cube.deletes).toBe(0);
  });

  it('removes nothing when a listing of the folder could not be made at all', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null, '/home/x/a.txt': 'alpha' });
    mockFault_set('files', '/home/x', { kind: 'missing' });
    expect(await mount.rmdir!('/home/x')).toEqual(eio(`Cannot tell whether folder ID ${String(mockState.cube.get('/home/x')?.id)} is empty: its files could not be read (CUBE answered 404)`));
    expect(mockState.cube.deletes).toBe(0);
  });

  it('removes nothing when the parent\'s files were cut short, since a file of the same name may be among the unread', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null });
    mockFault_set('files', '/home', mockListing_cutShort([]));
    expect(await mount.rmdir!('/home/x')).toEqual(eio('Cannot check /home/x: the files of /home were not all read (stopped at 1000)'));
    expect(mockState.cube.deletes).toBe(0);
  });

  it('removes nothing when a listing of the parent could not be made though the parent is there', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null });
    mockFault_set('files', '/home', { kind: 'missing' });
    // The parent found fresh is there, so a listing of it that cannot be made is a refusal.
    expect(await mount.rmdir!('/home/x')).toEqual(eio('Cannot check /home/x: files: CUBE answered 404'));
    expect(mockState.cube.deletes).toBe(0);
  });

  it('removes nothing when the parent\'s listing is refused', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null });
    mockFault_set('dirs', '/home', { kind: 'refused', error: new Error('403 Forbidden') });
    expect(await mount.rmdir!('/home/x')).toEqual(eio('Cannot check /home/x: 403 Forbidden'));
    expect(mockState.cube.deletes).toBe(0);
  });

  it('says a folder that is not there is not there, when its parent is proved absent too', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null });
    expect(await mount.rmdir!('/home/gone/y')).toEqual({ ok: false, errno: 'ENOENT' });
    expect(mockState.cube.deletes).toBe(0);
  });

  it('still shows the rows it has when part of a listing fails: showing is not removing', async () => {
    const mount = await cubeDriver.mount_make({ '/home/x': null, '/home/x/sub': null, '/home/x/a.txt': 'alpha' });
    mockFault_set('files', '/home/x', { kind: 'refused', error: new Error('500 Internal Server Error') });
    const listed = await mount.list('/home/x');
    expect(listed.ok && listed.value.map((item: { name: string }): string => item.name)).toEqual(['sub']);
  });
});
