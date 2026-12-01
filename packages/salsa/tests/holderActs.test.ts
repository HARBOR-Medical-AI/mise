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
/** The acts on a proved holder, bound to the client the proof was made with. */
const mockIO = {
  current_is: jest.fn(),
  folder_deleteById: jest.fn(),
  folder_pathById: jest.fn(),
  folder_moveById: jest.fn(),
  link_deleteById: jest.fn(),
  file_deleteById: jest.fn(),
  file_moveById: jest.fn(),
  file_locate: jest.fn(),
  holder_isGone: jest.fn(),
  folder_isEmptyById: jest.fn(),
  folder_openFresh: jest.fn(),
};
const mockBind = jest.fn();

jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin'),
  objContext_create: mockObjCreate,
  chrisContext: { current_get: jest.fn() },
  chrisIO: { holderClient_bind: mockBind },
}));
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: { path_isVirtual: (): boolean => false } }));

import Client from '@fnndsc/chrisapi';
import { errorStack, HolderClient, Ok, Err, type FolderOpening, type Result } from '@fnndsc/cumin';
import { NativeVfsProvider } from '../src/vfs/providers/native';
import { pathHolders_prove, type PathProof } from '../src/files/proof';
import { folderByPath_delete, path_remove } from '../src/files/removal';
import { files_move, path_move } from '../src/files/move';
import { PathMapper, logicalPath_resolve, pathMapper_get } from '../src/files/pathMapper';
import { VFSDispatcher } from '@fnndsc/fond';
import { CubePages, href_of, type Paged, type Rows } from './support/cubePages';

/** What the case's CUBE holds, served to the memo's lookup and to a fresh one alike. */
const cube: CubePages = new CubePages();

/** The folder at a path found fresh, as a proof bound to an act finds it. */
const fresh_open = cube.fresh_open;

/**
 * CUBE's folders, each listing keyed `<dirs|files|links> <folder>`, over
 * {@link ABOVE}. A folder named in `missing` is one CUBE has no context
 * for; any other listing not named holds nothing and answers in full.
 */
function cube_serve(named: Record<string, Paged>, missing: string[] = []): void {
  cube.serve(named, missing);
  mockObjCreate.mockImplementation(cube.context_create);
}

/** A hundred folders, a full first page. */
const HUNDRED: Rows = Array.from({ length: 100 }, (_unused: unknown, index: number) => ({ id: 1000 + index, path: `home/ada/d${index}` }));

/** No request that changes anything was asked for. */
function nothingChanged(): void {
  for (const act of [mockIO.folder_deleteById, mockIO.link_deleteById, mockIO.file_deleteById, mockIO.folder_moveById, mockIO.file_moveById]) {
    expect(act).not.toHaveBeenCalled();
  }
}

/** Where CUBE has each folder a case names, by id. */
const FOLDER_PATHS: Record<number, string> = { 7: '/home/ada/x' };

/** A provider whose removals wait briefly. */
const provider: NativeVfsProvider = new NativeVfsProvider({ timeoutMs: 40, pollMs: 10 });

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
  mockBind.mockResolvedValue(Ok(mockIO));
  mockIO.current_is.mockResolvedValue(true);
  mockIO.folder_pathById.mockImplementation(async (id: number) => Ok(FOLDER_PATHS[id] ?? null));
  mockIO.folder_deleteById.mockResolvedValue(Ok('accepted'));
  mockIO.link_deleteById.mockResolvedValue(Ok('accepted'));
  mockIO.file_deleteById.mockResolvedValue(Ok('accepted'));
  mockIO.folder_openFresh.mockImplementation(fresh_open);
  mockIO.holder_isGone.mockResolvedValue(Ok(true));
  mockIO.folder_moveById.mockResolvedValue(Ok(true));
  mockIO.file_moveById.mockResolvedValue(Ok(true));
  mockIO.folder_isEmptyById.mockResolvedValue(Ok(true));
});

