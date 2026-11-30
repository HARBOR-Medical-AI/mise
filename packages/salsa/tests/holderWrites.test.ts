/**
 * @file Every "is this name free" decides on the proof, and a copy is create-only, through real salsa paging.
 *
 * The native mount, the proofs, the strict listing, the copy's whole walk
 * and cumin's own resource walk all run; only CUBE's answers are stand-ins:
 * each listing of a folder served as real SDK pages (a `next` link, and a
 * count where a case needs one), and the requests on the bound client that
 * make, upload, move or delete. A page's `getItem` throws.
 */
const mockObjCreate = jest.fn();
/** The acts on the client a write is bound to. */
const mockIO = {
  /** The client the acts are bound to: a file's bytes are read on it. */
  client: { bound: 'the copy\'s client' },
  current_is: jest.fn(),
  folder_create: jest.fn(),
  file_uploadReceipted: jest.fn(),
  file_locate: jest.fn(),
  file_moveById: jest.fn(),
  file_deleteById: jest.fn(),
  folder_deleteById: jest.fn(),
  link_deleteById: jest.fn(),
  folder_pathById: jest.fn(),
  holder_isGone: jest.fn(),
  folder_openFresh: jest.fn(),
  folder_openById: jest.fn(),
};
const mockBind = jest.fn();
const mockDownload = jest.fn();
const mockUploadLocal = jest.fn();

jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin'),
  objContext_create: mockObjCreate,
  chrisContext: { current_get: jest.fn() },
  chrisIO: { holderClient_bind: mockBind, file_download: mockDownload, uploadLocalPath: mockUploadLocal },
}));
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: { path_isVirtual: (): boolean => false } }));

import { ChrisIO, errorStack, Ok, Err, transferPool_run, type HolderClient, type Result, type TransferPoolResult } from '@fnndsc/cumin';
import { NativeVfsProvider } from '../src/vfs/providers/native';
import { files_create, files_mkdir, files_touch, file_place } from '../src/files/create';
import { files_copy, files_copyRecursively } from '../src/files/copy';
import { files_delete, files_uploadPath } from '../src/files/index';
import { file_write } from '../src/files/replace';
import { uploadPlan_make } from '../src/files/upload';
import { uploadPlanCreateOnly_make } from '../src/files/index';
import { CubePages, type Paged, type Rows } from './support/cubePages';

/** What the case's CUBE holds, served to the memo's lookup and to a fresh one alike. */
const cube: CubePages = new CubePages();

/** Serves a case's listings, over /home and /home/ada. */
function cube_serve(named: Record<string, Paged>, missing: string[] = []): void {
  cube.serve(named, missing);
  mockObjCreate.mockImplementation(cube.context_create);
}

/** A hundred files, a full first page. */
const HUNDRED_FILES: Rows = Array.from({ length: 100 }, (_unused: unknown, index: number) => ({ id: 2000 + index, fname: `home/ada/f${index}` }));

/** A hundred folders, a full first page. */
const HUNDRED_DIRS: Rows = Array.from({ length: 100 }, (_unused: unknown, index: number) => ({ id: 1000 + index, path: `home/ada/d${index}` }));

/** Where each file is, by id: an upload puts one, a move moves one. */
let places: Map<number, string> = new Map();
/** The id the next upload is given. */
let nextId: number = 500;

/** Nothing was made, uploaded, moved or deleted. */
function nothingWritten(): void {
  for (const act of [mockIO.folder_create, mockIO.file_uploadReceipted, mockIO.file_moveById, mockIO.file_deleteById, mockIO.folder_deleteById, mockIO.link_deleteById]) {
    expect(act).not.toHaveBeenCalled();
  }
}

/** Every path the stack names, in its words. */
function stack_says(words: string): boolean {
  return errorStack.stack_getAll().some((message: { message: string }): boolean => message.message.includes(words));
}

const provider: NativeVfsProvider = new NativeVfsProvider({ timeoutMs: 40, pollMs: 10 });

beforeAll(() => {
  jest.spyOn(process.stdout, 'write').mockImplementation((): boolean => true);
  jest.spyOn(process.stderr, 'write').mockImplementation((): boolean => true);
});

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
  places = new Map();
  nextId = 500;
  cube_serve({});
  mockBind.mockResolvedValue(Ok(mockIO));
  mockIO.current_is.mockResolvedValue(true);
  mockIO.folder_openFresh.mockImplementation(cube.fresh_open);
  mockIO.folder_openById.mockImplementation(cube.byId_open);
  mockIO.folder_create.mockResolvedValue(Ok('made'));
  mockIO.file_uploadReceipted.mockImplementation(async (_content: Blob, dir: string, name: string) => {
    const id: number = nextId++;
    places.set(id, `${dir}/${name}`);
    return Ok({ id, path: `${dir}/${name}` });
  });
  mockIO.file_locate.mockImplementation(async (id: number) => Ok(places.get(id) ?? null));
  mockIO.file_moveById.mockImplementation(async (id: number, dest: string) => { places.set(id, dest); return Ok(true); });
  mockIO.file_deleteById.mockResolvedValue(Ok('accepted'));
  mockIO.folder_deleteById.mockResolvedValue(Ok('accepted'));
  mockIO.link_deleteById.mockResolvedValue(Ok('accepted'));
  mockIO.holder_isGone.mockResolvedValue(Ok(true));
  mockDownload.mockImplementation(async (id: number) => Buffer.from(`bytes of ${String(id)}`));
});

