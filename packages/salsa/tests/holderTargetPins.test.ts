/**
 * @file Branch pins for where a copy goes and when a folder is made: every
 * answer the destination's proof can give a copy (a failure above it, a
 * folder it goes into, twins, nothing, a file where a folder must be) and
 * every refusal `files_mkdir` says, on the holder stage of real salsa paging.
 */
import { cuminMock_make, mockBind, mockIO } from './support/holderMocks';

jest.mock('@fnndsc/cumin', () => cuminMock_make());
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: { path_isVirtual: (): boolean => false } }));

import { Err } from '@fnndsc/cumin';
import { path_copy } from '../src/files/copy';
import { files_mkdir } from '../src/files/create';
import { cube_serve, HUNDRED_FILES, nothingWritten, output_silence, stack_says, stage_reset, uploads_list } from './support/holderStage';

beforeAll(output_silence);

beforeEach(stage_reset);

describe('path_copy: the destination as proved', () => {
  it('refuses a name that is not one component before anything is asked', async () => {
    expect(await path_copy('/home/ada/a.txt', '/home/ada/dst', { recursive: false, name: 'a/b' })).toEqual({ ok: false, errno: 'EINVAL', reason: 'the name "a/b" holds a slash, and is not one name: nothing was copied' });
    expect(mockBind).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('is EIO with no connection, and nothing is proved', async () => {
    mockBind.mockResolvedValueOnce(Err());
    expect(await path_copy('/home/ada/a.txt', '/home/ada/b.txt', { recursive: false })).toMatchObject({ ok: false, errno: 'EIO' });
    nothingWritten();
  });

  it('is ENOTDIR when a file holds a folder above the destination', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 41, fname: 'home/ada/a.txt' }, { id: 31, fname: 'home/ada/report.csv' }]] } }, ['/home/ada/report.csv']);
    expect(await path_copy('/home/ada/a.txt', '/home/ada/report.csv/under', { recursive: false })).toMatchObject({ ok: false, errno: 'ENOTDIR' });
    nothingWritten();
  });

  it('is EIO when the destination\'s folder will not list whole', async () => {
    cube_serve({
      'files /home/ada': { pages: [[{ id: 41, fname: 'home/ada/a.txt' }]] },
      'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] },
      'files /home/ada/dst': { pages: [HUNDRED_FILES, [{ id: 99, fname: 'home/ada/dst/z' }]], failAt: 1 },
    });
    expect(await path_copy('/home/ada/a.txt', '/home/ada/dst/c.txt', { recursive: false })).toMatchObject({ ok: false, errno: 'EIO' });
    nothingWritten();
  });

  it('is EINVAL when the source\'s own name cannot sit inside a destination folder', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] } });
    expect(await path_copy('/', '/home/ada/dst', { recursive: true })).toEqual({ ok: false, errno: 'EINVAL', reason: 'the name "" is empty, and is not one name: nothing was copied' });
    nothingWritten();
  });

  it('is EIO when the path inside a destination folder cannot be proved', async () => {
    cube_serve({
      'files /home/ada': { pages: [[{ id: 41, fname: 'home/ada/a.txt' }]] },
      'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] },
      'files /home/ada/dst': { pages: [HUNDRED_FILES, [{ id: 99, fname: 'home/ada/dst/z' }]], failAt: 1 },
    });
    expect(await path_copy('/home/ada/a.txt', '/home/ada/dst', { recursive: false })).toMatchObject({ ok: false, errno: 'EIO' });
    nothingWritten();
  });

  it('is EPERM when twins share the destination', async () => {
    cube_serve({
      'files /home/ada': { pages: [[{ id: 41, fname: 'home/ada/a.txt' }, { id: 42, fname: 'home/ada/dst' }]] },
      'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] },
    });
    const copied = await path_copy('/home/ada/a.txt', '/home/ada/dst', { recursive: false });
    expect(copied).toMatchObject({ ok: false, errno: 'EPERM' });
    expect((copied as { reason?: string }).reason).toMatch(/ share \/home\/ada\/dst: nothing was copied$/);
    nothingWritten();
  });

  it('into a folder that must be one: nothing there is ENOENT, a file or a link is ENOTDIR', async () => {
    cube_serve({
      'files /home/ada': { pages: [[{ id: 41, fname: 'home/ada/a.txt' }, { id: 42, fname: 'home/ada/b.txt' }]] },
      'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/l.chrislink', path: 'home/ada/zz' }]] },
    });
    expect(await path_copy('/home/ada/a.txt', '/home/ada/none', { recursive: false, intoFolder: true })).toEqual({ ok: false, errno: 'ENOENT', reason: '/home/ada/none: no folder is there to copy into; nothing was copied' });
    expect(await path_copy('/home/ada/a.txt', '/home/ada/b.txt', { recursive: false, intoFolder: true })).toEqual({ ok: false, errno: 'ENOTDIR', reason: '/home/ada/b.txt is a file, not a folder to copy into; nothing was copied' });
    expect(await path_copy('/home/ada/a.txt', '/home/ada/l', { recursive: false, intoFolder: true })).toEqual({ ok: false, errno: 'ENOTDIR', reason: '/home/ada/l is a link, not a folder to copy into; nothing was copied' });
    nothingWritten();
  });

  it('into a folder that is one, under the name asked or the source\'s own', async () => {
    cube_serve({
      'files /home/ada': { pages: [[{ id: 41, fname: 'home/ada/a.txt' }]] },
      'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/dst' }]] },
    });
    expect(await path_copy('/home/ada/a.txt', '/home/ada/dst', { recursive: false, intoFolder: true, name: 'renamed.txt' })).toEqual({ ok: true, value: true });
    expect(await path_copy('/home/ada/a.txt', '/home/ada/dst', { recursive: false })).toEqual({ ok: true, value: true });
    expect(uploads_list()).toEqual(['/home/ada/dst/renamed.txt', '/home/ada/dst/a.txt']);
  });

  it('a destination path nothing holds is the copy\'s own path, without a folder asked', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 41, fname: 'home/ada/a.txt' }]] } });
    expect(await path_copy('/home/ada/a.txt', '/home/ada/new.txt', { recursive: false })).toEqual({ ok: true, value: true });
    expect(uploads_list()).toEqual(['/home/ada/new.txt']);
  });
});