describe('a holder on page one of two is acted on by its id or address, never found again', () => {
  it('removes a folder on the first page by its id', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [HUNDRED, [{ id: 7, path: 'home/ada/zz' }]] } });
    expect(await pathHolders_prove('/home/ada/d3')).toEqual({ ok: true, value: { kind: 'held', holder: { kind: 'dir', id: 1003, href: href_of('dirs', 1003) } } });
    expect(await provider.rmTree('/home/ada/d3')).toEqual({ ok: true, value: true });
    expect(mockIO.folder_deleteById).toHaveBeenCalledTimes(1);
    expect(mockIO.folder_deleteById).toHaveBeenCalledWith(1003, href_of('dirs', 1003));
    expect(mockIO.holder_isGone).toHaveBeenCalledWith({ kind: 'dir', id: 1003, href: href_of('dirs', 1003) }, expect.any(AbortSignal));
  });

  it('removes a link on the first page by its address', async () => {
    const links: Rows = Array.from({ length: 100 }, (_unused: unknown, index: number) => ({ id: 500 + index, fname: `home/ada/l${index}.chrislink` }));
    cube_serve({ 'links /home/ada': { pages: [links, [{ id: 9, fname: 'home/ada/last.chrislink' }]] } });
    expect(await provider.rm('/home/ada/l4')).toEqual({ ok: true, value: true });
    expect(mockIO.link_deleteById).toHaveBeenCalledWith(504, href_of('links', 504));
    expect(mockIO.holder_isGone).toHaveBeenCalledWith({ kind: 'link', id: 504, href: href_of('links', 504) }, expect.any(AbortSignal));
  });
});

describe('a link CUBE lists twice is one link', () => {
  it('is held, not ambiguous, and removed once', async () => {
    const link: Record<string, unknown> = { id: 5, fname: 'PUBLIC/scan.chrislink', path: 'home/ada/scan' };
    cube_serve({ 'links /PUBLIC': { pages: [[link, link]] } });
    expect(await pathHolders_prove('/PUBLIC/scan')).toEqual({ ok: true, value: { kind: 'held', holder: { kind: 'link', id: 5, href: href_of('links', 5) } } });
    expect(await provider.rm('/PUBLIC/scan')).toEqual({ ok: true, value: true });
    expect(mockIO.link_deleteById).toHaveBeenCalledTimes(1);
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

  it('a reported total above the rows received: total 1, no rows, no next link, is not absent', async () => {
    cube_serve({ 'files /home/ada': { pages: [[]], total: 1 }, 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    expect((await pathHolders_prove('/home/ada/gone')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('the files of /home/ada were not all read (files: the server counts 1 and sent 0)');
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
    expect(mockIO.holder_isGone).toHaveBeenCalled();
  });

  it('confirms a file by its id, and leaves alone a replacement at the name', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    // The first ask: still there; then gone. The name is held by another file all along: not asked about.
    mockIO.holder_isGone.mockResolvedValueOnce(Ok(false)).mockResolvedValueOnce(Ok(true));
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: true, value: true });
    expect(mockIO.file_deleteById).toHaveBeenCalledTimes(1);
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(31, href_of('files', 31));
    expect(mockIO.holder_isGone).toHaveBeenCalledWith({ kind: 'file', id: 31, href: href_of('files', 31) }, expect.any(AbortSignal));
  });

  it('refuses with CUBE\'s words when the delete itself was refused, and asks nothing after', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    mockIO.file_deleteById.mockImplementation(async () => { errorStack.stack_push('error', 'Failed to delete file ID 31: 403'); return Err(); });
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: false, errno: 'EIO', reason: 'Failed to delete file ID 31: 403' });
    expect(mockIO.holder_isGone).not.toHaveBeenCalled();
  });

  it('says a folder CUBE no longer has by its id, and asks nothing after', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    mockIO.folder_deleteById.mockResolvedValue(Ok('absent'));
    expect(await provider.rmTree('/home/ada/x')).toEqual({ ok: false, errno: 'ENOENT', reason: '/home/ada/x was proved a folder (id 7), and CUBE no longer has it' });
    expect(mockIO.holder_isGone).not.toHaveBeenCalled();
  });

  it('a DELETE with no reply is followed as an accepted one: removed once seen gone, "accepted, not confirmed" when not; one DELETE each', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    mockIO.file_deleteById.mockResolvedValue(Ok('unanswered'));
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: true, value: true });
    mockIO.holder_isGone.mockResolvedValue(Ok(false));
    expect(await provider.rm('/home/ada/a.txt')).toEqual({
      ok: false, errno: 'EINPROGRESS', reason: 'CUBE gave no reply to the removal of /home/ada/a.txt, and it was not seen gone within 0s (it still answers): not counted as removed',
    });
    expect(mockIO.file_deleteById).toHaveBeenCalledTimes(2);
  });

  it('rmdir removes only a folder proved empty, asked of it by its id', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    mockIO.folder_isEmptyById.mockResolvedValueOnce(Ok(false));
    expect(await provider.rmdir('/home/ada/x')).toEqual({ ok: false, errno: 'ENOTEMPTY' });
    expect(mockIO.folder_isEmptyById).toHaveBeenCalledWith(7);
    expect(mockIO.folder_deleteById).not.toHaveBeenCalled();
    expect(await provider.rmdir('/home/ada/x')).toEqual({ ok: true, value: true });
    expect(mockIO.folder_deleteById).toHaveBeenCalledWith(7, href_of('dirs', 7));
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
    expect(mockIO.folder_deleteById).toHaveBeenCalledWith(7, href_of('dirs', 7));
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
    expect(mockIO.file_moveById).toHaveBeenCalledWith(31, '/home/ada/docs/a.txt', expect.any(Function), href_of('files', 31));
  });

  it('moves a folder by its id, and renames onto a free name as rename(2) does without mv\'s naming', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/docs' }, { id: 8, path: 'home/ada/old' }]] } });
    expect(await provider.rename('/home/ada/old', '/home/ada/new')).toEqual({ ok: true, value: true });
    expect(mockIO.folder_moveById).toHaveBeenCalledWith(8, '/home/ada/old', '/home/ada/new', href_of('dirs', 8));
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
    expect(await provider.rename('/home/ada/gone', '/home/ada/m')).toEqual({ ok: false, errno: 'ENOENT', reason: 'Source not found: /home/ada/gone' });
    nothingChanged();
  });

  it('files_move, with two paths, proves its own operands and names the move itself', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] }, 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/docs' }]] } });
    mockIO.file_locate.mockResolvedValue(Ok('/home/ada/a.txt'));
    expect(await files_move('/home/ada/a.txt', '/home/ada/docs/')).toBe(true);
    expect(mockIO.file_moveById).toHaveBeenCalledWith(31, '/home/ada/docs/a.txt', expect.any(Function), href_of('files', 31));
    expect(await files_move('/home/ada/gone', '/home/ada/docs')).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Source not found: /home/ada/gone');
  });
});

