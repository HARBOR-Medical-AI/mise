/**
 * @file Unit tests for `scanResult_render` (through `scan_do`) in `pathCommand.ts`.
 */
import * as childProcess from 'child_process';
import open from 'open';
import { vfsDispatcher } from '@fnndsc/salsa';
import { scan_do } from '../src/path/pathCommand';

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
  };
});

describe('scan_do and scanResult_render', () => {
  let logSpy: jest.SpyInstance;
  let errSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    (vfsDispatcher.list as jest.Mock).mockResolvedValue({
      ok: true,
      value: [
        { name: 'scan.dcm', type: 'file', size: 128 },
        { name: 'ref.chrislink', type: 'link', size: 0, target: '/PUBLIC/feeds' },
      ],
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('renders plain paths and link arrows when not silent, and archy tree with --tree', async () => {
    await scan_do({ folder: '/home/chris/feeds', silent: false });
    const logs = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logs).toContain('/home/chris/feeds/scan.dcm');
    expect(logs).toContain('/home/chris/feeds/ref.chrislink -> /PUBLIC/feeds');

    logSpy.mockClear();
    await scan_do({ folder: '/home/chris/feeds', tree: true, silent: true });
    const treeOut = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(treeOut).toContain('scan.dcm');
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
});
