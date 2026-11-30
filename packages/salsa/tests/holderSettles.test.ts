/**
 * @file A write says what it came to: a rewrite's copies named when a proof throws, a cleanup not confirmed kept apart from the write, a folder there with its maker unknown never "made", `-p` over a held path only on a proved way, a merge scope read as the files are, and a local folder read as written, named by its path resolved (contents only when written with `.` last).
 *
 * salsa's proofs, the proved swap, the folder post and the upload plan all
 * run, through cumin's own resource walk; only CUBE's answers are stand-ins:
 * each listing of a folder served as real SDK pages, and the requests on the
 * bound client that make, upload, move or delete.
 */
/** The acts on the client a write is bound to. */
const mockIO = {
  current_is: jest.fn(),
  folder_create: jest.fn(),
  file_uploadReceipted: jest.fn(),
  file_locate: jest.fn(),
  file_moveById: jest.fn(),
  file_deleteById: jest.fn(),
  folder_openFresh: jest.fn(),
};
const mockBind = jest.fn();
const mockUploadLocal = jest.fn();

jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin'),
  chrisIO: { holderClient_bind: mockBind, uploadLocalPath: mockUploadLocal },
}));

import * as path from 'path';

import { ChrisIO, errorStack, Ok, type FolderOpening, type HolderClient } from '@fnndsc/cumin';
import { path_mkdir, path_mkdirTree } from '../src/files/create';
import { file_replace } from '../src/files/replace';
import { files_uploadPath, uploadPlan_make } from '../src/files/upload';
import { CubePages } from './support/cubePages';

/** What the case's CUBE holds, found fresh by every proof. */
const cube: CubePages = new CubePages();

/** Where each file is, by id: an upload puts one, a move moves one. */
let places: Map<number, string> = new Map();

/** The id the next upload is given. */
let nextId: number = 500;

/** The client the acts are bound to, as a write takes it. */
const acts: HolderClient = mockIO as unknown as HolderClient;

/** Whether the stack holds a message with these words. */
function stack_says(words: string): boolean {
  return errorStack.stack_getAll().some((message: { message: string }): boolean => message.message.includes(words));
}

/**
 * Serves one file, `/home/ada/<name>` with its id, and empties its folder's
 * files listing once the file is moved off its name.
 */
function heldFile_serve(folder: string, name: string, id: number, dirs: Array<Record<string, unknown>> = []): void {
  const listing: string = `files ${folder}`;
  cube.serve({ 'dirs /home/ada': { pages: [dirs] }, [listing]: { pages: [[{ id, fname: `${folder.slice(1)}/${name}` }]] } });
  places.set(id, `${folder}/${name}`);
  mockIO.file_moveById.mockImplementation(async (moved: number, dest: string) => {
    places.set(moved, dest);
    if (moved === id) cube.answers[listing] = { pages: [[]] };
    return Ok(true);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
  places = new Map();
  nextId = 500;
  cube.serve({});
  mockBind.mockResolvedValue(Ok(mockIO));
  mockIO.current_is.mockResolvedValue(true);
  mockIO.folder_openFresh.mockImplementation(cube.fresh_open);
  mockIO.folder_create.mockResolvedValue(Ok('made'));
  mockIO.file_uploadReceipted.mockImplementation(async (_content: Blob, dir: string, name: string) => {
    const id: number = nextId++;
    places.set(id, `${dir}/${name}`);
    return Ok({ id, path: `${dir}/${name}` });
  });
  mockIO.file_locate.mockImplementation(async (id: number) => Ok(places.get(id) ?? null));
  mockIO.file_deleteById.mockResolvedValue(Ok('accepted'));
});

describe('a rewrite names where both copies are when the proof of its name throws', () => {
  it('a proof that throws once the original is set aside is unproved: false, both paths said, nothing removed', async () => {
    heldFile_serve('/home/ada', 'x.txt', 32);
    mockIO.folder_openFresh.mockImplementation(async (folder: string): Promise<FolderOpening> => {
      if (places.get(32) !== '/home/ada/x.txt') throw new Error('socket hang up');
      return cube.fresh_open(folder);
    });
    expect(await file_replace('/home/ada/x.txt', new Blob(['new']), 32, acts)).toBe(false);
    const aside: string = String(mockIO.file_moveById.mock.calls[0]?.[1]);
    const staged: string = String(places.get(500));
    expect(aside).toMatch(/^\/home\/ada\/\.x\.txt\.mise-old-/);
    expect(staged).toMatch(/^\/home\/ada\/\.x\.txt\.mise-new-/);
    expect(stack_says(`The old content is at ${aside} and the new at ${staged}`)).toBe(true);
    expect(stack_says('socket hang up')).toBe(true);
    expect(mockIO.file_deleteById).not.toHaveBeenCalled();
  });
});

describe('a rewrite whose new content is at its name succeeds, whatever its cleanup came to', () => {
  it('a removal of the old copy that throws is a cleanup not confirmed: true, with a warning naming the old copy\'s path', async () => {
    heldFile_serve('/home/ada', 'x.txt', 32);
    mockIO.file_deleteById.mockRejectedValue(new Error('socket hang up'));
    expect(await file_replace('/home/ada/x.txt', new Blob(['new']), 32, acts)).toBe(true);
    const aside: string = String(mockIO.file_moveById.mock.calls[0]?.[1]);
    expect(places.get(500)).toBe('/home/ada/x.txt');
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(32);
    const warnings: string[] = errorStack.stack_getAll().filter((message: { type: string }) => message.type === 'warning').map((message: { message: string }) => message.message);
    expect(warnings.some((warning: string): boolean => warning.includes(`may be left at ${aside}`))).toBe(true);
    expect(errorStack.stack_getAll().some((message: { type: string }) => message.type === 'error')).toBe(false);
  });
});

describe('mkdir -p takes a folder already there as done only on a proved way', () => {
  it('a folder at /home/ada/pair/child, under a folder and a file both at /home/ada/pair: EPERM, never an existing folder', async () => {
    cube.serve({
      'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/pair' }]] },
      'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/pair' }]] },
      'dirs /home/ada/pair': { pages: [[{ id: 9, path: 'home/ada/pair/child' }]] },
    });
    expect(await path_mkdirTree('/home/ada/pair/child')).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(mockIO.folder_create).not.toHaveBeenCalled();
  });
});