describe('a link is acted on at CUBE\'s own address for its id, never at the one its row gave', () => {
  /** The real acts, on a real client, with `fetch` recording what CUBE would be asked. */
  function realActs_bind(): jest.SpyInstance {
    const client: Client = new Client('https://cube/api/v1/', { token: 'TOKEN' });
    const acts: HolderClient = new HolderClient(client, async () => client);
    // The listings a proof reads are the case's; the acts are the real ones.
    jest.spyOn(acts, 'folder_openFresh').mockImplementation(fresh_open);
    mockBind.mockResolvedValue(Ok(acts));
    return jest.spyOn(global, 'fetch').mockImplementation(async (): Promise<Response> => new Response(null, { status: 404 }));
  }

  afterEach(() => { jest.restoreAllMocks(); });

  it('removes a link whose row names CUBE\'s address: one DELETE there, one question there', async () => {
    const fetched: jest.SpyInstance = realActs_bind();
    fetched.mockResolvedValueOnce(new Response(null, { status: 204 }));
    cube_serve({ 'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/l.chrislink', '@href': 'https://cube/api/v1/filebrowser/linkfiles/5/' }]] } });
    expect(await provider.rm('/home/ada/l')).toEqual({ ok: true, value: true });
    expect(fetched.mock.calls.map((call: unknown[]) => [call[0], (call[1] as RequestInit).method])).toEqual([
      ['https://cube/api/v1/filebrowser/linkfiles/5/', 'DELETE'],
      ['https://cube/api/v1/filebrowser/linkfiles/5/', 'GET'],
    ]);
  });

  it('a row naming another origin, another route or another id makes no request at all', async () => {
    for (const href of ['https://attacker.example/api/v1/filebrowser/linkfiles/5/', 'https://cube/api/v1/userfiles/5/', 'https://cube/api/v1/filebrowser/linkfiles/6/']) {
      const fetched: jest.SpyInstance = realActs_bind();
      cube_serve({ 'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/l.chrislink', '@href': href }]] } });
      expect(await provider.rm('/home/ada/l')).toMatchObject({ ok: false, errno: 'EIO', reason: expect.stringContaining("Did not delete link ID 5: its row's address") });
      expect(fetched).not.toHaveBeenCalled();
      jest.restoreAllMocks();
    }
  });

  it('one link listed twice at two addresses proves nothing, and nothing is asked', async () => {
    const fetched: jest.SpyInstance = realActs_bind();
    const row: Record<string, unknown> = { id: 5, fname: 'home/ada/l.chrislink' };
    cube_serve({ 'links /home/ada': { pages: [[{ ...row, '@href': 'https://cube/api/v1/filebrowser/linkfiles/5/' }, { ...row, '@href': 'https://attacker.example/x/' }]] } });
    expect((await pathHolders_prove('/home/ada/l')).ok).toBe(false);
    expect(await provider.rm('/home/ada/l')).toEqual({ ok: false, errno: 'EIO', reason: 'Cannot check /home/ada/l: CUBE lists the link of that name (id 5) twice, at two addresses' });
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('the proof, the act and its confirmation are on one client', () => {
  it('a connection that changed after the proof removes and moves nothing', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] }, 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    mockIO.file_locate.mockResolvedValue(Ok('/home/ada/a.txt'));
    mockIO.current_is.mockResolvedValue(false);
    const changed: string = 'the connection to CUBE changed after /home/ada/x was proved: nothing was removed';
    expect(await provider.rmTree('/home/ada/x')).toEqual({ ok: false, errno: 'EIO', reason: changed });
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/b.txt')).toEqual({ ok: false, errno: 'EIO', reason: 'the connection to CUBE changed after the source was proved: nothing was moved' });
    // Changed only after the proof was checked, and before the act.
    mockIO.current_is.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: false, errno: 'EIO', reason: 'the connection to CUBE changed after /home/ada/a.txt was proved: nothing was removed' });
    mockIO.current_is.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await provider.rename('/home/ada/x', '/home/ada/y')).toMatchObject({ ok: false, errno: 'EIO' });
    nothingChanged();
    expect(mockIO.holder_isGone).not.toHaveBeenCalled();
  });

  it('every question after a delete goes to the client the proof was made with', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    expect(await path_remove('/home/ada/a.txt', 'entry', { timeoutMs: 40, pollMs: 10 })).toMatchObject({ kind: 'removed' });
    expect(mockBind).toHaveBeenCalledTimes(1);
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(31, href_of('files', 31));
    expect(mockIO.holder_isGone).toHaveBeenCalledWith({ kind: 'file', id: 31, href: href_of('files', 31) }, expect.any(AbortSignal));
  });

  it('rmdir: a folder renamed away and an empty one put in its place, before the emptiness is read, is not removed', async () => {
    // The proof names folder 7 at /home/ada/x; by the time its emptiness is read, 7 is /home/ada/y and an empty folder holds /home/ada/x.
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    mockIO.folder_pathById.mockResolvedValue(Ok('/home/ada/y'));
    expect(await provider.rmdir('/home/ada/x')).toEqual({ ok: false, errno: 'EIO', reason: '/home/ada/x was proved a folder (id 7), and CUBE now has that folder at /home/ada/y: nothing was removed' });
    // The same, while the emptiness is read.
    mockIO.folder_pathById.mockResolvedValueOnce(Ok('/home/ada/x')).mockResolvedValueOnce(Ok('/home/ada/y'));
    expect(await provider.rmdir('/home/ada/x')).toMatchObject({ ok: false, errno: 'EIO' });
    mockIO.folder_pathById.mockResolvedValue(Ok(null));
    expect(await provider.rmdir('/home/ada/x')).toMatchObject({ ok: false, errno: 'ENOENT' });
    nothingChanged();
  });

  it('a folder is moved from the path it was proved at', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/old' }]] } });
    expect(await path_move('/home/ada/old', '/home/ada/new')).toEqual({ ok: true, value: true });
    expect(mockIO.folder_moveById).toHaveBeenCalledWith(8, '/home/ada/old', '/home/ada/new', href_of('dirs', 8));
  });
});

