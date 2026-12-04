/**
 * @file rm, rmdir and mv decide on the owning mount's proof of what holds a
 * path (`holder_prove`), never on a listing read with its errors drained:
 * a failed proof is an error `-f` does not silence, a proved absence is
 * fine under `-f` however far up it was proved, a removal CUBE accepted and
 * did not finish is no removal (its cached listings forgotten all the
 * same), and a mount with its own verbs and no proof (the tag projection,
 * the real one, over a stand-in for CUBE's tag service) is asked directly.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import {
  MemoryVfsProvider,
  VFSDispatcher,
  errorStack,
  vfs_ok,
  vfs_fail,
  vfs_unconfirmed,
  Ok,
  type HolderProof,
  type Result,
  type VFSItem,
  type VFSProvider,
  type VfsOutcome,
} from '@fnndsc/fond';
import { words_run } from './support/words.js';

// CUBE's tag service, standing in behind the real tag projection.
const tagDelete = jest.fn(async (): Promise<unknown> => ({ ok: true, value: true }));
const tagRename = jest.fn(async (): Promise<unknown> => ({ ok: true, value: true }));
jest.mock('@fnndsc/cumin', () => ({ ...(jest.requireActual('@fnndsc/cumin') as object), tag_delete: tagDelete, tag_rename: tagRename }));

const state: { dispatcher: VFSDispatcher } = { dispatcher: new VFSDispatcher() };
const invalidate = jest.fn();
const invalidateTree = jest.fn();
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: () => state.dispatcher,
  listingCache_get: () => ({ cache_invalidate: invalidate, cache_invalidateTree: invalidateTree }),
}));
const mockResolve = jest.fn(async (p: string): Promise<string> => (p.startsWith('/') ? p : `/home/me/${p}`).replace(/(.)\/+$/, '$1'));
jest.unstable_mockModule('../src/builtins/utils.js', () => ({ path_resolve: mockResolve, storePath_resolve: mockResolve }));
jest.unstable_mockModule('../src/core/question.js', () => ({ repl_confirm: jest.fn(async (): Promise<boolean> => true) }));
jest.unstable_mockModule('../src/session/index.js', () => ({ session: { getCWD: async (): Promise<string> => '/home/me' } }));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));

const salsa = await import('@fnndsc/salsa');
const { rm_run } = await import('../src/builtins/fs/rm.js');
const { rmdir_run } = await import('../src/builtins/fs/rmdir.js');
const { mvCommand, mv_run } = await import('../src/builtins/fs/mv.js');
const mv_words = words_run(mvCommand);

/** rm's switches, none set. */
const RM = { recursive: false, force: false, interactive: false, once: false };

/** A store mount whose answers a case sets, recording what it is asked. */
function store_make(answers: { proof?: VfsOutcome<HolderProof>; rm?: VfsOutcome; rmTree?: VfsOutcome; rmdir?: VfsOutcome }, asked: string[]): VFSProvider {
  return {
    prefix: '',
    async list(): Promise<Result<VFSItem[]>> { asked.push('list'); return Ok([]); },
    async cp(): Promise<VfsOutcome> { return vfs_ok(true); },
    async holder_prove(where: string): Promise<VfsOutcome<HolderProof>> { asked.push(`prove ${where}`); return answers.proof ?? vfs_ok({ kind: 'absent' }); },
    async rm(where: string): Promise<VfsOutcome> { asked.push(`rm ${where}`); return answers.rm ?? vfs_ok(true); },
    async rmTree(where: string): Promise<VfsOutcome> { asked.push(`rmTree ${where}`); return answers.rmTree ?? vfs_ok(true); },
    async rmdir(where: string): Promise<VfsOutcome> { asked.push(`rmdir ${where}`); return answers.rmdir ?? vfs_ok(true); },
    async rename(src: string, dest: string): Promise<VfsOutcome> { asked.push(`rename ${src} ${dest}`); return vfs_ok(true); },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
  process.exitCode = 0;
});

