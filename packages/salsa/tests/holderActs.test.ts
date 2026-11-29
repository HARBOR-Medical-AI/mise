/**
 * @file Removal and move act on the proved holder, through real salsa paging.
 *
 * The native mount, the proofs, the strict listing and cumin's own resource
 * walk all run; only CUBE's answers are stand-ins: each listing of a folder
 * served as real SDK pages (with a `next` link and, where a case needs it, a
 * count), and the requests by id or address that act on a holder. A page's
 * `getItem` throws: nothing may look a row up in the last page it loaded.
 */
const mockObjCreate = jest.fn();
const mockIO = {
  folder_deleteById: jest.fn(),
  folder_moveById: jest.fn(),
  link_deleteByHref: jest.fn(),
  file_deleteById: jest.fn(),
  file_moveById: jest.fn(),
  file_locate: jest.fn(),
  holder_isGone: jest.fn(),
};

jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin'),
  objContext_create: mockObjCreate,
  chrisContext: { current_get: jest.fn() },
  chrisIO: mockIO,
}));
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: { path_isVirtual: (): boolean => false } }));

import { ListResource } from '@fnndsc/chrisapi';
import { errorStack, ChRISResource, Ok, Err, type Result } from '@fnndsc/cumin';
import { NativeVfsProvider } from '../src/vfs/providers/native';
import { pathHolders_prove, folderEmptiness_prove, type PathProof } from '../src/files/proof';
import { folderByPath_delete, path_remove } from '../src/files/removal';
import { files_move } from '../src/files/move';

type Rows = Array<Record<string, unknown>>;

/** One listing served in pages, and the count each page reports (none, when absent). */
interface Paged { pages: Rows[]; total?: number; failAt?: number }

/** The address CUBE gives a row of a kind. */
function href_of(kind: string, id: unknown): string {
  return `https://cube/api/v1/${kind}/${String(id)}/`;
}

/**
 * One page as the SDK holds it: a real `ListResource`, whose getters read its
 * items, its `next` link and its count. `getItem` is never to be called.
 */
function page_make(kind: string, rows: Rows, more: boolean, total?: number): ListResource {
  const list: ListResource = Object.create(ListResource.prototype) as ListResource;
  Object.defineProperties(list, {
    collection: {
      value: {
        links: more ? [{ rel: 'next', href: 'https://cube/api/v1/next/' }] : [],
        items: rows.map((row: Record<string, unknown>) => ({
          data: Object.entries(row).map(([name, value]: [string, unknown]) => ({ name, value })),
          href: href_of(kind, row.id),
          links: [],
        })),
        ...(total === undefined ? {} : { total }),
      },
    },
    getItems: { value: (): unknown[] => rows.map(() => ({})) },
    getItem: { value: (): never => { throw new Error('a row was looked up in a loaded page'); } },
  });
  return list;
}

/** cumin's own resource over a listing served in pages. */
function resource_make(kind: string, paged: Paged): ChRISResource {
  const resource: ChRISResource = new ChRISResource();
  resource.resourceName = kind;
  resource.binding_applyGet({}, (async (params: { offset?: number }) => {
    let passed: number = 0;
    for (let index: number = 0; index < paged.pages.length; index++) {
      const rows: Rows = paged.pages[index] ?? [];
      if (passed === (params.offset ?? 0)) {
        if (paged.failAt === index) throw new Error('500 Internal Server Error');
        return page_make(kind, rows, index < paged.pages.length - 1, paged.total);
      }
      passed += rows.length;
    }
    return page_make(kind, [], false, paged.total);
  }) as never);
  return resource;
}

/** The folders above every case's: /home, and /home/ada in it. */
const ABOVE: Record<string, Paged> = { 'dirs /': { pages: [[{ id: 1, path: 'home' }]] }, 'dirs /home': { pages: [[{ id: 2, path: 'home/ada' }]] } };

