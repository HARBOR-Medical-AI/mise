/**
 * @file salsa's download: where each CUBE file lands (only ever inside the operator's destination), and the
 * transfer contract its callers render (progress, summary, retries, cancel, confirmation, shared names).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

jest.mock('../src/files/fileLookup', () => ({ fileIds_memoRun: (operation: () => Promise<unknown>) => operation() }));
jest.mock('../src/files/index', () => ({ fileContent_getBinaryStream: jest.fn(), files_path_isDirectory: jest.fn() }));
jest.mock('../src/files/listing', () => ({ files_listRecursiveChecked: jest.fn() }));

import { errorStack } from '@fnndsc/cumin';
import { download_many, download_one, deliveryRows_list, type DownloadProgressEvent } from '../src/files/download';
import { fileContent_getBinaryStream, files_path_isDirectory } from '../src/files/index';
import { files_listRecursiveChecked } from '../src/files/listing';

const streamMock = fileContent_getBinaryStream as jest.Mock;
const isDirMock = files_path_isDirectory as jest.Mock;
const listMock = files_listRecursiveChecked as jest.Mock;

/** A CUBE file's answer. */
function bytes_answer(text: string): { ok: true; value: { stream: Readable; size: number } } {
  return { ok: true, value: { stream: Readable.from([Buffer.from(text)]), size: text.length } };
}

/** A checked listing of rows given as [path, relative, type]. */
function rows_answer(rows: Array<[string, string, 'file' | 'dir']>, refused: Array<{ path: string; reason: string }> = []): { rows: unknown[]; refused: unknown[] } {
  return { rows: rows.map(([p, relative, type]) => ({ path: p, relative, type, ...(type === 'file' ? { size: 1 } : {}) })), refused };
}

let top: string;
let tmpDir: string;

beforeEach(async () => {
  jest.resetAllMocks();
  top = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'salsa-download-'));
  tmpDir = path.join(top, 'work');
  await fs.promises.mkdir(tmpDir);
  isDirMock.mockResolvedValue(false);
});

afterEach(async () => {
  await fs.promises.rm(top, { recursive: true, force: true });
});

describe('where a CUBE name lands', () => {
  it('a source whose own name climbs (a link target ending in ..) is refused; nothing lands outside', async () => {
    isDirMock.mockResolvedValue(true);
    listMock.mockResolvedValue(rows_answer([['/cube/x/../loot.dcm', 'loot.dcm', 'file']]));
    await expect(download_one('/cube/x/..', tmpDir, { force: true })).rejects.toThrow('no plain name');
    expect(fs.existsSync(path.join(top, 'loot.dcm'))).toBe(false);
  });

  it('two sources sharing a name through a climbing parent are refused, not placed above the destination', async () => {
    isDirMock.mockResolvedValue(false);
    streamMock.mockImplementation(async () => bytes_answer('x'));
    const summary = await download_many(['/cube/q/../data', '/cube/r/data'], tmpDir, { force: true, onNotice: () => undefined });
    // The climbing parent is no name to place under, so that source is refused (said once); its sibling lands.
    expect(fs.existsSync(path.join(top, 'data'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'data'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'r', 'data'))).toBe(true);
    expect([summary.transferredCount, summary.failedCount]).toEqual([1, 1]);
  });

  it('a listing row a checked listing refused is counted failed and said once; the valid sibling lands', async () => {
    isDirMock.mockResolvedValue(true);
    listMock.mockResolvedValue(rows_answer([['/cube/study/a.dcm', 'a.dcm', 'file']], [{ path: '/cube/study/../../escaped', reason: 'not a name directly inside "/cube/study"' }]));
    streamMock.mockImplementation(async () => bytes_answer('a'));
    const notices: string[] = [];
    const summary = await download_one('/cube/study', tmpDir, { force: true, onNotice: (message: string) => { notices.push(message); } });
    expect(fs.readFileSync(path.join(tmpDir, 'study', 'a.dcm'), 'utf8')).toBe('a');
    expect(summary.failedCount).toBe(1);
    expect(notices.filter((note: string) => note.startsWith('Refused /cube/study/../../escaped'))).toHaveLength(1);
    expect(fs.existsSync(path.join(top, 'escaped'))).toBe(false);
  });

  it('a link already inside the destination is not written through', async () => {
    isDirMock.mockResolvedValue(true);
    await fs.promises.mkdir(path.join(top, 'outside'));
    await fs.promises.mkdir(path.join(tmpDir, 'feed'));
    await fs.promises.symlink(path.join(top, 'outside'), path.join(tmpDir, 'feed', 'out'));
    listMock.mockResolvedValue(rows_answer([['/cube/feed/out/pwn', 'out/pwn', 'file']]));
    streamMock.mockImplementation(async () => bytes_answer('PWNED'));
    const summary = await download_one('/cube/feed', tmpDir, { force: true, onNotice: () => undefined });
    expect(summary.transferredCount).toBe(0);
    expect(fs.existsSync(path.join(top, 'outside', 'pwn'))).toBe(false);
  });

  it('every file written is owner-only', async () => {
    streamMock.mockResolvedValue(bytes_answer('abcd'));
    await download_one('/remote/image.dcm', path.join(tmpDir, 'out.dcm'));
    expect((await fs.promises.stat(path.join(tmpDir, 'out.dcm'))).mode & 0o777).toBe(0o600);
  });

  it('the surface route gets only rows the listing kept, and each refusal', async () => {
    listMock.mockResolvedValue(rows_answer([['/cube/s/a', 'a', 'file'], ['/cube/s/d', 'd', 'dir']], [{ path: '/etc/passwd', reason: 'unrelated' }]));
    const listed = await deliveryRows_list('/cube/s');
    expect(listed.rows.map((row: { relative: string }) => row.relative)).toEqual(['a']);
    expect(listed.refused).toEqual([{ remote: '/etc/passwd', reason: 'unrelated' }]);
  });
});

