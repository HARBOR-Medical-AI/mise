/**
 * @file A PACS copy lands each series in its own folder directly under the destination, and checks its whole plan first, through real salsa paging.
 *
 * The PACS mount's `cp`, the copy's walk and proofs, and cumin's own
 * resource walk run; CUBE's answers, the query's decoded result and the
 * retrieve engine are stand-ins.
 */
import { cuminMock_make, mockIO } from './support/holderMocks';

jest.mock('@fnndsc/cumin', () => cuminMock_make());
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: { path_isVirtual: (): boolean => false } }));
const mockPacs = { pacsServers_list: jest.fn(), pacsQuery_resultDecode: jest.fn() };
jest.mock('../src/pacs/index', () => mockPacs);
const mockEngine = {
  retrieveTask_make: jest.fn((info: Record<string, unknown>) => ({ ...info, status: 'pending', actualFiles: 0, cubePathDir: null })),
  retrieveTasks_skipComplete: jest.fn(),
  retrieve_fireAndWatch: jest.fn(),
};
jest.mock('../src/retrieve/watch', () => mockEngine);

import { chrisConnection, Ok, type Result, type SeriesStorageState } from '@fnndsc/cumin';
import { vfs_fail, vfs_ok, type VfsOutcome } from '@fnndsc/fond';

import { PacsVfsProvider } from '../src/vfs/providers/pacs';
import { cube, cube_serve, nothingWritten, output_silence, stage_reset, uploads_list } from './support/holderStage';

/** A study with the series asked for, by UID and description. */
function decoded_make(series: Array<[string, string]>): unknown {
  return { json: { studies: [{ StudyInstanceUID: 'S1', StudyDescription: 'Head', series: series.map(([uid, desc]: [string, string]) => ({ SeriesInstanceUID: uid, SeriesDescription: desc })) }] } };
}

/** CUBE holding each series a retrieve registered, and the results folder. */
function cube_stage(): void {
  cube_serve({
    'dirs /home/ada': { pages: [[{ id: 80, path: 'home/ada/results' }, { id: 81, path: 'home/ada/pacs' }]] },
    'dirs /home/ada/pacs': { pages: [[{ id: 82, path: 'home/ada/pacs/SE1' }, { id: 83, path: 'home/ada/pacs/SE2' }]] },
    'files /home/ada/pacs/SE1': { pages: [[{ id: 41, fname: 'home/ada/pacs/SE1/1.dcm' }]] },
    'files /home/ada/pacs/SE2': { pages: [[{ id: 42, fname: 'home/ada/pacs/SE2/1.dcm' }]] },
  }, ['/home/ada/results/Series_SE1_Axial', '/home/ada/results/Series_SE2_Sag']);
}

let provider: PacsVfsProvider;

/** The cumin the provider reads, its series register stood in. */
const cuminMocked: { seriesStorage_resolveMany: (...args: unknown[]) => Promise<Result<Map<string, SeriesStorageState>>> } = jest.requireMock('@fnndsc/cumin');

beforeAll(output_silence);

beforeEach(() => {
  stage_reset();
  provider = new PacsVfsProvider();
  cube_stage();
  jest.spyOn(chrisConnection, 'client_get').mockResolvedValue({} as never);
  // CUBE's register of the study's series: each under /home/ada/pacs.
  jest.spyOn(cuminMocked, 'seriesStorage_resolveMany').mockResolvedValue(Ok(new Map([
    ['SE1', { fileCount: 0, folderPath: '/home/ada/pacs/SE1' }],
    ['SE2', { fileCount: 0, folderPath: '/home/ada/pacs/SE2' }],
  ])));
  mockPacs.pacsServers_list.mockResolvedValue(Ok([{ id: 7 }]));
  mockPacs.pacsQuery_resultDecode.mockResolvedValue(Ok(decoded_make([['SE1', 'Axial']])));
  // Each series is in CUBE already, registered under /home/ada/pacs.
  mockEngine.retrieveTasks_skipComplete.mockImplementation(async (tasks: Array<Record<string, unknown>>) => {
    for (const task of tasks) Object.assign(task, { status: 'pulled', cubePathDir: `home/ada/pacs/${String(task.seriesUID)}` });
    return tasks.length;
  });
});