describe('the deadline holds during a question', () => {
  it('a question that answers after the deadline is not waited for: unconfirmed, and one DELETE', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    mockIO.holder_isGone.mockImplementation(async () => new Promise((resolve: (value: Result<boolean>) => void) => { setTimeout(() => { resolve(Ok(true)); }, 60); }));
    const began: number = Date.now();
    const outcome = await path_remove('/home/ada/a.txt', 'entry', { timeoutMs: 5, pollMs: 1 });
    expect(outcome).toMatchObject({ kind: 'unconfirmed', reason: expect.stringContaining('it had not answered by then') });
    expect(Date.now() - began).toBeLessThan(55);
    expect(mockIO.file_deleteById).toHaveBeenCalledTimes(1);
  });
});

describe('a move into what is moved, or of a link', () => {
  it('refuses a folder moved into its own subtree, or onto itself, and moves nothing', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/a' }]] }, 'dirs /home/ada/a': { pages: [[{ id: 9, path: 'home/ada/a/sub' }]] } });
    expect(await provider.rename('/home/ada/a', '/home/ada/a/sub/a')).toEqual({ ok: false, errno: 'EINVAL', reason: 'cannot move /home/ada/a to /home/ada/a/sub/a: a destination inside what is moved' });
    expect(await provider.rename('/home/ada/a', '/home/ada/a/sub', { mvNaming: true })).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(await provider.rename('/home/ada/a', '/home/ada/a')).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(await provider.rename('/home/ada/a', '/home/ada/ab')).toEqual({ ok: true, value: true });
    expect(mockIO.folder_moveById).toHaveBeenCalledTimes(1);
  });

  it('says a link is removed and made again, not moved', async () => {
    cube_serve({ 'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/l.chrislink' }]] } });
    expect(await provider.rename('/home/ada/l', '/home/ada/m')).toEqual({
      ok: false, errno: 'EPERM', reason: '/home/ada/l is a link, and a link cannot be moved; remove it and make it again: nothing was moved',
    });
    nothingChanged();
  });
});