describe('files_mkdir: every refusal said', () => {
  it('makes nothing with no connection', async () => {
    mockBind.mockResolvedValueOnce(Err());
    expect(await files_mkdir('/home/ada/new')).toBe(false);
    nothingWritten();
  });

  it('says a file holds a folder above the path', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/report.csv' }]] } }, ['/home/ada/report.csv']);
    expect(await files_mkdir('/home/ada/report.csv/under')).toBe(false);
    expect(stack_says('Not a directory: a file holds a folder above /home/ada/report.csv/under')).toBe(true);
    nothingWritten();
  });

  it('says nothing more when the path could not be proved for another reason', async () => {
    cube_serve({ 'files /home/ada': { pages: [HUNDRED_FILES, [{ id: 7, fname: 'home/ada/x' }]], failAt: 1 } });
    expect(await files_mkdir('/home/ada/x')).toBe(false);
    expect(stack_says('Not a directory')).toBe(false);
    nothingWritten();
  });

  it('says what twins hold the path', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/x' }]] }, 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/x' }]] } });
    expect(await files_mkdir('/home/ada/x')).toBe(false);
    expect(stack_says(' already hold /home/ada/x')).toBe(true);
    nothingWritten();
  });

  it('says a link holds the path', async () => {
    cube_serve({ 'links /home/ada': { pages: [[{ id: 5, fname: 'home/ada/l.chrislink', path: 'home/ada/zz' }]] } });
    expect(await files_mkdir('/home/ada/l')).toBe(false);
    expect(stack_says('File exists: a link already holds /home/ada/l')).toBe(true);
    nothingWritten();
  });

  it('is false when the folder post fails', async () => {
    mockIO.folder_create.mockResolvedValueOnce(Err());
    expect(await files_mkdir('/home/ada/new')).toBe(false);
    expect(mockIO.folder_create.mock.calls).toEqual([['/home/ada/new']]);
  });
});
