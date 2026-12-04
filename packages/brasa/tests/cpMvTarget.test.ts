/**
 * @file Several sources, or a target directory, go into one folder proved first; one source is handed over as written, and the mount names the copy.
 *
 * The session's filesystem is fond's dispatcher with a memory mount as its
 * store, its acts watched: a refused command asks the store for nothing.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { MemoryVfsProvider, VFSDispatcher, errorStack, vfs_fail, vfs_ok, Ok, type HolderProof, type MemorySeed, type Result, type VFSItem, type VFSProvider, type VfsOutcome } from '@fnndsc/fond';
import type { CommandEnvelope } from '@fnndsc/menu';
import { words_run } from './support/words.js';

jest.unstable_mockModule('@fnndsc/salsa', () => ({ context_getSingle: jest.fn() }));
jest.unstable_mockModule('../src/session/index.js', () => ({ session: { getCWD: jest.fn(async () => '/home/chris') } }));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));
const mockDestination = jest.fn<(request: Record<string, unknown>) => Promise<string>>(async () => '/home/chris/b.txt');
jest.unstable_mockModule('../src/core/question.js', () => ({
  repl_questionPath: (message: string, where: unknown, commit?: string): Promise<string> => mockDestination({ message, where, commit }),
}));
const state: { dispatcher: VFSDispatcher } = { dispatcher: new VFSDispatcher() };
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: () => state.dispatcher,
  listingCache_get: () => ({ cache_get: () => null, cache_set: jest.fn(), cache_invalidate: jest.fn(), cache_invalidateTree: jest.fn() }),
}));

const { cpCommand } = await import('../src/builtins/fs/cp.js');
const cp_words = words_run(cpCommand);
const { mvCommand } = await import('../src/builtins/fs/mv.js');
const mv_words = words_run(mvCommand);
const { shellWords_tokenize, shellWords_values } = await import('../src/lib/parser.js');

const SEED: MemorySeed = { '/home/chris/a.txt': 'alpha', '/home/chris/b.txt': 'beta', '/home/chris/docs/in.txt': 'in', '/backup': null };

/** The store, and every copy and rename it was asked. */
let store: MemoryVfsProvider;
let acts: unknown[][];

/** A fresh session filesystem over the store, its copies and renames recorded. */
function filesystem_reset(seed: MemorySeed = SEED): void {
  store = new MemoryVfsProvider('', seed);
  acts = [];
  const cp = store.cp.bind(store);
  const rename = store.rename.bind(store);
  store.cp = async (...args: Parameters<MemoryVfsProvider['cp']>): Promise<VfsOutcome> => { acts.push(['cp', ...args]); return cp(...args); };
  store.rename = async (...args: Parameters<MemoryVfsProvider['rename']>): Promise<VfsOutcome> => { acts.push(['rename', ...args]); return rename(...args); };
  state.dispatcher = new VFSDispatcher(store);
}

/** What a folder holds, as `name:type`. */
async function names_list(folder: string): Promise<string[]> {
  const listed: Result<VFSItem[]> = await state.dispatcher.list(folder);
  return listed.ok ? listed.value.map((item: VFSItem) => `${item.name}:${item.type}`).sort() : [];
}

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
  filesystem_reset();
});

describe('several sources into one destination, proved a folder first', () => {
  it.each([
    ['nothing there', '/home/chris/c', "target '/home/chris/c': No such file or directory"],
    ['a file', '/home/chris/b.txt', "target '/home/chris/b.txt': Not a directory"],
  ])('%s: each verb refused whole, nothing asked of the store, both sources not done', async (_what: string, dest: string, said: string) => {
    for (const [verb, run] of [['cp', cp_words], ['mv', mv_words]] as const) {
      const envelope: CommandEnvelope = await run(['/home/chris/a.txt', '/home/chris/docs/in.txt', dest]);
      expect(envelope.status).toBe('error');
      expect(envelope.renderedErr).toContain(`${verb}: ${said}`);
      expect(envelope.model?.data).toMatchObject({ failed: 2 });
    }
    expect(acts).toEqual([]);
    expect(await names_list('/home/chris/docs')).toEqual(['in.txt:file']);
  });

  it('twins, or a proof that failed, refuse it too, said by what the proof found', async () => {
    const proved: Record<string, VfsOutcome<HolderProof>> = { '/home/chris/twin': vfs_ok({ kind: 'ambiguous', holders: ['dir', 'file'] }), '/home/chris/far': vfs_fail('EIO', 'CUBE answered 500') };
    const prove = store.holder_prove.bind(store);
    store.holder_prove = async (where: string): Promise<VfsOutcome<HolderProof>> => proved[where] ?? prove(where);
    expect((await cp_words(['a.txt', 'b.txt', 'twin'])).renderedErr).toContain("cp: target '/home/chris/twin': a folder and a file share it; nothing was copied");
    expect((await mv_words(['a.txt', 'b.txt', 'far'])).renderedErr).toContain("mv: target '/home/chris/far': CUBE answered 500; nothing was moved");
    expect(acts).toEqual([]);
  });

  it('a proof that throws refuses it too, each verb whole, saying why, nothing asked of the store', async () => {
    store.holder_prove = async (): Promise<VfsOutcome<HolderProof>> => { throw new Error('socket hang up'); };
    for (const [verb, run] of [['cp', cp_words], ['mv', mv_words]] as const) {
      const envelope: CommandEnvelope = await run(['/home/chris/a.txt', '/home/chris/b.txt', '/backup']);
      expect(envelope.status).toBe('error');
      expect(envelope.renderedErr).toContain(`${verb}: target '/backup': could not be proved a folder (socket hang up); nothing was`);
      expect(envelope.model?.data).toMatchObject({ failed: 2 });
    }
    expect(acts).toEqual([]);
  });

  it('a folder: each act is asked with the folder required', async () => {
    expect((await cp_words(['a.txt', 'b.txt', 'docs'])).status).toBe('ok');
    expect(acts.map((act: unknown[]) => act[3])).toEqual([expect.objectContaining({ intoFolder: true, name: 'a.txt' }), expect.objectContaining({ intoFolder: true, name: 'b.txt' })]);
    expect(await names_list('/home/chris/docs')).toEqual(['a.txt:file', 'b.txt:file', 'in.txt:file']);
  });
});