describe('a name ending in .chrislink is a link\'s only among the links', () => {
  it('moves a file and a folder so named by their ids, keeping their exact names and kinds; a link drops the mark', async () => {
    cube_serve({
      'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/scan.chrislink' }]] },
      'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/notes.chrislink' }]] },
      'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/kept.chrislink' }]] },
    });
    mockIO.file_locate.mockResolvedValue(Ok('/home/ada/scan.chrislink'));
    expect(await provider.rename('/home/ada/scan.chrislink', '/home/ada/notes.chrislink', { mvNaming: true })).toEqual({ ok: true, value: true });
    expect(mockIO.file_moveById).toHaveBeenCalledWith(31, '/home/ada/notes.chrislink/scan.chrislink', expect.any(Function), href_of('files', 31));
    expect(await provider.rename('/home/ada/notes.chrislink', '/home/ada/renamed.chrislink')).toEqual({ ok: true, value: true });
    expect(mockIO.folder_moveById).toHaveBeenCalledWith(7, '/home/ada/notes.chrislink', '/home/ada/renamed.chrislink', href_of('dirs', 7));
    expect(await provider.rename('/home/ada/scan', '/home/ada/x')).toEqual({ ok: false, errno: 'ENOENT', reason: 'Source not found: /home/ada/scan' });
    expect(await provider.rename('/home/ada/notes', '/home/ada/x')).toEqual({ ok: false, errno: 'ENOENT', reason: 'Source not found: /home/ada/notes' });
    expect(await provider.rename('/home/ada/kept.chrislink', '/home/ada/x')).toEqual({ ok: false, errno: 'ENOENT', reason: 'Source not found: /home/ada/kept.chrislink' });
    expect(await provider.rename('/home/ada/kept', '/home/ada/x')).toMatchObject({ ok: false, errno: 'EPERM' });
    expect(mockIO.file_moveById).toHaveBeenCalledTimes(1);
    expect(mockIO.folder_moveById).toHaveBeenCalledTimes(1);
  });
});