/**
 * CUBE's folders, each listing keyed `<dirs|files|links> <folder>`, over
 * {@link ABOVE}. A folder named in `missing` is one CUBE has no context
 * for; any other listing not named holds nothing and answers in full.
 */
function cube_serve(named: Record<string, Paged>, missing: string[] = []): void {
  const answers: Record<string, Paged> = { ...ABOVE, ...named };
  const contexts: Record<string, string> = { ChRISDirsContext: 'dirs', ChRISFilesContext: 'files', ChRISLinksContext: 'links' };
  mockObjCreate.mockImplementation(async (context: string, where: string) => {
    const folder: string = where.replace(/^folder:/, '');
    if (missing.includes(folder)) return null;
    const kind: string = contexts[context] ?? 'files';
    return { asset: resource_make(kind, answers[`${kind} ${folder}`] ?? { pages: [[]] }) };
  });
}

/** A hundred folders, a full first page. */
const HUNDRED: Rows = Array.from({ length: 100 }, (_unused: unknown, index: number) => ({ id: 1000 + index, path: `home/ada/d${index}` }));

/** No request that changes anything was asked for. */
function nothingChanged(): void {
  for (const act of [mockIO.folder_deleteById, mockIO.link_deleteByHref, mockIO.file_deleteById, mockIO.folder_moveById, mockIO.file_moveById]) {
    expect(act).not.toHaveBeenCalled();
  }
}

/** A provider whose removals wait briefly. */
const provider: NativeVfsProvider = new NativeVfsProvider({ timeoutMs: 40, pollMs: 10 });

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
  mockIO.folder_deleteById.mockResolvedValue(Ok(true));
  mockIO.link_deleteByHref.mockResolvedValue(Ok(true));
  mockIO.file_deleteById.mockResolvedValue(Ok(true));
  mockIO.holder_isGone.mockResolvedValue(Ok(true));
  mockIO.folder_moveById.mockResolvedValue(Ok(true));
  mockIO.file_moveById.mockResolvedValue(Ok(true));
});

describe('a holder on page one of two is acted on by its id or address, never found again', () => {
  it('removes a folder on the first page by its id', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [HUNDRED, [{ id: 7, path: 'home/ada/zz' }]] } });
    expect(await pathHolders_prove('/home/ada/d3')).toEqual({ ok: true, value: { kind: 'held', holder: { kind: 'dir', id: 1003, href: href_of('dirs', 1003) } } });
    expect(await provider.rmTree('/home/ada/d3')).toEqual({ ok: true, value: true });
    expect(mockIO.folder_deleteById).toHaveBeenCalledTimes(1);
    expect(mockIO.folder_deleteById).toHaveBeenCalledWith(1003);
    expect(mockIO.holder_isGone).toHaveBeenCalledWith({ kind: 'dir', id: 1003, href: href_of('dirs', 1003) });
  });

  it('removes a link on the first page by its address', async () => {
    const links: Rows = Array.from({ length: 100 }, (_unused: unknown, index: number) => ({ id: 500 + index, fname: `home/ada/l${index}.chrislink` }));
    cube_serve({ 'links /home/ada': { pages: [links, [{ id: 9, fname: 'home/ada/last.chrislink' }]] } });
    expect(await provider.rm('/home/ada/l4')).toEqual({ ok: true, value: true });
    expect(mockIO.link_deleteByHref).toHaveBeenCalledWith(href_of('links', 504));
    expect(mockIO.holder_isGone).toHaveBeenCalledWith({ kind: 'link', id: 504, href: href_of('links', 504) });
  });
});