describe('a folder is made only on proof that nothing holds its name', () => {
  it('mkdir makes nothing when a later page of the parent was refused, since the name may be on it', async () => {
    // What holds /home/ada/x is on the unread page; it is no folder, so none is found there now.
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 7, fname: 'home/ada/x' }]], failAt: 1 } }, ['/home/ada/x']);
    expect(await provider.mkdir('/home/ada/x')).toMatchObject({ ok: false, errno: 'EIO' });
    expect(await provider.mkdirTree('/home/ada/x/deeper')).toMatchObject({ ok: false, errno: 'EIO' });
    expect(await files_mkdir('/home/ada/x')).toBe(false);
    nothingWritten();
  });

  it('mkdir finds a file on page two of two and makes no folder over it', async () => {
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 31, fname: 'home/ada/report.csv' }]] } }, ['/home/ada/report.csv']);
    expect(await provider.mkdir('/home/ada/report.csv')).toEqual({ ok: false, errno: 'EEXIST' });
    expect(await provider.mkdirTree('/home/ada/report.csv')).toEqual({ ok: false, errno: 'EEXIST', held: { kind: 'held', holder: 'file' } });
    expect(await provider.mkdirTree('/home/ada/report.csv/under')).toMatchObject({ ok: false, errno: 'ENOTDIR' });
    expect(await files_mkdir('/home/ada/report.csv')).toBe(false);
    expect(stack_says('File exists: a file already holds /home/ada/report.csv')).toBe(true);
    nothingWritten();
  });

  it('makes a free folder, and its missing parents, on the bound client', async () => {
    expect(await provider.mkdir('/home/ada/new')).toEqual({ ok: true, value: true });
    expect(await provider.mkdirTree('/home/ada/new2/deeper')).toEqual({ ok: true, value: true });
    expect(await files_mkdir('/home/ada/new3')).toBe(true);
    expect(mockIO.folder_create.mock.calls).toEqual([['/home/ada/new'], ['/home/ada/new2/deeper'], ['/home/ada/new3']]);
  });

  it('mkdir under a parent proved absent is ENOENT; a folder already there is EEXIST to mkdir and a success to files_mkdir', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/docs' }]] } }, ['/home/ada/nowhere']);
    expect(await provider.mkdir('/home/ada/nowhere/x')).toEqual({ ok: false, errno: 'ENOENT' });
    expect(await provider.mkdir('/home/ada/docs')).toEqual({ ok: false, errno: 'EEXIST' });
    expect(await files_mkdir('/home/ada/docs')).toBe(true);
    nothingWritten();
  });

  it('a folder that arrived between the proof and the request is EEXIST to mkdir', async () => {
    mockIO.folder_create.mockResolvedValue(Ok('existed'));
    expect(await provider.mkdir('/home/ada/raced')).toEqual({ ok: false, errno: 'EEXIST' });
  });
});

describe('a file is written only on proof of what holds its name', () => {
  it('files_create stores nothing when a later page was refused, and refuses a file on page two', async () => {
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 31, fname: 'home/ada/a.txt' }]], failAt: 1 } });
    expect(await files_create('x', '/home/ada/a.txt')).toBe(false);
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 31, fname: 'home/ada/a.txt' }]] } });
    expect(await files_create('x', '/home/ada/a.txt')).toBe(false);
    expect(stack_says('a file already holds that path')).toBe(true);
    nothingWritten();
  });

  it('plain touch leaves a file on page two as it is: no upload', async () => {
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 31, fname: 'home/ada/a.txt' }]] } });
    expect(await files_touch('/home/ada/a.txt')).toBe(true);
    expect(await provider.write('/home/ada/a.txt', '', { existing: 'keep' })).toEqual({ ok: true, value: true });
    nothingWritten();
  });

  it('plain touch writes nothing when a later page was refused: the file may be on it', async () => {
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 31, fname: 'home/ada/a.txt' }]], failAt: 1 } });
    expect(await files_touch('/home/ada/a.txt')).toBe(false);
    expect(await provider.write('/home/ada/a.txt', '', { existing: 'keep' })).toMatchObject({ ok: false, errno: 'EIO' });
    nothingWritten();
  });

  it('plain touch of a folder or of two holders is an error, and of a free name makes it empty', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }, { id: 8, path: 'home/ada/y' }]] }, 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/y' }]] } });
    expect(await provider.write('/home/ada/x', '', { existing: 'keep' })).toMatchObject({ ok: false, errno: 'EISDIR' });
    expect(await provider.write('/home/ada/y', '', { existing: 'keep' })).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(await files_touch('/home/ada/y')).toBe(false);
    nothingWritten();
    expect(await files_touch('/home/ada/new.txt')).toBe(true);
    expect(mockIO.file_uploadReceipted).toHaveBeenCalledWith(expect.any(Blob), '/home/ada', 'new.txt');
  });

  it('a write whose parent is on a refused page proves nothing: EIO, not ENOENT, and nothing is written', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [HUNDRED_DIRS, [{ id: 7, path: 'home/ada/out' }]], failAt: 1 } }, ['/home/ada/out']);
    expect(await provider.write('/home/ada/out/a.txt', 'x')).toMatchObject({ ok: false, errno: 'EIO' });
    nothingWritten();
  });
});