describe('one place, one file', () => {
  it('two sources that would land at one place: the second is refused and counted, never silently lost', async () => {
    streamMock.mockImplementation(async (remote: string) => bytes_answer(remote));
    const notices: string[] = [];
    const summary = await download_many(['/studyA/series/image.dcm', '/studyB/series/image.dcm'], tmpDir, { force: true, onNotice: (message: string) => { notices.push(message); } });
    expect([summary.transferredCount, summary.failedCount]).toEqual([1, 1]);
    expect(fs.readFileSync(path.join(tmpDir, 'series', 'image.dcm'), 'utf8')).toBe('/studyA/series/image.dcm');
    expect(notices.some((note: string) => note.startsWith('Refused /studyB/series/image.dcm') && note.includes('already goes to'))).toBe(true);
  });

  it('a listing naming one place twice: the second row is refused', async () => {
    isDirMock.mockResolvedValue(true);
    listMock.mockResolvedValue(rows_answer([['/cube/s/a', 'a', 'file'], ['/cube/s/a', 'a', 'file']]));
    streamMock.mockImplementation(async () => bytes_answer('x'));
    const summary = await download_one('/cube/s', tmpDir, { force: true, onNotice: () => undefined });
    expect([summary.transferredCount, summary.failedCount]).toEqual([1, 1]);
  });
});