describe('a target directory', () => {
  it('-t and --target-directory onto a file are refused, and nothing is asked', async () => {
    expect((await cp_words(['--target-directory', 'b.txt', 'a.txt'])).renderedErr).toContain("cp: target '/home/chris/b.txt': Not a directory");
    expect((await mv_words(['--target-directory', 'b.txt', 'a.txt'])).renderedErr).toContain("mv: target '/home/chris/b.txt': Not a directory");
    expect((await cp_words(['-t', 'a.txt'])).renderedErr).toContain("cp: target '/home/chris/b.txt': Not a directory");
    expect((await mv_words(['docs/in.txt', 'b.txt/'])).renderedErr).toContain("mv: target '/home/chris/b.txt': Not a directory");
    expect(acts).toEqual([]);
  });
});

describe('one source is handed over as written', () => {
  it('the destination is not joined here: the mount names the copy, by the name the source was written with', async () => {
    expect((await cp_words(['a.txt', 'docs'])).status).toBe('ok');
    expect(acts).toEqual([['cp', '/home/chris/a.txt', '/home/chris/docs', expect.objectContaining({ name: 'a.txt' })]]);
    expect(acts[0]?.[3]).not.toHaveProperty('intoFolder');
    expect(await names_list('/home/chris/docs')).toEqual(['a.txt:file', 'in.txt:file']);
  });

  it('`.` is named after the folder it stands for', async () => {
    filesystem_reset({ '/home/chris/a.txt': 'alpha', '/backup': null });
    expect((await cp_words(['-r', '.', '/backup'])).status).toBe('ok');
    expect(await names_list('/backup/chris')).toEqual(['a.txt:file']);
  });

  it('an absolute path ending in `.` or `..` is named after the folder it stands for', async () => {
    filesystem_reset({ '/home/chris/study/a.txt': 'alpha', '/home/chris/study/sub/b.txt': 'beta', '/backup': null });
    expect((await cp_words(['-r', '/home/chris/study/.', '/backup'])).status).toBe('ok');
    expect(await names_list('/backup/study')).toEqual(['a.txt:file', 'sub:dir']);
    expect((await cp_words(['-r', '/home/chris/study/sub/..', '/home/chris'])).status).toBe('error');
    expect(acts[1]?.[3]).toMatchObject({ name: 'study' });
    expect((await cp_words(['-r', '/home/chris/study/sub/./', '/backup'])).status).toBe('ok');
    expect(await names_list('/backup/sub')).toEqual(['b.txt:file']);
  });
});

describe('cp -r docs backup, end to end', () => {
  it('backup absent: backup is the copy', async () => {
    expect((await cp_words(['-r', 'docs', 'backup'])).status).toBe('ok');
    expect(await names_list('/home/chris/backup')).toEqual(['in.txt:file']);
  });

  it('backup a folder: the copy is backup/docs', async () => {
    filesystem_reset({ ...SEED, '/home/chris/backup': null });
    expect((await cp_words(['-r', 'docs', 'backup'])).status).toBe('ok');
    expect(await names_list('/home/chris/backup')).toEqual(['docs:dir']);
    expect(await names_list('/home/chris/backup/docs')).toEqual(['in.txt:file']);
  });

  it('backup/docs a folder already: its children merge create-only, a held one said, never backup/docs/docs', async () => {
    filesystem_reset({ ...SEED, '/home/chris/docs/new.txt': 'new', '/home/chris/backup/docs/in.txt': 'kept' });
    const envelope: CommandEnvelope = await cp_words(['-r', 'docs', 'backup']);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain('the first in.txt (already held: nothing is copied onto it)');
    expect(await names_list('/home/chris/backup/docs')).toEqual(['in.txt:file', 'new.txt:file']);
    expect(await state.dispatcher.read('/home/chris/backup/docs/in.txt')).toEqual(vfs_ok('kept'));
  });
});

