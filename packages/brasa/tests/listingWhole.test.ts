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
import { LISTING_CORE_KINDS, MemoryVfsProvider, VFSDispatcher, Err, Ok, errorStack, vfs_fail, type HolderProof, type Result, type VFSItem, type VFSProvider, type VfsOutcome } from '@fnndsc/fond';
import { words_run } from './support/words.js';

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

/** The listing CUBE could not read in a shared feed's owner's home, as the native mount names it. */
let ownerUnread: string = 'links (403 Forbidden)';

/** A store over a shared feed's owner's home: its folders and files read, one listing refused, said beside the rows as the native mount says it. */
const ownerStore: VFSProvider = {
  prefix: '',
  async list(at: string): Promise<Result<VFSItem[]>> {
    errorStack.stack_push('error', `Cannot fully list ${at}: could not read ${ownerUnread}`);
    return Ok([{ name: 'scan.dcm', type: 'file', size: 1, owner: 'owner', date: '' }, { name: 'feeds', type: 'dir', size: 0, owner: 'owner', date: '' }]);
  },
  async cp(): Promise<VfsOutcome> {
    return vfs_fail('EIO', 'cp: not here');
  },
};
/** The filesystem over that store. */
const ownerDispatcher: VFSDispatcher = new VFSDispatcher(ownerStore);

/** What a folder of the live store holds now, or why it will not list. */
const live: Map<string, VFSItem[] | string> = new Map();

/** A store answering from {@link live}: rows, or the refusal it names; a reason beside the rows for a folder in {@link liveCut}. */
const liveStore: VFSProvider = {
  prefix: '',
  async list(at: string): Promise<Result<VFSItem[]>> {
    const held: VFSItem[] | string | undefined = live.get(at);
    if (held === undefined || typeof held === 'string') {
      errorStack.stack_push('error', `Cannot list ${at}: ${held ?? 'No such file or directory'}`);
      return Err();
    }
    const cut: string | undefined = liveCut.get(at);
    if (cut !== undefined) errorStack.stack_push('error', cut);
    return Ok(held);
  },
  async cp(): Promise<VfsOutcome> {
    return vfs_fail('EIO', 'cp: not here');
  },
};
/** Folders of the live store read only in part, with what the read leaves beside its rows. */
const liveCut: Map<string, string> = new Map();
/** The filesystem over that store. */
const liveDispatcher: VFSDispatcher = new VFSDispatcher(liveStore);

/** One row of the live store. */
function row_make(name: string, type: string): VFSItem {
  return { name, type, size: 0, owner: 'ada', date: '' } as VFSItem;
}

/** The filesystem the case reads. */
let active: VFSDispatcher = dispatcher;

interface Kept { data: unknown; fresh: boolean }
const kept: Map<string, Kept> = new Map();
const mockCacheSet = jest.fn((at: string, data: unknown): void => { kept.set(at, { data, fresh: true }); });
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: () => active,
  listingCache_get: () => ({
    cache_get: (at: string): Kept | null => kept.get(at) ?? null,
    cache_set: mockCacheSet,
  }),
  listingCache_holds: (): boolean => true,
}));
jest.unstable_mockModule('../src/session/index.js', () => ({ session: { getCWD: async (): Promise<string> => '/' } }));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));

// The installed backend lists a kind of its own that holds others (stratus: a region).
(await import('../src/core/backend.js')).backend_install({
  id: 'test',
  session: { home_get: async (): Promise<string> => '/home/ada' } as never,
  listingLook: { kinds: [...LISTING_CORE_KINDS, { type: 'region', mark: 'r', container: true }], name_colorize: (name: string): string => name, name_width: (coloured: string): number => coloured.length },
} as never);
const { VFS } = await import('../src/lib/vfs/vfs.js');
const { shellWord_expand } = await import('../src/lib/wildcard.js');
const { shellWord_unquoted } = await import('../src/lib/parser.js');
const { cfsPaths_complete } = await import('../src/lib/completer/cfsPaths.js');
const { ambient_listen } = await import('../src/core/ambient.js');
const { lsCommand } = await import('../src/builtins/fs/ls.js');
const ls_words = words_run(lsCommand);
const { input_complete } = await import('../src/lib/completer/index.js');
(await import('../src/core/commandRegistry.js')).commands_register({ declarations: [lsCommand] });

/**
 * Expands one typed word as the shell does, to the words' values.
 *
 * @param typed - The word as typed.
 * @returns Its expansion, or a refusal.
 */