describe('a link CUBE lists twice is one link', () => {
  it('is held, not ambiguous, and removed once', async () => {
    const link: Record<string, unknown> = { id: 5, fname: 'PUBLIC/scan.chrislink', path: 'home/ada/scan' };
    cube_serve({ 'links /PUBLIC': { pages: [[link, link]] } });
    expect(await pathHolders_prove('/PUBLIC/scan')).toEqual({ ok: true, value: { kind: 'held', holder: { kind: 'link', id: 5, href: href_of('links', 5) } } });
    expect(await provider.rm('/PUBLIC/scan')).toEqual({ ok: true, value: true });
    expect(mockIO.link_deleteByHref).toHaveBeenCalledTimes(1);
  });

  it('two links of one name with distinct ids are ambiguous, and neither is removed', async () => {
    cube_serve({ 'links /PUBLIC': { pages: [[{ id: 5, fname: 'PUBLIC/scan.chrislink' }, { id: 6, fname: 'PUBLIC/scan.chrislink' }]] } });
    const proof: Result<PathProof> = await pathHolders_prove('/PUBLIC/scan');
    expect(proof.ok && proof.value.kind).toBe('ambiguous');
    expect(await provider.rm('/PUBLIC/scan')).toEqual({ ok: false, errno: 'EPERM', reason: '2 links share /PUBLIC/scan, and removing either would damage the other in CUBE' });
    nothingChanged();
  });
});

describe('what cannot be placed fails the whole proof', () => {
  it('a file/folder twin with a page of the folders unread: zero deletes', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [HUNDRED, [{ id: 7, path: 'home/ada/x' }]], failAt: 1 },
      'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/x' }]] },
    });
    expect((await pathHolders_prove('/home/ada/x')).ok).toBe(false);
    expect(await provider.rm('/home/ada/x')).toMatchObject({ ok: false, errno: 'EIO' });
    expect(await provider.rmTree('/home/ada/x')).toMatchObject({ ok: false, errno: 'EIO' });
    nothingChanged();
  });

  it('a row not directly inside the parent, though it has the name asked about', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }, { id: 32, fname: 'home/bob/x' }]] } });
    expect(await provider.rm('/home/ada/a.txt')).toEqual({
      ok: false, errno: 'EIO', reason: 'Cannot check /home/ada/a.txt: a row among the files of /home/ada names "home/bob/x", which is not directly inside it',
    });
    nothingChanged();
  });

  it('a row of another name with no usable id', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }, { id: 'x7', fname: 'home/ada/b.txt' }]] } });
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: false, errno: 'EIO', reason: 'Cannot check /home/ada/a.txt: a row among the files of /home/ada has no usable id' });
    nothingChanged();
  });

  it('a reported total above the rows received: total 1, no rows, no next link, is neither absent nor empty', async () => {
    cube_serve({ 'files /home/ada': { pages: [[]], total: 1 }, 'files /home/ada/x': { pages: [[]], total: 1 }, 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    expect((await pathHolders_prove('/home/ada/gone')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('the files of /home/ada were not all read (files: the server counts 1 and sent 0)');
    expect((await folderEmptiness_prove('/home/ada/x')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('its files were not all read');
    expect(await provider.rm('/home/ada/gone')).toMatchObject({ ok: false, errno: 'EIO' });
  });

  it('a count that matches what was sent proves as before', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]], total: 1 } });
    expect(await pathHolders_prove('/home/ada/gone')).toEqual({ ok: true, value: { kind: 'absent' } });
  });
});

describe('a path below something missing, and below a file', () => {
  it('is absent below a parent that is proved absent', async () => {
    cube_serve({}, ['/home/ada/gone']);
    expect(await path_remove('/home/ada/gone/x', 'any')).toEqual({ kind: 'absent' });
    expect(await provider.rm('/home/ada/gone/x')).toEqual({ ok: false, errno: 'ENOENT' });
    nothingChanged();
  });

  it('is ENOTDIR below a file', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } }, ['/home/ada/a.txt']);
    expect(await provider.rm('/home/ada/a.txt/x')).toEqual({ ok: false, errno: 'ENOTDIR', reason: 'Cannot check /home/ada/a.txt/x: a file holds /home/ada/a.txt, where a folder is needed' });
    expect(await provider.holder_prove('/home/ada/a.txt/x')).toMatchObject({ ok: false, errno: 'ENOTDIR' });
    nothingChanged();
  });
});