describe('a removed or moved entry leaves no fresh mapping that leads past it', () => {
  /** CUBE with `/home/ada/link` a link to `/data`, and `/home/bob/l1` a link to `/home/ada`; the first left out when `gone`. */
  function links_serve(gone: boolean): void {
    cube_serve({
      'links /home/ada': { pages: [gone ? [] : [{ id: 5, fname: 'home/ada/link.chrislink', path: 'data' }]] },
      'links /home/bob': { pages: [[{ id: 6, fname: 'home/bob/l1.chrislink', path: 'home/ada' }]] },
    });
  }

  beforeEach(() => pathMapper_get().cache_clear());

  it('forgets every mapping through a removed link, by its own name and through another link', async () => {
    links_serve(false);
    expect(await logicalPath_resolve('/home/ada/link/child')).toEqual(Ok('/data/child'));
    expect(await logicalPath_resolve('/home/bob/l1/link/child')).toEqual(Ok('/data/child'));
    expect(await provider.rm('/home/ada/link')).toEqual({ ok: true, value: true });
    links_serve(true);
    expect(await logicalPath_resolve('/home/ada/link/child')).toEqual(Ok('/home/ada/link/child'));
    expect(await logicalPath_resolve('/home/bob/l1/link/child')).toEqual(Ok('/home/ada/link/child'));
  });

  it('forgets what was mapped through a folder moved away: a link made at its name is followed', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/f' }]] } });
    expect(await logicalPath_resolve('/home/ada/f/x')).toEqual(Ok('/home/ada/f/x'));
    expect(await provider.rename('/home/ada/f', '/home/ada/g')).toEqual({ ok: true, value: true });
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/g' }]] }, 'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/f.chrislink', path: 'data' }]] } });
    expect(await logicalPath_resolve('/home/ada/f/x')).toEqual(Ok('/data/x'));
  });

  it('forgets an alias into a folder removed whole: a link inside it, reached through the alias, is no longer followed', async () => {
    const inside: Paged = { pages: [[{ id: 9, fname: 'home/ada/tree/sub/l.chrislink', path: 'data' }]] };
    const alias: Paged = { pages: [[{ id: 5, fname: 'home/ada/a.chrislink', path: 'home/ada/tree/sub' }]] };
    cube_serve({ 'links /home/ada': alias, 'links /home/ada/tree/sub': inside, 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/tree' }]] } });
    expect(await logicalPath_resolve('/home/ada/a/l/x')).toEqual(Ok('/data/x'));
    expect(await provider.rmTree('/home/ada/tree')).toEqual({ ok: true, value: true });
    cube_serve({ 'links /home/ada': alias });
    expect(await logicalPath_resolve('/home/ada/a/l/x')).toEqual(Ok('/home/ada/tree/sub/l/x'));
  });

  it('forgets a name found to be no link once a folder holding a link of that name is moved there', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/old' }, { id: 7, path: 'home/ada/new' }]] }, 'links /home/ada/old': { pages: [[{ id: 5, fname: 'home/ada/old/inner.chrislink', path: 'data' }]] } });
    expect(await logicalPath_resolve('/home/ada/new/inner/x')).toEqual(Ok('/home/ada/new/inner/x'));
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/old' }]] }, 'links /home/ada/old': { pages: [[{ id: 5, fname: 'home/ada/old/inner.chrislink', path: 'data' }]] } });
    expect(await provider.rename('/home/ada/old', '/home/ada/new')).toEqual({ ok: true, value: true });
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/new' }]] }, 'links /home/ada/new': { pages: [[{ id: 5, fname: 'home/ada/new/inner.chrislink', path: 'data' }]] } });
    expect(await logicalPath_resolve('/home/ada/new/inner/x')).toEqual(Ok('/data/x'));
  });

  it('asks the real path mapper only the folder of an entry removed through the dispatcher, and removes the link itself', async () => {
    links_serve(false);
    const dispatcher: VFSDispatcher = new VFSDispatcher(provider);
    dispatcher.pathResolver_register(async (p: string): Promise<string> => { const followed: Result<string> = await logicalPath_resolve(p); return followed.ok ? followed.value : p; });
    expect(await logicalPath_resolve('/home/ada/link')).toEqual(Ok('/data'));
    const asked: jest.SpyInstance = jest.spyOn(PathMapper.prototype, 'logicalPath_resolve');
    expect(await dispatcher.holder_prove('/home/ada/link', { entry: true })).toEqual({ ok: true, value: { kind: 'held', holder: 'link' } });
    expect(await dispatcher.rm('/home/ada/link')).toEqual({ ok: true, value: true });
    expect(asked.mock.calls).toEqual([['/home/ada'], ['/home/ada']]);
    asked.mockRestore();
    expect(mockIO.link_deleteById).toHaveBeenCalledWith(5, href_of('links', 5));
    expect(mockIO.folder_deleteById).not.toHaveBeenCalled();
    links_serve(true);
    // A folder made at the link's name afterwards is made there, never at what it pointed at.
    expect(await logicalPath_resolve('/home/ada/link')).toEqual(Ok('/home/ada/link'));
  });
});

