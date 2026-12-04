/**
 * @file Where a copy lands, chosen once by the native mount, and every failure of a copy said, through real salsa paging.
 *
 * The native mount's `cp`, the copy's whole walk of its source, the proofs
 * and cumin's own resource walk all run; only CUBE's answers are stand-ins
 * (`./support/holderStage`).
 */
import { cuminMock_make, mockDownload, mockIO } from './support/holderMocks';

jest.mock('@fnndsc/cumin', () => cuminMock_make());
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: { path_isVirtual: (): boolean => false } }));

import { Err, Ok } from '@fnndsc/cumin';
import { vfs_fail, vfs_ok, type VfsOutcome } from '@fnndsc/fond';

import { files_copyTree } from '../src/files/copy';
import { NativeVfsProvider } from '../src/vfs/providers/native';
import { cube, cube_serve, HUNDRED_FILES, nothingWritten, output_silence, stack_says, stage_reset, uploads_list } from './support/holderStage';
import type { Paged } from './support/cubePages';

const provider: NativeVfsProvider = new NativeVfsProvider({ timeoutMs: 40, pollMs: 10 });

beforeAll(output_silence);

beforeEach(stage_reset);

/** /home/ada/src: a file, and a folder holding a file; /home/ada/a.txt; and whatever the case adds. */
function source_serve(extra: Record<string, Paged> = {}, missing: string[] = []): void {
  cube_serve({
    'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }, ...(extra['dirs /home/ada']?.pages[0] ?? [])]] },
    'files /home/ada': { pages: [[{ id: 40, fname: 'home/ada/a.txt' }, ...(extra['files /home/ada']?.pages[0] ?? [])]] },
    'files /home/ada/src': { pages: [[{ id: 41, fname: 'home/ada/src/one.txt' }]] },
    'dirs /home/ada/src': { pages: [[{ id: 70, path: 'home/ada/src/sub' }]] },
    'files /home/ada/src/sub': { pages: [[{ id: 43, fname: 'home/ada/src/sub/two.txt' }]] },
    ...Object.fromEntries(Object.entries(extra).filter(([key]: [string, Paged]) => key !== 'dirs /home/ada' && key !== 'files /home/ada')),
  }, missing);
}

/** Every path a folder was made at. */
function folders_made(): string[] {
  return mockIO.folder_create.mock.calls.map((call: unknown[]) => String(call[0]));
}

describe('cp -r src dest, by what dest is', () => {
  it('absent: dest is the copy', async () => {
    source_serve({}, ['/home/ada/dst']);
    expect(await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true })).toEqual(vfs_ok(true));
    expect(folders_made()).toEqual(['/home/ada/dst', '/home/ada/dst/sub']);
    expect(uploads_list()).toEqual(['/home/ada/dst/one.txt', '/home/ada/dst/sub/two.txt']);
  });

  it('a folder: the copy is dest/src', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } }, ['/home/ada/dst/src']);
    expect(await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true })).toEqual(vfs_ok(true));
    expect(folders_made()).toEqual(['/home/ada/dst/src', '/home/ada/dst/src/sub']);
    expect(uploads_list()).toEqual(['/home/ada/dst/src/one.txt', '/home/ada/dst/src/sub/two.txt']);
  });

  it('dest/src a folder already: its children merge create-only, never dest/src/src', async () => {
    source_serve({
      'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] },
      'dirs /home/ada/dst': { pages: [[{ id: 81, path: 'home/ada/dst/src' }]] },
      'files /home/ada/dst/src': { pages: [[{ id: 90, fname: 'home/ada/dst/src/one.txt' }]] },
    });
    const copied: VfsOutcome = await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true });
    expect(copied).toEqual(vfs_fail('EEXIST', 'copy to /home/ada/dst/src: 1 of 3 entries not copied, the first one.txt (already held); nothing was written over'));
    expect(folders_made()).toEqual(['/home/ada/dst/src/sub']);
    expect(uploads_list()).toEqual(['/home/ada/dst/src/sub/two.txt']);
    const asked: string[] = [...folders_made(), ...uploads_list(), ...mockIO.folder_openFresh.mock.calls.map((call: unknown[]) => String(call[0]))];
    expect(asked.some((where: string): boolean => where.includes('/src/src'))).toBe(false);
  });

  it('an empty folder is copied, into nothing and into a folder', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/empty' }, { id: 80, path: 'home/ada/dst' }]] } }, ['/home/ada/new', '/home/ada/dst/empty']);
    expect(await provider.cp('/home/ada/empty', '/home/ada/new', { recursive: true })).toEqual(vfs_ok(true));
    expect(await provider.cp('/home/ada/empty', '/home/ada/dst', { recursive: true })).toEqual(vfs_ok(true));
    expect(folders_made()).toEqual(['/home/ada/new', '/home/ada/dst/empty']);
    expect(uploads_list()).toEqual([]);
  });

  it('-r on a file copies its bytes: to dest when nothing is there, into dest when it is a folder', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } });
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/b.txt', { recursive: true })).toEqual(vfs_ok(true));
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/dst', { recursive: true })).toEqual(vfs_ok(true));
    expect(uploads_list()).toEqual(['/home/ada/b.txt', '/home/ada/dst/a.txt']);
  });

  it('into a folder, the copy takes the name asked, not the source\'s own', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } });
    expect(await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true, name: 'mylink' })).toEqual(vfs_ok(true));
    expect(folders_made()).toEqual(['/home/ada/dst/mylink', '/home/ada/dst/mylink/sub']);
  });

  it.each([['..'], ['a/b'], [''], ['nul\0']])('a name that is not one component (%j) is EINVAL, and nothing is written', async (name: string) => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } });
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/dst', { name })).toMatchObject({ ok: false, errno: 'EINVAL' });
    nothingWritten();
  });
});

