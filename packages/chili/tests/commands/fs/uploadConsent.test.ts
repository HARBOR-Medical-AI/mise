/**
 * @file A folder upload asks, or stops, before anything is sent; each file is stored on proof of what holds its name.
 *
 * The lookup is real: salsa's upload plan, its proofs and their placing of
 * rows run, and only CUBE's answers are stand-ins: cumin's resource group
 * for a listing made through the memo, and the bound client's fresh look
 * at a folder and its upload. So what is proved here is the whole way from
 * "CUBE answered this" to "this many files were sent", and the number sent
 * is what every case asserts.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockObjCreate = jest.fn();
const mockUpload = jest.fn();
const mockOpenFresh = jest.fn();
/** The client an upload is bound to: its fresh look at a folder, and its upload. */
const mockIO = {
  client: {},
  current_is: jest.fn(async () => true),
  folder_openFresh: mockOpenFresh,
  file_uploadReceipted: mockUpload,
  file_locate: jest.fn(),
  file_moveById: jest.fn(),
  file_deleteById: jest.fn(async () => ({ ok: true, value: 'accepted' })),
};

jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin'),
  objContext_create: mockObjCreate,
  chrisIO: { client_get: jest.fn(), holderClient_bind: jest.fn(async () => ({ ok: true, value: mockIO })) },
}));
jest.mock('../../../src/utils/cli', () => ({
  path_resolveChrisFs: async (where: string | undefined): Promise<string> => where ?? '/',
}));
jest.mock('../../../src/utils/input_format', () => ({ prompt_confirmOrThrow: jest.fn() }));

import { files_uploadWithProgress } from '../../../src/commands/fs/upload';
import { prompt_confirmOrThrow } from '../../../src/utils/input_format';

type Rows = Array<Record<string, unknown>>;

/** What one listing of one folder answers: its rows, an error its walk ends in, or no listing at all. */
type Answer = Rows | Error | 'unmade';

/**
 * Stands in for cumin's resource groups.
 *
 * @param answers - Keyed `<dirs|files|links> <folder>`. A listing not named
 *   answers in full and holds nothing.
 */
function cube_answer(answers: Record<string, Answer>): void {
  const contexts: Record<string, string> = { ChRISDirsContext: 'dirs', ChRISFilesContext: 'files', ChRISLinksContext: 'links' };
  // The bound client's fresh look: a folder with any listing that cannot be made is not there for it.
  mockOpenFresh.mockImplementation(async (folder: string) => {
    if (['dirs', 'files', 'links'].some((asset: string): boolean => answers[`${asset} ${folder}`] === 'unmade')) return { kind: 'missing' };
    return {
      kind: 'found',
      folder: {
        id: 900,
        listing_readWhole: async (asset: string): Promise<{ tableData: Rows; selectedFields: string[] }> => {
          const answer: Answer = answers[`${asset} ${folder}`] ?? [];
          if (answer instanceof Error) throw answer;
          return { tableData: answer === 'unmade' ? [] : answer, selectedFields: [] };
        },
      },
    };
  });
  mockObjCreate.mockImplementation(async (context: string, where: string) => {
    const answer: Answer = answers[`${contexts[context]} ${where.replace(/^folder:/, '')}`] ?? [];
    if (answer === 'unmade') return null;
    return {
      asset: {
        resources_getWhole: async (): Promise<{ tableData: Rows; selectedFields: string[]; totalCount: number }> => {
          if (answer instanceof Error) throw answer;
          return { tableData: answer, selectedFields: [], totalCount: answer.length };
        },
      },
    };
  });
}

/** A parent that is there: its own parent lists it as a folder. */
const REMOTE_IS_THERE: Record<string, Answer> = { 'dirs /': [{ id: 2, path: 'remote' }] };

let tmpDir: string;

/**
 * Makes a folder on this machine holding one file.
 *
 * @param name - The folder's name.
 * @returns Its path.
 */