describe('a delete CUBE accepted is done only when what it removed answers gone', () => {
  it('asks for exactly one DELETE, and says "accepted, not confirmed", when the answer never comes', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    mockIO.holder_isGone.mockResolvedValue(Err());
    expect(await provider.rmTree('/home/ada/x')).toEqual({
      ok: false, errno: 'EINPROGRESS', reason: 'CUBE accepted the removal of /home/ada/x, and it was not seen gone within 0s (it gave no answer that says): not counted as removed',
    });
    expect(mockIO.folder_deleteById).toHaveBeenCalledTimes(1);
    expect(mockIO.holder_isGone.mock.calls.length).toBeGreaterThan(1);
  });

  it('confirms a file by its id, and leaves alone a replacement at the name', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    // The first ask: still there; then gone. The name is held by another file all along: not asked about.
    mockIO.holder_isGone.mockResolvedValueOnce(Ok(false)).mockResolvedValueOnce(Ok(true));
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: true, value: true });
    expect(mockIO.file_deleteById).toHaveBeenCalledTimes(1);
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(31);
    expect(mockIO.holder_isGone).toHaveBeenCalledWith({ kind: 'file', id: 31, href: href_of('files', 31) });
  });

  it('refuses with CUBE\'s words when the delete itself was refused, and asks nothing after', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    mockIO.file_deleteById.mockImplementation(async () => { errorStack.stack_push('error', 'Failed to delete file ID 31: 403'); return Err(); });
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: false, errno: 'EIO', reason: 'Failed to delete file ID 31: 403' });
    expect(mockIO.holder_isGone).not.toHaveBeenCalled();
  });

  it('says a folder CUBE no longer has by its id, and asks nothing after', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    mockIO.folder_deleteById.mockResolvedValue(Ok(false));
    expect(await provider.rmTree('/home/ada/x')).toEqual({ ok: false, errno: 'ENOENT', reason: '/home/ada/x was proved a folder (id 7), and CUBE no longer has it' });
    expect(mockIO.holder_isGone).not.toHaveBeenCalled();
  });

  it('rmdir removes only a folder proved empty, by its id', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] }, 'files /home/ada/x': { pages: [[{ id: 3, fname: 'home/ada/x/a' }]] } });
    expect(await provider.rmdir('/home/ada/x')).toEqual({ ok: false, errno: 'ENOTEMPTY' });
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    expect(await provider.rmdir('/home/ada/x')).toEqual({ ok: true, value: true });
    expect(mockIO.folder_deleteById).toHaveBeenCalledWith(7);
  });

  it('refuses the root and a folder rm was not given -r for', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    expect(await provider.rmTree('/')).toEqual({ ok: false, errno: 'EPERM', reason: 'the root is not removed' });
    expect(await provider.rm('/home/ada/x')).toEqual({ ok: false, errno: 'EISDIR' });
    expect(await provider.rmTree('/home/ada/nothing')).toEqual({ ok: false, errno: 'ENOENT' });
    nothingChanged();
  });
});

describe('folderByPath_delete follows the same rule', () => {
  it('is true once the folder answers gone, and for a folder proved never there', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    expect(await folderByPath_delete('/home/ada/x')).toBe(true);
    expect(mockIO.folder_deleteById).toHaveBeenCalledWith(7);
    expect(await folderByPath_delete('/home/ada/gone')).toBe(true);
    expect(mockIO.folder_deleteById).toHaveBeenCalledTimes(1);
  });

  it('is false, saying so, when the removal was accepted and not seen done, or a file holds the path', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] }, 'files /home/ada': { pages: [[{ id: 8, fname: 'home/ada/f' }]] } });
    mockIO.holder_isGone.mockResolvedValue(Ok(false));
    expect(await folderByPath_delete('/home/ada/x', { timeoutMs: 20 })).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('CUBE accepted the removal of /home/ada/x, and it was not seen gone within 0s (it still answers)');
    expect(mockIO.folder_deleteById).toHaveBeenCalledTimes(1);
    expect(await folderByPath_delete('/home/ada/f')).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Cannot remove /home/ada/f: ENOTDIR');
  });
});