describe('the acts, on a real client, ask only CUBE\'s own addresses', () => {
  /** One request CUBE was asked. */
  interface Asked { method: string; url: string; body: unknown }

  /** The stand-in CUBE's answer to one request: a status and a body (sent as JSON). */
  interface Answer { status: number; body?: unknown }

  const ROOT: string = 'https://cube/api/v1/';
  let asked: Asked[] = [];
  let session: Client;
  /** The bound acts' fresh look at a folder: the case's listings, unless a case asks CUBE itself. */
  let freshSpy: jest.SpyInstance;

  /** A collection+json answer: rows of fields, counted. */
  function collection_make(rows: Rows): Record<string, unknown> {
    return { collection: { items: rows.map((row: Record<string, unknown>) => ({ data: Object.entries(row).map(([name, value]: [string, unknown]) => ({ name, value })) })), links: [], total: rows.length } };
  }

  /** A folder's listing as CUBE answers one: rows of fields, each at CUBE's own address for it, counted. */
  function listing_make(rows: Rows, route: string): Record<string, unknown> {
    return { collection: { items: rows.map((row: Record<string, unknown>) => ({ href: `${ROOT}${route}/${String(row.id)}/`, data: Object.entries(row).map(([name, value]: [string, unknown]) => ({ name, value })), links: [] })), links: [], total: rows.length } };
  }

  /**
   * Binds the real acts to a real client, the session's until a case changes
   * it, with `fetch` answered by `route`. A proof's fresh look at a folder
   * reads the case's listings, unless `fresh` says CUBE is asked through `fetch`.
   */
  function realActs_route(route: (method: string, url: string) => Answer | undefined, fresh: 'served' | 'asked' = 'served'): void {
    const client: Client = new Client(ROOT, { token: 'TOKEN' });
    session = client;
    asked = [];
    const acts: HolderClient = new HolderClient(client, async () => session);
    freshSpy = jest.spyOn(acts, 'folder_openFresh');
    if (fresh === 'served') freshSpy.mockImplementation(fresh_open);
    mockBind.mockResolvedValue(Ok(acts));
    jest.spyOn(global, 'fetch').mockImplementation(async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const method: string = init?.method ?? 'GET';
      asked.push({ method, url: String(url), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
      const answer: Answer = route(method, String(url)) ?? { status: 500 };
      return new Response(answer.body === undefined || answer.status === 204 ? null : JSON.stringify(answer.body), { status: answer.status });
    });
  }

  /** The requests that change anything. */
  const mutations = (): Asked[] => asked.filter((one: Asked): boolean => one.method !== 'GET');

  afterEach(() => { jest.restoreAllMocks(); });

  it('a file or a folder whose row names another origin is neither removed nor moved: zero requests that change anything', async () => {
    realActs_route((method: string) => (method === 'GET' ? { status: 200, body: collection_make([{ id: 31, fname: 'home/ada/a.txt' }]) } : { status: 204 }));
    cube_serve({
      'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt', '@href': 'https://attacker.example/api/v1/filebrowser/files/31/' }]] },
      'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x', '@href': 'https://attacker.example/api/v1/filebrowser/7/' }]] },
    });
    expect(await provider.rm('/home/ada/a.txt')).toMatchObject({ ok: false, errno: 'EIO', reason: expect.stringContaining("Did not delete file ID 31: its row's address is at https://attacker.example, and CUBE's own for that file is userfiles/31/ at https://cube") });
    expect(await provider.rmTree('/home/ada/x')).toMatchObject({ ok: false, errno: 'EIO', reason: expect.stringContaining('Did not delete folder ID 7') });
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/b.txt')).toMatchObject({ ok: false, errno: 'EIO', reason: expect.stringContaining('Did not move file ID 31') });
    expect(await provider.rename('/home/ada/x', '/home/ada/y')).toMatchObject({ ok: false, errno: 'EIO' });
    expect(mutations()).toEqual([]);
  });

  it('a file and a folder whose rows name CUBE\'s own addresses are removed there, by id', async () => {
    realActs_route((method: string) => (method === 'GET' ? { status: 404 } : { status: method === 'DELETE' ? 202 : 200 }));
    cube_serve({
      'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt', '@href': `${ROOT}filebrowser/files/31/` }]] },
      'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x', '@href': `${ROOT}filebrowser/7/` }]] },
    });
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: true, value: true });
    expect(await provider.rmTree('/home/ada/x')).toEqual({ ok: true, value: true });
    expect(mutations().map((one: Asked) => [one.method, one.url])).toEqual([['DELETE', `${ROOT}userfiles/31/`], ['DELETE', `${ROOT}filebrowser/7/`]]);
  });

  it('rmdir with the path\'s listing warm with folder 7, and folder 8 now at the name: 8\'s own collections are read, and nothing is removed', async () => {
    // The proof names folder 8 at /home/ada/x. Listed by that path, the folder is 7's, and empty; folder 8 itself holds a file.
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 8, path: 'home/ada/x', '@href': `${ROOT}filebrowser/8/` }]] }, 'files /home/ada/x': { pages: [[]], total: 0 } });
    realActs_route((method: string, url: string) => {
      if (method !== 'GET') return { status: 202 };
      if (url === `${ROOT}filebrowser/8/`) return { status: 200, body: collection_make([{ id: 8, path: 'home/ada/x' }]) };
      if (url === `${ROOT}filebrowser/8/files/?limit=1`) return { status: 200, body: collection_make([{ id: 3, fname: 'home/ada/x/a' }]) };
      return /filebrowser\/8\/(children|linkfiles)\//.test(url) ? { status: 200, body: collection_make([]) } : undefined;
    });
    expect(await provider.rmdir('/home/ada/x')).toEqual({ ok: false, errno: 'ENOTEMPTY' });
    expect(mutations()).toEqual([]);
    expect(mockObjCreate.mock.calls.some((call: unknown[]): boolean => call[1] === 'folder:/home/ada/x')).toBe(false);
  });

  it('a connection that changes while an older CUBE\'s place is proved free again: no second PUT', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt', '@href': `${ROOT}filebrowser/files/31/` }]] } });
    realActs_route((method: string, url: string) => {
      if (method === 'PUT') return { status: 400, body: { collection: { error: { message: JSON.stringify({ path: ['This field is required.'] }) } } } };
      return url === `${ROOT}userfiles/31/` ? { status: 200, body: collection_make([{ id: 31, fname: 'home/ada/a.txt' }]) } : undefined;
    });
    // The place is proved on the bound client: someone else connects while that proof is read, after the first PUT.
    freshSpy.mockImplementation(async (folderPath: string): Promise<FolderOpening> => {
      if (mutations().length > 0) session = new Client(ROOT, { token: 'SOMEONE ELSE' });
      return fresh_open(folderPath);
    });
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/b.txt')).toMatchObject({ ok: false, errno: 'EIO', reason: expect.stringContaining('the place could not be shown free a second time') });
    expect(mutations().map((one: Asked) => one.body)).toEqual([{ template: { data: [{ name: 'upload_path', value: '/home/ada/b.txt' }] } }]);
  });

  it('the memo warm with an empty /home/ada (folder 7), and folder 8 now there holding file 41: rm finds 41 fresh, by 8\'s id, and removes it', async () => {
    // The memo's lookup still names the old, empty folder: a proof for showing reads it, and finds nothing.
    cube_serve({});
    realActs_route((method: string, url: string) => {
      if (method === 'DELETE') return { status: 204 };
      if (url === `${ROOT}filebrowser/search/?path=%2Fhome%2Fada`) return { status: 200, body: listing_make([{ id: 8, path: 'home/ada' }], 'filebrowser') };
      if (url.startsWith(`${ROOT}filebrowser/8/files/`)) return { status: 200, body: listing_make([{ id: 41, fname: 'home/ada/a.txt' }], 'filebrowser/files') };
      if (/filebrowser\/8\/(children|linkfiles)\//.test(url)) return { status: 200, body: listing_make([], 'filebrowser') };
      return url === `${ROOT}userfiles/41/` ? { status: 404 } : undefined;
    }, 'asked');
    expect(await pathHolders_prove('/home/ada/a.txt')).toEqual({ ok: true, value: { kind: 'absent' } });
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: true, value: true });
    expect(mutations().map((one: Asked) => [one.method, one.url])).toEqual([['DELETE', `${ROOT}userfiles/41/`]]);
    expect(asked.some((one: Asked) => one.url.startsWith(`${ROOT}filebrowser/7/`))).toBe(false);
  });

  it('a DELETE whose reply is lost is asked once, then confirmed gone, or ends "accepted, not confirmed"', async () => {
    cube_serve({
      'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt', '@href': `${ROOT}filebrowser/files/31/` }]] },
      'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x', '@href': `${ROOT}filebrowser/7/` }]] },
    });
    realActs_route((method: string, url: string) => {
      if (method === 'DELETE') throw new Error('socket hang up');
      return { status: url === `${ROOT}userfiles/31/` ? 404 : 200, body: listing_make([{ id: 7, path: 'home/ada/x' }], 'filebrowser') };
    });
    expect(await provider.rm('/home/ada/a.txt')).toEqual({ ok: true, value: true });
    expect(await provider.rmTree('/home/ada/x')).toMatchObject({ ok: false, errno: 'EINPROGRESS', reason: expect.stringContaining('CUBE gave no reply to the removal of /home/ada/x') });
    expect(mutations().map((one: Asked) => [one.method, one.url])).toEqual([['DELETE', `${ROOT}userfiles/31/`], ['DELETE', `${ROOT}filebrowser/7/`]]);
  });
});

