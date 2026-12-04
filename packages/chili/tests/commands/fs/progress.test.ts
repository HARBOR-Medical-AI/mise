import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { bytes_format, eta_format, files_upload, files_uploadWithProgress, type UploadProgressEvent } from '../../../src/commands/fs/upload';
import { files_downloadWithProgress } from '../../../src/commands/fs/download';
import * as cliUtils from '../../../src/utils/cli';
import { chrisIO } from '@fnndsc/cumin';
import { download_many, download_one, fileContent_getBinaryStream, files_listRecursive, files_path_isDirectory, files_uploadPath, pathHolders_prove, uploadPlan_make } from '@fnndsc/salsa';
import { prompt_confirmOrThrow } from '../../../src/utils/input_format';
import { errorStack } from '@fnndsc/fond';

jest.mock('../../../src/utils/cli');
jest.mock('../../../src/utils/input_format', () => ({
  prompt_confirmOrThrow: jest.fn(),
}));
jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin/transfer-pool'),
  chrisIO: {
    client_get: jest.fn(),
  },
}));
jest.mock('@fnndsc/salsa', () => ({
  download_one: jest.fn(),
  download_many: jest.fn(),
  fileIds_memoRun: (operation: () => Promise<unknown>) => operation(),
  fileContent_getBinaryStream: jest.fn(),
  files_listRecursive: jest.fn(),
  files_path_isDirectory: jest.fn(),
  files_uploadPath: jest.fn(),
  pathHolders_prove: jest.fn(),
  uploadPlan_make: jest.fn(),
}));

/** The stand-in upload the fake plan stores each file through: true when CUBE took it. */
const uploadStandIn: jest.Mock = jest.fn();

/**
 * salsa's upload plan, as far as chili's hand-off reads it: each folder
 * target asked about when the stand-in proof says a folder holds it, and
 * each file stored through the stand-in upload, its reasons thrown.
 */
async function uploadPlan_fake(targets: readonly string[], confirm: ((message: string) => Promise<void>) | null): Promise<{ file_store: (target: string, content: Blob) => Promise<void> }> {
  for (const target of targets) {
    const proof: { ok: boolean; value?: { kind: string } } = await (pathHolders_prove as jest.Mock)(target);
    if (proof.value?.kind === 'held' && confirm !== null) await confirm(`Target '${target}' already exists in ChRIS. Merge/overwrite? (y/N)`);
  }
  return {
    file_store: async (target: string, content: Blob): Promise<void> => {
      const since: number = errorStack.checkpoint_mark();
      const cut: number = target.lastIndexOf('/');
      if (await uploadStandIn(content, target.slice(0, cut) || '/', target.slice(cut + 1))) return;
      const reasons: string = errorStack.checkpoint_drain(since).map((note: { message: string }): string => note.message.replace(/^\[[^\]]*\]\s*\|\s*/, '').trim()).join('; ');
      throw new Error(reasons.length > 0 ? reasons : 'CUBE did not take it');
    },
  };
}