describe('a path that resolves into another mount is that mount\'s', () => {
  /** A store and a team mount; the store's `alias` resolves to the team's report, and its `team` to the team's root. */
  function aliased(): MemoryVfsProvider {
    const team: MemoryVfsProvider = new MemoryVfsProvider('/mnt/team', { '/mnt/team/report': 'r' });
    state.dispatcher = new VFSDispatcher(new MemoryVfsProvider('', { '/home/me/notes.txt': 'n' }));
    state.dispatcher.provider_register(team);
    state.dispatcher.pathResolver_register(async (p: string): Promise<string> => p.replace(/^\/home\/me\/alias$/, '/mnt/team/report').replace(/^\/home\/me\/team(?=\/|$)/, '/mnt/team'));
    return team;
  }

  it('rm -f of an alias named itself is the store\'s own entry: proved absent there, and the report it leads to stays', async () => {
    const team: MemoryVfsProvider = aliased();
    const removed = await rm_run({ ...RM, force: true, paths: ['/home/me/alias'] });
    expect(removed.status).toBe('ok');
    expect(await team.holder_prove('/mnt/team/report')).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
  });

  it('rm -f of a file below an alias that resolves into another mount is an error, and the file stays', async () => {
    const team: MemoryVfsProvider = aliased();
    const removed = await rm_run({ ...RM, force: true, paths: ['/home/me/team/report'] });
    expect(removed.status).toBe('error');
    expect(removed.renderedErr).toContain('/home/me/team/report resolves to /mnt/team/report, which another mount owns');
    expect(await team.holder_prove('/mnt/team/report')).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
  });
});

describe('a parent of mounts is no folder to prove absence in', () => {
  it('rm -f below a mounted root the store has no folder for is an error, and nothing is asked to remove', async () => {
    const asked: string[] = [];
    state.dispatcher = new VFSDispatcher(store_make({}, asked));
    state.dispatcher.provider_register(new MemoryVfsProvider('/net/pacs'));
    const below = await rm_run({ ...RM, force: true, paths: ['/net/x/y'] });
    expect(below.status).toBe('error');
    expect(below.renderedErr).toContain("rm: cannot remove '/net/x/y': cannot prove what holds /net/x/y: /net is a folder of mounts");
    const root = await rm_run({ ...RM, force: true, recursive: true, paths: ['/net'] });
    expect(root.status).toBe('error');
    expect(asked).toEqual([]);
  });

  it('rmdir and mv there are errors too', async () => {
    const asked: string[] = [];
    state.dispatcher = new VFSDispatcher(store_make({}, asked));
    state.dispatcher.provider_register(new MemoryVfsProvider('/net/pacs'));
    expect((await rmdir_run(['/net/x'])).renderedErr).toContain("rmdir: failed to remove '/net/x': /net is a folder of mounts");
    expect((await mv_run({ sources: ['/net/x'], dest: '/home/me/y' })).status).toBe('error');
    expect(asked).toEqual([]);
  });
});

describe('-f silences a proved absence, and only that', () => {
  it('rm -f a/b with a proved absent succeeds and says nothing', async () => {
    state.dispatcher = new VFSDispatcher(new MemoryVfsProvider('', { '/home/me/kept.txt': 'k' }));
    const envelope = await rm_run({ ...RM, force: true, paths: ['a/b'] });
    expect(envelope.status).toBe('ok');
    expect(envelope.rendered).toBe('');
    expect(envelope.model).toEqual({ kind: 'fs.rm', data: [{ path: 'a/b', removed: false, skipped: false }] });
  });

  it('rm -f below a file is "Not a directory"', async () => {
    state.dispatcher = new VFSDispatcher(new MemoryVfsProvider('', { '/home/me/a.txt': 'a' }));
    const envelope = await rm_run({ ...RM, force: true, paths: ['a.txt/x'] });
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain("rm: cannot remove 'a.txt/x': Not a directory");
  });

  it('rm -f of a path whose proof failed is an error, and the store is asked to remove nothing', async () => {
    const asked: string[] = [];
    state.dispatcher = new VFSDispatcher(store_make({ proof: vfs_fail('EIO', 'Cannot check /home/me/x: 503 Service Unavailable') }, asked));
    const envelope = await rm_run({ ...RM, force: true, paths: ['x'] });
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain("rm: cannot remove 'x': Cannot check /home/me/x: 503 Service Unavailable");
    expect(asked).toEqual(['prove /home/me/x']);
  });

  it('more than one holder is refused, by rm, rmdir and mv alike', async () => {
    const asked: string[] = [];
    state.dispatcher = new VFSDispatcher(store_make({ proof: vfs_ok({ kind: 'ambiguous', holders: ['dir', 'file'] }) }, asked));
    expect((await rm_run({ ...RM, recursive: true, paths: ['x'] })).renderedErr).toContain('a folder and a file share /home/me/x, and neither is removed');
    expect((await rmdir_run(['x'])).renderedErr).toContain('a folder and a file share /home/me/x, and neither is removed');
    expect((await mv_run({ sources: ['x'], dest: 'y' })).renderedErr).toContain('a folder and a file share /home/me/x, and neither is moved');
    expect(asked.filter((line: string): boolean => !line.startsWith('prove'))).toEqual([]);
  });
});

