/**
 * @file A rewrite, from salsa's public write down to cumin's move.
 *
 * `replace.test.ts` replaces every cumin file call, so it cannot see what
 * cumin's own move does between two requests. Here `files_touch`, the swap,
 * the strict lookup and cumin's `file_moveById`, `file_locate` and
 * `file_deleteById` are all real, and so is the fresh look a proof bound to
 * the write takes at each parent (CUBE's search for the folder, then its
 * listings by id, through cumin's whole walk). Only CUBE beneath them is a
 * stand-in: its answers (`fetch`), over a store held in memory, and the
 * upload, which answers as CUBE does: with the stored path from the root.
 */
interface StoredFile { path: string; content: string }

/** What CUBE answers one request with: a status, and a body sent as JSON. */
interface CubeReply { status: number; body?: unknown }

/** What one PUT is made to do, by its place in the order of all PUTs: CUBE's answer instead, or nothing (it is done). */
type PutFate = (id: number, body: Record<string, unknown>) => CubeReply | void;

const mockStore: {
  files: Map<number, StoredFile>;
  nextId: number;
  puts: Array<{ id: number; body: Record<string, unknown> }>;
  putFates: Map<number, PutFate>;
  legacyOnly: boolean;
  deleted: number[];
  listings: number;
  listingFaults: Set<number>;
} = { files: new Map(), nextId: 100, puts: [], putFates: new Map(), legacyOnly: false, deleted: [], listings: 0, listingFaults: new Set() };

/** Puts a file in the store. */
function mockFile_put(path: string, content: string): number {
  const id: number = mockStore.nextId++;
  mockStore.files.set(id, { path, content });
  return id;
}

/** A refusal as CUBE's renderer writes one: the serializer's errors as JSON in the message. */
function mockRefusal_make(errors: unknown): CubeReply {
  return { status: 400, body: { collection: { error: { message: typeof errors === 'string' ? errors : JSON.stringify(errors) } } } };
}

/** CUBE's refusal of a rename field it does not know. */
function mockRefusal_field(): CubeReply {
  return mockRefusal_make({ path: ['This field is required.'] });
}

/** The fields of a PUT's collection+json template. */
function mockTemplate_read(body: unknown): Record<string, unknown> {
  const data: Array<{ name: string; value: unknown }> = (body as { template: { data: Array<{ name: string; value: unknown }> } }).template.data;
  return Object.fromEntries(data.map((one: { name: string; value: unknown }) => [one.name, one.value]));
}

/** A PUT at a file's own address: the rename, as the store does it. */
function mockCube_put(id: number, file: StoredFile, body: Record<string, unknown>): CubeReply {
  mockStore.puts.push({ id, body });
  const fated: CubeReply | void = mockStore.putFates.get(mockStore.puts.length)?.(id, body);
  if (fated !== undefined) return fated;
  if (mockStore.legacyOnly && body.path === undefined) return mockRefusal_field();
  file.path = String(body.upload_path ?? body.path);
  return { status: 200 };
}

/** The folders that are there, by path, and the id CUBE knows each by: the root and /a. */
const MOCK_FOLDERS: ReadonlyArray<readonly [string, number]> = [['/', 1], ['/a', 2]];

/** A collection CUBE answers with: rows of fields, each at CUBE's own address under `route`. */
function mockCollection_make(rows: Array<Record<string, unknown>>, route: string): CubeReply {
  const items: unknown[] = rows.map((row: Record<string, unknown>) => ({ href: `https://cube/api/v1/${route}/${String(row.id)}/`, data: Object.entries(row).map(([name, value]: [string, unknown]) => ({ name, value })), links: [] }));
  return { status: 200, body: { collection: { items, links: [], total: rows.length } } };
}

/** CUBE's search for the folder at a path, and a folder's listings by its id: what a proof bound to the write reads. */
function mockCube_folders(url: string): CubeReply | null {
  const asked: URL = new URL(url);
  if (asked.pathname === '/api/v1/filebrowser/search/') {
    const folder = MOCK_FOLDERS.find(([at]: readonly [string, number]): boolean => at === asked.searchParams.get('path'));
    return mockCollection_make(folder === undefined ? [] : [{ id: folder[1], path: folder[0].slice(1) }], 'filebrowser');
  }
  const listing: RegExpExecArray | null = /^\/api\/v1\/filebrowser\/(\d+)\/(children|files|linkfiles)\/$/.exec(asked.pathname);
  if (listing === null) return null;
  const folder: string | undefined = MOCK_FOLDERS.find(([, id]: readonly [string, number]): boolean => String(id) === listing[1])?.[0];
  if (listing[2] === 'children') return mockCollection_make(folder === '/' ? [{ id: 2, path: 'a' }] : [], 'filebrowser');
  if (listing[2] === 'linkfiles' || folder === undefined) return mockCollection_make([], 'filebrowser/linkfiles');
  // The files of /a are listed once for every proof of a path in it.
  if (folder === '/a') {
    mockStore.listings += 1;
    if (mockStore.listingFaults.has(mockStore.listings)) {
      // The walk asks a refused page once more; that is refused too.
      mockStore.listingFaults.add(mockStore.listings + 1);
      return { status: 500 };
    }
  }
  const rows: Array<Record<string, unknown>> = [...mockStore.files.entries()]
    .filter(([, file]: [number, StoredFile]): boolean => file.path.slice(0, file.path.lastIndexOf('/')) === folder)
    .map(([id, file]: [number, StoredFile]) => ({ id, fname: file.path.slice(1) }));
  return mockCollection_make(rows, 'filebrowser/files');
}