async function word_expand(typed: string): Promise<{ ok: true; value: string[] } | { ok: false }> {
  const result = await shellWord_expand(shellWord_unquoted(typed));
  return result.ok ? { ok: true, value: result.value.map((word: { value: string }): string => word.value) } : { ok: false };
}

beforeEach(() => {
  active = dispatcher;
  ownerUnread = 'links (403 Forbidden)';
  live.clear();
  liveCut.clear();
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
    const envelope = await ls_words(['/']);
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
    const expanded = await word_expand('/t*');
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
    expect((await word_expand('/tools/f*')).ok).toBe(true);
    expect(kept.has('/tools')).toBe(true);
  });
});

describe('a folder whose links this identity may not read (a shared feed\'s owner\'s home)', () => {
  beforeEach(() => {
    active = ownerDispatcher;
  });

  it.each(['/owner/*', '/owner/*.dcm'])('%s expands nothing, and the refusal names the links not read', async (word: string) => {
    expect((await word_expand(word)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain(`cannot expand '${word}': /owner could not be read whole (Cannot fully list /owner: could not read links (403 Forbidden))`);
    expect(mockCacheSet).not.toHaveBeenCalled();
  });

  it('a refused files listing refuses the same way, naming it', async () => {
    ownerUnread = 'files (403 Forbidden)';
    expect((await word_expand('/owner/*.dcm')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('could not read files (403 Forbidden)');
  });
});

describe('a kept listing gone stale, or a container that would not list', () => {
  beforeEach(() => {
    active = liveDispatcher;
  });

  it('cp /in/* /backup over a stale /in {a}, live {a,b}: the glob reads /in whole again and gives both', async () => {
    kept.set('/in', { data: [{ name: 'a', type: 'file' }], fresh: false });
    live.set('/in', [row_make('a', 'file'), row_make('b', 'file')]);
    expect(await word_expand('/in/*')).toEqual({ ok: true, value: ['/in/a', '/in/b'] });
    expect(kept.get('/in')).toEqual({ data: [expect.objectContaining({ name: 'a' }), expect.objectContaining({ name: 'b' })], fresh: true });
  });

  it('ls -d /in/b over a stale /in {a}: b is there, never "No such file or directory"', async () => {
    kept.set('/in', { data: [{ name: 'a', type: 'file' }], fresh: false });
    live.set('/in', [row_make('a', 'file'), row_make('b', 'file')]);
    const envelope = await new VFS().list('/in/b', { directory: true });
    expect(envelope.status).toBe('ok');
    expect(envelope.rendered).toContain('b');
  });

  it('cp /in/*/x /backup with a second region whose listing is refused: the glob refuses', async () => {
    live.set('/in', [row_make('east', 'region'), row_make('west', 'region')]);
    live.set('/in/east', [row_make('x', 'file')]);
    live.set('/in/west', '403 Forbidden');
    expect((await word_expand('/in/*/x')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Cannot list /in/west: 403 Forbidden');
  });

  it('completion offers the root\'s own words after a kept root listing too, and keeps none of them', async () => {
    live.set('/', [row_make('home', 'dir')]);
    expect(await cfsPaths_complete('/us')).toEqual(['/usr/']);
    expect(kept.get('/')?.data).toEqual([expect.objectContaining({ name: 'home' })]);
    expect(await cfsPaths_complete('/us')).toEqual(['/usr/']);
    expect(kept.get('/')?.data).toEqual([expect.objectContaining({ name: 'home' })]);
  });
});

describe('ls over several folders, one read only in part', () => {
  beforeEach(() => {
    active = liveDispatcher;
  });

  it('ls /a /b: each folder keeps its header, /b\'s reason is said under its name, and the model carries it', async () => {
    live.set('/', [row_make('a', 'dir'), row_make('b', 'dir')]);
    live.set('/a', [row_make('x', 'file')]);
    live.set('/b', [row_make('y', 'file')]);
    liveCut.set('/b', 'Cannot list page 2: CUBE answered 500');
    const envelope = await ls_words(['/a', '/b']);
    expect(envelope.status).toBe('error');
    expect(envelope.rendered).toBe('/a:\nx\n\n/b:\ny\n');
    expect(envelope.renderedErr).toContain('ls: /b: Cannot list page 2: CUBE answered 500');
    expect(envelope.model).toEqual({ kind: 'fs.listing', data: [
      { path: '/a', items: [expect.objectContaining({ name: 'x' })], fresh: true },
      { path: '/b', items: [expect.objectContaining({ name: 'y' })], fresh: true, unread: 'Cannot list page 2: CUBE answered 500' },
    ] });
  });
});