describe('a folder whose post CUBE did not answer, found there after, is present: never made', () => {
  it('mkdir and mkdir -p answer done with `present` set', async () => {
    mockIO.folder_create.mockResolvedValue(Ok('present'));
    expect(await path_mkdir('/home/ada/new')).toEqual({ ok: true, value: true, present: true });
    expect(await path_mkdirTree('/home/ada/new2/deeper')).toEqual({ ok: true, value: true, present: true });
    mockIO.folder_create.mockResolvedValue(Ok('made'));
    expect(await path_mkdir('/home/ada/new3')).toEqual({ ok: true, value: true });
  });
});

describe('an upload\'s merge scope is the folder its files are read under', () => {
  it('a merge agreed into /home/ada/./study replaces its a.txt: the folder is read from the root, as each file is', async () => {
    heldFile_serve('/home/ada/study', 'a.txt', 31, [{ id: 80, path: 'home/ada/study' }]);
    const confirm = jest.fn(async (): Promise<void> => undefined);
    const plan = await uploadPlan_make(['/home/ada/./study'], confirm);
    expect(confirm).toHaveBeenCalledWith("Target '/home/ada/study' already exists in ChRIS. Merge/overwrite? (y/N)");
    await plan.file_store('/home/ada/./study/a.txt', new Blob(['new']));
    expect(places.get(500)).toBe('/home/ada/study/a.txt');
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(31);
  });
});

describe('a local folder uploaded is read as written and lands under the name its path resolves to', () => {
  /** Serves a local tree, each path looked up resolved, through a real ChrisIO walk. */
  function localTree_serve(tree: Record<string, string[] | string>): void {
    const local: ChrisIO = new ChrisIO();
    local.storageProvider_set({
      isDirectory: async (where: string): Promise<boolean> => Array.isArray(tree[path.posix.resolve(where)]),
      readdir: async (where: string): Promise<string[]> => [tree[path.posix.resolve(where)] ?? []].flat(),
      readBinary: async (where: string): Promise<ArrayBuffer> => new TextEncoder().encode(String(tree[path.posix.resolve(where)])).buffer as ArrayBuffer,
      join: (left: string, right: string): string => `${left}/${right}`,
      basename: (where: string): string => path.posix.basename(where),
    } as never);
    mockUploadLocal.mockImplementation((...args: Parameters<ChrisIO['uploadLocalPath']>) => local.uploadLocalPath(...args));
  }

  /** Where each upload was posted. */
  function posted(): string[] {
    return mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`);
  }

  it('study/old/.. lands under the destination as study: nothing is posted one level above it', async () => {
    localTree_serve({ '/fixture/study': ['old', 'scan.txt'], '/fixture/study/old': [], '/fixture/study/scan.txt': 'scan' });
    expect(await files_uploadPath('/fixture/study/old/..', '/home/ada/inbox')).toBe(true);
    expect(posted()).toEqual(['/home/ada/inbox/study/scan.txt']);
  });

  it('a folder written with . last puts its contents in the destination itself', async () => {
    localTree_serve({ '/fixture/study': ['scan.txt'], '/fixture/study/scan.txt': 'scan' });
    expect(await files_uploadPath('/fixture/study/.', '/home/ada/inbox')).toBe(true);
    expect(posted()).toEqual(['/home/ada/inbox/scan.txt']);
  });

  it('a path through a link is read as written, never shortened first: only its name is resolved', async () => {
    localTree_serve({ '/fixture': ['scan.txt'], '/fixture/scan.txt': 'scan' });
    expect(await files_uploadPath('/fixture/link/..', '/home/ada/inbox')).toBe(true);
    expect(mockUploadLocal.mock.calls[0]?.[0]).toBe('/fixture/link/..');
    expect(posted()).toEqual(['/home/ada/inbox/fixture/scan.txt']);
  });
});