describe('a write bound when its content was read goes to that client, or nowhere', () => {
  it('a client changed since the read refuses the save, and nothing is asked', async () => {
    const stale: HolderClient = { ...mockIO, current_is: jest.fn(async () => false) } as unknown as HolderClient;
    expect(await file_write('/home/ada/notes.txt', new Blob(['edited']), stale)).toBe(false);
    expect(stack_says('the connection to CUBE changed after the file was read')).toBe(true);
    expect(mockBind).not.toHaveBeenCalled();
    expect(mockIO.folder_openFresh).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('the bound client, still the session\'s, makes the proof and the write', async () => {
    expect(await file_write('/home/ada/notes.txt', new Blob(['edited']), mockIO as unknown as HolderClient)).toBe(true);
    expect(mockBind).not.toHaveBeenCalled();
    expect(mockIO.file_uploadReceipted).toHaveBeenCalledWith(expect.any(Blob), '/home/ada', 'notes.txt');
  });
});

describe('a placed write (an export) proves its parent, and replaces only when forced', () => {
  it('an unforced write onto a file on page two is EEXIST, and nothing is written', async () => {
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 31, fname: 'home/ada/q.csv' }]] } });
    expect(await file_place('/home/ada/q.csv', 'a,b\n', { existing: 'refuse', parent: 'make' })).toMatchObject({ ok: false, errno: 'EEXIST' });
    nothingWritten();
  });

  it('a parent on a refused page is not taken for a missing one: no folder is made', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [HUNDRED_DIRS, [{ id: 7, path: 'home/ada/out' }]], failAt: 1 } });
    expect(await file_place('/home/ada/out/q.csv', 'a,b\n', { existing: 'refuse', parent: 'make' })).toMatchObject({ ok: false, errno: 'EIO' });
    nothingWritten();
  });

  it('a missing parent is made and said; a file is then created', async () => {
    cube_serve({}, ['/home/ada/out']);
    expect(await file_place('/home/ada/out/q.csv', 'a,b\n', { existing: 'refuse', parent: 'make' })).toEqual({ ok: true, value: { done: 'created', created: '/home/ada/out' } });
    expect(mockIO.folder_create).toHaveBeenCalledWith('/home/ada/out');
  });

  it('a forced write replaces through the proved swap: the old file deleted only once the new is at the name', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/q.csv' }]] } });
    places.set(31, '/home/ada/q.csv');
    // CUBE's listing follows the old file once it is moved aside.
    mockIO.file_moveById.mockImplementation(async (id: number, dest: string) => {
      places.set(id, dest);
      if (id === 31) cube_serve({ 'files /home/ada': { pages: [[]] } });
      return Ok(true);
    });
    expect(await file_place('/home/ada/q.csv', 'a,b\n', { existing: 'replace', parent: 'make' })).toEqual({ ok: true, value: { done: 'replaced', created: null } });
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(31);
    expect(mockIO.file_moveById.mock.invocationCallOrder.at(-1)).toBeLessThan(mockIO.file_deleteById.mock.invocationCallOrder[0] ?? 0);
    expect(places.get(500)).toBe('/home/ada/q.csv');
  });
});

