/**
 * @file Unit tests for `scanResult_render`, `scan_do`, and `pathCommand_setup` in `pathCommand.ts`.
 */
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import open from 'open';
import { uploadPlanCreateOnly_make, vfsDispatcher } from '@fnndsc/salsa';
import * as downloadMod from '../src/commands/fs/download';
import { bytes_format, pathCommand_setup, scan_do } from '../src/path/pathCommand';

jest.mock('open', () => jest.fn(async () => undefined));
jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  return {
    ...actual,
    execFile: jest.fn(),
  };
});
jest.mock('@fnndsc/salsa', () => {
  const actual = jest.requireActual('@fnndsc/salsa');
  return {
    ...actual,
    vfsDispatcher: {
      list: jest.fn(),
    },
    uploadPlanCreateOnly_make: jest.fn(),
  };
});
jest.mock('@fnndsc/cumin', () => {
  const actual = jest.requireActual('@fnndsc/cumin');
  return {
    ...actual,
    chrisContext: {
      current_get: jest.fn(async () => '/home/chris/feeds'),
      currentContext_update: jest.fn(async () => undefined),
      singleContext: { folder: '/home/chris/feeds' as string | null },
    },
    objContext_create: jest.fn(async () => ({})),
  };
});
jest.mock('../src/commands/fs/download', () => ({
  files_downloadWithProgress: jest.fn(async () => ({
    startTime: 0,
    endTime: 1000,
    totalFiles: 1,
    transferredCount: 1,
    failedCount: 0,
    transferSize: 512,
    speed: 512,
    duration: 1,
  })),
}));

describe('scan_do and scanResult_render', () => {
  let logSpy: jest.SpyInstance;
  let errSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    (vfsDispatcher.list as jest.Mock).mockImplementation(async (p: string) => {
      if (p === '/home/chris/feeds') {
        return {
          ok: true,
          value: [
            { name: 'sub', type: 'dir', size: 0 },
            { name: 'scan.dcm', type: 'file', size: 128 },
            { name: 'ref.chrislink', type: 'link', size: 0, target: '/PUBLIC/feeds' },
          ],
        };
      }
      return { ok: true, value: [] };
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('renders plain paths and link arrows when not silent, and archy tree with --tree', async () => {
    await scan_do({ folder: '/home/chris/feeds', silent: false, filter: 'scan', endsWith: '.dcm' });
    const logs = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logs).toContain('/home/chris/feeds/scan.dcm');
    expect(logs).toContain('Filtered results:');

    logSpy.mockClear();
    await scan_do({ folder: '/home/chris/feeds', silent: false, follow: false });
    expect(logSpy.mock.calls.map((c) => c.join(' ')).join('\n')).toContain('/home/chris/feeds/ref.chrislink -> /PUBLIC/feeds');

    logSpy.mockClear();
    await scan_do({ folder: '/home/chris/feeds', tree: true, silent: true, follow: true });
    const treeOut = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(treeOut).toContain('scan.dcm');
    expect(bytes_format(0)).toBe('0 B');
    expect(bytes_format(1024)).toBe('1 KB');
  });

  it('renders mermaid in browser or saves via mmdc and reports save failures', async () => {
    await scan_do({ folder: '/home/chris/feeds', mermaid: true, silent: true });
    expect(open).toHaveBeenCalled();

    (childProcess.execFile as unknown as jest.Mock).mockImplementationOnce(
      (_cmd: string, _args: string[], cb: (err: Error | null) => void) => { cb(null); }
    );
    await scan_do({ folder: '/home/chris/feeds', mermaid: true, save: 'out.svg', silent: true });
    expect(logSpy.mock.calls.map((c) => c.join(' ')).join('\n')).toContain('Mermaid diagram saved to:');

    (childProcess.execFile as unknown as jest.Mock).mockImplementationOnce(
      (_cmd: string, _args: string[], cb: (err: Error | null) => void) => { cb(new Error('mmdc missing')); }
    );
    await scan_do({ folder: '/home/chris/feeds', mermaid: true, save: 'out.svg', silent: true });
    expect(errSpy.mock.calls.map((c) => c.join(' ')).join('\n')).toContain('Failed to save Mermaid diagram:');
  });

  it('wires path upload, download, and scan through pathCommand_setup', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chili-path-test-'));
    const subDir = path.join(tmpDir, 'nested');
    fs.mkdirSync(subDir);
    fs.writeFileSync(path.join(subDir, 'a.txt'), 'hello');
    (uploadPlanCreateOnly_make as jest.Mock).mockResolvedValue({
      file_store: jest.fn(async () => undefined),
    });

    const program = new Command();
    await pathCommand_setup(program);
    await program.parseAsync(['node', 'chili', 'path', 'upload', tmpDir]);
    await program.parseAsync(['node', 'chili', 'path', 'download', tmpDir, '--force']);
    await program.parseAsync(['node', 'chili', 'path', 'scan', '--silent']);

    expect(downloadMod.files_downloadWithProgress).toHaveBeenCalled();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