describe('a destination that must be one folder', () => {
  it('nothing there is ENOENT, a file ENOTDIR, a folder and a file EPERM, a refused page EIO: nothing is written', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/twin' }]] }, 'files /home/ada': { pages: [[{ id: 81, fname: 'home/ada/twin' }]] } });
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/nowhere', { intoFolder: true })).toMatchObject({ ok: false, errno: 'ENOENT' });
    expect(await provider.cp('/home/ada/src', '/home/ada/a.txt', { recursive: true, intoFolder: true })).toMatchObject({ ok: false, errno: 'ENOTDIR' });
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/twin', { intoFolder: true })).toMatchObject({ ok: false, errno: 'EPERM' });
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 40, fname: 'home/ada/a.txt' }]], failAt: 1 }, 'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }]] } });
    expect(await provider.cp('/home/ada/src', '/home/ada/x', { recursive: true, intoFolder: true })).toMatchObject({ ok: false, errno: 'EIO' });
    nothingWritten();
  });
});

describe('a copy into itself', () => {
  it('is EINVAL, below the source or at it, and nothing is written', async () => {
    source_serve();
    expect(await provider.cp('/home/ada/src', '/home/ada/src/sub', { recursive: true })).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(await provider.cp('/home/ada/src', '/home/ada', { recursive: true })).toMatchObject({ ok: false, errno: 'EINVAL' });
    nothingWritten();
  });

  it('the copy PACS makes is refused the same, an empty folder into its own child or onto itself', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/empty' }]] } }, ['/home/ada/empty/child']);
    const copied: { ok: boolean; reason?: string } = await files_copyTree('/home/ada/empty', '/home/ada/empty/child');
    expect(copied.ok).toBe(false);
    expect(copied.reason).toContain('cannot copy /home/ada/empty to /home/ada/empty/child: a destination inside what is copied');
    expect((await files_copyTree('/home/ada/empty', '/home/ada/empty/')).ok).toBe(false);
    nothingWritten();
  });
});

describe('every failure of a copy fails it, and says the first and how many', () => {
  it('a refused child folder: nothing below it is written, and what is below is counted apart', async () => {
    source_serve({}, ['/home/ada/dst']);
    const made: (where: string) => Promise<unknown> = mockIO.folder_create.getMockImplementation() as (where: string) => Promise<unknown>;
    mockIO.folder_create.mockImplementation(async (where: string) => (where === '/home/ada/dst/sub' ? Err() : made(where)));
    const copied: VfsOutcome = await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true });
    expect(copied).toEqual(vfs_fail('EIO', 'copy to /home/ada/dst: 1 of 3 entries not copied, the first sub (CUBE refused to make it); 1 entry below a refused folder not tried; nothing was written over'));
    expect(uploads_list()).toEqual(['/home/ada/dst/one.txt']);
  });

  it('a refused second page of a nested folder, or a count above the rows sent: nothing is written at all', async () => {
    source_serve({ 'files /home/ada/src/sub': { pages: [HUNDRED_FILES, [{ id: 43, fname: 'home/ada/src/sub/two.txt' }]], failAt: 1 } }, ['/home/ada/dst']);
    expect(await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true })).toMatchObject({ ok: false, errno: 'EIO', reason: 'copy: /home/ada/src could not be read whole: nothing was copied' });
    source_serve({ 'files /home/ada/src/sub': { pages: [[{ id: 43, fname: 'home/ada/src/sub/two.txt' }]], total: 7 } }, ['/home/ada/dst']);
    expect(await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true })).toMatchObject({ ok: false, errno: 'EIO' });
    nothingWritten();
  });

  it('a root proved free that turns up before the copy makes it is refused: nothing is written, an empty source included', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 78, path: 'home/ada/empty' }]] } }, ['/home/ada/dst']);
    mockIO.folder_create.mockResolvedValue(Ok('existed'));
    expect(await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true })).toMatchObject({ ok: false, errno: 'EIO', reason: 'copy: /home/ada/dst was proved free, and a folder turned up there before the copy made it: nothing was copied' });
    expect(await provider.cp('/home/ada/empty', '/home/ada/dst', { recursive: true })).toMatchObject({ ok: false, errno: 'EIO' });
    mockIO.folder_create.mockResolvedValue(Ok('present'));
    const copied: { ok: boolean; reason?: string } = await files_copyTree('/home/ada/src', '/home/ada/dst');
    expect(copied.ok).toBe(false);
    expect(copied.reason).toContain('a folder there now may not be the copy\'s');
    expect(uploads_list()).toEqual([]);
    expect(folders_made()).toEqual(['/home/ada/dst', '/home/ada/dst', '/home/ada/dst']);
  });
});