describe('a copy reads its source whole, and writes create-only', () => {
  /** A source folder with a file, a link and a folder holding a file; the destination holds a copy's folder with one child already there. */
  function copyCase_serve(destHeld: Rows = []): void {
    cube_serve({
      'files /home/ada/src': { pages: [[{ id: 41, fname: 'home/ada/src/a.txt' }, { id: 42, fname: 'home/ada/src/b.txt' }]] },
      'links /home/ada/src': { pages: [[{ id: 5, fname: 'home/ada/src/l.chrislink' }]] },
      'dirs /home/ada/src': { pages: [[{ id: 70, path: 'home/ada/src/sub' }]] },
      'files /home/ada/src/sub': { pages: [[{ id: 43, fname: 'home/ada/src/sub/c.txt' }]] },
      'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }, { id: 80, path: 'home/ada/dst' }]] },
      'files /home/ada/dst': { pages: [destHeld] },
    });
  }

  it('a refused later page of the source fails the copy before anything is written', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }]] },
      'files /home/ada/src': { pages: [HUNDRED_FILES.map((row) => ({ ...row, fname: String(row.fname).replace('home/ada/', 'home/ada/src/') })), [{ id: 41, fname: 'home/ada/src/z.txt' }]], failAt: 1 },
    });
    expect(await files_copyRecursively('/home/ada/src', '/home/ada/dst')).toBe(false);
    expect(await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true })).toMatchObject({ ok: false });
    nothingWritten();
    expect(mockDownload).not.toHaveBeenCalled();
  });

  it('a child already held in the destination is refused and said: no upload, move or delete for it; the rest is copied by the walk\'s ids', async () => {
    copyCase_serve([{ id: 99, fname: 'home/ada/dst/a.txt' }]);
    expect(await files_copyRecursively('/home/ada/src', '/home/ada/dst')).toBe(false);
    const uploaded: string[] = mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`);
    expect(uploaded).toEqual(['/home/ada/dst/b.txt', '/home/ada/dst/sub/c.txt']);
    expect(mockDownload.mock.calls).toEqual([[42, mockIO.client], [43, mockIO.client]]);
    expect(mockIO.folder_create.mock.calls).toEqual([['/home/ada/dst/sub']]);
    expect(mockIO.file_moveById).not.toHaveBeenCalled();
    expect(mockIO.file_deleteById).not.toHaveBeenCalled();
  });

  it('a link in the source is listed and said, never silently left out: the copy is not complete', async () => {
    copyCase_serve();
    expect(await files_copyRecursively('/home/ada/src', '/home/ada/dst')).toBe(false);
    expect(mockIO.file_uploadReceipted).toHaveBeenCalledTimes(3);
  });

  it('a held destination folder takes what the source holds below it along: nothing is copied into it', async () => {
    copyCase_serve();
    cube.answers['dirs /home/ada/dst'] = { pages: [[{ id: 81, path: 'home/ada/dst/sub' }]] };
    cube.answers['links /home/ada/src'] = { pages: [[]] };
    expect(await files_copyRecursively('/home/ada/src', '/home/ada/dst')).toBe(false);
    expect(mockIO.folder_create).not.toHaveBeenCalled();
    expect(mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => call[2])).toEqual(['a.txt', 'b.txt']);
  });

  it('one file is copied create-only: a file at the destination is EEXIST and nothing is uploaded', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 41, fname: 'home/ada/a.txt' }, { id: 42, fname: 'home/ada/b.txt' }]] } });
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/b.txt', {})).toEqual({ ok: false, errno: 'EEXIST', reason: 'Destination exists: /home/ada/b.txt — mise cannot overwrite a file; remove it first' });
    expect(await files_copy('/home/ada/a.txt', '/home/ada/b.txt')).toBe(false);
    nothingWritten();
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/c.txt', {})).toEqual({ ok: true, value: true });
    expect(await files_copy('/home/ada/a.txt', '/home/ada/d.txt')).toBe(true);
    // Every read of the bytes is on the client the copy is bound to.
    expect(mockDownload.mock.calls.length).toBeGreaterThan(0);
    expect(mockDownload.mock.calls.every((call: unknown[]) => call[0] === 41 && call[1] === mockIO.client)).toBe(true);
  });

  it('the source is walked by the id proved now, not the folder the memo named at its path: folder 8 replaced 7, and its file is copied', async () => {
    // The memo is warm with folder 7 at /home/ada/src, which held nothing; folder 8 is there now, holding report.txt.
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/src' }]] },
      'files /home/ada/src': { pages: [[]] },
      'files #8': { pages: [[{ id: 41, fname: 'home/ada/src/report.txt' }]] },
    });
    expect(await files_copyRecursively('/home/ada/src', '/home/ada/dst')).toBe(true);
    expect(await provider.cp('/home/ada/src', '/home/ada/dst2', { recursive: true })).toEqual({ ok: true, value: true });
    expect(mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`)).toEqual(['/home/ada/dst/report.txt', '/home/ada/dst2/report.txt']);
    expect(mockIO.folder_openById.mock.calls).toEqual([[8], [8]]);
    // The bytes are read by the walk's id, on the client the copy is bound to.
    expect(mockDownload.mock.calls).toEqual([[41, mockIO.client], [41, mockIO.client]]);
  });

  it('a source that is not one folder now is not walked: twins at its path copy nothing', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/src' }]] }, 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/src' }]] } });
    expect(await files_copyRecursively('/home/ada/src', '/home/ada/dst')).toBe(false);
    expect(mockIO.folder_openById).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('a source row named in another folder is never the source: the proof fails and nothing is copied', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 41, fname: 'home/bob/a.txt' }]] } });
    expect(await files_copy('/home/ada/a.txt', '/home/ada/c.txt')).toBe(false);
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/c.txt', {})).toMatchObject({ ok: false, errno: 'EIO' });
    expect(mockDownload).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('a folder is copied only when asked to be, and a link is not copied', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] }, 'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/l.chrislink' }]] } });
    expect(await provider.cp('/home/ada/x', '/home/ada/y', {})).toMatchObject({ ok: false, errno: 'EISDIR' });
    expect(await provider.cp('/home/ada/l', '/home/ada/y', {})).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(await provider.cp('/home/ada/none', '/home/ada/y', {})).toMatchObject({ ok: false, errno: 'ENOENT' });
    nothingWritten();
  });
});

describe('a delete by id is asked of the id, never looked up in a loaded page', () => {
  it('a folder by its id, confirmed gone by its id', async () => {
    expect(await files_delete(7, 'dirs')).toBe(true);
    expect(mockIO.folder_deleteById).toHaveBeenCalledWith(7, null);
    expect(mockIO.holder_isGone).toHaveBeenCalledWith({ kind: 'dir', id: 7, href: null }, expect.any(AbortSignal));
    expect(mockObjCreate).not.toHaveBeenCalled();
  });

  it('a removal refused or not seen done is false, and says why', async () => {
    mockIO.link_deleteById.mockResolvedValue(Err());
    expect(await files_delete(5, 'links')).toBe(false);
    expect(await files_delete(5, 'tags')).toBe(false);
    expect(stack_says('Unsupported asset type: tags')).toBe(true);
  });
});