describe('names and clashes on this machine', () => {
  it('a `\\` in a CUBE name stays one name on POSIX, direct or nested, never a folder', async () => {
    if (process.platform === 'win32') return;
    isDirMock.mockImplementation(async (remote: string) => remote === '/cube/s');
    listMock.mockResolvedValue(rows_answer([['/cube/s/June\\report.csv', 'June\\report.csv', 'file']]));
    streamMock.mockImplementation(async (remote: string) => bytes_answer(remote));
    await download_one('/cube/s', tmpDir, { force: true, onNotice: () => undefined });
    await download_one('/cube/June\\direct.csv', tmpDir, { force: true, onNotice: () => undefined });
    expect(fs.readFileSync(path.join(tmpDir, 's', 'June\\report.csv'), 'utf8')).toBe('/cube/s/June\\report.csv');
    expect(fs.readFileSync(path.join(tmpDir, 'June\\direct.csv'), 'utf8')).toBe('/cube/June\\direct.csv');
    expect(fs.existsSync(path.join(tmpDir, 's', 'June'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'June'))).toBe(false);
  });

  it('an error from elsewhere carrying the unconfirmed code is an ordinary failure, retried', async () => {
    isDirMock.mockResolvedValue(false);
    let calls = 0;
    streamMock.mockImplementation(async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('a stream that says so'), { code: 'PUBLICATION_UNCONFIRMED' });
      return bytes_answer('second');
    });
    const summary = await download_many(['/cube/retry.dcm'], tmpDir, { force: true, onNotice: () => undefined });
    expect([summary.transferredCount, summary.failedCount]).toEqual([1, 0]);
    expect(fs.readFileSync(path.join(tmpDir, 'retry.dcm'), 'utf8')).toBe('second');
  });

  it('a close that fails before the commit is retried once and published once', async () => {
    isDirMock.mockResolvedValue(false);
    streamMock.mockImplementation(async () => bytes_answer('once'));
    // The writer's handle: its close fails once, after it closed (as an EIO reported late does).
    const fsp = jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
    const realOpen = fsp.open;
    let failed = false;
    let publishedAtFailure: boolean | null = null;
    const spy = jest.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof realOpen>) => {
      const handle = await realOpen(...args);
      const realClose = handle.close.bind(handle);
      Object.defineProperty(handle, 'close', {
        value: async (): Promise<void> => {
          await realClose();
          if (!failed) {
            failed = true;
            // Closed before the commit: nothing is published when the close fails.
            publishedAtFailure = fs.existsSync(path.join(tmpDir, 'once.dcm'));
            throw Object.assign(new Error('EIO: i/o error, close'), { code: 'EIO' });
          }
        },
      });
      return handle;
    });
    try {
      const summary = await download_many(['/cube/once.dcm'], tmpDir, { force: true, onNotice: () => undefined });
      expect([summary.transferredCount, summary.failedCount]).toEqual([1, 0]);
      expect(streamMock).toHaveBeenCalledTimes(2);
      expect(publishedAtFailure).toBe(false);
      expect(fs.readFileSync(path.join(tmpDir, 'once.dcm'), 'utf8')).toBe('once');
      expect(fs.readdirSync(tmpDir).filter((name: string) => name.startsWith('.mise-part-'))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('an ordinary colon in a CUBE name downloads on POSIX (Windows rules apply only on Windows)', async () => {
    if (process.platform === 'win32') return;
    isDirMock.mockResolvedValue(true);
    listMock.mockResolvedValue(rows_answer([['/cube/s/12:30:00.dcm', '12:30:00.dcm', 'file']]));
    streamMock.mockImplementation(async () => bytes_answer('t'));
    const summary = await download_one('/cube/s', tmpDir, { force: true, onNotice: () => undefined });
    expect(summary.transferredCount).toBe(1);
    expect(fs.readFileSync(path.join(tmpDir, 's', '12:30:00.dcm'), 'utf8')).toBe('t');
  });

  it('a file and a folder planned at one place: the first kept, the second refused, nothing fetched twice', async () => {
    isDirMock.mockImplementation(async (remote: string) => remote === '/B/series/map');
    listMock.mockResolvedValue(rows_answer([['/B/series/map/image.dcm', 'image.dcm', 'file']]));
    streamMock.mockImplementation(async (remote: string) => bytes_answer(remote));
    const summary = await download_many(['/A/series/map', '/B/series/map'], tmpDir, { force: true, onNotice: () => undefined });
    expect(fs.readFileSync(path.join(tmpDir, 'series', 'map'), 'utf8')).toBe('/A/series/map');
    expect(streamMock).toHaveBeenCalledTimes(1);
    expect([summary.transferredCount, summary.failedCount]).toEqual([1, 1]);
  });
});