/** CUBE at a file's own address (`userfiles/<id>/`): where it is, its rename, its delete. */
function mockCube_answer(method: string, url: string, sent: unknown): CubeReply {
  const folders: CubeReply | null = method === 'GET' ? mockCube_folders(url) : null;
  if (folders !== null) return folders;
  const id: number = Number(/\/userfiles\/(\d+)\/$/.exec(url)?.[1]);
  const file: StoredFile | undefined = mockStore.files.get(id);
  if (file === undefined) return { status: 404 };
  if (method === 'PUT') return mockCube_put(id, file, mockTemplate_read(sent));
  if (method === 'DELETE') {
    mockStore.deleted.push(id);
    mockStore.files.delete(id);
    return { status: 204 };
  }
  return { status: 200, body: { collection: { items: [{ data: [{ name: 'id', value: id }, { name: 'fname', value: file.path.slice(1) }] }], links: [] } } };
}

/** The client: its API root and token, which every request by id is built from. */
const mockClient = { url: 'https://cube/api/v1/', auth: { token: 'T' } };

/** The folders that are there: the root and /a. Any other could not be listed at all. */
const mockObjCreate = jest.fn(async (context: string, where: string) => {
  const folder: string = where.replace(/^folder:/, '');
  if (folder !== '/' && folder !== '/a') return null;
  const rows = (): Array<Record<string, unknown>> => {
    if (context === 'ChRISDirsContext') return folder === '/' ? [{ id: 1, path: 'a' }] : [];
    if (context !== 'ChRISFilesContext') return [];
    return [...mockStore.files.entries()]
      .filter(([, file]: [number, StoredFile]): boolean => file.path.slice(0, file.path.lastIndexOf('/')) === folder)
      .map(([id, file]: [number, StoredFile]) => ({ id, fname: file.path.slice(1) }));
  };
  return {
    asset: {
      resources_getWhole: async () => {
        if (context === 'ChRISFilesContext' && folder === '/a') {
          mockStore.listings += 1;
          if (mockStore.listingFaults.has(mockStore.listings)) throw new Error('Files: the answer at offset 100 is not a list');
        }
        return { tableData: rows(), selectedFields: [], totalCount: rows().length };
      },
    },
  };
});

jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin'),
  objContext_create: mockObjCreate,
  chrisContext: { current_get: jest.fn() },
}));
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: { path_isVirtual: (): boolean => false } }));

import { chrisIO, errorStack, HolderClient, Ok } from '@fnndsc/cumin';
import { files_touch } from '../src/files/index';
import { file_replace } from '../src/files/replace';

const NAME: string = '/a/notes.txt';
let oldId: number;

/** The content at a path, or undefined when nothing is there. */
function content_at(path: string): string | undefined {
  return [...mockStore.files.values()].find((file: StoredFile): boolean => file.path === path)?.content;
}

/** The one path in the store carrying a mark. */
function leftover_find(mark: 'mise-new' | 'mise-old'): string {
  return [...mockStore.files.values()].map((file: StoredFile): string => file.path).find((path: string): boolean => path.includes(mark)) ?? `<no ${mark} file>`;
}

/** The PUTs asked for one file. */
function puts_of(id: number): Array<Record<string, unknown>> {
  return mockStore.puts.filter((put: { id: number }): boolean => put.id === id).map((put: { body: Record<string, unknown> }) => put.body);
}

beforeEach(() => {
  jest.restoreAllMocks();
  errorStack.stack_clear();
  Object.assign(mockStore, { files: new Map(), nextId: 100, puts: [], putFates: new Map(), legacyOnly: false, deleted: [], listings: 0, listingFaults: new Set() });
  oldId = mockFile_put(NAME, 'old');
  jest.spyOn(chrisIO, 'client_get').mockResolvedValue(mockClient as never);
  jest.spyOn(global, 'fetch').mockImplementation(async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const reply: CubeReply = mockCube_answer(init?.method ?? 'GET', String(url), typeof init?.body === 'string' ? JSON.parse(init.body) : null);
    return new Response(reply.body === undefined || reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status });
  });
  // The upload answers as CUBE does: the stored path, from the root, whatever spelling it was asked with.
  jest.spyOn(HolderClient.prototype, 'file_uploadReceipted').mockImplementation(async (blob: Blob, dir: string, name: string) => {
    const stored: string = `/${`${dir}/${name}`.replace(/^\/+/, '')}`;
    return Ok({ id: mockFile_put(stored, await blob.text()), path: stored });
  });
});

