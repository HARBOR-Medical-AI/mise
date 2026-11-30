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

import { chrisConnection, Ok } from '@fnndsc/cumin';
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

beforeAll(output_silence);

beforeEach(() => {
  stage_reset();
  provider = new PacsVfsProvider();
  cube_stage();
  jest.spyOn(chrisConnection, 'client_get').mockResolvedValue({} as never);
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

describe('the whole plan is checked before anything is retrieved', () => {
  it.each([['a slash', 'SE2/../../x'], ['a NUL', 'SE2\0'], ['a slash to climb by', '../..']])('a later series whose name holds %s: nothing retrieved, nothing written', async (_what: string, uid: string) => {
    mockPacs.pacsQuery_resultDecode.mockResolvedValue(Ok(decoded_make([['SE1', 'Axial'], [uid, 'Sag']])));
    expect(await provider.cp(STUDY, '/home/ada/results', { recursive: true })).toMatchObject({ ok: false, errno: 'EIO', reason: expect.stringContaining('which is not one name directly in /home/ada/results') });
    expect(mockEngine.retrieveTasks_skipComplete).not.toHaveBeenCalled();
    expect(mockEngine.retrieve_fireAndWatch).not.toHaveBeenCalled();
    nothingWritten();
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