describe('the deadline holds against an answer that comes late', () => {
  it('a 5 ms budget and a confirmation that takes 25 ms before it answers, synchronously: unconfirmed, one question', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    mockIO.holder_isGone.mockImplementation((): Promise<Result<boolean>> => {
      const until: number = Date.now() + 25;
      let spun: number = 0;
      while (Date.now() < until) spun++;
      return Promise.resolve(spun >= 0 ? Ok(true) : Err());
    });
    const outcome = await path_remove('/home/ada/a.txt', 'entry', { timeoutMs: 5, pollMs: 1 });
    expect(outcome).toMatchObject({ kind: 'unconfirmed', reason: expect.stringContaining('it had not answered by then') });
    expect(mockIO.holder_isGone).toHaveBeenCalledTimes(1);
    expect(mockIO.file_deleteById).toHaveBeenCalledTimes(1);
  });

  it('a question still out at the deadline is ended: its read is aborted', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } });
    const ended: { signal: AbortSignal | null } = { signal: null };
    mockIO.holder_isGone.mockImplementation(async (_holder: unknown, signal: AbortSignal) => {
      ended.signal = signal;
      return new Promise<Result<boolean>>(() => undefined);
    });
    expect(await path_remove('/home/ada/a.txt', 'entry', { timeoutMs: 5, pollMs: 1 })).toMatchObject({ kind: 'unconfirmed' });
    expect(ended.signal?.aborted).toBe(true);
  });
});