describe('a second request for one move is made only after a second look', () => {
  it('a CUBE that takes only the older field: the rewrite completes, each move asked twice', async () => {
    mockStore.legacyOnly = true;
    expect(await file_replace(NAME, new Blob(['new']), oldId)).toBe(true);
    expect(content_at(NAME)).toBe('new');
    expect(puts_of(oldId)).toEqual([{ upload_path: expect.any(String) }, { path: expect.any(String) }]);
    expect(mockStore.deleted).toEqual([oldId]);
  });

  it('the name cannot be shown free the second time, once the old file is aside: both copies stay, nothing is undone', async () => {
    const newId: number = mockStore.nextId;
    // PUT 2 is the new content's move onto the name; CUBE refuses its field.
    mockStore.putFates.set(2, (): CubeReply => mockRefusal_field());
    // Proofs of a path in /a: the set-aside name, the name, then the name again before the second request.
    mockStore.listingFaults.add(3);
    expect(await file_replace(NAME, new Blob(['new']), oldId)).toBe(false);
    expect(puts_of(newId)).toHaveLength(1);
    expect(puts_of(oldId)).toHaveLength(1);
    expect(mockStore.deleted).toEqual([]);
    expect(content_at(leftover_find('mise-old'))).toBe('old');
    expect(content_at(leftover_find('mise-new'))).toBe('new');
    expect(errorStack.stack_search('the name was held or could not be checked').length).toBe(1);
  });

  it('the file was moved elsewhere between the two requests: no second request, nothing removed', async () => {
    const newId: number = mockStore.nextId;
    mockStore.putFates.set(2, (id: number): CubeReply => {
      (mockStore.files.get(id) as StoredFile).path = '/a/taken-by-another.txt';
      return mockRefusal_field();
    });
    expect(await file_replace(NAME, new Blob(['new']), oldId)).toBe(false);
    expect(puts_of(newId)).toHaveLength(1);
    expect(mockStore.deleted).toEqual([]);
    expect(content_at('/a/taken-by-another.txt')).toBe('new');
    expect(content_at(leftover_find('mise-old'))).toBe('old');
  });

  it('a 400 that is not about the field is the answer: one request, and the old file goes back', async () => {
    const newId: number = mockStore.nextId;
    mockStore.putFates.set(2, (): CubeReply => mockRefusal_make('Invalid file name.'));
    expect(await file_replace(NAME, new Blob(['new']), oldId)).toBe(false);
    expect(puts_of(newId)).toHaveLength(1);
    expect(content_at(NAME)).toBe('old');
    expect(mockStore.files.get(oldId)?.path).toBe(NAME);
    expect(mockStore.deleted).toEqual([newId]);
  });
});

describe('a path written without its leading slash is the same path', () => {
  it('a first write lands, is recognised as the write asked for, and is not removed as a stray', async () => {
    expect(await files_touch('a/fresh.txt', 'first')).toBe(true);
    expect(content_at('/a/fresh.txt')).toBe('first');
    expect(mockStore.deleted).toEqual([]);
    expect(mockStore.puts).toEqual([]);
  });

  it('a rewrite replaces the file that is there', async () => {
    expect(await files_touch('a/notes.txt', 'new')).toBe(true);
    expect(content_at(NAME)).toBe('new');
    expect(mockStore.deleted).toEqual([oldId]);
    expect(mockStore.files.size).toBe(1);
  });

  it('a first write under folders that are not there yet ends: the walk up reaches the root', async () => {
    expect(await files_touch('new/deep/file.txt', 'first')).toBe(true);
    expect(content_at('/new/deep/file.txt')).toBe('first');
  });
});

describe('a write is bound to the client it began on', () => {
  it('a connection that changes once the new content is stored: no move or delete is asked, the file is as it was, and the new content is named', async () => {
    const upload = HolderClient.prototype.file_uploadReceipted as jest.Mock;
    const stored = upload.getMockImplementation();
    upload.mockImplementation(async (...args: [Blob, string, string]) => {
      const receipt = await stored?.(...args);
      // Someone else connects while the upload is under way.
      jest.spyOn(chrisIO, 'client_get').mockResolvedValue({ ...mockClient } as never);
      return receipt;
    });
    expect(await files_touch(NAME, 'new')).toBe(false);
    expect(mockStore.puts).toEqual([]);
    expect(mockStore.deleted).toEqual([]);
    expect(content_at(NAME)).toBe('old');
    const staged: string = leftover_find('mise-new');
    expect(content_at(staged)).toBe('new');
    expect(errorStack.stack_search('the connection to CUBE changed after the write began').some((said: string): boolean => said.includes(staged))).toBe(true);
  });
});