describe('fs structured progress producers', () => {
  let tmpDir: string;

  beforeEach(async () => {
    jest.clearAllMocks();
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'chili-progress-'));
    (cliUtils.path_resolveChrisFs as jest.Mock).mockImplementation(async (p: string | undefined) => p ?? '/');
    (files_path_isDirectory as jest.Mock).mockResolvedValue(false);
    (chrisIO.client_get as jest.Mock).mockResolvedValue(null);
    uploadStandIn.mockResolvedValue(true);
    (prompt_confirmOrThrow as jest.Mock).mockResolvedValue(undefined);
    (pathHolders_prove as jest.Mock).mockResolvedValue({ ok: true, value: { kind: 'absent' } });
    (uploadPlan_make as jest.Mock).mockImplementation(uploadPlan_fake);
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it('emits upload scan, transfer, and completion events', async () => {
    const localFile = path.join(tmpDir, 'image.dcm');
    await fs.promises.writeFile(localFile, 'abc');
    const events: UploadProgressEvent[] = [];

    const summary = await files_uploadWithProgress(localFile, '/remote', {
      onProgress: event => { events.push(event); },
    });

    expect(summary.transferredCount).toBe(1);
    expect(events).toEqual([
      expect.objectContaining({ operation: 'upload', phase: 'scanning', status: 'running' }),
      expect.objectContaining({ operation: 'upload', phase: 'transferring', current: 0, total: 1, percent: 0, unit: 'files' }),
      expect.objectContaining({ operation: 'upload', phase: 'transferring', current: 1, total: 1, percent: 100, unit: 'files' }),
      expect.objectContaining({ operation: 'upload', phase: 'complete', current: 1, total: 1, percent: 100, unit: 'files', status: 'done' }),
    ]);
  });

  it('expands a host-filesystem glob before scanning an upload', async () => {
    await fs.promises.writeFile(path.join(tmpDir, 'earthandmoon-1.png'), 'one');
    await fs.promises.writeFile(path.join(tmpDir, 'earthandmoon-2.png'), 'two');
    await fs.promises.writeFile(path.join(tmpDir, 'unrelated.png'), 'three');

    const summary = await files_uploadWithProgress(path.join(tmpDir, 'earthandmoon*'), '/remote', {
      force: true,
    });

    expect(summary.totalFiles).toBe(2);
    expect(summary.transferredCount).toBe(2);
    expect(summary.transferSize).toBe(6);
    expect(uploadStandIn).toHaveBeenCalledWith(expect.any(Blob), '/remote', 'earthandmoon-1.png');
    expect(uploadStandIn).toHaveBeenCalledWith(expect.any(Blob), '/remote', 'earthandmoon-2.png');
  });

  it('reports a host glob with no matches before transferring', async () => {
    await expect(files_uploadWithProgress(path.join(tmpDir, 'missing*'), '/remote', {
      force: true,
    })).rejects.toThrow(`No local files matched '${path.join(tmpDir, 'missing*')}'`);

    expect(uploadStandIn).not.toHaveBeenCalled();
  });

  it('does not interpret a literal host wildcard as a glob', async () => {
    await fs.promises.writeFile(path.join(tmpDir, 'scan-1.txt'), 'one');

    await expect(files_uploadWithProgress(path.join(tmpDir, 'scan-*.txt'), '/remote', {
      expandLocalGlob: false,
    })).rejects.toThrow(`No local file exists at '${path.join(tmpDir, 'scan-*.txt')}'`);

    expect(uploadStandIn).not.toHaveBeenCalled();
  });

  it('emits failed upload completion when one file does not upload', async () => {
    const localFile = path.join(tmpDir, 'bad.dcm');
    await fs.promises.writeFile(localFile, 'abc');
    const events: UploadProgressEvent[] = [];
    uploadStandIn.mockResolvedValue(false);

    const summary = await files_uploadWithProgress(localFile, '/remote', {
      onProgress: event => { events.push(event); },
    });

    expect(summary.failedCount).toBe(1);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: 'upload', phase: 'failed', current: 0, total: 1, status: 'error' }),
    ]));
  });

  it('scans directory uploads and confirms an existing target', async () => {
    const localDir = path.join(tmpDir, 'study');
    await fs.promises.mkdir(path.join(localDir, 'series'), { recursive: true });
    await fs.promises.writeFile(path.join(localDir, 'a.dcm'), 'a');
    await fs.promises.writeFile(path.join(localDir, 'series', 'b.dcm'), 'bb');
    const events: UploadProgressEvent[] = [];
    (pathHolders_prove as jest.Mock).mockResolvedValue({ ok: true, value: { kind: 'held', holder: { kind: 'dir', id: 4, href: null } } });

    const summary = await files_uploadWithProgress(localDir, '/remote', {
      onProgress: event => { events.push(event); },
    });

    expect(prompt_confirmOrThrow).toHaveBeenCalledWith(expect.stringContaining("Target '/remote/study' already exists"));
    expect(summary.totalFiles).toBe(2);
    expect(summary.transferSize).toBe(3);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: 'upload', phase: 'transferring', current: 2, total: 2, percent: 100 }),
      expect.objectContaining({ operation: 'upload', phase: 'complete', current: 2, total: 2, status: 'done' }),
    ]));
  });

  it('places a file into an existing destination directory without confirmation', async () => {
    const localFile: string = path.join(tmpDir, 'scan.dcm');
    await fs.promises.writeFile(localFile, 'scan');
    (pathHolders_prove as jest.Mock).mockResolvedValue({ ok: true, value: { kind: 'held', holder: { kind: 'dir', id: 4, href: null } } });

    await files_uploadWithProgress(localFile, '/remote');

    expect(pathHolders_prove).not.toHaveBeenCalled();
    expect(prompt_confirmOrThrow).not.toHaveBeenCalled();
    expect(uploadStandIn).toHaveBeenCalledWith(expect.any(Blob), '/remote', 'scan.dcm');
  });

  it('uses caller-owned confirmation and notices instead of terminal I/O', async () => {
    const localDir: string = path.join(tmpDir, 'study');
    await fs.promises.mkdir(localDir);
    await fs.promises.writeFile(path.join(localDir, 'scan.dcm'), 'scan');
    const confirm = jest.fn(async (): Promise<void> => undefined);
    const notices: string[] = [];
    (pathHolders_prove as jest.Mock).mockResolvedValue({ ok: true, value: { kind: 'held', holder: { kind: 'dir', id: 4, href: null } } });

    await files_uploadWithProgress(localDir, '/remote', {
      confirm,
      onNotice: (notice: string): void => { notices.push(notice); },
    });

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Target '/remote/study' already exists"));
    expect(prompt_confirmOrThrow).not.toHaveBeenCalled();
    expect(notices).toContain('Scanning files to upload...');
  });

  it('formats transfer helper values and delegates plain upload', async () => {
    const localFile: string = path.join(tmpDir, 'local.txt');
    await fs.promises.writeFile(localFile, 'content');
    (files_uploadPath as jest.Mock).mockResolvedValue(true);

    await expect(files_upload(localFile, '/remote')).resolves.toBe(true);

    expect(files_uploadPath).toHaveBeenCalledWith(localFile, '/remote');
    expect(bytes_format(0)).toBe('0 B');
    expect(bytes_format(2048)).toBe('2 KB');
    expect(eta_format(null)).toBe('--');
    expect(eta_format(59.4)).toBe('59s');
    expect(eta_format(3661)).toBe('1h 1m 1s');
  });

  it('expands a host glob for the plain upload entry point', async () => {
    await fs.promises.writeFile(path.join(tmpDir, 'scan-1.txt'), 'one');
    await fs.promises.writeFile(path.join(tmpDir, 'scan-2.txt'), 'two');
    (files_uploadPath as jest.Mock).mockResolvedValue(true);

    await expect(files_upload(path.join(tmpDir, 'scan-*'), '/remote')).resolves.toBe(true);

    expect(files_uploadPath).toHaveBeenCalledWith(path.join(tmpDir, 'scan-1.txt'), '/remote');
    expect(files_uploadPath).toHaveBeenCalledWith(path.join(tmpDir, 'scan-2.txt'), '/remote');
  });

  it('a download resolves its CLI paths and hands them to salsa with chili\'s question and notices', async () => {
    (cliUtils.path_resolveChrisFs as jest.Mock).mockImplementation(async (p: string) => `/resolved${p}`);
    (download_one as jest.Mock).mockResolvedValue({ transferredCount: 1 });
    await files_downloadWithProgress('/remote/image.dcm', '/tmp/out.dcm', {});
    expect(download_one).toHaveBeenCalledWith('/resolved/remote/image.dcm', '/tmp/out.dcm', expect.objectContaining({ confirm: expect.any(Function), onNotice: expect.any(Function) }));
    const given = (download_one as jest.Mock).mock.calls[0][2] as { confirm: (message: string) => Promise<void> };
    await given.confirm('Overwrite? (y/N)');
    expect(prompt_confirmOrThrow).toHaveBeenCalledWith('Overwrite? (y/N)');
  });

  it('handles an empty directory upload with 100% progress and forwards an AbortSignal', async () => {
    const emptyDir: string = path.join(tmpDir, 'empty-dir');
    await fs.promises.mkdir(emptyDir);
    const events: UploadProgressEvent[] = [];
    const controller = new AbortController();

    const summary = await files_uploadWithProgress(emptyDir, '/remote', {
      force: true,
      signal: controller.signal,
      onProgress: (e) => { events.push(e); },
    });

    expect(summary.totalFiles).toBe(0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'transferring', total: 0, percent: 100 }),
      expect.objectContaining({ phase: 'complete', total: 0, percent: 100, status: 'done' }),
    ]));
  });
});