describe('the folder a copy goes into, proved again before anything is written', () => {
  it('-t: gone while the source is read, nothing is made in it, so nothing makes it again', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } }, ['/home/ada/dst/src']);
    const opened: (id: number) => unknown = mockIO.folder_openById.getMockImplementation() as (id: number) => unknown;
    mockIO.folder_openById.mockImplementation((id: number) => {
      if (id === 79) cube.serve({ ...cube.answers, 'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }]] } }, ['/home/ada/dst', '/home/ada/dst/src']);
      return opened(id);
    });
    const copied: VfsOutcome = await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true, intoFolder: true });
    expect(copied).toMatchObject({ ok: false, errno: 'EIO', reason: 'copy: /home/ada/dst is no folder to copy into once the source was read (nothing there): nothing was copied' });
    nothingWritten();
  });
});

describe('the folder a file is copied into, proved again once its bytes are read', () => {
  it.each([['-t', { intoFolder: true }], ['a folder named as the destination', {}]])('%s: gone while the bytes are read, nothing is stored, so nothing makes it again', async (_how: string, asked: { intoFolder?: boolean }) => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } }, ['/home/ada/dst/a.txt']);
    mockDownload.mockImplementation(async (id: number) => {
      cube.serve({ ...cube.answers, 'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }]] } }, ['/home/ada/dst', '/home/ada/dst/a.txt']);
      return Buffer.from(`bytes of ${String(id)}`);
    });
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/dst', asked)).toEqual(vfs_fail('ENOENT', 'copy: /home/ada/dst is not a folder to copy into (nothing is there) once the source was read: nothing was copied'));
    expect(mockDownload).toHaveBeenCalledTimes(1);
    nothingWritten();
  });

  it('-t: gone after it was proved again, when the store proves the copy\'s own path: ENOENT, never a free child that makes it again', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } }, ['/home/ada/dst/a.txt']);
    let read: boolean = false;
    mockDownload.mockImplementation(async (id: number) => { read = true; return Buffer.from(`bytes of ${String(id)}`); });
    const fresh: (where: string) => unknown = mockIO.folder_openFresh.getMockImplementation() as (where: string) => unknown;
    mockIO.folder_openFresh.mockImplementation((where: string) => {
      if (read && where === '/home/ada/dst') cube.serve({ ...cube.answers, 'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }]] } }, ['/home/ada/dst', '/home/ada/dst/a.txt']);
      return fresh(where);
    });
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/dst', { intoFolder: true })).toMatchObject({ ok: false, errno: 'ENOENT', reason: expect.stringContaining('Could not write /home/ada/dst/a.txt: /home/ada/dst, the folder it goes into, is gone. Nothing was written.') });
    nothingWritten();
  });

  it('a file there in its place while the bytes are read: ENOTDIR, nothing stored', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } }, ['/home/ada/dst/a.txt']);
    mockDownload.mockImplementation(async (id: number) => {
      cube.serve({ ...cube.answers, 'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/src' }]] }, 'files /home/ada': { pages: [[{ id: 40, fname: 'home/ada/a.txt' }, { id: 96, fname: 'home/ada/dst' }]] } }, ['/home/ada/dst/a.txt']);
      return Buffer.from(`bytes of ${String(id)}`);
    });
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/dst', { intoFolder: true })).toMatchObject({ ok: false, errno: 'ENOTDIR' });
    nothingWritten();
  });

  it('the folder still there: the file is stored in it', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } }, ['/home/ada/dst/a.txt']);
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/dst', { intoFolder: true })).toEqual(vfs_ok(true));
    expect(uploads_list()).toEqual(['/home/ada/dst/a.txt']);
  });
});

