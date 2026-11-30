/**
 * @file A listing that could not reach the whole folder is shown with its
 * reason and never kept or announced as whole, by every reader that keeps
 * listings: `ls` in the foreground, the refresh behind a stale serve, wildcard
 * expansion, and path completion. The filesystem is a real dispatcher: a
 * mount at /tools over a store whose root answers 500.
 *
 * @module
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { MemoryVfsProvider, VFSDispatcher, Err, errorStack, vfs_fail, type HolderProof, type Result, type VFSItem, type VFSProvider, type VfsOutcome } from '@fnndsc/fond';

/** A store whose every read fails, as CUBE answering 500 does. */
const failingStore: VFSProvider = {
  prefix: '',
  async list(at: string): Promise<Result<VFSItem[]>> {
    errorStack.stack_push('error', `Cannot list ${at}: CUBE answered 500`);
    return Err();
  },
  async cp(): Promise<VfsOutcome> {
    return vfs_fail('EIO', 'cp: CUBE answered 500');
  },
  async holder_prove(at: string): Promise<VfsOutcome<HolderProof>> {
    return vfs_fail('EIO', `cannot prove what holds ${at}: CUBE answered 500`);
  },
};
const dispatcher: VFSDispatcher = new VFSDispatcher(failingStore);
dispatcher.provider_register(new MemoryVfsProvider('/tools', { '/tools/fslint': 'x' }));

interface Kept { data: unknown; fresh: boolean }
const kept: Map<string, Kept> = new Map();
const mockCacheSet = jest.fn((at: string, data: unknown): void => { kept.set(at, { data, fresh: true }); });
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: () => dispatcher,
  listingCache_get: () => ({
    cache_get: (at: string): Kept | null => kept.get(at) ?? null,
    cache_set: mockCacheSet,
  }),
  listingCache_holds: (): boolean => true,
}));
jest.unstable_mockModule('../src/session/index.js', () => ({ session: { getCWD: async (): Promise<string> => '/' } }));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));

const { VFS } = await import('../src/lib/vfs/vfs.js');
const { wildcard_expand } = await import('../src/lib/wildcard.js');
const { cfsPaths_complete } = await import('../src/lib/completer/cfsPaths.js');
const { ambient_listen } = await import('../src/core/ambient.js');
const { builtin_ls, lsCommand } = await import('../src/builtins/fs/ls.js');
const { input_complete } = await import('../src/lib/completer/index.js');
(await import('../src/core/commandRegistry.js')).commands_register({ declarations: [lsCommand] });

beforeEach(() => {
  kept.clear();
  mockCacheSet.mockClear();
  errorStack.stack_clear();
});

describe('a listing that could not reach the whole folder', () => {
  it('cold ls / shows the mount with the store\'s failure beside it, and keeps nothing', async () => {
    const envelope = await new VFS().list('/');
    expect(envelope.rendered).toContain('tools');
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain('Cannot list /: CUBE answered 500');
    expect(mockCacheSet).not.toHaveBeenCalled();
  });

  it('ls keeps the rows it read in its model, and fails', async () => {
    const envelope = await builtin_ls(['/']);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain('CUBE answered 500');
    expect(envelope.model).toEqual({ kind: 'fs.listing', data: [expect.objectContaining({ path: '/', items: [expect.objectContaining({ name: 'tools' })] })] });
  });

  it('ls -d of a name a partial parent does not show says its own read\'s failure, never "No such file"', async () => {
    const envelope = await new VFS().list('/b', { directory: true });
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain('Cannot list /b: CUBE answered 500');
    expect(envelope.renderedErr).not.toContain('No such file or directory');
  });

  it('ls -d of a name a whole parent does not show is "No such file or directory"', async () => {
    const envelope = await new VFS().list('/tools/none', { directory: true });
    expect(envelope.renderedErr).toContain('Cannot list /tools/none: No such file or directory');
  });

  it('carries what it could not read with the rows it read', async () => {
    const listing = await new VFS().listing_get('/');
    expect(listing.ok && listing.value.items.map((item) => item.name)).toEqual(['tools']);
    expect(listing.ok && listing.value.unread).toContain('CUBE answered 500');
  });

  it('the refresh behind a stale serve neither replaces the kept listing nor announces it fresh', async () => {
    const events: unknown[] = [];
    const stop = ambient_listen((event) => { events.push(event); });
    try {
      kept.set('/', { data: [{ name: 'tools', type: 'vfs' }, { name: 'home', type: 'dir' }], fresh: false });
      const vfs = new VFS();
      const served = await vfs.listing_get('/');
      expect(served.ok && served.value.fresh).toBe(false);
      for (let i = 0; i < 10; i++) await new Promise((r: (v: unknown) => void) => setImmediate(r));
      expect(mockCacheSet).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      expect(kept.get('/')?.fresh).toBe(false);
      // The refresh's failure is its own, never left for the next command to say.
      expect(errorStack.stack_getAll()).toEqual([]);
    } finally {
      stop();
    }
  });

  it('wildcard expansion expands nothing on it, says why, and keeps nothing', async () => {
    const expanded = await wildcard_expand('/t*');
    expect(expanded.ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain("cannot expand '/t*': / could not be read whole (Cannot list /: CUBE answered 500)");
    expect(mockCacheSet).not.toHaveBeenCalled();
  });

  it('completion offers what it read and keeps nothing', async () => {
    expect(await cfsPaths_complete('/t')).toEqual(['/tools/']);
    expect(mockCacheSet).not.toHaveBeenCalled();
  });

  it('a TAB over a folder that could not be read leaves no error for the next command', async () => {
    const completed: [string[], string] = await new Promise((resolve: (result: [string[], string]) => void) => {
      input_complete('ls /t', (_err: Error | null, result: [string[], string]) => resolve(result));
    });
    expect(completed).toEqual([['/tools/'], '/t']);
    expect(errorStack.stack_getAll()).toEqual([]);
  });

  it('a whole listing under the mount is kept by each of them', async () => {
    expect((await new VFS().list('/tools')).status).toBe('ok');
    expect(mockCacheSet).toHaveBeenCalledWith('/tools', expect.any(Array));
    kept.clear();
    expect(await cfsPaths_complete('/tools/f')).toEqual(['/tools/fslint']);
    expect(kept.has('/tools')).toBe(true);
    kept.clear();
    expect((await wildcard_expand('/tools/f*')).ok).toBe(true);
    expect(kept.has('/tools')).toBe(true);
  });
});