describe('the native mount proves what holds a path fresh, as the act it decides will', () => {
  it('answers from the folder found now, not from the memo of lookups', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    // Found now, the parent is another folder, and it holds nothing.
    mockIO.folder_openFresh.mockImplementation(async () => ({ kind: 'found', folder: { id: 901, listing_readWhole: async () => ({ tableData: [], selectedFields: [] }) } }));
    expect(await provider.holder_prove('/home/ada/a.txt')).toEqual({ ok: true, value: { kind: 'absent' } });
    expect(await provider.absence_prove('/home/ada/a.txt')).toBe(true);
    expect(mockIO.folder_openFresh).toHaveBeenCalledWith('/home/ada');
  });
});

describe('the client a save goes to is bound when its content is read', () => {
  it('binds the session\'s client, or none when there is no connection (said at the write)', async () => {
    const { fileWrite_bind } = await import('../src/files/replace');
    expect(await fileWrite_bind()).toBe(mockIO);
    mockBind.mockResolvedValueOnce(Err());
    expect(await fileWrite_bind()).toBeNull();
  });

  it('a bind that failed at the read refuses the save: it is never bound later, to whatever connection there is then', async () => {
    expect(await file_write('/home/ada/notes.txt', new Blob(['edited']), null)).toBe(false);
    expect(stack_says('there was no connection to CUBE when the file was read')).toBe(true);
    expect(mockBind).not.toHaveBeenCalled();
    nothingWritten();
  });
});

describe('mkdir -p proves every folder on the way, and says what holds a path already held', () => {
  /** A folder and a file both named `pair` in /home/ada. */
  const PAIR: Record<string, Paged> = { 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/pair' }]] }, 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/pair' }]] } };

  it('a folder and a file sharing a name on the way: no folder is made under it', async () => {
    cube_serve(PAIR);
    expect(await provider.mkdirTree('/home/ada/pair/child')).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(await provider.mkdirTree('/home/ada/pair/child/deeper')).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(await files_mkdir('/home/ada/pair/child')).toBe(false);
    expect(stack_says('a folder and a file share /home/ada/pair')).toBe(true);
    nothingWritten();
  });

  it('a file on the way is ENOTDIR, wherever it stands above the missing folders', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/f' }]] } }, ['/home/ada/f', '/home/ada/f/x']);
    expect(await provider.mkdirTree('/home/ada/f/x/y')).toMatchObject({ ok: false, errno: 'ENOTDIR' });
    nothingWritten();
  });

  it('a path already held is EEXIST carrying the proof: twins, one folder, or something CUBE says arrived', async () => {
    cube_serve(PAIR);
    expect(await provider.mkdirTree('/home/ada/pair')).toEqual({ ok: false, errno: 'EEXIST', held: { kind: 'ambiguous', holders: ['dir', 'file'] } });
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/docs' }]] } });
    expect(await provider.mkdirTree('/home/ada/docs')).toEqual({ ok: false, errno: 'EEXIST', held: { kind: 'held', holder: 'dir' } });
    nothingWritten();
    mockIO.folder_create.mockResolvedValue(Ok('existed'));
    expect(await provider.mkdirTree('/home/ada/raced')).toEqual({ ok: false, errno: 'EEXIST', held: null });
  });
});

