/**
 * @file A listing of a CUBE folder that could not be read is never an empty folder, nor a missing one, through real salsa paging.
 *
 * The native mount's `list`, the listing walk, the fresh opening of a
 * folder and the proof of a path all run; only CUBE's answers are
 * stand-ins (`./support/holderStage`).
 */
import { cuminMock_make, mockIO, mockObjCreate } from './support/holderMocks';

jest.mock('@fnndsc/cumin', () => cuminMock_make());
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: { path_isVirtual: (where: string): boolean => where === '/net' } }));

import { chrisConnection, errorStack, type Result } from '@fnndsc/cumin';
import type { VFSItem } from '@fnndsc/fond';

import { files_listOutcome, type ListingOutcome } from '../src/files/index';
import { NativeVfsProvider } from '../src/vfs/providers/native';
import { cube, cube_serve, HUNDRED_FILES, output_silence, stack_says, stage_reset } from './support/holderStage';

const provider: NativeVfsProvider = new NativeVfsProvider();

beforeAll(output_silence);

beforeEach(stage_reset);

/** The names a listing gave, or null when it failed. */
function names_list(listed: Result<VFSItem[]>): string[] | null {
  return listed.ok ? listed.value.map((item: VFSItem) => item.name) : null;
}

describe('a folder\'s listing that could not be read', () => {
  it('a lookup of the folder that failed is an error, never "No such file or directory"', async () => {
    mockObjCreate.mockImplementation(async (context: string, where: string) => {
      if (where !== 'folder:/home/ada/x') return cube.context_create(context, where);
      errorStack.stack_push('error', 'Failed to get contextObject of type folder for value /home/ada/x: socket hang up');
      return null;
    });
    expect(await provider.list('/home/ada/x')).toEqual({ ok: false });
    expect(stack_says('socket hang up')).toBe(true);
    expect(stack_says('No such file or directory')).toBe(false);
  });

  it('a refused first page, with nothing else read, is an error; beside rows read it is said and the rows kept', async () => {
    cube_serve({ 'files /home/ada/x': { pages: [[{ id: 31, fname: 'home/ada/x/a.txt' }]], failAt: 0 } });
    expect(await provider.list('/home/ada/x')).toEqual({ ok: false });
    expect(stack_says('Cannot list /home/ada/x: could not read files (500 Internal Server Error)')).toBe(true);
    errorStack.stack_clear();
    cube_serve({ 'files /home/ada/x': { pages: [HUNDRED_FILES, [{ id: 31, fname: 'home/ada/x/a.txt' }]], failAt: 1 }, 'dirs /home/ada/x': { pages: [[{ id: 7, path: 'home/ada/x/sub' }]] } });
    const partial: Result<VFSItem[]> = await provider.list('/home/ada/x');
    expect(names_list(partial)).toContain('sub');
    expect(stack_says('Cannot fully list /home/ada/x: could not read files')).toBe(true);
  });

  it('a folder the memo missed and a fresh look finds is listed by its id', async () => {
    cube_serve({ 'files /home/ada/x': { pages: [[{ id: 31, fname: 'home/ada/x/a.txt' }]] }, 'dirs /home/ada/x': { pages: [[{ id: 7, path: 'home/ada/x/sub' }]] } });
    mockObjCreate.mockImplementation(async (context: string, where: string) => (where === 'folder:/home/ada/x' ? null : cube.context_create(context, where)));
    expect(names_list(await provider.list('/home/ada/x'))).toEqual(['a.txt', 'sub']);
    expect(mockIO.folder_openFresh).toHaveBeenCalledWith('/home/ada/x');
    expect(errorStack.stack_getAll()).toEqual([]);
  });

  it('a folder found fresh and not read whole keeps the rows read, the shortfall said beside them', async () => {
    cube_serve({ 'files /home/ada/x': { pages: [[{ id: 31, fname: 'home/ada/x/a.txt' }]], total: 4 } });
    mockObjCreate.mockImplementation(async (context: string, where: string) => (where === 'folder:/home/ada/x' ? null : cube.context_create(context, where)));
    expect(names_list(await provider.list('/home/ada/x'))).toEqual(['a.txt']);
    expect(stack_says('Cannot fully list /home/ada/x (the folder is there): could not read files (files: the server counts 4 and sent 1)')).toBe(true);
  });

  it('a folder found fresh whose files are refused: its folders kept, its links still asked, the refusal said', async () => {
    cube_serve({
      'dirs /home/ada/x': { pages: [[{ id: 7, path: 'home/ada/x/sub' }]] },
      'files /home/ada/x': { pages: [[{ id: 31, fname: 'home/ada/x/a.txt' }]], failAt: 0 },
      'links /home/ada/x': { pages: [[{ id: 51, path: 'home/ada/x/ln.chrislink', owner_username: 'ada' }]] },
    });
    mockObjCreate.mockImplementation(async (context: string, where: string) => (where === 'folder:/home/ada/x' ? null : cube.context_create(context, where)));
    expect(names_list(await provider.list('/home/ada/x'))).toEqual(['ln', 'sub']);
    expect(stack_says('Cannot fully list /home/ada/x (the folder is there): could not read files (500 Internal Server Error)')).toBe(true);
  });

  it('a folder found fresh whose every listing is refused is an error', async () => {
    cube_serve({ 'files /home/ada/x': { pages: [[{ id: 31, fname: 'home/ada/x/a.txt' }]], failAt: 0 } });
    mockObjCreate.mockImplementation(async (context: string, where: string) => (where === 'folder:/home/ada/x' ? null : cube.context_create(context, where)));
    expect(await provider.list('/home/ada/x')).toEqual({ ok: false });
    expect(stack_says('Cannot list /home/ada/x (the folder is there): could not read files (500 Internal Server Error)')).toBe(true);
  });

  it('a folder its parent lists, which CUBE will not open, is an error, not an empty folder', async () => {
    cube_serve({ 'dirs /home/ada': { pages: [[{ id: 7, path: 'home/ada/shared' }]] } }, ['/home/ada/shared']);
    expect(await provider.list('/home/ada/shared')).toEqual({ ok: false });
    expect(stack_says('its parent lists a folder there, and CUBE would not open it')).toBe(true);
  });

  it('a walk that fetched no whole first page is no empty folder', async () => {
    mockObjCreate.mockImplementation(async () => ({ asset: { resources_getAll: async (): Promise<null> => null } }));
    const outcome: ListingOutcome = await files_listOutcome({ limit: 1000, offset: 0 }, 'files', '/home/ada/x');
    expect(outcome.kind).toBe('refused');
    expect(await provider.list('/home/ada/x')).toEqual({ ok: false });
  });

  it('a first page that counts a row it did not send is no empty folder', async () => {
    cube_serve({ 'files /home/ada/x': { pages: [[]], total: 1 } });
    const outcome: ListingOutcome = await files_listOutcome({ limit: 1000, offset: 0 }, 'files', '/home/ada/x');
    expect(outcome.kind).toBe('refused');
    expect(await provider.list('/home/ada/x')).toEqual({ ok: false });
  });

  it('rows on a last page that counts more than it sent are a listing not read whole, said beside its rows', async () => {
    cube_serve({ 'files /home/ada/x': { pages: [[{ id: 31, fname: 'home/ada/x/a.txt' }]], total: 2 } });
    const outcome: ListingOutcome = await files_listOutcome({ limit: 1000, offset: 0 }, 'files', '/home/ada/x');
    expect(outcome.kind === 'listing' && outcome.data.incomplete?.reason).toBe('stopped after 1: files: the server counts 2 and sent 1');
    expect(names_list(await provider.list('/home/ada/x'))).toEqual(['a.txt']);
    expect(stack_says('Cannot fully list /home/ada/x: could not read files (stopped after 1: files: the server counts 2 and sent 1)')).toBe(true);
  });
});

