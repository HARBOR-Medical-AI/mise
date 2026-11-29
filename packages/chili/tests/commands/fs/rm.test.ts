/**
 * @file Tests for the rm command core: it decides nothing itself. salsa's
 * shared removal (`path_remove`) proves the path and removes its holder;
 * here each of its answers is shown as rm reports it, with POSIX -f on a
 * proved absence and "accepted, not confirmed" never counted as removed.
 */
import { files_rm, rmResult_settle } from '../../../src/commands/fs/rm';
import { chili_capture, type ChiliCaptured } from '../../../src/screen/output';
import * as salsa from '@fnndsc/salsa';

jest.mock('@fnndsc/salsa');
jest.mock('../../../src/utils/cli', () => ({
  ...jest.requireActual('../../../src/utils/cli'),
  path_resolveChrisFs: jest.fn(async (p: string) => p),
}));

const mockRemove: jest.Mock = salsa.path_remove as unknown as jest.Mock;

describe('files_rm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('asks salsa for a file or a link without -r, and for any holder with it', async () => {
    mockRemove.mockResolvedValue({ kind: 'removed', holder: { kind: 'file', id: 9, href: null } });
    expect(await files_rm('/home/alice/scratch/hello.txt', {})).toEqual({ success: true, path: '/home/alice/scratch/hello.txt', type: 'file' });
    expect(mockRemove).toHaveBeenLastCalledWith('/home/alice/scratch/hello.txt', 'entry');
    mockRemove.mockResolvedValue({ kind: 'removed', holder: { kind: 'dir', id: 7, href: null } });
    expect(await files_rm('/home/alice/scratch', { recursive: true })).toMatchObject({ success: true, type: 'dir' });
    expect(mockRemove).toHaveBeenLastCalledWith('/home/alice/scratch', 'any');
  });

  it('treats a proved absence as an error without force, and as success with it (POSIX rm -f)', async () => {
    mockRemove.mockResolvedValue({ kind: 'absent' });
    const plain = await files_rm('/home/alice/absent.txt', {});
    expect(plain.success).toBe(false);
    expect(plain.error).toContain('No such file or directory');
    expect((await files_rm('/home/alice/absent.txt', { force: true })).success).toBe(true);
  });

  it('never lets -f silence anything but a proved absence', async () => {
    mockRemove.mockResolvedValue({ kind: 'refused', errno: 'EIO', holder: null, reason: 'Cannot check /home/alice/x: 503' });
    expect(await files_rm('/home/alice/x', { force: true })).toEqual({ success: false, path: '/home/alice/x', type: null, error: 'Cannot check /home/alice/x: 503' });
  });

  it('refuses a directory without the recursive flag, in rm\'s words', async () => {
    mockRemove.mockResolvedValue({ kind: 'refused', errno: 'EISDIR', holder: { kind: 'dir', id: 7, href: null } });
    const result = await files_rm('/home/alice/scratch', {});
    expect(result).toMatchObject({ success: false, type: 'dir' });
    expect(result.error).toContain('is a directory (use -r for recursive delete)');
  });

  it('passes salsa\'s refusal of a shared path on, and the errno\'s words when it gave none', async () => {
    mockRemove.mockResolvedValue({ kind: 'refused', errno: 'EPERM', holder: null, reason: 'a folder and a file share /home/alice/report.csv, and removing either would damage the other in CUBE' });
    expect((await files_rm('/home/alice/report.csv', { recursive: true })).error).toContain('a folder and a file share');
    mockRemove.mockResolvedValue({ kind: 'refused', errno: 'ENOTDIR', holder: null });
    expect((await files_rm('/home/alice/a.txt/x', {})).error).toBe("Cannot remove '/home/alice/a.txt/x': Not a directory");
  });

  it('reports an accepted removal not seen done as not removed, and says so', async () => {
    mockRemove.mockResolvedValue({ kind: 'unconfirmed', holder: { kind: 'file', id: 9, href: null }, reason: 'CUBE accepted the removal of /home/alice/a.txt, and it was not seen gone within 15s (it still answers): not counted as removed' });
    expect(await files_rm('/home/alice/a.txt', {})).toEqual({
      success: false, path: '/home/alice/a.txt', type: 'file', unconfirmed: true,
      error: 'CUBE accepted the removal of /home/alice/a.txt, and it was not seen gone within 15s (it still answers): not counted as removed',
    });
  });

  it('answers a failure to remove as a result, never a throw', async () => {
    mockRemove.mockRejectedValue(new Error('network down'));
    expect(await files_rm('/home/alice/a.txt', {})).toEqual({ success: false, path: '/home/alice/a.txt', type: null, error: 'network down' });
  });
});

describe('chefs rm ends its run non-zero on a failed or unconfirmed removal', () => {
  /** A removal as `chefs rm` settles it, captured as a host captures a run. */
  async function rm_capture(target: string): Promise<ChiliCaptured> {
    return chili_capture(async (): Promise<void> => { rmResult_settle(await files_rm(target, {})); });
  }

  beforeEach(() => { jest.clearAllMocks(); });

  it('says so for an accepted removal not seen done, and for a refusal', async () => {
    mockRemove.mockResolvedValue({ kind: 'unconfirmed', holder: { kind: 'file', id: 9, href: null }, reason: 'not seen gone within 15s' });
    expect((await rm_capture('/home/alice/a.txt')).failed).toBe(true);
    mockRemove.mockResolvedValue({ kind: 'refused', errno: 'EIO', holder: null, reason: 'Cannot check /home/alice/a.txt: 503' });
    expect((await rm_capture('/home/alice/a.txt')).failed).toBe(true);
  });

  it('a removal seen done ends the run as it was', async () => {
    mockRemove.mockResolvedValue({ kind: 'removed', holder: { kind: 'file', id: 9, href: null } });
    expect((await rm_capture('/home/alice/a.txt')).failed).toBeUndefined();
  });

  it('uncaptured, the standalone CLI exits 1', async () => {
    const before: typeof process.exitCode = process.exitCode;
    mockRemove.mockResolvedValue({ kind: 'unconfirmed', holder: { kind: 'file', id: 9, href: null }, reason: 'not seen gone within 15s' });
    expect(rmResult_settle(await files_rm('/home/alice/a.txt', {})).unconfirmed).toBe(true);
    expect(process.exitCode).toBe(1);
    process.exitCode = before;
  });
});