describe('an upload stores each file on proof of what holds its name', () => {
  /** /home/ada/study (a folder holding a.txt) and /home/ada/x.txt. */
  function uploadCase_serve(): void {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/study' }]] },
      'files /home/ada/study': { pages: [[{ id: 31, fname: 'home/ada/study/a.txt' }]] },
      'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 32, fname: 'home/ada/x.txt' }]] },
    }, ['/home/ada/fresh']);
    places.set(31, '/home/ada/study/a.txt');
    places.set(32, '/home/ada/x.txt');
  }

  it('a held name outside a merge refuses that file and says so: nothing is posted for it', async () => {
    uploadCase_serve();
    const plan = await uploadPlan_make([], async (): Promise<void> => undefined);
    await expect(plan.file_store('/home/ada/x.txt', new Blob(['x']))).rejects.toThrow('Not uploaded: a file already holds /home/ada/x.txt; nothing was written onto it');
    expect(mockIO.file_uploadReceipted).not.toHaveBeenCalled();
    await plan.file_store('/home/ada/y.txt', new Blob(['y']));
    await plan.file_store('/home/ada/fresh/z.txt', new Blob(['z']));
    expect(mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`)).toEqual(['/home/ada/y.txt', '/home/ada/fresh/z.txt']);
  });

  it('a folder there is asked about before anything is sent; a "no" sends nothing', async () => {
    uploadCase_serve();
    const confirm = jest.fn(async (): Promise<void> => { throw new Error('Operation cancelled by user.'); });
    await expect(uploadPlan_make(['/home/ada/study'], confirm)).rejects.toThrow('Operation cancelled by user.');
    expect(confirm).toHaveBeenCalledWith("Target '/home/ada/study' already exists in ChRIS. Merge/overwrite? (y/N)");
    await expect(uploadPlan_make(['/home/ada/x.txt'], confirm)).rejects.toThrow("A file already holds '/home/ada/x.txt' in ChRIS");
    nothingWritten();
  });

  it('inside a folder the operator agreed to merge into, a file there is replaced through the proved swap', async () => {
    uploadCase_serve();
    mockIO.file_moveById.mockImplementation(async (id: number, dest: string) => {
      places.set(id, dest);
      if (id === 31) cube.answers['files /home/ada/study'] = { pages: [[]] };
      return Ok(true);
    });
    const plan = await uploadPlan_make(['/home/ada/study'], async (): Promise<void> => undefined);
    await plan.file_store('/home/ada/study/a.txt', new Blob(['new']));
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(31);
    expect(places.get(500)).toBe('/home/ada/study/a.txt');
  });
});

describe('a forced upload replaces a name one file holds, and only that', () => {
  it('a forced upload of one file onto a name one file holds replaces it through the proved swap', async () => {
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 32, fname: 'home/ada/x.txt' }]] } });
    places.set(32, '/home/ada/x.txt');
    mockIO.file_moveById.mockImplementation(async (id: number, dest: string) => {
      places.set(id, dest);
      if (id === 32) cube.answers['files /home/ada'] = { pages: [HUNDRED_FILES] };
      return Ok(true);
    });
    await (await uploadPlan_make([], null)).file_store('/home/ada/x.txt', new Blob(['x']));
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(32);
    expect(places.get(500)).toBe('/home/ada/x.txt');
  });

  it('a folder, twins or a link at the name still refuse a forced upload: nothing is posted', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/study' }, { id: 81, path: 'home/ada/twin' }]] },
      'files /home/ada': { pages: [[{ id: 33, fname: 'home/ada/twin' }]] },
      'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/l.chrislink' }]] },
    });
    const plan = await uploadPlan_make([], null);
    for (const held of ['/home/ada/study', '/home/ada/twin', '/home/ada/l']) await expect(plan.file_store(held, new Blob(['y']))).rejects.toThrow('Not uploaded');
    nothingWritten();
  });
});

describe('an upload tries a file again only when nothing was asked of CUBE that could change anything', () => {
  it.each([
    ['answers nothing', async (): Promise<Result<string | null>> => Err()],
    ['throws', async (): Promise<Result<string | null>> => { throw new Error('socket hang up'); }],
  ])('a replacement that reached its name but was not seen there (the look %s) is not tried again: one staging upload, and the error names where the original is', async (_how: string, look: () => Promise<Result<string | null>>) => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/study' }]] }, 'files /home/ada/study': { pages: [[{ id: 31, fname: 'home/ada/study/a.txt' }]] } });
    places.set(31, '/home/ada/study/a.txt');
    let unseen: boolean = true;
    mockIO.file_moveById.mockImplementation(async (id: number, dest: string) => {
      places.set(id, dest);
      if (id === 31) cube.answers['files /home/ada/study'] = { pages: [[]] };
      return Ok(true);
    });
    // The look that would confirm the replacement at its name fails once.
    mockIO.file_locate.mockImplementation(async (id: number) => {
      if (id === 500 && places.get(500) === '/home/ada/study/a.txt' && unseen) {
        unseen = false;
        return look();
      }
      return Ok(places.get(id) ?? null);
    });
    const plan = await uploadPlan_make(['/home/ada/study'], async (): Promise<void> => undefined);
    const result: TransferPoolResult<string, void> = await transferPool_run(['/home/ada/study/a.txt'], (target: string): Promise<void> => plan.file_store(target, new Blob(['new'])), { jobs: 1 });
    const aside: string = String(mockIO.file_moveById.mock.calls[0]?.[1]);
    expect(aside).toMatch(/^\/home\/ada\/study\/\.a\.txt\.mise-old-/);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.attempts).toBe(1);
    expect(result.failed[0]?.reason).toContain(`The old content is at ${aside}`);
    expect(mockIO.file_uploadReceipted).toHaveBeenCalledTimes(1);
    expect(mockIO.file_deleteById).not.toHaveBeenCalled();
  });

  it('a failure before any such request (a folder CUBE would not show) is tried again', async () => {
    mockIO.folder_openFresh.mockResolvedValueOnce({ kind: 'refused', reason: 'CUBE answered 503 when asked for the folder at /home' });
    const plan = await uploadPlan_make([], async (): Promise<void> => undefined);
    const result: TransferPoolResult<string, void> = await transferPool_run(['/home/ada/new.txt'], (target: string): Promise<void> => plan.file_store(target, new Blob(['n'])), { jobs: 1 });
    expect(result.done).toHaveLength(1);
    expect(mockIO.file_uploadReceipted).toHaveBeenCalledTimes(1);
  });

  it('an upload that failed before its POST left is tried again; one whose POST left is not', async () => {
    const plan = await uploadPlanCreateOnly_make();
    const store = (target: string): Promise<void> => plan.file_store(target, new Blob(['n']));
    mockIO.file_uploadReceipted.mockResolvedValueOnce(Err());
    expect((await transferPool_run(['/home/ada/new.txt'], store, { jobs: 1 })).done).toHaveLength(1);
    expect(mockIO.file_uploadReceipted).toHaveBeenCalledTimes(2);
    mockIO.file_uploadReceipted.mockImplementationOnce(async (_content: Blob, _dir: string, _name: string, sent: () => void) => { sent(); return Err(); });
    const left: TransferPoolResult<string, void> = await transferPool_run(['/home/ada/other.txt'], store, { jobs: 1 });
    expect(left.failed.map((failed: { attempts: number }) => failed.attempts)).toEqual([1]);
    expect(mockIO.file_uploadReceipted).toHaveBeenCalledTimes(3);
  });
});

describe('the legacy upload word stores each file through the proved, create-only plan', () => {
  /** A machine's files, walked by cumin's own legacy walk: a folder by its entries, a file by its text. */
  function localDisk_serve(tree: Record<string, string[] | string>): void {
    const local: ChrisIO = new ChrisIO();
    local.storageProvider_set({
      isDirectory: async (where: string): Promise<boolean> => Array.isArray(tree[where]),
      readdir: async (where: string): Promise<string[]> => {
        const entries: string[] | string | undefined = tree[where];
        return Array.isArray(entries) ? entries : [];
      },
      readBinary: async (where: string): Promise<ArrayBuffer> => new TextEncoder().encode(String(tree[where])).buffer,
      join: (left: string, right: string): string => `${left}/${right}`,
      basename: (where: string): string => where.split('/').pop() ?? '',
    } as never);
    mockUploadLocal.mockImplementation((...args: Parameters<ChrisIO['uploadLocalPath']>) => local.uploadLocalPath(...args));
  }

  it('chefs upload: a held name (on page two) refuses that file and nothing is posted onto it; a free name is created', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/study' }]] },
      'files /home/ada/study': { pages: [[{ id: 31, fname: 'home/ada/study/a.txt' }]] },
      'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 32, fname: 'home/ada/x.txt' }]] },
    });
    localDisk_serve({ '/local/study': ['a.txt', 'b.txt', 'series'], '/local/study/a.txt': 'new a', '/local/study/b.txt': 'b', '/local/study/series': ['c.txt'], '/local/study/series/c.txt': 'c', '/local/x.txt': 'x' });
    expect(await files_uploadPath('/local/x.txt', '/home/ada/x.txt')).toBe(false);
    expect(stack_says('Not uploaded: a file already holds /home/ada/x.txt')).toBe(true);
    expect(await files_uploadPath('/local/study', '/home/ada')).toBe(false);
    expect(mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`)).toEqual(['/home/ada/study/b.txt', '/home/ada/study/series/c.txt']);
    expect(mockIO.file_moveById).not.toHaveBeenCalled();
    expect(mockIO.file_deleteById).not.toHaveBeenCalled();
  });

  it('path upload\'s plan asks nothing and replaces nothing: a name one file holds refuses that file, a free one is created', async () => {
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 32, fname: 'home/ada/x.txt' }]] } });
    const plan = await uploadPlanCreateOnly_make();
    await expect(plan.file_store('/home/ada/x.txt', new Blob(['x']))).rejects.toThrow('Not uploaded: a file already holds /home/ada/x.txt; nothing was written onto it');
    await plan.file_store('/home/ada/y.txt', new Blob(['y']));
    expect(mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`)).toEqual(['/home/ada/y.txt']);
    expect(mockIO.file_moveById).not.toHaveBeenCalled();
  });

  it('a target written without its leading slash is read from the root: stored at its name, never taken for a collision with itself', async () => {
    mockIO.file_uploadReceipted.mockImplementation(async (_content: Blob, dir: string, name: string) => {
      const id: number = nextId++;
      places.set(id, `/${dir.replace(/^\//, '')}/${name}`);
      return Ok({ id, path: places.get(id) });
    });
    await (await uploadPlanCreateOnly_make()).file_store('home/ada/y.txt', new Blob(['y']));
    expect(mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`)).toEqual(['/home/ada/y.txt']);
    expect(mockIO.file_moveById).not.toHaveBeenCalled();
    expect(mockIO.file_deleteById).not.toHaveBeenCalled();
  });

  it('with no connection nothing is walked, and it says so', async () => {
    mockBind.mockResolvedValueOnce(Err());
    expect(await files_uploadPath('/local/x.txt', '/home/ada/x.txt')).toBe(false);
    expect(stack_says('There is no connection to CUBE')).toBe(true);
    expect(mockUploadLocal).not.toHaveBeenCalled();
  });
});

describe('mkdir -p proves the whole way up, past the first folder there', () => {
  it('a folder at /home/ada/pair/child under a folder and a file both at /home/ada/pair: nothing is made below it', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/pair' }]] },
      'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/pair' }]] },
      'dirs /home/ada/pair': { pages: [[{ id: 9, path: 'home/ada/pair/child' }]] },
    });
    expect(await provider.mkdirTree('/home/ada/pair/child/new')).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(await provider.mkdirTree('/home/ada/pair/child/new/deeper')).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(await files_mkdir('/home/ada/pair/child/new')).toBe(false);
    expect(await file_place('/home/ada/pair/child/new/q.csv', 'a,b\n', { existing: 'refuse', parent: 'make' })).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(stack_says('a folder and a file share /home/ada/pair')).toBe(true);
    nothingWritten();
  });
});

describe('a folder already there is taken as one only on a way proved whole', () => {
  it('a folder at /home/ada/pair/child under a folder and a file both at /home/ada/pair: not accepted, and nothing is written into it', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/pair' }]] },
      'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/pair' }]] },
      'dirs /home/ada/pair': { pages: [[{ id: 9, path: 'home/ada/pair/child' }]] },
    });
    expect(await files_mkdir('/home/ada/pair/child')).toBe(false);
    expect(await file_place('/home/ada/pair/child/q.csv', 'a,b\n', { existing: 'refuse', parent: 'make' })).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(await file_place('/home/ada/pair/child/q.csv', 'a,b\n', { existing: 'refuse', parent: 'require' })).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(await provider.mkdir('/home/ada/pair/child/new')).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(stack_says('a folder and a file share /home/ada/pair')).toBe(true);
    nothingWritten();
  });
});

describe('an upload tells holders apart as every proof does', () => {
  it('a file row listed twice is one file, replaced in a merge; two folders at the target are refused, never merged into', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/study' }, { id: 81, path: 'home/ada/twins' }, { id: 82, path: 'home/ada/twins' }]] },
      'files /home/ada/study': { pages: [[{ id: 31, fname: 'home/ada/study/a.txt' }, { id: 31, fname: 'home/ada/study/a.txt' }]] },
    });
    places.set(31, '/home/ada/study/a.txt');
    mockIO.file_moveById.mockImplementation(async (id: number, dest: string) => {
      places.set(id, dest);
      if (id === 31) cube.answers['files /home/ada/study'] = { pages: [[]] };
      return Ok(true);
    });
    const confirm = jest.fn(async (): Promise<void> => undefined);
    await expect(uploadPlan_make(['/home/ada/twins'], confirm)).rejects.toThrow("Cannot upload into '/home/ada/twins': 2 folders share it");
    expect(confirm).not.toHaveBeenCalled();
    await (await uploadPlan_make(['/home/ada/study'], confirm)).file_store('/home/ada/study/a.txt', new Blob(['new']));
    expect(places.get(500)).toBe('/home/ada/study/a.txt');
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(31);
  });
});

describe('a folder whose making CUBE did not answer, though one is there after, is present with its maker unknown', () => {
  /** Every warning and error the copy wrote. */
  function copySaid(): string {
    return jest.mocked(process.stderr.write).mock.calls.map((call: unknown[]) => String(call[0])).join('');
  }

  it('a copy takes it as held: nothing is copied into it, and it says so', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }]] },
      'files /home/ada/src': { pages: [[{ id: 41, fname: 'home/ada/src/a.txt' }]] },
      'dirs /home/ada/src': { pages: [[{ id: 70, path: 'home/ada/src/sub' }]] },
      'files /home/ada/src/sub': { pages: [[{ id: 43, fname: 'home/ada/src/sub/c.txt' }]] },
    });
    mockIO.folder_create.mockImplementation(async (where: string) => Ok(where === '/home/ada/dst/sub' ? 'present' : 'made'));
    expect(await files_copyRecursively('/home/ada/src', '/home/ada/dst')).toBe(false);
    expect(mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`)).toEqual(['/home/ada/dst/a.txt']);
    expect(copySaid()).toContain('/home/ada/dst/sub: CUBE did not answer the request to make it');
  });

  it('a copy whose destination folder is so: nothing is copied at all', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }]] }, 'files /home/ada/src': { pages: [[{ id: 41, fname: 'home/ada/src/a.txt' }]] } });
    mockIO.folder_create.mockResolvedValue(Ok('present'));
    expect(await files_copyRecursively('/home/ada/src', '/home/ada/dst')).toBe(false);
    expect(mockIO.file_uploadReceipted).not.toHaveBeenCalled();
    expect(stack_says('copy: /home/ada/dst: CUBE did not answer the request to make it')).toBe(true);
  });

  it('mkdir says the folder is there and that who made it is not known', async () => {
    mockIO.folder_create.mockResolvedValue(Ok('present'));
    expect(await provider.mkdir('/home/ada/new')).toEqual({ ok: true, value: true, present: true });
    expect(await files_mkdir('/home/ada/new2')).toBe(true);
    expect(await file_place('/home/ada/out/q.csv', 'a,b\n', { existing: 'refuse', parent: 'make' })).toEqual({ ok: true, value: { done: 'created', created: null } });
    expect(stack_says('/home/ada/new is there now, but CUBE did not answer the request to make it: whether this made it or found it there is not known')).toBe(true);
  });
});