describe('a mount with its own verbs', () => {
  /** A projection that renames, proves nothing, and takes nothing into a folder. */
  function tags_mount(): { mount: VFSProvider; renames: string[][] } {
    const renames: string[][] = [];
    const mount: VFSProvider = {
      prefix: '/proc/tags',
      list: async (): Promise<Result<VFSItem[]>> => Ok([]),
      cp: async (): Promise<VfsOutcome> => vfs_fail('EROFS'),
      rename: async (src: string, dest: string): Promise<VfsOutcome> => { renames.push([src, dest]); return vfs_ok(true); },
    };
    return { mount, renames };
  }

  it('a one-tag rename is asked of it directly', async () => {
    const { mount, renames } = tags_mount();
    state.dispatcher.provider_register(mount);
    expect((await mv_words(['/proc/tags/a', '/proc/tags/b'])).status).toBe('ok');
    expect(renames).toEqual([['/proc/tags/a', '/proc/tags/b']]);
  });

  it('two tags into a third are refused up front, and nothing is renamed', async () => {
    const { mount, renames } = tags_mount();
    state.dispatcher.provider_register(mount);
    expect((await mv_words(['/proc/tags/a', '/proc/tags/b', '/proc/tags/c'])).renderedErr).toContain("mv: target '/proc/tags/c': its mount does not take entries into a folder; nothing was moved");
    expect(renames).toEqual([]);
  });
});

describe('a PACS series is handed to its mount with the destination as written', () => {
  it('cp -r …/Series_X results/ gives PACS results, never results/Series_X: PACS names its own folder there', async () => {
    const asked: unknown[][] = [];
    filesystem_reset({ ...SEED, '/home/chris/results': null });
    state.dispatcher.provider_register({
      prefix: '/net/pacs',
      copiesOut: true,
      intoFolderOffered: true,
      list: async (): Promise<Result<VFSItem[]>> => Ok([]),
      cp: async (...args: unknown[]): Promise<VfsOutcome> => { asked.push(args); return vfs_ok(true); },
    });
    const series: string = '/net/pacs/queries/q_qid:7/Study_1.2.3_Head/Series_1.2.3.4_AX_T2';
    expect((await cp_words(['-r', series, 'results/'])).status).toBe('ok');
    expect(asked).toEqual([[series, '/home/chris/results', expect.objectContaining({ recursive: true, name: 'Series_1.2.3.4_AX_T2' })]]);
  });
});

describe('a wildcard over a folder not read whole', () => {
  /** The store lists `folder` with only `kept` of its rows, and says a later page failed. */
  function listing_cut(folder: string, kept: string[]): void {
    const list = store.list.bind(store);
    store.list = async (...args: Parameters<MemoryVfsProvider['list']>): Promise<Result<VFSItem[]>> => {
      const listed: Result<VFSItem[]> = await list(...args);
      if (args[0] !== folder || !listed.ok) return listed;
      errorStack.stack_push('error', `Cannot list ${folder} page 2: CUBE answered 500`);
      return Ok(listed.value.filter((item: VFSItem): boolean => kept.includes(item.name)));
    };
  }

  it('cp /in/* /backup with /in read in part: refused with the read\'s reason, nothing copied', async () => {
    filesystem_reset({ '/in/a': 'alpha', '/in/b': 'beta' });
    listing_cut('/in', ['a']);
    const envelope: CommandEnvelope = await cp_words(shellWords_values(shellWords_tokenize('/in/* /backup')));
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain("cannot expand '/in/*': /in could not be read whole (Cannot list /in page 2: CUBE answered 500)");
    expect(acts).toEqual([]);
    expect(await names_list('/')).toEqual(['in:dir']);
  });

  it('a folder between the wildcard and the last name, read in part, refuses it too', async () => {
    filesystem_reset({ '/in/a/x': 'alpha', '/in/b/x': 'beta', '/backup': null });
    listing_cut('/in/a', []);
    const envelope: CommandEnvelope = await cp_words(shellWords_values(shellWords_tokenize('/in/*/x /backup')));
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain("/in/a could not be read whole");
    expect(acts).toEqual([]);
    expect(await names_list('/backup')).toEqual([]);
  });
});
