/**
 * @file `download`: a source is read where the store keeps it, resolved as every reader resolves a path
 * (`storePath_resolve`: a `/proc/jobs/.../data` source through the job's data link to the run's output, #1364;
 * the store's links on the way); the transfer is handed that path.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';
import { words_run } from './support/words.js';

const mockDownloadOne = jest.fn(async () => ({ totalFiles: 1, transferredCount: 1, failedCount: 0, transferSize: 3, duration: 0.1, speed: 30, startTime: 0, endTime: 0, failedPaths: [], cancelledCount: 0 }));
const mockDownloadMany = jest.fn(async () => ({ totalFiles: 2, transferredCount: 2, failedCount: 0, transferSize: 6, duration: 0.1, speed: 60, startTime: 0, endTime: 0, failedPaths: [], cancelledCount: 0 }));
// The session's one resolver, its own rules pinned in storePath.test.ts: here, a node's data is its feed output.
const OUTPUTS: Record<string, string> = {
  '/proc/jobs/feed_5775/pl-whisper_814899/data': '/home/chris/feeds/feed_5775/pl-dircopy_814897/pl-ffmpeg_814898/pl-whisper_814899/data',
  '/proc/jobs/feed_5775/pl-ffmpeg_814898/data': '/home/chris/feeds/feed_5775/pl-dircopy_814897/pl-ffmpeg_814898/data',
};
const mockStorePath = jest.fn(async (input: string): Promise<string> => {
  const at: string = input.startsWith('/') ? input : `/home/chris/${input}`;
  const link: string | undefined = Object.keys(OUTPUTS).find((data: string): boolean => at === data || at.startsWith(`${data}/`));
  return link === undefined ? at : `${OUTPUTS[link]}${at.slice(link.length)}`;
});

const mockSurfaceGet = jest.fn(() => ({
  capabilities: { engineFilesystem: true, localFilesystem: true, fileDelivery: false },
  fileDeliver: jest.fn(async () => ({ location: '/local/out', bytes: 10 })),
}));
const mockIsDirectory = jest.fn(async (_p?: string): Promise<boolean> => false);
const mockDeliveryRowsList = jest.fn(async (_p?: string) => ({ rows: [] as Array<{ path: string; relative: string; size?: number }>, refused: [] as Array<{ remote: string; reason: string }> }));
const mockDirectoryArchive = jest.fn(async (_p?: string): Promise<unknown> => null);
const mockStackGetAll = jest.fn((): unknown[] => []);

jest.unstable_mockModule('../src/builtins/utils.js', () => ({ storePath_resolve: mockStorePath }));
jest.unstable_mockModule('../src/core/surface.js', () => ({ surface_get: mockSurfaceGet }));
jest.unstable_mockModule('../src/core/sink.js', () => ({ sink_get: () => ({ status_write: jest.fn(), err_write: jest.fn(), progress_write: jest.fn() }) }));
jest.unstable_mockModule('../src/core/question.js', () => ({ repl_confirm: async (): Promise<boolean> => true }));
jest.unstable_mockModule('@fnndsc/salsa', () => ({ files_path_isDirectory: mockIsDirectory, download_one: mockDownloadOne, download_many: mockDownloadMany, deliveryRows_list: mockDeliveryRowsList }));
jest.unstable_mockModule('../src/builtins/fs/archive.js', () => ({ directory_archive: mockDirectoryArchive }));
cuminMock_install(() => ({
  envelope_ok: (rendered: string) => ({ status: 'ok', rendered }),
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => ({ status: 'error', rendered, renderedErr }),
  errorStack: { stack_pop: () => undefined, stack_getAll: mockStackGetAll },
}));

const { downloadCommand } = await import('../src/builtins/fs/download.js');
const download_words = words_run(downloadCommand);
const { variable_set, variable_unset, textAnswer_make } = await import('../src/core/variables.js');
const { commandCancellation_run } = await import('../src/core/cancellation.js');

beforeEach(() => { jest.clearAllMocks(); process.exitCode = 0; });

describe('download', () => {
  it('resolves a /proc/jobs data path through the job\'s link to the run\'s output (#1364)', async () => {
    const result = await download_words(['/proc/jobs/feed_5775/pl-whisper_814899/data', '/tmp/dl/']);
    expect(result.status).toBe('ok');
    expect(mockStorePath).toHaveBeenCalledWith('/proc/jobs/feed_5775/pl-whisper_814899/data');
    expect(mockDownloadOne).toHaveBeenCalledWith('/home/chris/feeds/feed_5775/pl-dircopy_814897/pl-ffmpeg_814898/pl-whisper_814899/data', expect.any(String), expect.any(Object));
  });

  it('keeps what follows the link, and leaves a CFS path as it is', async () => {
    await download_words(['/proc/jobs/feed_5775/pl-ffmpeg_814898/data/weekly.wav', '/tmp/dl/']);
    expect(mockStorePath).toHaveBeenLastCalledWith('/proc/jobs/feed_5775/pl-ffmpeg_814898/data/weekly.wav');
    expect(mockDownloadOne).toHaveBeenLastCalledWith('/home/chris/feeds/feed_5775/pl-dircopy_814897/pl-ffmpeg_814898/data/weekly.wav', expect.any(String), expect.any(Object));
    await download_words(['/home/chris/uploads/a.wav', '/tmp/dl/']);
    expect(mockDownloadOne).toHaveBeenLastCalledWith('/home/chris/uploads/a.wav', expect.any(String), expect.any(Object));
  });

  it('sends two typed sources together into one directory, each resolved', async () => {
    await download_words(['/proc/jobs/feed_5775/pl-whisper_814899/data', '/proc/jobs/feed_5775/pl-ffmpeg_814898/data', '/tmp/dl/']);
    expect(mockDownloadMany).toHaveBeenCalledWith([
      '/home/chris/feeds/feed_5775/pl-dircopy_814897/pl-ffmpeg_814898/pl-whisper_814899/data',
      '/home/chris/feeds/feed_5775/pl-dircopy_814897/pl-ffmpeg_814898/data',
    ], expect.any(String), expect.any(Object));
  });
});

describe('download: files at once', () => {
  /** The options the last transfer was handed. */
  const optionsGiven = (): { jobs?: number; signal?: AbortSignal } =>
    (mockDownloadOne.mock.calls.at(-1) as unknown as [string, string, { jobs?: number; signal?: AbortSignal }])[2];

  beforeEach(() => { variable_unset('TRANSFER_JOBS'); });

  it('hands the pool 8 by default, the line\'s -j or --jobs, and the line\'s cancel signal', async () => {
    await download_words(['/home/chris/uploads/study', '/tmp/dl/']);
    expect(optionsGiven().jobs).toBe(8);
    await download_words(['-j', '16', '/home/chris/uploads/study', '/tmp/dl/']);
    expect(optionsGiven().jobs).toBe(16);
    await download_words(['--jobs=1', '/home/chris/uploads/study', '/tmp/dl/']);
    expect(optionsGiven().jobs).toBe(1);
    await commandCancellation_run(async () => download_words(['/home/chris/uploads/study', '/tmp/dl/']));
    expect(optionsGiven().signal).toBeInstanceOf(AbortSignal);
  });

  it('hands several sources the same jobs', async () => {
    await download_words(['-j', '4', '/home/chris/a', '/home/chris/b', '/tmp/dl/']);
    expect((mockDownloadMany.mock.calls.at(-1) as unknown as [string[], string, { jobs?: number }])[2].jobs).toBe(4);
  });

  it('refuses -j above 32 before anything moves', async () => {
    const result = await download_words(['-j', '33', '/home/chris/uploads/study', '/tmp/dl/']);
    expect(result.status).toBe('error');
    expect(result.renderedErr).toContain('at most 32');
    expect(mockDownloadOne).not.toHaveBeenCalled();
  });

  it('takes TRANSFER_JOBS when the line gives none; the line wins over it', async () => {
    variable_set('TRANSFER_JOBS', textAnswer_make(' 3 ', 'TRANSFER_JOBS=3'));
    await download_words(['/home/chris/uploads/study', '/tmp/dl/']);
    expect(optionsGiven().jobs).toBe(3);
    await download_words(['-j', '5', '/home/chris/uploads/study', '/tmp/dl/']);
    expect(optionsGiven().jobs).toBe(5);
  });

  it('refuses a TRANSFER_JOBS that is not a number of jobs, in a plain line, before anything moves', async () => {
    for (const bad of ['0', '40', 'many', '']) {
      jest.clearAllMocks();
      process.exitCode = 0;
      variable_set('TRANSFER_JOBS', textAnswer_make(bad, `TRANSFER_JOBS=${bad}`));
      const result = await download_words(['/home/chris/uploads/study', '/tmp/dl/']);
      expect(result.status).toBe('error');
      expect(result.renderedErr).toContain(`download: TRANSFER_JOBS is ${bad === '' ? "''" : bad}; it says how many files move at once, a whole number from 1 to 32`);
      expect(process.exitCode).toBe(1);
      expect(mockDownloadOne).not.toHaveBeenCalled();
    }
  });

  it('refuses a TRANSFER_JOBS that holds a command\'s answer, not text', async () => {
    variable_set('TRANSFER_JOBS', { source: 'ls', kind: 'listing', rows: [], data: [] });
    const result = await download_words(['/home/chris/uploads/study', '/tmp/dl/']);
    expect(result.renderedErr).toContain('download: TRANSFER_JOBS holds a listing; it says how many files move at once');
  });

  it('names each file that failed and what a cancel left, and fails the line', async () => {
    mockDownloadOne.mockResolvedValueOnce({
      totalFiles: 4, transferredCount: 1, failedCount: 2, transferSize: 3, duration: 0.1, speed: 30, startTime: 0, endTime: 0,
      failedPaths: ['/home/chris/uploads/study/b.dcm', '/home/chris/uploads/study/c.dcm'] as never[], cancelledCount: 1,
    });
    const result = await download_words(['/home/chris/uploads/study', '/tmp/dl/']);
    expect(result.status).toBe('error');
    expect(process.exitCode).toBe(1);
    expect(result.rendered).toContain('Downloaded 1 file(s), 2 failed');
    expect(result.rendered).toContain('  failed: /home/chris/uploads/study/b.dcm\n');
    expect(result.rendered).toContain('  failed: /home/chris/uploads/study/c.dcm\n');
    expect(result.rendered).toContain('  cancelled: 1 file(s) not downloaded\n');
  });

  it('delivers files through the surface when engineFilesystem is false, covering archive failures, duplicate names, and empty directories', async () => {
    // 1. Browser surface (localFilesystem: false) where directory_archive fails with mixed stack entries
    mockSurfaceGet.mockReturnValue({
      capabilities: { engineFilesystem: false, localFilesystem: false, fileDelivery: true },
      fileDeliver: jest.fn(async () => ({ location: '/dl/x', bytes: 5 })),
    });
    mockIsDirectory.mockResolvedValueOnce(true);
    mockDirectoryArchive.mockResolvedValueOnce(null);
    mockStackGetAll.mockReturnValueOnce(['plain error', { message: 'object error' }, 42]);
    const archFail = await download_words(['/home/chris/dir', '/tmp/dl']);
    expect(archFail.status).toBe('error');
    expect(archFail.renderedErr).toContain('plain error');
    expect(archFail.renderedErr).toContain('object error');

    // 2. Remote shell surface (localFilesystem: true) with empty directory (0 delivered, 0 failed)
    mockSurfaceGet.mockReturnValue({
      capabilities: { engineFilesystem: false, localFilesystem: true, fileDelivery: true },
      fileDeliver: jest.fn(async () => ({ location: '/dl/x', bytes: 5 })),
    });
    mockIsDirectory.mockResolvedValueOnce(true);
    mockDeliveryRowsList.mockResolvedValueOnce({ rows: [], refused: [] });
    const emptyDir = await download_words(['/home/chris/empty', '/tmp/dl']);
    expect(emptyDir.status).toBe('ok');
    expect(emptyDir.rendered).toContain('Delivered 0 file(s)');

    // 3. Root source '/', directory row without size, duplicate filename, and non-Error rejection from fileDeliver
    const mockDeliver = jest.fn<() => Promise<{ location: string; bytes: number }>>()
      .mockResolvedValueOnce({ location: '/dl/download', bytes: 1 })
      .mockRejectedValueOnce('transport broke');
    mockSurfaceGet.mockReturnValue({
      capabilities: { engineFilesystem: false, localFilesystem: true, fileDelivery: true },
      fileDeliver: mockDeliver,
    });
    mockStorePath.mockImplementationOnce(async () => '/');
    mockIsDirectory
      .mockResolvedValueOnce(false) // '/'
      .mockResolvedValueOnce(true)  // '/home/chris/dir'
      .mockResolvedValueOnce(false); // '/home/chris/other/download'
    mockDeliveryRowsList.mockResolvedValueOnce({
      rows: [{ path: '/home/chris/dir/sub.txt', relative: 'sub.txt' }],
      refused: [{ remote: '/home/chris/dir/bad', reason: 'bad name' }],
    });
    const mixed = await download_words(['/', '/home/chris/dir', '/home/chris/other/download', '/tmp/dl']);
    expect(mixed.status).toBe('error');
    expect(mixed.rendered).toContain('another file of this download already goes to download');
    expect(mixed.rendered).toContain('sub.txt: transport broke');
  });
});