describe('a copy settles each source folder\'s names before it writes', () => {
  it('a holder listed twice is one; a name distinct holders share is refused and said, and nothing is written for it or below it', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }]] },
      'files /home/ada/src': { pages: [[
        { id: 41, fname: 'home/ada/src/f.txt' }, { id: 43, fname: 'home/ada/src/g.txt' },
        { id: 42, fname: 'home/ada/src/f.txt' }, { id: 43, fname: 'home/ada/src/g.txt' }, { id: 44, fname: 'home/ada/src/h' },
      ]] },
      'dirs /home/ada/src': { pages: [[{ id: 70, path: 'home/ada/src/h' }]] },
      'files /home/ada/src/h': { pages: [[{ id: 45, fname: 'home/ada/src/h/c.txt' }]] },
    });
    expect(await files_copyRecursively('/home/ada/src', '/home/ada/dst')).toBe(false);
    expect(mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`)).toEqual(['/home/ada/dst/g.txt']);
    expect(mockDownload.mock.calls).toEqual([[43, mockIO.client]]);
    expect(mockIO.folder_create.mock.calls).toEqual([['/home/ada/dst']]);
    const said: string = jest.mocked(process.stderr.write).mock.calls.map((call: unknown[]) => String(call[0])).join('');
    expect(said).toContain('2 files share /home/ada/src/f.txt: nothing is copied for that name');
    expect(said).toContain('share /home/ada/src/h: nothing is copied for that name');
  });
});