describe('transfers through the pool', () => {
  let tmpDir: string;

  beforeEach(async () => {
    jest.resetAllMocks();
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'chili-pool-'));
    (cliUtils.path_resolveChrisFs as jest.Mock).mockImplementation(async (p: string | undefined) => p ?? '/');
    (chrisIO.client_get as jest.Mock).mockResolvedValue(null);
    (prompt_confirmOrThrow as jest.Mock).mockResolvedValue(undefined);
    (pathHolders_prove as jest.Mock).mockResolvedValue({ ok: true, value: { kind: 'absent' } });
    (uploadPlan_make as jest.Mock).mockImplementation(uploadPlan_fake);
  });

  afterEach(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  /** Holds each open until the test lets it go, and counts how many are open at once. */
  function opens_hold(): { most: () => number; release: () => void } {
    let open: number = 0;
    let most: number = 0;
    const waiting: Array<() => void> = [];
    let released: boolean = false;
    (fileContent_getBinaryStream as jest.Mock).mockImplementation(async (remote: string) => {
      open++;
      most = Math.max(most, open);
      if (!released) await new Promise<void>((resolve: () => void): void => { waiting.push(resolve); });
      open--;
      return { ok: true, value: { stream: Readable.from([Buffer.from(remote)]), size: remote.length } };
    });
    return {
      most: (): number => most,
      release: (): void => { released = true; waiting.splice(0).forEach((resolve: () => void): void => resolve()); },
    };
  }

  it('uploads a folder at most jobs at a time, retries a refused file once, and names one that fails twice', async () => {
    const localDir: string = path.join(tmpDir, 'study');
    await fs.promises.mkdir(localDir, { recursive: true });
    for (const name of ['a.dcm', 'b.dcm', 'flaky.dcm', 'bad.dcm']) await fs.promises.writeFile(path.join(localDir, name), name);
    const tries: Map<string, number> = new Map();
    let open: number = 0;
    let most: number = 0;
    uploadStandIn.mockImplementation(async (_blob: Blob, _dir: string, name: string): Promise<boolean> => {
      tries.set(name, (tries.get(name) ?? 0) + 1);
      open++;
      most = Math.max(most, open);
      await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 5); });
      open--;
      if (name === 'bad.dcm') {
        errorStack.stack_push('error', 'CUBE answered 500');
        return false;
      }
      return !(name === 'flaky.dcm' && tries.get(name) === 1);
    });
    const notices: string[] = [];
    const summary = await files_uploadWithProgress(localDir, '/remote', { jobs: 2, onNotice: (message: string): void => { notices.push(message); } });
    expect(most).toBe(2);
    expect(tries.get('flaky.dcm')).toBe(2);
    expect(tries.get('bad.dcm')).toBe(2);
    expect(summary.transferredCount).toBe(3);
    expect(summary.failedPaths).toEqual([path.join(localDir, 'bad.dcm')]);
    expect(notices).toContain(`Error uploading ${path.join(localDir, 'bad.dcm')}: CUBE answered 500`);
  });
});