async function folder_make(name: string): Promise<string> {
  const made: string = path.join(tmpDir, name);
  await fs.promises.mkdir(made);
  await fs.promises.writeFile(path.join(made, 'scan.dcm'), 'scan');
  return made;
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockUpload.mockImplementation(async (_content: Blob, dir: string, name: string) => ({ ok: true, value: { id: 500, path: `${dir}/${name}` } }));
  (prompt_confirmOrThrow as jest.Mock).mockResolvedValue(undefined);
  tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'chili-consent-'));
});

describe('a folder upload sends nothing', () => {
  it('when the operator says no', async () => {
    const local: string = await folder_make('study');
    cube_answer({ ...REMOTE_IS_THERE, 'dirs /remote': [{ id: 4, path: 'remote/study' }] });
    const confirm = jest.fn(async (): Promise<void> => { throw new Error('Operation cancelled by user.'); });
    await expect(files_uploadWithProgress(local, '/remote', { confirm })).rejects.toThrow('Operation cancelled by user.');
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('when the question cannot be asked', async () => {
    const local: string = await folder_make('study');
    cube_answer({ ...REMOTE_IS_THERE, 'dirs /remote': [{ id: 4, path: 'remote/study' }] });
    (prompt_confirmOrThrow as jest.Mock).mockRejectedValue(new Error('Target exists. Use --force to skip confirmation.'));
    await expect(files_uploadWithProgress(local, '/remote')).rejects.toThrow('Use --force to skip confirmation.');
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('when CUBE refuses to list the place it would land in', async () => {
    const local: string = await folder_make('study');
    cube_answer({ ...REMOTE_IS_THERE, 'files /remote': new Error('500 Internal Server Error') });
    const failure: Promise<unknown> = files_uploadWithProgress(local, '/remote');
    await expect(failure).rejects.toThrow("Cannot tell whether '/remote/study' is already in ChRIS (Cannot check /remote/study: 500 Internal Server Error). Nothing was uploaded.");
    await expect(failure).rejects.not.toThrow('--force');
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('when a listing of that place could not be made though the place is there', async () => {
    const local: string = await folder_make('study');
    cube_answer({ ...REMOTE_IS_THERE, 'files /remote': 'unmade' });
    await expect(files_uploadWithProgress(local, '/remote')).rejects.toThrow('/remote is there and could not be listed');
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('when a listing of that place came back as a list with no items', async () => {
    const local: string = await folder_make('study');
    cube_answer({ ...REMOTE_IS_THERE, 'dirs /remote': new Error('Dirs: the list at offset 0 carries no items') });
    await expect(files_uploadWithProgress(local, '/remote')).rejects.toThrow('carries no items');
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('when a file holds the path the folder would take', async () => {
    const local: string = await folder_make('study');
    cube_answer({ ...REMOTE_IS_THERE, 'files /remote': [{ id: 9, fname: 'remote/study' }] });
    await expect(files_uploadWithProgress(local, '/remote')).rejects.toThrow("A file already holds '/remote/study' in ChRIS, and a folder cannot be uploaded onto it. Nothing was uploaded.");
    expect(prompt_confirmOrThrow).not.toHaveBeenCalled();
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('when a folder and a link share that path: the question is not even asked', async () => {
    const local: string = await folder_make('study');
    cube_answer({ ...REMOTE_IS_THERE, 'dirs /remote': [{ id: 4, path: 'remote/study' }], 'links /remote': [{ id: 5, fname: 'remote/study.chrislink', href: 'https://cube/api/v1/filebrowser/linkfiles/5/' }] });
    await expect(files_uploadWithProgress(local, '/remote')).rejects.toThrow("A link already holds '/remote/study'");
    expect(prompt_confirmOrThrow).not.toHaveBeenCalled();
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('from a folder written as "." when the destination itself is there and the answer is no', async () => {
    const local: string = await folder_make('study');
    cube_answer(REMOTE_IS_THERE);
    const confirm = jest.fn(async (): Promise<void> => { throw new Error('Operation cancelled by user.'); });
    await expect(files_uploadWithProgress(`${local}/.`, '/remote', { confirm })).rejects.toThrow('Operation cancelled by user.');
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Target '/remote' already exists"));
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('from the first of two folders when the second is declined', async () => {
    await folder_make('alpha');
    await folder_make('beta');
    cube_answer({ ...REMOTE_IS_THERE, 'dirs /remote': [{ id: 4, path: 'remote/beta' }] });
    const confirm = jest.fn(async (): Promise<void> => { throw new Error('Operation cancelled by user.'); });
    await expect(files_uploadWithProgress(path.join(tmpDir, '*'), '/remote', { confirm })).rejects.toThrow('Operation cancelled by user.');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Target '/remote/beta' already exists"));
    expect(mockUpload).not.toHaveBeenCalled();
  });
});

describe('a folder upload goes ahead', () => {
  it('with no question when nothing holds its place', async () => {
    const local: string = await folder_make('study');
    cube_answer(REMOTE_IS_THERE);
    const summary = await files_uploadWithProgress(local, '/remote');
    expect(prompt_confirmOrThrow).not.toHaveBeenCalled();
    expect(summary.transferredCount).toBe(1);
  });

  it('with no question into a place whose parent is not there yet, once that absence is proved', async () => {
    const local: string = await folder_make('study');
    cube_answer({ 'dirs /new': 'unmade', 'files /new': 'unmade', 'links /new': 'unmade' });
    const summary = await files_uploadWithProgress(local, '/new');
    expect(prompt_confirmOrThrow).not.toHaveBeenCalled();
    expect(summary.transferredCount).toBe(1);
  });

  it('after a yes, and an existing folder that holds nothing is still asked about', async () => {
    const local: string = await folder_make('study');
    cube_answer({ ...REMOTE_IS_THERE, 'dirs /remote': [{ id: 4, path: 'remote/study' }] });
    const confirm = jest.fn(async (): Promise<void> => undefined);
    const summary = await files_uploadWithProgress(local, '/remote', { confirm });
    expect(confirm).toHaveBeenCalledWith("Target '/remote/study' already exists in ChRIS. Merge/overwrite? (y/N)");
    expect(summary.transferredCount).toBe(1);
  });

  it('with no question under --force, into a folder already there', async () => {
    const local: string = await folder_make('study');
    cube_answer({ ...REMOTE_IS_THERE, 'dirs /remote': [{ id: 4, path: 'remote/study' }] });
    const summary = await files_uploadWithProgress(local, '/remote', { force: true });
    expect(prompt_confirmOrThrow).not.toHaveBeenCalled();
    expect(summary.transferredCount).toBe(1);
  });
});

describe('a folder written as "."', () => {
  it('puts its contents into the destination itself, at the place that was asked about', async () => {
    const local: string = await folder_make('study');
    cube_answer(REMOTE_IS_THERE);
    const confirm = jest.fn(async (): Promise<void> => undefined);
    const summary = await files_uploadWithProgress(`${local}/.`, '/remote', { confirm });
    expect(summary.actualTargetPath).toBe('/remote');
    expect(mockUpload).toHaveBeenCalledWith(expect.any(Blob), '/remote', 'scan.dcm', expect.any(Function));
  });
});

describe('a single file', () => {
  it('goes into an existing folder with no question, its name proved free', async () => {
    const local: string = path.join(tmpDir, 'scan.dcm');
    await fs.promises.writeFile(local, 'scan');
    cube_answer(REMOTE_IS_THERE);
    const summary = await files_uploadWithProgress(local, '/remote');
    expect(mockObjCreate).not.toHaveBeenCalled();
    expect(prompt_confirmOrThrow).not.toHaveBeenCalled();
    expect(summary.transferredCount).toBe(1);
    expect(mockUpload).toHaveBeenCalledWith(expect.any(Blob), '/remote', 'scan.dcm', expect.any(Function));
  });

  it('onto a held name is refused, and says so: nothing is posted, no twin is left', async () => {
    const local: string = path.join(tmpDir, 'scan.dcm');
    await fs.promises.writeFile(local, 'scan');
    cube_answer({ ...REMOTE_IS_THERE, 'files /remote': [{ id: 9, fname: 'remote/scan.dcm' }] });
    const notices: string[] = [];
    const summary = await files_uploadWithProgress(local, '/remote', { onNotice: (message: string): void => { notices.push(message); } });
    expect(summary.transferredCount).toBe(0);
    expect(summary.failedPaths).toEqual([local]);
    expect(notices).toContain(`Error uploading ${local}: Not uploaded: a file already holds /remote/scan.dcm; nothing was written onto it`);
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('under --force onto a name one file holds replaces it through the proved swap, with no question', async () => {
    const local: string = path.join(tmpDir, 'scan.dcm');
    await fs.promises.writeFile(local, 'scan');
    const answers: Record<string, Answer> = { ...REMOTE_IS_THERE, 'files /remote': [{ id: 9, fname: 'remote/scan.dcm' }] };
    cube_answer(answers);
    const places: Map<number, string> = new Map([[9, '/remote/scan.dcm']]);
    mockUpload.mockImplementation(async (_content: Blob, dir: string, name: string) => {
      places.set(500, `${dir}/${name}`);
      return { ok: true, value: { id: 500, path: `${dir}/${name}` } };
    });
    mockIO.file_locate.mockImplementation(async (id: number) => ({ ok: true, value: places.get(id) ?? null }));
    mockIO.file_moveById.mockImplementation(async (id: number, dest: string) => {
      places.set(id, dest);
      if (id === 9) answers['files /remote'] = [];
      return { ok: true, value: true };
    });
    const summary = await files_uploadWithProgress(local, '/remote/', { force: true });
    expect(prompt_confirmOrThrow).not.toHaveBeenCalled();
    expect(summary.transferredCount).toBe(1);
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(9);
    expect(places.get(500)).toBe('/remote/scan.dcm');
  });

  it('into a folder whose listing is refused is not posted: a name not proved free is not written', async () => {
    const local: string = path.join(tmpDir, 'scan.dcm');
    await fs.promises.writeFile(local, 'scan');
    cube_answer({ ...REMOTE_IS_THERE, 'files /remote': new Error('500 Internal Server Error') });
    const summary = await files_uploadWithProgress(local, '/remote');
    expect(summary.failedCount).toBe(1);
    expect(mockUpload).not.toHaveBeenCalled();
  });
});

describe('a folder merged into', () => {
  it('a file held inside a folder the operator agreed to merge into is replaced, as "overwrite" said, through the proved swap', async () => {
    const local: string = await folder_make('study');
    await fs.promises.writeFile(path.join(local, 'notes.txt'), 'new notes');
    const answers: Record<string, Answer> = { ...REMOTE_IS_THERE, 'dirs /remote': [{ id: 4, path: 'remote/study' }], 'files /remote/study': [{ id: 31, fname: 'remote/study/scan.dcm' }] };
    cube_answer(answers);
    // Where each file is, by id: the upload puts one there, a move moves it, and CUBE's listing follows the old file aside.
    const places: Map<number, string> = new Map([[31, '/remote/study/scan.dcm']]);
    let nextId: number = 500;
    mockUpload.mockImplementation(async (_content: Blob, dir: string, name: string) => {
      const id: number = nextId++;
      places.set(id, `${dir}/${name}`);
      return { ok: true, value: { id, path: `${dir}/${name}` } };
    });
    mockIO.file_locate.mockImplementation(async (id: number) => ({ ok: true, value: places.get(id) ?? null }));
    mockIO.file_moveById.mockImplementation(async (id: number, dest: string) => {
      places.set(id, dest);
      if (id === 31) answers['files /remote/study'] = [];
      return { ok: true, value: true };
    });
    const confirm = jest.fn(async (): Promise<void> => undefined);
    const summary = await files_uploadWithProgress(local, '/remote', { confirm, jobs: 1 });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(summary.transferredCount).toBe(2);
    expect(mockUpload).toHaveBeenCalledWith(expect.any(Blob), '/remote/study', 'notes.txt', expect.any(Function));
    expect(mockUpload).toHaveBeenCalledWith(expect.any(Blob), '/remote/study', expect.stringMatching(/^\.scan\.dcm\.mise-new-/), expect.any(Function));
    expect(mockIO.file_deleteById).toHaveBeenCalledWith(31);
    expect([...places.values()].filter((at: string): boolean => at === '/remote/study/scan.dcm')).toHaveLength(1);
  });
});