describe('what a folder\'s listing does say', () => {
  it('nothing there, proved by its parent, is "No such file or directory"', async () => {
    cube_serve({}, ['/home/ada/gone']);
    expect(await provider.list('/home/ada/gone')).toEqual({ ok: false });
    expect(stack_says('Cannot list /home/ada/gone: No such file or directory')).toBe(true);
  });

  it('nothing there under a feed shown whose folder CUBE refuses is "Permission denied", and says who can mend it', async () => {
    cube_serve({}, ['/home/ada/feeds/feed_7/pl-dircopy_9/data']);
    mockIO.feedFolder_refusal.mockResolvedValue({ feedId: 7, feedName: 'study', owner: 'ada', folderId: 70 });
    expect(await provider.list('/home/ada/feeds/feed_7/pl-dircopy_9/data')).toEqual({ ok: false });
    expect(mockIO.feedFolder_refusal).toHaveBeenCalledWith('/home/ada/feeds/feed_7/pl-dircopy_9/data');
    expect(stack_says('Cannot list /home/ada/feeds/feed_7/pl-dircopy_9/data: Permission denied: feed_7 "study" is shared with you by ada, but CUBE refuses its folder (filebrowser 70); ada can share it again')).toBe(true);
    expect(stack_says('No such file or directory')).toBe(false);
  });

  it('a folder found is never asked why it is absent', async () => {
    cube_serve({ 'files /home/ada/feeds/feed_7/x': { pages: [[{ id: 31, fname: 'home/ada/feeds/feed_7/x/a.txt' }]] } });
    expect(names_list(await provider.list('/home/ada/feeds/feed_7/x'))).toEqual(['a.txt']);
    expect(mockIO.feedFolder_refusal).not.toHaveBeenCalled();
  });

  it('a file is "Not a directory"', async () => {
    cube_serve({ 'files /home/ada': { pages: [[{ id: 31, fname: 'home/ada/a.txt' }]] } }, ['/home/ada/a.txt']);
    expect(await provider.list('/home/ada/a.txt')).toEqual({ ok: false });
    expect(stack_says('Cannot list /home/ada/a.txt: Not a directory')).toBe(true);
  });

  it('an empty folder, its three listings each read whole, is empty; a folder of mounts holds nothing of CUBE\'s', async () => {
    expect(await provider.list('/home/ada/empty')).toEqual({ ok: true, value: [] });
    expect(await provider.list('/net')).toEqual({ ok: true, value: [] });
    expect(errorStack.stack_getAll()).toEqual([]);
  });

  it('never asks the memo of folder lookups or a cached listing', async () => {
    const lookup: jest.SpyInstance = jest.spyOn(chrisConnection, 'client_get');
    cube_serve({}, ['/home/ada/gone']);
    expect(await provider.list('/home/ada/gone')).toEqual({ ok: false });
    expect(await provider.list('/home/ada/empty')).toEqual({ ok: true, value: [] });
    expect(lookup).not.toHaveBeenCalled();
    expect(mockIO.folder_openFresh).toHaveBeenCalledWith('/home/ada/gone');
    lookup.mockRestore();
  });
});