describe('a move acts on the proved holder, named in one place', () => {
  it('moves a file by its id into an existing folder, keeping its name', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] }, 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/docs' }]] } });
    mockIO.file_locate.mockResolvedValue(Ok('/home/ada/a.txt'));
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/docs', { mvNaming: true })).toEqual({ ok: true, value: true });
    expect(mockIO.file_moveById).toHaveBeenCalledWith(31, '/home/ada/docs/a.txt', expect.any(Function));
  });

  it('moves a folder by its id, and renames onto a free name as rename(2) does without mv\'s naming', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/docs' }, { id: 8, path: 'home/ada/old' }]] } });
    expect(await provider.rename('/home/ada/old', '/home/ada/new')).toEqual({ ok: true, value: true });
    expect(mockIO.folder_moveById).toHaveBeenCalledWith(8, '/home/ada/new');
    expect(await provider.rename('/home/ada/old', '/home/ada/docs')).toEqual({
      ok: false, errno: 'EEXIST', reason: 'Destination exists: /home/ada/docs — mise cannot overwrite a folder; remove it first',
    });
  });

  it('moves nothing when the file proved at the source is no longer there: what replaced it is left alone', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    mockIO.file_locate.mockResolvedValue(Ok('/home/ada/elsewhere.txt'));
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/b.txt')).toEqual({
      ok: false, errno: 'EIO', reason: 'the file proved at /home/ada/a.txt (id 31) is no longer seen there: nothing was moved, and what is at /home/ada/a.txt now is left alone',
    });
    nothingChanged();
  });

  it('rechecks the source and the place before an older CUBE\'s second spelling', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    mockIO.file_locate.mockResolvedValueOnce(Ok('/home/ada/a.txt')).mockResolvedValueOnce(Ok('/home/ada/moved.txt'));
    let rechecked: boolean | null = null;
    mockIO.file_moveById.mockImplementation(async (_id: number, _dest: string, recheck: () => Promise<boolean>) => { rechecked = await recheck(); return Err(); });
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/b.txt')).toMatchObject({ ok: false, errno: 'EIO' });
    expect(rechecked).toBe(false);
  });

  it('refuses a destination held, a missing folder after a trailing slash, a link source, and a missing source', async () => {
    cube_serve({
      'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }, { id: 32, fname: 'home/ada/b.txt' }]] },
      'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/l.chrislink' }]] },
    }, ['/home/ada/nowhere']);
    mockIO.file_locate.mockResolvedValue(Ok('/home/ada/a.txt'));
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/b.txt', { mvNaming: true })).toMatchObject({ ok: false, errno: 'EEXIST' });
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/nowhere', { mvNaming: true, intoFolder: true })).toEqual({ ok: false, errno: 'ENOENT' });
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/b.txt', { mvNaming: true, intoFolder: true })).toEqual({ ok: false, errno: 'ENOTDIR' });
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/nowhere/c.txt')).toEqual({ ok: false, errno: 'ENOENT' });
    expect(await provider.rename('/home/ada/l', '/home/ada/m')).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(await provider.rename('/home/ada/gone', '/home/ada/m')).toEqual({ ok: false, errno: 'ENOENT' });
    nothingChanged();
  });

  it('files_move, with two paths, proves its own operands and names the move itself', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] }, 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/docs' }]] } });
    mockIO.file_locate.mockResolvedValue(Ok('/home/ada/a.txt'));
    expect(await files_move('/home/ada/a.txt', '/home/ada/docs/')).toBe(true);
    expect(mockIO.file_moveById).toHaveBeenCalledWith(31, '/home/ada/docs/a.txt', expect.any(Function));
    expect(await files_move('/home/ada/gone', '/home/ada/docs')).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Source not found: /home/ada/gone');
  });
});