describe('a removal accepted and not seen done', () => {
  it('rm says so, counts nothing removed, fails, and forgets the cached listings as a removal does', async () => {
    const asked: string[] = [];
    state.dispatcher = new VFSDispatcher(store_make({
      proof: vfs_ok({ kind: 'held', holder: 'dir' }),
      rmTree: vfs_unconfirmed('CUBE accepted the removal of /home/me/old, and it was not seen gone within 15s (it still answers): not counted as removed'),
    }, asked));
    const envelope = await rm_run({ ...RM, recursive: true, paths: ['old'] });
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain("rm: cannot remove 'old': CUBE accepted the removal of /home/me/old, and it was not seen gone within 15s");
    // Not removed, and not kept either: its own state, so a surface does not read it as kept.
    expect(envelope.model).toEqual({ kind: 'fs.rm', data: [{ path: 'old', removed: false, skipped: false, unconfirmed: true }] });
    expect(invalidate).toHaveBeenCalledWith('/home/me');
    expect(invalidateTree).toHaveBeenCalledWith('/home/me/old');
    expect(asked).toEqual(['prove /home/me/old', 'rmTree /home/me/old']);
  });

  it('a refusal forgets nothing', async () => {
    state.dispatcher = new VFSDispatcher(store_make({ proof: vfs_ok({ kind: 'held', holder: 'file' }), rm: vfs_fail('EIO', 'Failed to delete file ID 31: 403') }, []));
    expect((await rm_run({ ...RM, paths: ['a.txt'] })).status).toBe('error');
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('rmdir says so, exits non-zero, and forgets the parent listing', async () => {
    state.dispatcher = new VFSDispatcher(store_make({
      proof: vfs_ok({ kind: 'held', holder: 'dir' }),
      rmdir: vfs_unconfirmed('CUBE accepted the removal of /home/me/old, and it was not seen gone within 15s (it still answers): not counted as removed'),
    }, []));
    const envelope = await rmdir_run(['old']);
    expect(envelope.renderedErr).toContain("rmdir: failed to remove 'old': CUBE accepted the removal of /home/me/old, and it was not seen gone within 15s (it still answers): not counted as removed");
    expect(envelope.model).toEqual({ kind: 'fs.rmdir', data: [{ path: '/home/me/old', removed: false }] });
    expect(process.exitCode).toBe(1);
    expect(invalidate).toHaveBeenCalledWith('/home/me');
  });
});

describe('rmdir and mv decide on the proof first', () => {
  it('rmdir refuses what is not there or not a folder before the store is asked to remove it', async () => {
    const asked: string[] = [];
    state.dispatcher = new VFSDispatcher(store_make({ proof: vfs_ok({ kind: 'held', holder: 'file' }) }, asked));
    expect((await rmdir_run(['a.txt'])).renderedErr).toContain("rmdir: failed to remove 'a.txt': Not a directory");
    state.dispatcher = new VFSDispatcher(store_make({ proof: vfs_ok({ kind: 'absent' }) }, asked));
    expect((await rmdir_run(['gone'])).renderedErr).toContain("rmdir: failed to remove 'gone': No such file or directory");
    expect(asked.filter((line: string): boolean => line.startsWith('rmdir'))).toEqual([]);
  });

  it('mv names a source not there, and hands the store mv\'s naming for one that is', async () => {
    const calls: unknown[][] = [];
    const store: VFSProvider = { ...store_make({}, []), intoFolderOffered: true };
    store.holder_prove = async (where: string): Promise<VfsOutcome<HolderProof>> => vfs_ok({ kind: 'held', holder: where.endsWith('/docs') ? 'dir' : 'file' });
    store.rename = async (...args: unknown[]): Promise<VfsOutcome> => { calls.push(args); return vfs_ok(true); };
    state.dispatcher = new VFSDispatcher(store);
    expect((await mv_run({ sources: ['a.txt'], dest: 'docs/' })).status).toBe('ok');
    expect(calls).toEqual([['/home/me/a.txt', '/home/me/docs', expect.objectContaining({ mvNaming: true, intoFolder: true })]]);
    state.dispatcher = new VFSDispatcher(store_make({ proof: vfs_ok({ kind: 'absent' }) }, []));
    expect((await mv_run({ sources: ['gone'], dest: 'docs' })).renderedErr).toContain('Source not found: /home/me/gone');
  });
});

describe('mv moves nothing toward a parent of mounts', () => {
  it('a source moved toward a synthetic parent of mounts, or an unowned child of one, makes no rename', async () => {
    const asked: string[] = [];
    state.dispatcher = new VFSDispatcher(store_make({ proof: vfs_ok({ kind: 'held', holder: 'file' }) }, asked));
    state.dispatcher.provider_register(new MemoryVfsProvider('/net/pacs'));
    const toParent = await mv_run({ sources: ['/home/me/a.txt'], dest: '/net' });
    expect(toParent.status).toBe('error');
    expect(toParent.renderedErr).toContain('mv: /net is a folder of mounts, and nothing is moved out of it or into it');
    expect((await mv_run({ sources: ['/home/me/a.txt'], dest: '/net/foo' })).status).toBe('error');
    expect((await mv_run({ sources: ['/home/me/a.txt'], dest: '/net/' })).status).toBe('error');
    expect(asked.filter((line: string): boolean => line.startsWith('rename'))).toEqual([]);
  });
});

describe('the tag projection has its own verbs and no proof', () => {
  /** A session with the real tag projection mounted over a store that records every proof it is asked. */
  function session_make(asked: string[]): void {
    state.dispatcher = new VFSDispatcher(store_make({}, asked));
    state.dispatcher.provider_register(salsa.vfsDispatcher.provider_get('/proc/tags'));
  }

  it('is offered no proof', () => {
    session_make([]);
    expect(state.dispatcher.provider_get('/proc/tags').constructor.name).toBe('ProcTagsVfsProvider');
    expect(state.dispatcher.holderProof_offered('/proc/tags/old')).toBe(false);
  });

  it('rmdir deletes a tag through the projection, with no precheck', async () => {
    const asked: string[] = [];
    session_make(asked);
    expect((await rmdir_run(['/proc/tags/old'])).status).toBe('ok');
    expect(tagDelete).toHaveBeenCalledWith('old');
    expect(asked).toEqual([]);
  });

  it('mv renames a tag through the projection, with no precheck', async () => {
    const asked: string[] = [];
    session_make(asked);
    expect((await mv_run({ sources: ['/proc/tags/old'], dest: '/proc/tags/new' })).status).toBe('ok');
    expect(tagRename).toHaveBeenCalledWith('old', 'new');
    expect(asked).toEqual([]);
  });

  it('mv of two tags into a third is refused whole, up front: the projection takes nothing into a folder, and no tag is written', async () => {
    const asked: string[] = [];
    session_make(asked);
    const envelope = await mv_words(['/proc/tags/a', '/proc/tags/b', '/proc/tags/c']);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain("mv: target '/proc/tags/c': its mount does not take entries into a folder; nothing was moved");
    expect(envelope.model?.data).toMatchObject({ moved: 0, failed: 2 });
    expect(tagRename).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  it('rm is the projection\'s own refusal', async () => {
    const asked: string[] = [];
    session_make(asked);
    const envelope = await rm_run({ ...RM, paths: ['/proc/tags/old/feed_1'] });
    expect(envelope.renderedErr).toContain('setfattr -x tag -v old feed_1 untags the feed');
    expect(asked).toEqual([]);
  });
});