describe('the transfer contract', () => {
  it('emits byte progress for a single-file download', async () => {
    const destination = path.join(tmpDir, 'out.dcm');
    const events: DownloadProgressEvent[] = [];
    streamMock.mockResolvedValue({ ok: true, value: { stream: Readable.from([Buffer.from('ab'), Buffer.from('cd')]), size: 4 } });
    const summary = await download_one('/remote/image.dcm', destination, { onProgress: (event: DownloadProgressEvent) => { events.push(event); } });
    expect(summary.transferredCount).toBe(1);
    expect(await fs.promises.readFile(destination, 'utf8')).toBe('abcd');
    expect(events).toEqual([
      expect.objectContaining({ operation: 'download', phase: 'transferring', current: 2, total: 4, percent: 50, unit: 'bytes' }),
      expect.objectContaining({ operation: 'download', phase: 'transferring', current: 4, total: 4, percent: 100, unit: 'bytes' }),
      expect.objectContaining({ operation: 'download', phase: 'complete', current: 4, total: 4, percent: 100, unit: 'bytes', status: 'done' }),
    ]);
  });

  it("a download that cannot open says the kernel's reason, on the error and on the bar", async () => {
    const events: DownloadProgressEvent[] = [];
    streamMock.mockImplementation(async () => {
      errorStack.stack_push('error', 'CUBE sent no bytes of file 30916964 for 120 s');
      return { ok: false };
    });
    await expect(download_one('/remote/big.dcm', path.join(tmpDir, 'big.dcm'), { onProgress: (event: DownloadProgressEvent) => { events.push(event); } })).rejects.toThrow('CUBE sent no bytes of file 30916964 for 120 s');
    expect(events[0]).toEqual(expect.objectContaining({ phase: 'failed', label: 'Download failed: CUBE sent no bytes of file 30916964 for 120 s' }));
  });

  it('downloads multiple CFS files into one local folder with aggregate progress', async () => {
    const destination: string = path.join(tmpDir, 'downloads');
    const events: DownloadProgressEvent[] = [];
    streamMock.mockResolvedValueOnce(bytes_answer('one')).mockResolvedValueOnce(bytes_answer('two'));
    const summary = await download_many(['/remote/one.txt', '/remote/two.txt'], destination, { onProgress: (event: DownloadProgressEvent) => { events.push(event); } });
    expect([summary.totalFiles, summary.transferredCount, summary.transferSize]).toEqual([2, 2, 6]);
    expect(await fs.promises.readFile(path.join(destination, 'one.txt'), 'utf8')).toBe('one');
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'scanning', status: 'running' }),
      expect.objectContaining({ phase: 'transferring', current: 0, total: 2, unit: 'files' }),
      expect.objectContaining({ phase: 'complete', current: 2, total: 2, percent: 100, status: 'done' }),
    ]));
  });

  it('keeps two folder sources that share a name, each under its parent, and says so (#1364)', async () => {
    const destination: string = path.join(tmpDir, 'downloads');
    const notices: string[] = [];
    isDirMock.mockResolvedValue(true);
    listMock.mockImplementation(async (source: string) => rows_answer([[`${source}/out.txt`, 'out.txt', 'file']]));
    streamMock.mockResolvedValueOnce(bytes_answer('one')).mockResolvedValueOnce(bytes_answer('two'));
    const summary = await download_many(['/feeds/feed_1/pl-ffmpeg_2/pl-whisper_3/data', '/feeds/feed_1/pl-ffmpeg_2/data'], destination, { onNotice: (message: string) => { notices.push(message); } });
    expect(summary.transferredCount).toBe(2);
    expect(await fs.promises.readFile(path.join(destination, 'pl-whisper_3', 'data', 'out.txt'), 'utf8')).toBe('one');
    expect(await fs.promises.readFile(path.join(destination, 'pl-ffmpeg_2', 'data', 'out.txt'), 'utf8')).toBe('two');
    expect(notices).toEqual(["'data' named more than once: each lands under its parent's name (pl-whisper_3/data, pl-ffmpeg_2/data)"]);
  });

  it('routes a failure to the caller\'s notice channel and counts it', async () => {
    const notices: Array<{ message: string; channel: string }> = [];
    streamMock.mockResolvedValue({ ok: false });
    const summary = await download_many(['/remote/missing.txt'], path.join(tmpDir, 'downloads'), { onNotice: (message: string, channel: 'status' | 'err') => { notices.push({ message, channel }); } });
    expect(summary.failedCount).toBe(1);
    expect(notices).toEqual([{ message: 'Error downloading /remote/missing.txt: could not open /remote/missing.txt', channel: 'err' }]);
  });

  it('preserves an empty folder source', async () => {
    isDirMock.mockResolvedValue(true);
    listMock.mockResolvedValue(rows_answer([]));
    const summary = await download_many(['/remote/empty'], path.join(tmpDir, 'downloads'));
    expect(summary.totalFiles).toBe(0);
    expect((await fs.promises.stat(path.join(tmpDir, 'downloads', 'empty'))).isDirectory()).toBe(true);
    expect(streamMock).not.toHaveBeenCalled();
  });

  it('refuses to replace an existing local file without force; asks before merging into a folder that exists', async () => {
    const destination = path.join(tmpDir, 'exists.dcm');
    await fs.promises.writeFile(destination, 'old');
    await expect(download_one('/remote/image.dcm', destination)).rejects.toThrow('Use -f flag');
    isDirMock.mockResolvedValue(true);
    listMock.mockResolvedValue(rows_answer([]));
    await fs.promises.mkdir(path.join(tmpDir, 'study'));
    const confirm = jest.fn(async () => undefined);
    await download_one('/remote/study', tmpDir, { confirm });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Target directory exists'));
  });

  it('a folder: each file tried once more on failure, the rest continue, nested names kept', async () => {
    const events: DownloadProgressEvent[] = [];
    isDirMock.mockResolvedValue(true);
    listMock.mockResolvedValue(rows_answer([['/remote/study/a.dcm', 'a.dcm', 'file'], ['/remote/study/nested', 'nested', 'dir'], ['/remote/study/nested/b.dcm', 'nested/b.dcm', 'file'], ['/remote/study/c.dcm', 'c.dcm', 'file']]));
    streamMock.mockImplementation(async (remote: string) => {
      if (remote.endsWith('a.dcm')) return bytes_answer('a');
      if (remote.endsWith('b.dcm')) return { ok: false };
      throw new Error('boom');
    });
    const summary = await download_one('/remote/study', tmpDir, { onProgress: (event: DownloadProgressEvent) => { events.push(event); }, onNotice: () => undefined });
    expect([summary.totalFiles, summary.transferredCount, summary.failedCount]).toEqual([3, 1, 2]);
    expect(streamMock).toHaveBeenCalledTimes(5);
    expect(await fs.promises.readFile(path.join(tmpDir, 'study', 'a.dcm'), 'utf8')).toBe('a');
    expect((await fs.promises.stat(path.join(tmpDir, 'study', 'nested'))).isDirectory()).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ phase: 'failed', current: 1, total: 3, status: 'error' });
  });

  it('a cancel stops a folder download: nothing new starts, and the summary counts what it left', async () => {
    isDirMock.mockResolvedValue(true);
    listMock.mockResolvedValue(rows_answer(Array.from({ length: 6 }, (_: unknown, at: number): [string, string, 'file'] => [`/remote/study/f${at}.dcm`, `f${at}.dcm`, 'file'])));
    const waiting: Array<() => void> = [];
    streamMock.mockImplementation(async (remote: string) => {
      await new Promise<void>((resolve: () => void): void => { waiting.push(resolve); });
      return bytes_answer(remote);
    });
    const controller: AbortController = new AbortController();
    const running = download_one('/remote/study', tmpDir, { jobs: 2, signal: controller.signal, onNotice: () => undefined });
    await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 20); });
    controller.abort();
    waiting.splice(0).forEach((resolve: () => void): void => resolve());
    const summary = await running;
    expect(streamMock).toHaveBeenCalledTimes(2);
    expect(summary.cancelledCount).toBe(6);
  });
});