const SERIES: string = '/net/pacs/queries/q_qid:5/Study_S1_Head/Series_SE1_Axial';
const STUDY: string = '/net/pacs/queries/q_qid:5/Study_S1_Head';

describe('a series lands directly under the destination', () => {
  it('cp -r …/Series_X results/ puts the series at results/Series_<uid>_<desc>, one level down', async () => {
    expect(await provider.cp(SERIES, '/home/ada/results', { recursive: true, intoFolder: true })).toEqual(vfs_ok(true));
    expect(mockIO.folder_create.mock.calls).toEqual([['/home/ada/results/Series_SE1_Axial']]);
    expect(uploads_list()).toEqual(['/home/ada/results/Series_SE1_Axial/1.dcm']);
  });
});

describe('a destination not there yet', () => {
  /** /home/ada without results, and results listed there once it is made. */
  function results_unmade(): void {
    cube.answers['dirs /home/ada'] = { pages: [[{ id: 81, path: 'home/ada/pacs' }]] };
    cube.missing.push('/home/ada/results');
    mockIO.folder_create.mockImplementation(async (where: string) => {
      cube.missing = cube.missing.filter((folder: string): boolean => folder !== where);
      if (where === '/home/ada/results') cube.answers['dirs /home/ada'] = { pages: [[{ id: 80, path: 'home/ada/results' }, { id: 81, path: 'home/ada/pacs' }]] };
      return Ok('made');
    });
  }

  it('cp -r …/Series_X results/ with results absent makes it, and the series lands at results/Series_<uid>_<desc> on one retrieve', async () => {
    results_unmade();
    expect(await provider.cp(SERIES, '/home/ada/results', { recursive: true })).toEqual(vfs_ok(true));
    expect(mockIO.folder_create.mock.calls).toEqual([['/home/ada/results'], ['/home/ada/results/Series_SE1_Axial']]);
    expect(uploads_list()).toEqual(['/home/ada/results/Series_SE1_Axial/1.dcm']);
    expect(mockEngine.retrieveTasks_skipComplete).toHaveBeenCalledTimes(1);
  });

  it('a folder that turns up before it is made refuses the copy before anything is retrieved', async () => {
    results_unmade();
    mockIO.folder_create.mockResolvedValue(Ok('existed'));
    expect(await provider.cp(SERIES, '/home/ada/results', { recursive: true })).toMatchObject({ ok: false, errno: 'EEXIST', reason: expect.stringContaining('/home/ada/results was proved free: a folder arrived there first') });
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
  });

  it('with no folder above it: ENOENT, nothing retrieved, nothing made', async () => {
    cube.missing.push('/home/ada/nowhere', '/home/ada/nowhere/results');
    expect(await provider.cp(SERIES, '/home/ada/nowhere/results', { recursive: true })).toMatchObject({ ok: false, errno: 'ENOENT', reason: expect.stringContaining('/home/ada/nowhere/results could not be made: /home/ada/nowhere is not a folder to copy into (nothing is there)') });
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    expect(mockEngine.retrieve_fireAndWatch).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('a file where it would be: ENOTDIR, nothing retrieved, nothing made', async () => {
    cube.answers['dirs /home/ada'] = { pages: [[{ id: 81, path: 'home/ada/pacs' }]] };
    cube.answers['files /home/ada'] = { pages: [[{ id: 99, fname: 'home/ada/results' }]] };
    expect(await provider.cp(SERIES, '/home/ada/results', { recursive: true })).toMatchObject({ ok: false, errno: 'ENOTDIR', reason: expect.stringContaining('/home/ada/results is not a folder to copy into (a file is there)') });
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    expect(mockEngine.retrieve_fireAndWatch).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('made for the copy, and every series failed before any copy: the failure says it was made and this copy wrote nothing there', async () => {
    results_unmade();
    mockEngine.retrieveTasks_skipComplete.mockResolvedValue(0);
    mockEngine.retrieve_fireAndWatch.mockResolvedValue(1);
    expect(await provider.cp(SERIES, '/home/ada/results', { recursive: true })).toMatchObject({ ok: false, errno: 'EIO', reason: expect.stringMatching(/; \/home\/ada\/results was made for this copy, and this copy wrote nothing there$/) });
    expect(mockIO.folder_create.mock.calls).toEqual([['/home/ada/results']]);
  });

  it('made for the copy, and the series refused once its copy began: the failure says it was made and this copy wrote no series there whole', async () => {
    results_unmade();
    const options = {
      recursive: true,
      finalPath_check(final: string): VfsOutcome {
        return final.startsWith('/home/ada/results/Series_SE1') ? vfs_fail('EXDEV', 'another mount\'s') : vfs_ok(true);
      },
    };
    expect(await provider.cp(SERIES, '/home/ada/results', options)).toEqual(vfs_fail('EXDEV', 'another mount\'s; /home/ada/results was made for this copy, and this copy wrote no series there whole'));
  });

  it('the folder it would make is asked of the check first: refused, nothing retrieved, nothing made', async () => {
    results_unmade();
    const options = {
      recursive: true,
      finalPath_check(final: string): VfsOutcome {
        return final === '/home/ada/results' ? vfs_fail('EXDEV', 'another mount\'s') : vfs_ok(true);
      },
    };
    expect(await provider.cp(SERIES, '/home/ada/results', options)).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    nothingWritten();
  });
});

describe('the whole plan is checked before anything is retrieved', () => {
  it.each([['a slash', 'SE2/../../x'], ['a NUL', 'SE2\0'], ['a slash to climb by', '../..']])('a later series whose name holds %s: nothing retrieved, nothing written', async (_what: string, uid: string) => {
    mockPacs.pacsQuery_resultDecode.mockResolvedValue(Ok(decoded_make([['SE1', 'Axial'], [uid, 'Sag']])));
    expect(await provider.cp(STUDY, '/home/ada/results', { recursive: true })).toMatchObject({ ok: false, errno: 'EIO', reason: expect.stringContaining('which is not one name directly in /home/ada/results') });
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    expect(mockEngine.retrieve_fireAndWatch).not.toHaveBeenCalled();
    nothingWritten();
  });
});

describe('a series already registered, copied into its own folder', () => {
  it('is EINVAL before the destination is made or anything retrieved', async () => {
    cube.missing.push('/home/ada/pacs/SE1/out');
    expect(await provider.cp(SERIES, '/home/ada/pacs/SE1/out', { recursive: true })).toEqual(vfs_fail('EINVAL', 'cp: cannot copy /home/ada/pacs/SE1 to /home/ada/pacs/SE1/out/Series_SE1_Axial: a destination inside what is copied: nothing was retrieved or copied'));
    expect(mockIO.folder_create).not.toHaveBeenCalled();
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('a registered path written with a trailing slash is the same folder: EINVAL before the destination is made', async () => {
    jest.spyOn(cuminMocked, 'seriesStorage_resolveMany').mockResolvedValue(Ok(new Map([['SE1', { fileCount: 0, folderPath: '/home/ada/pacs/SE1/' }]])));
    cube.missing.push('/home/ada/pacs/SE1/out');
    expect(await provider.cp(SERIES, '/home/ada/pacs/SE1/out', { recursive: true })).toEqual(vfs_fail('EINVAL', 'cp: cannot copy /home/ada/pacs/SE1 to /home/ada/pacs/SE1/out/Series_SE1_Axial: a destination inside what is copied: nothing was retrieved or copied'));
    expect(mockIO.folder_create).not.toHaveBeenCalled();
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('with the register unreadable, a destination not there is refused: EIO, nothing made, nothing retrieved', async () => {
    jest.spyOn(cuminMocked, 'seriesStorage_resolveMany').mockResolvedValue({ ok: false } as never);
    cube.missing.push('/home/ada/pacs/SE1/out');
    expect(await provider.cp(SERIES, '/home/ada/pacs/SE1/out', { recursive: true })).toMatchObject({ ok: false, errno: 'EIO', reason: expect.stringContaining('cp: cannot check that /home/ada/pacs/SE1/out is outside the series\' own folders (the register could not be read: ') });
    expect(mockIO.folder_create).not.toHaveBeenCalled();
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    expect(mockEngine.retrieve_fireAndWatch).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('with the register unreadable, a folder there unrelated to the series is copied into', async () => {
    jest.spyOn(cuminMocked, 'seriesStorage_resolveMany').mockResolvedValue({ ok: false } as never);
    expect(await provider.cp(SERIES, '/home/ada/results', { recursive: true })).toEqual(vfs_ok(true));
    expect(mockIO.folder_create.mock.calls).toEqual([['/home/ada/results/Series_SE1_Axial']]);
    expect(uploads_list()).toEqual(['/home/ada/results/Series_SE1_Axial/1.dcm']);
  });

  it('a register that could not be read proves nothing: a folder that must be there is copied into', async () => {
    jest.spyOn(cuminMocked, 'seriesStorage_resolveMany').mockResolvedValue({ ok: false } as never);
    expect(await provider.cp(SERIES, '/home/ada/results', { recursive: true, intoFolder: true })).toEqual(vfs_ok(true));
  });
});

describe('a destination that must be a folder', () => {
  it('is proved one before the retrieve: nothing there retrieves nothing', async () => {
    expect(await provider.cp(SERIES, '/home/ada/nowhere', { recursive: true, intoFolder: true })).toMatchObject({ ok: false, errno: 'ENOENT', reason: expect.stringContaining('/home/ada/nowhere is not a folder to copy into (nothing is there)') });
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('is proved one again just before the copy into it: one replaced by a file during the retrieve takes nothing', async () => {
    mockEngine.retrieveTasks_skipComplete.mockImplementation(async (tasks: Array<Record<string, unknown>>) => {
      cube.answers['dirs /home/ada'] = { pages: [[{ id: 81, path: 'home/ada/pacs' }]] };
      cube.answers['files /home/ada'] = { pages: [[{ id: 99, fname: 'home/ada/results' }]] };
      Object.assign(tasks[0] ?? {}, { status: 'pulled', cubePathDir: 'home/ada/pacs/SE1' });
      return 1;
    });
    expect(await provider.cp(SERIES, '/home/ada/results', { recursive: true, intoFolder: true })).toMatchObject({ ok: false, errno: 'ENOTDIR', reason: expect.stringContaining('/home/ada/results is not a folder to copy into (a file is there)') });
    nothingWritten();
  });
});

describe('a destination lost once the retrieve began', () => {
  /** results gone while the retrieve of the series named is out. */
  function results_goneDuring(uid: string): void {
    mockEngine.retrieveTasks_skipComplete.mockImplementation(async (tasks: Array<Record<string, unknown>>) => {
      const task: Record<string, unknown> = tasks[0] ?? {};
      if (task.seriesUID === uid) {
        cube.answers['dirs /home/ada'] = { pages: [[{ id: 81, path: 'home/ada/pacs' }]] };
        cube.missing.push('/home/ada/results');
      }
      Object.assign(task, { status: 'pulled', cubePathDir: `home/ada/pacs/${String(task.seriesUID)}` });
      return 1;
    });
  }

  it('-t, one series: says it was retrieved and none copied, never "nothing was retrieved"', async () => {
    results_goneDuring('SE1');
    const copied: VfsOutcome = await provider.cp(SERIES, '/home/ada/results', { recursive: true, intoFolder: true });
    expect(copied).toEqual(vfs_fail('ENOENT', 'cp: /home/ada/results is not a folder to copy into (nothing is there) once the retrieve began: 1 of 1 series retrieved, none copied'));
    nothingWritten();
  });

  it('a study of two, lost during the first retrieve: the second is not retrieved, and that is said', async () => {
    mockPacs.pacsQuery_resultDecode.mockResolvedValue(Ok(decoded_make([['SE1', 'Axial'], ['SE2', 'Sag']])));
    results_goneDuring('SE1');
    const copied: VfsOutcome = await provider.cp(STUDY, '/home/ada/results', { recursive: true, intoFolder: true });
    expect(copied).toEqual(vfs_fail('ENOENT', 'cp: /home/ada/results is not a folder to copy into (nothing is there) once the retrieve began: 1 of 2 series retrieved, none copied; the rest not retrieved'));
    expect(mockEngine.retrieveTasks_skipComplete).toHaveBeenCalledTimes(1);
    nothingWritten();
  });

  it('a study of two, lost while the first is copied: said as that loss, and the second is not retrieved', async () => {
    mockPacs.pacsQuery_resultDecode.mockResolvedValue(Ok(decoded_make([['SE1', 'Axial'], ['SE2', 'Sag']])));
    const opened: (id: number) => unknown = mockIO.folder_openById.getMockImplementation() as (id: number) => unknown;
    mockIO.folder_openById.mockImplementation((id: number) => {
      if (id === 82) {
        cube.answers['dirs /home/ada'] = { pages: [[{ id: 81, path: 'home/ada/pacs' }]] };
        cube.missing.push('/home/ada/results');
      }
      return opened(id);
    });
    const copied: VfsOutcome = await provider.cp(STUDY, '/home/ada/results', { recursive: true, intoFolder: true });
    expect(copied).toEqual(vfs_fail('ENOENT', 'cp: /home/ada/results is not a folder to copy into (nothing is there) once the retrieve began: 1 of 2 series retrieved, none copied; the rest not retrieved'));
    expect(mockEngine.retrieveTasks_skipComplete).toHaveBeenCalledTimes(1);
    nothingWritten();
  });

  it('a study of two, lost during the second retrieve: the first copied is said too', async () => {
    mockPacs.pacsQuery_resultDecode.mockResolvedValue(Ok(decoded_make([['SE1', 'Axial'], ['SE2', 'Sag']])));
    results_goneDuring('SE2');
    const copied: VfsOutcome = await provider.cp(STUDY, '/home/ada/results', { recursive: true, intoFolder: true });
    expect(copied).toEqual(vfs_fail('ENOENT', 'cp: /home/ada/results is not a folder to copy into (nothing is there) once the retrieve began: 2 of 2 series retrieved, 1 copied'));
    expect(uploads_list()).toEqual(['/home/ada/results/Series_SE1_Axial/1.dcm']);
  });
});

describe('every path a PACS copy writes is asked of the check it was given', () => {
  it('a series folder refused is not written, nor anything in it', async () => {
    const options = {
      recursive: true,
      finalPath_check(final: string): VfsOutcome {
        return final.startsWith('/home/ada/results/Series_SE1') ? vfs_fail('EXDEV', 'another mount\'s') : vfs_ok(true);
      },
    };
    expect(await provider.cp(SERIES, '/home/ada/results', options)).toEqual({ ok: false, errno: 'EXDEV', reason: 'another mount\'s' });
    nothingWritten();
  });
});

describe('a destination in the PACS mount', () => {
  it('is refused before anything is retrieved: a series is copied only into a folder of CUBE\'s', async () => {
    expect(await provider.cp(SERIES, '/net/pacs/other', { recursive: true })).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(await provider.cp(STUDY, '/home/../net/pacs', { recursive: true })).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(mockPacs.pacsQuery_resultDecode).not.toHaveBeenCalled();
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    expect(mockEngine.retrieve_fireAndWatch).not.toHaveBeenCalled();
    nothingWritten();
  });
});