describe('a folder proved there for a merge', () => {
  it('gone while the source is read takes nothing, and the copy fails, an empty source included', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/empty' }, { id: 80, path: 'home/ada/dst' }]] },
      'dirs /home/ada/dst': { pages: [[{ id: 81, path: 'home/ada/dst/empty' }]] },
    });
    const opened: (id: number) => unknown = mockIO.folder_openById.getMockImplementation() as (id: number) => unknown;
    mockIO.folder_openById.mockImplementation((id: number) => {
      if (id === 79) cube.serve({ ...cube.answers, 'dirs /home/ada/dst': { pages: [[]] } }, ['/home/ada/dst/empty']);
      return opened(id);
    });
    const copied: VfsOutcome = await provider.cp('/home/ada/empty', '/home/ada/dst', { recursive: true });
    expect(copied).toMatchObject({ ok: false, reason: 'copy: /home/ada/dst/empty was a folder to copy into, and could not be proved one once the source was read (nothing there): nothing was copied' });
    nothingWritten();
  });

  it('a file beside it of its name, turned up while the source is read, takes nothing', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/empty' }, { id: 80, path: 'home/ada/dst' }]] },
      'dirs /home/ada/dst': { pages: [[{ id: 81, path: 'home/ada/dst/empty' }]] },
    });
    const opened: (id: number) => unknown = mockIO.folder_openById.getMockImplementation() as (id: number) => unknown;
    mockIO.folder_openById.mockImplementation((id: number) => {
      if (id === 79) cube.serve({ ...cube.answers, 'files /home/ada/dst': { pages: [[{ id: 95, fname: 'home/ada/dst/empty' }]] } });
      return opened(id);
    });
    expect(await provider.cp('/home/ada/empty', '/home/ada/dst', { recursive: true })).toMatchObject({ ok: false, reason: expect.stringContaining('could not be proved one once the source was read (a folder and a file there)') });
    nothingWritten();
  });

  it('still standing after the source is read is copied into', async () => {
    cube_serve({
      'dirs /home/ada': { pages: [[{ id: 79, path: 'home/ada/empty' }, { id: 80, path: 'home/ada/dst' }]] },
      'dirs /home/ada/dst': { pages: [[{ id: 81, path: 'home/ada/dst/empty' }]] },
    });
    expect(await provider.cp('/home/ada/empty', '/home/ada/dst', { recursive: true })).toEqual(vfs_ok(true));
    nothingWritten();
  });
});

describe('every path a copy writes is asked of the check it was given', () => {
  /** A check that refuses one path and what is below it as another mount's. */
  const refusing = (blocked: string) => ({
    finalPath_check(final: string): VfsOutcome {
      return final === blocked || final.startsWith(`${blocked}/`) ? vfs_fail('EXDEV', `${final} is another mount's`) : vfs_ok(true);
    },
  });

  it('the root, before anything is written: by the native mount and by the copy PACS makes', async () => {
    source_serve({}, ['/home/ada/dst']);
    expect(await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true, ...refusing('/home/ada/dst') })).toEqual(vfs_fail('EXDEV', '/home/ada/dst is another mount\'s'));
    expect(await provider.cp('/home/ada/a.txt', '/home/ada/dst', refusing('/home/ada/dst'))).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect((await files_copyTree('/home/ada/src', '/home/ada/dst', refusing('/home/ada/dst'))).ok).toBe(false);
    nothingWritten();
  });

  it('each entry below it: one refused is said with its own errno, and what is below it is left untouched', async () => {
    source_serve({}, ['/home/ada/dst']);
    const copied: VfsOutcome = await provider.cp('/home/ada/src', '/home/ada/dst', { recursive: true, ...refusing('/home/ada/dst/sub') });
    expect(copied).toEqual(vfs_fail('EXDEV', 'copy to /home/ada/dst: 1 of 3 entries not copied, the first sub (/home/ada/dst/sub is another mount\'s); 1 entry below a refused folder not tried; nothing was written over'));
    expect(folders_made()).toEqual(['/home/ada/dst']);
    expect(uploads_list()).toEqual(['/home/ada/dst/one.txt']);
  });

  it('a move\'s derived place, before the move', async () => {
    source_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } });
    expect(await provider.rename('/home/ada/a.txt', '/home/ada/dst', { mvNaming: true, ...refusing('/home/ada/dst/a.txt') })).toMatchObject({ ok: false, errno: 'EXDEV' });
    nothingWritten();
    expect(cube.answers['files /home/ada']?.pages[0]).toContainEqual({ id: 40, fname: 'home/ada/a.txt' });
  });
});
