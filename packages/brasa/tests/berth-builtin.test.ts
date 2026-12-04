/**
 * @file `berth`: anchors downloaded from a fake CUBE into a temporary berth,
 * the node read from the path, the size question and refusals, the soft
 * read-only files, the state file, the listing, drop and clear, and a
 * session on a host.
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { Readable } from 'node:stream';

import { errorStack } from '@fnndsc/fond';
import { ansi_strip } from '@fnndsc/menu';

import { cuminMock_install } from './support/cuminMock.js';
import { words_run } from './support/words.js';

/** The fake CUBE: file paths with their bytes and the size the listing reports. */
interface FakeFile { bytes: Buffer; size: number }
const cubeFiles: Map<string, FakeFile> = new Map();
/** Folders of the fake CUBE that stand and hold nothing. */
const cubeEmpty: Set<string> = new Set();
/** Links in the fake CUBE: path to target. */
const cubeLinks: Map<string, string> = new Map();

/** Folders the fake CUBE lists only in part, with the error it leaves beside the rows. */
const cubeCut: Map<string, string> = new Map();

/** Extra names a folder's listing holds, as written: a name with a separator, `..`, and the like. */
const cubeOddNames: Map<string, string[]> = new Map<string, string[]>();

/**
 * Puts a file in the fake CUBE.
 *
 * @param path - Its path.
 * @param text - Its bytes, as text.
 * @param size - The size its listing reports, when not its length.
 */
function cubeFile_put(path: string, text: string, size?: number): void {
  cubeFiles.set(path, { bytes: Buffer.from(text), size: size ?? Buffer.byteLength(text) });
}

/**
 * Lists one folder of the fake CUBE as the dispatcher would.
 *
 * @param folder - The folder.
 * @returns Its entries, or a failure when nothing is under it.
 */
function cubeFolder_list(folder: string): { ok: true; value: Array<{ name: string; type: string; size: number; owner: string; date: string; target?: string }> } | { ok: false } {
  const prefix: string = folder === '/' ? '/' : `${folder}/`;
  const entries: Map<string, { name: string; type: string; size: number; owner: string; date: string; target?: string }> = new Map();
  if (cubeEmpty.has(folder)) return { ok: true, value: [] };
  for (const empty of cubeEmpty) if (posix.dirname(empty) === folder) entries.set(posix.basename(empty), { name: posix.basename(empty), type: 'dir', size: 0, owner: 'alice', date: '' });
  for (const [path, file] of cubeFiles) {
    if (!path.startsWith(prefix)) continue;
    const rest: string[] = path.slice(prefix.length).split('/');
    const name: string = rest[0] as string;
    entries.set(name, rest.length === 1
      ? { name, type: 'file', size: file.size, owner: 'alice', date: '' }
      : { name, type: 'dir', size: 0, owner: 'alice', date: '' });
  }
  for (const [path, target] of cubeLinks) {
    if (posix.dirname(path) === folder) entries.set(posix.basename(path), { name: posix.basename(path), type: 'link', size: 0, owner: 'alice', date: '', target });
    else if (path.startsWith(prefix)) {
      const name: string = path.slice(prefix.length).split('/')[0] as string;
      if (!entries.has(name)) entries.set(name, { name, type: 'dir', size: 0, owner: 'alice', date: '' });
    }
  }
  // Names a store should never list, put there to see them refused.
  for (const name of cubeOddNames.get(folder) ?? []) entries.set(name, { name, type: 'file', size: 1, owner: 'alice', date: '' });
  if (entries.size === 0 && ![...cubeFiles.keys()].some((path: string): boolean => path.startsWith(prefix))) return { ok: false };
  return { ok: true, value: [...entries.values()] };
}

const mockStatus = jest.fn(async (_id: number) => ({ ok: true, value: 'finishedSuccessfully' }));
const mockOpen = jest.fn(async (path: string) => {
  const file: FakeFile | undefined = cubeFiles.get(path);
  if (file === undefined) return { ok: false };
  // A PACS file comes back whole, as the kernel gives it; any other as a stream.
  return { ok: true, value: { stream: path.startsWith('/SERVICES/PACS/') ? file.bytes : Readable.from([file.bytes]), size: file.size } };
});
const mockConfirm = jest.fn(async (_prompt: string): Promise<boolean> => true);
const dataLines: string[] = [];
const mockProgress = jest.fn();
const mockFree = jest.fn((_folder: string): number => 1024 ** 4);

jest.unstable_mockModule('../src/builtins/berth/berthDisk.js', () => ({ freeBytes_get: mockFree }));
jest.unstable_mockModule('../src/core/paths.js', () => ({
  path_resolve: async (typed: string): Promise<string> => {
    if (typed.startsWith('~/')) return `/home/alice/${typed.slice(2)}`;
    return typed.startsWith('/') ? typed : `/home/alice/${typed}`;
  },
  // The session's one resolver (its rules pinned in storePath.test.ts): /proc/jobs
  // standing for each run's output, then the store's links followed unless told not to.
  storePath_resolve: async (typed: string, options: { links?: boolean } = {}): Promise<string> => {
    const proc: string = '/proc/jobs/feed_5/pl-dircopy_7/pl-fshack_41/data';
    const logical: string = typed.startsWith(proc) ? `/home/alice/feeds/feed_5/pl-dircopy_7/pl-fshack_41/data${typed.slice(proc.length)}` : typed;
    if (options.links === false) return logical;
    for (const [link, target] of cubeLinks) {
      if (logical === link || logical.startsWith(`${link}/`)) return `${target}${logical.slice(link.length)}`;
    }
    return logical;
  },
}));
/** The ChRIS backend's argument kinds (an anchor's name), filled once its module loads. */
const backendKinds: { kinds: ReadonlyArray<unknown> } = { kinds: [] };
jest.unstable_mockModule('../src/core/backend.js', () => ({ backendInstalled_get: () => ({ session: { home_get: async (): Promise<string> => '/home/alice' }, argumentKinds: backendKinds.kinds }) }));
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: () => ({
    list: async (folder: string) => {
      const cut: string | undefined = cubeCut.get(folder);
      if (cut !== undefined) errorStack.stack_push('error', cut);
      return cubeFolder_list(folder);
    },
  }),
}));
// cumin's own rule for a node: the last `<name>_<ID>` after `feed_N`, the
// walk stopping at the first `data`, so a folder inside an output is never a node.
cuminMock_install(() => ({
  path_extractFeedID: (path: string): number | null => { const found = path.match(/(?:^|\/)feed_(\d+)(?:\/|$)/); return found ? Number(found[1]) : null; },
  path_extractPluginInstanceID: (path: string): number | null => {
    const segments: string[] = path.split('/').filter(Boolean);
    const feedAt: number = segments.findIndex((segment: string): boolean => /^feed_\d+$/.test(segment));
    if (feedAt === -1) return null;
    let id: number | null = null;
    for (const segment of segments.slice(feedAt + 1)) {
      if (segment === 'data') break;
      const found = segment.match(/^.+_(\d+)$/);
      if (found === null) break;
      id = Number(found[1]);
    }
    return id;
  },
}));
jest.unstable_mockModule('@fnndsc/salsa', () => ({ job_statusFetch: mockStatus, fileContent_getBinaryStream: mockOpen, fileIds_memoRun: (operation: () => Promise<unknown>) => operation() }));
jest.unstable_mockModule('../src/core/question.js', () => ({ repl_confirm: mockConfirm }));
jest.unstable_mockModule('../src/core/sink.js', () => ({
  sink_get: () => ({ progress_write: mockProgress, data_write: jest.fn(), err_write: jest.fn(), status_write: jest.fn() }),
  sink_dataLine: (text: string): void => { dataLines.push(text); },
}));

backendKinds.kinds = (await import('../src/chris/kinds.js')).chrisArgumentKinds;
const { berthCommand, ANCHOR_ASK_BYTES } = await import('../src/builtins/berth/berth.js');
const berth_words = words_run(berthCommand);
const { berthState_read, berthState_update, berthState_write, berthPlaces_read, BerthStateError, BERTH_STATE_FILE } = await import('../src/builtins/berth/berthState.js');

/**
 * Files named for an escape, anywhere a bad name could have put one: under
 * the test's root, beside it, and at the absolute place one of them names.
 */
function escaped_find(): string[] {
  const found: string[] = (readdirSync(root, { recursive: true }) as string[]).filter((name: string): boolean => name.includes('escape'));
  for (const place of [join(root, '..', 'escape.pt'), join(root, '..', '..', 'escape.pt'), '/etc/escape.pt']) {
    if (existsSync(place)) found.push(place);
  }
  return found;
}

/** Colour codes, gone. */
const strip = (text: string | undefined): string => ansi_strip(text ?? '');

const NODE_DATA: string = '/home/alice/feeds/feed_5/pl-dircopy_7/pl-fshack_41/data';
let root: string;
let anchors: string;
let outgoing: string;

beforeEach(() => {
  jest.clearAllMocks();
  mockFree.mockReturnValue(1024 ** 4);
  dataLines.length = 0;
  process.exitCode = 0;
  root = mkdtempSync(join(tmpdir(), 'berth-test-'));
  anchors = join(root, 'anchors');
  outgoing = join(root, 'outgoing');
  mkdirSync(anchors);
  mkdirSync(outgoing);
  process.env['MISE_BERTH_ANCHORS'] = anchors;
  process.env['MISE_BERTH_OUTGOING'] = outgoing;
  cubeFiles.clear();
  cubeEmpty.clear();
  cubeLinks.clear();
  cubeOddNames.clear();
  cubeCut.clear();
  cubeFile_put(`${NODE_DATA}/sub-01/anat/t1.nii`, 'T1T1');
  cubeFile_put(`${NODE_DATA}/sub-01/func/bold.nii`, 'BOLDBO');
  cubeFile_put(`${NODE_DATA}/sub-02/t1.nii`, 'T2T');
  cubeFile_put('/home/alice/feeds/feed_5/pl-dircopy_7/pl-fshack_41/pl-child_42/data/out.txt', 'child');
  cubeFile_put('/home/alice/feeds/feed_5/pl-dircopy_7/data/in.txt', 'root');
  cubeFile_put('/home/alice/uploads/weights/model.pt', 'MODEL');
  cubeFile_put('/home/alice/uploads/notes.txt', 'notes');
  cubeFile_put('/home/bob/feeds/feed_9/pl-dircopy_10/data/scan/a.nii', 'bob');
  cubeFile_put('/PUBLIC/atlas/weights/w.bin', 'ATLAS');
  cubeFile_put('/SERVICES/PACS/orthanc/S1/img1.dcm', 'DICM1');
  cubeFile_put('/SERVICES/PACS/orthanc/S1/img2.dcm', 'DICM22');
  cubeFile_put('/home/alice/feeds/feed_6/pl-dircopy_9/data/.keep', '');
  cubeLinks.set('/home/alice/feeds/feed_6/pl-dircopy_9/data/PACS_S1', '/SERVICES/PACS/orthanc/S1');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  delete process.env['MISE_BERTH_ANCHORS'];
  delete process.env['MISE_BERTH_OUTGOING'];
});

describe('berth on a host', () => {
  it('says the session runs on the host, and refuses every subcommand', async () => {
    delete process.env['MISE_BERTH_ANCHORS'];
    delete process.env['MISE_BERTH_OUTGOING'];
    expect(berthPlaces_read()).toBeNull();
    const listed = await berth_words([]);
    expect(listed.status).toBe('ok');
    expect(strip(listed.rendered)).toBe('berth: this session runs on the host, not in a berth\n');
    expect(process.exitCode).toBe(0);
    for (const words of [['anchor', '~/uploads/weights'], ['drop', 'weights'], ['clear'], ['close']]) {
      process.exitCode = 0;
      const refused = await berth_words(words);
      expect(refused.status).toBe('error');
      expect(strip(refused.renderedErr)).toBe(`berth: ${words[0]}: this session runs on the host, not in a berth\n`);
      expect(process.exitCode).toBe(1);
    }
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('reads both places from the environment, and none when either is missing', () => {
    expect(berthPlaces_read({ MISE_BERTH_ANCHORS: '/anchors', MISE_BERTH_OUTGOING: '/outgoing' })).toEqual({ anchors: '/anchors', outgoing: '/outgoing' });
    expect(berthPlaces_read({ MISE_BERTH_ANCHORS: '/anchors' })).toBeNull();
    expect(berthPlaces_read({ MISE_BERTH_ANCHORS: '', MISE_BERTH_OUTGOING: '/outgoing' })).toBeNull();
  });
});

describe('berth anchor: the node is read from the path', () => {
  it('a path inside a node of your feeds has that node, and anchors that part alone', async () => {
    const result = await berth_words(['anchor', '~/feeds/feed_5/pl-dircopy_7/pl-fshack_41/data/sub-01']);
    expect(result.status).toBe('ok');
    expect(strip(result.rendered)).toContain('node pl-fshack_41');
    expect(mockStatus).toHaveBeenCalledWith(41);
    expect(readFileSync(join(anchors, 'sub-01', 'anat', 't1.nii'), 'utf8')).toBe('T1T1');
    expect(readFileSync(join(anchors, 'sub-01', 'func', 'bold.nii'), 'utf8')).toBe('BOLDBO');
    expect(existsSync(join(anchors, 'sub-02'))).toBe(false);
    const [anchor] = berthState_read(anchors).anchors;
    expect(anchor).toMatchObject({ name: 'sub-01', path: `${NODE_DATA}/sub-01`, node: 41, feed: 5 });
    expect([...(anchor?.files ?? [])].sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: 'anat/t1.nii', size: 4 }, { name: 'func/bold.nii', size: 6 }]);
  });

  it('a path naming the node itself anchors its data, not its child nodes', async () => {
    const result = await berth_words(['anchor', '/home/alice/feeds/feed_5/pl-dircopy_7/pl-fshack_41']);
    expect(result.status).toBe('ok');
    expect(existsSync(join(anchors, 'pl-fshack_41', 'sub-01', 'anat', 't1.nii'))).toBe(true);
    expect(existsSync(join(anchors, 'pl-fshack_41', 'sub-02', 't1.nii'))).toBe(true);
    expect(existsSync(join(anchors, 'pl-fshack_41', 'pl-child_42'))).toBe(false);
    expect(berthState_read(anchors).anchors[0]).toMatchObject({ name: 'pl-fshack_41', path: NODE_DATA, node: 41, feed: 5 });
  });

  it('a /proc/jobs data path anchors the output its link names, with its node', async () => {
    const result = await berth_words(['anchor', '/proc/jobs/feed_5/pl-dircopy_7/pl-fshack_41/data/sub-02']);
    expect(result.status).toBe('ok');
    expect(berthState_read(anchors).anchors[0]).toMatchObject({ name: 'sub-02', path: `${NODE_DATA}/sub-02`, node: 41, feed: 5 });
  });

  it('an upload, PUBLIC and another person\'s feed have no node, and CUBE is not asked for a status', async () => {
    expect((await berth_words(['anchor', '~/uploads/weights'])).status).toBe('ok');
    expect((await berth_words(['anchor', '/PUBLIC/atlas/weights', 'atlas-weights'])).status).toBe('ok');
    expect((await berth_words(['anchor', '/home/bob/feeds/feed_9/pl-dircopy_10/data/scan'])).status).toBe('ok');
    expect(mockStatus).not.toHaveBeenCalled();
    const state = berthState_read(anchors);
    expect(state.anchors.map((anchor) => [anchor.name, anchor.node, anchor.feed])).toEqual([['weights', null, null], ['atlas-weights', null, null], ['scan', null, null]]);
    expect(readFileSync(join(anchors, 'atlas-weights', 'w.bin'), 'utf8')).toBe('ATLAS');
  });

  it('a single file anchors into a folder of its name', async () => {
    expect((await berth_words(['anchor', 'uploads/notes.txt'])).status).toBe('ok');
    expect(readFileSync(join(anchors, 'notes.txt', 'notes.txt'), 'utf8')).toBe('notes');
    expect(berthState_read(anchors).anchors[0]?.files).toEqual([{ name: 'notes.txt', size: 5 }]);
  });

  it('refuses a node that is not finishedSuccessfully, with its status, and downloads nothing', async () => {
    mockStatus.mockResolvedValueOnce({ ok: true, value: 'started' });
    const result = await berth_words(['anchor', `${NODE_DATA}/sub-01`]);
    expect(result.status).toBe('error');
    expect(strip(result.renderedErr)).toBe('berth: anchor: pl-fshack_41 is started, not finishedSuccessfully; its output may still change\n');
    expect(process.exitCode).toBe(1);
    expect(mockOpen).not.toHaveBeenCalled();
    expect(berthState_read(anchors).anchors).toEqual([]);
  });

  it('says so when CUBE does not give the node\'s status', async () => {
    mockStatus.mockResolvedValueOnce({ ok: false } as never);
    const result = await berth_words(['anchor', `${NODE_DATA}/sub-01`]);
    expect(strip(result.renderedErr)).toBe('berth: anchor: cannot read the status of plugin instance 41\n');
  });

  it('refuses a path in your feeds that is at no node', async () => {
    const result = await berth_words(['anchor', '~/feeds/feed_5']);
    expect(strip(result.renderedErr)).toBe('berth: anchor: /home/alice/feeds/feed_5 is in your feeds but not at a node (…/feeds/feed_N/pl-x_ID)\n');
  });

  it('refuses a folder listed only in part, with the read\'s reason, and anchors nothing', async () => {
    cubeCut.set(`${NODE_DATA}/sub-01`, 'Cannot list page 2: CUBE answered 500');
    const refused = await berth_words(['anchor', NODE_DATA]);
    expect(refused.status).toBe('error');
    expect(strip(refused.renderedErr)).toContain(`cannot list ${NODE_DATA}/sub-01 whole: Cannot list page 2: CUBE answered 500`);
    expect(readdirSync(anchors).filter((name: string): boolean => name !== BERTH_STATE_FILE)).toEqual([]);
  });

  it('refuses a path that is not there', async () => {
    const result = await berth_words(['anchor', '~/uploads/missing']);
    expect(strip(result.renderedErr)).toBe('berth: anchor: ~/uploads/missing: no such file or directory\n');
  });
});

describe('berth anchor: names', () => {
  it('two paths that end alike need a name; the second is refused until it has one', async () => {
    await berth_words(['anchor', '~/uploads/weights']);
    const refused = await berth_words(['anchor', '/PUBLIC/atlas/weights']);
    expect(refused.status).toBe('error');
    expect(strip(refused.renderedErr)).toBe('berth: anchor: the anchor weights holds /home/alice/uploads/weights; name this one: berth anchor [-y] [--refresh] [--jobs <N>] <path> <name>\n');
    expect(readFileSync(join(anchors, 'weights', 'model.pt'), 'utf8')).toBe('MODEL');
    expect((await berth_words(['anchor', '/PUBLIC/atlas/weights', 'atlas'])).status).toBe('ok');
    expect(berthState_read(anchors).anchors.map((anchor) => anchor.name)).toEqual(['weights', 'atlas']);
  });

  it.each([
    ['../escape.pt'], ['sub/../../escape.pt'], ['..'], ['a\\b.pt'], ['/etc/escape.pt'], ['nul\0.pt'],
  ])('a listing that holds the name %j is refused, and nothing is written', async (odd: string) => {
    cubeOddNames.set('/home/alice/uploads/weights', [odd]);
    const refused = await berth_words(['anchor', '~/uploads/weights']);
    expect(refused.status).toBe('error');
    expect(strip(refused.renderedErr)).toContain(`/home/alice/uploads/weights lists ${JSON.stringify(odd)}, which is not a name a file can have here`);
    expect(existsSync(join(anchors, 'weights'))).toBe(false);
    expect(readdirSync(anchors).filter((name: string): boolean => name !== BERTH_STATE_FILE)).toEqual([]);
    expect(escaped_find()).toEqual([]);
  });

  it('a refresh whose listing holds a bad name, deep under a link, keeps the anchor that stands', async () => {
    await berth_words(['anchor', '~/uploads/weights']);
    const before: string = readFileSync(join(anchors, 'weights', 'model.pt'), 'utf8');
    cubeFile_put('/home/alice/elsewhere/deep/fine.pt', 'F');
    cubeLinks.set('/home/alice/uploads/weights/linked', '/home/alice/elsewhere');
    cubeOddNames.set('/home/alice/elsewhere/deep', ['../../../escape.pt']);
    process.exitCode = 0;
    const refused = await berth_words(['anchor', '~/uploads/weights', '--refresh']);
    expect(refused.status).toBe('error');
    expect(strip(refused.renderedErr)).toContain('/home/alice/elsewhere/deep lists "../../../escape.pt"');
    // The old copy is whole and still recorded: nothing was removed before the listing was known good.
    expect(readFileSync(join(anchors, 'weights', 'model.pt'), 'utf8')).toBe(before);
    expect(berthState_read(anchors).anchors.map((anchor) => anchor.name)).toEqual(['weights']);
    expect(escaped_find()).toEqual([]);
  });

  it('an empty folder anchors as an empty anchor; a refresh to empty leaves an empty one standing', async () => {
    cubeEmpty.add('/home/alice/uploads/empty');
    expect((await berth_words(['anchor', '~/uploads/empty'])).status).toBe('ok');
    expect(readdirSync(join(anchors, 'empty'))).toEqual([]);
    expect(berthState_read(anchors).anchors.map((anchor) => anchor.name)).toEqual(['empty']);
    await berth_words(['anchor', '~/uploads/weights']);
    for (const path of [...cubeFiles.keys()]) if (path.startsWith('/home/alice/uploads/weights/')) cubeFiles.delete(path);
    cubeEmpty.add('/home/alice/uploads/weights');
    process.exitCode = 0;
    expect((await berth_words(['anchor', '~/uploads/weights', '--refresh'])).status).toBe('ok');
    expect(readdirSync(join(anchors, 'weights'))).toEqual([]);
    expect(berthState_read(anchors).anchors.find((anchor) => anchor.name === 'weights')?.files).toEqual([]);
  });

  it('an anchor that stands is refused without --refresh, and downloaded again with it', async () => {
    await berth_words(['anchor', '~/uploads/weights']);
    const again = await berth_words(['anchor', '~/uploads/weights']);
    expect(strip(again.renderedErr)).toBe('berth: anchor: weights is anchored already; --refresh downloads it again\n');
    cubeFile_put('/home/alice/uploads/weights/model.pt', 'MODEL2');
    cubeFile_put('/home/alice/uploads/weights/extra.pt', 'X');
    process.exitCode = 0;
    expect((await berth_words(['anchor', '~/uploads/weights', '--refresh'])).status).toBe('ok');
    expect(readFileSync(join(anchors, 'weights', 'model.pt'), 'utf8')).toBe('MODEL2');
    const state = berthState_read(anchors);
    expect(state.anchors).toHaveLength(1);
    expect(state.anchors[0]?.files.map((file) => file.name).sort()).toEqual(['extra.pt', 'model.pt']);
  });

  it('refuses a name that is not one folder name, a folder that is not an anchor, and words it does not know', async () => {
    expect(strip((await berth_words(['anchor', '~/uploads/weights', '.hidden'])).renderedErr)).toContain('berth: anchor: .hidden cannot name an anchor');
    expect(strip((await berth_words(['anchor', '~/uploads/weights', 'a/b'])).renderedErr)).toContain('berth: anchor: a/b cannot name an anchor');
    mkdirSync(join(anchors, 'mine'));
    expect(strip((await berth_words(['anchor', '~/uploads/weights', 'mine'])).renderedErr)).toBe(`berth: anchor: ${join(anchors, 'mine')} is there and is not an anchor\n`);
    expect(strip((await berth_words(['anchor', '~/uploads/weights', '--force'])).renderedErr)).toBe("berth: anchor: unrecognized option '--force'; usage: berth anchor [-y] [--refresh] [--jobs <N>] <path> [name]\n");
    expect(strip((await berth_words(['anchor'])).renderedErr)).toBe('berth: anchor: missing operand <path>; usage: berth anchor [-y] [--refresh] [--jobs <N>] <path> [name]\n');
    expect(strip((await berth_words(['anchor', 'a', 'b', 'c'])).renderedErr)).toBe("berth: anchor: unexpected operand 'c'; usage: berth anchor [-y] [--refresh] [--jobs <N>] <path> [name]\n");
  });
});

describe('berth anchor: the size', () => {
  it('says the files, the bytes and the room before it downloads, and does not ask under 10 GB', async () => {
    mockFree.mockReturnValue(1024 * 1024);
    await berth_words(['anchor', `${NODE_DATA}/sub-01`]);
    expect(dataLines).toEqual([`berth: anchor: sub-01: 2 files, 10 B; 1 MB free in ${anchors}`]);
    expect(mockFree).toHaveBeenCalledWith(anchors);
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it('above 10 GB it asks; no downloads nothing, yes and --yes download', async () => {
    mockFree.mockReturnValue(100 * 1024 ** 4);
    cubeFile_put('/home/alice/uploads/big/huge.bin', 'BIG', ANCHOR_ASK_BYTES + 1);
    mockConfirm.mockResolvedValueOnce(false);
    const declined = await berth_words(['anchor', '~/uploads/big']);
    expect(mockConfirm).toHaveBeenCalledWith(`berth: anchor: download 10 GB into ${join(anchors, 'big')}?`);
    expect(strip(declined.rendered)).toBe('berth: anchor: big: nothing downloaded\n');
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(anchors, 'big'))).toBe(false);
    expect(berthState_read(anchors).anchors).toEqual([]);

    process.exitCode = 0;
    expect((await berth_words(['anchor', '~/uploads/big'])).status).toBe('ok');
    expect(mockConfirm).toHaveBeenCalledTimes(2);
    expect(existsSync(join(anchors, 'big', 'huge.bin'))).toBe(true);

    await berth_words(['drop', 'big']);
    mockConfirm.mockClear();
    expect((await berth_words(['anchor', '~/uploads/big', '--yes'])).status).toBe('ok');
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it('refuses what does not fit, and advises a folder inside it', async () => {
    mockFree.mockReturnValue(8);
    const result = await berth_words(['anchor', `${NODE_DATA}/sub-01`]);
    expect(strip(result.renderedErr)).toBe('berth: anchor: sub-01 does not fit: 10 B with 8 B free; anchor a folder inside it\n');
    expect(mockOpen).not.toHaveBeenCalled();
    expect(readdirSync(anchors)).toEqual([]);
  });

  it('a refresh counts the room its old copy frees', async () => {
    mockFree.mockReturnValue(1024 ** 3);
    await berth_words(['anchor', `${NODE_DATA}/sub-01`]);
    mockFree.mockReturnValue(0);
    expect((await berth_words(['anchor', `${NODE_DATA}/sub-01`, '--refresh'])).status).toBe('ok');
  });
});

describe('berth anchor: the files', () => {
  it('downloads without write permission, streams with progress, and leaves no partial folder', async () => {
    await berth_words(['anchor', `${NODE_DATA}/sub-01`]);
    for (const file of ['anat/t1.nii', 'func/bold.nii']) {
      expect(statSync(join(anchors, 'sub-01', file)).mode & 0o222).toBe(0);
    }
    expect(mockProgress).toHaveBeenLastCalledWith(expect.objectContaining({ operation: 'download', phase: 'complete', current: 10, total: 10, unit: 'bytes', label: 'sub-01' }));
    expect(readdirSync(anchors).sort()).toEqual([BERTH_STATE_FILE, 'sub-01']);
  });

  it('writes a PACS series that comes back as whole Buffers', async () => {
    expect((await berth_words(['anchor', '/SERVICES/PACS/orthanc/S1'])).status).toBe('ok');
    expect(readFileSync(join(anchors, 'S1', 'img1.dcm'), 'utf8')).toBe('DICM1');
    expect(readFileSync(join(anchors, 'S1', 'img2.dcm'), 'utf8')).toBe('DICM22');
    expect(statSync(join(anchors, 'S1', 'img2.dcm')).mode & 0o222).toBe(0);
    expect(berthState_read(anchors).anchors[0]).toMatchObject({ node: null, feed: null });
  });

  it('follows a node\'s link to a PACS series, keeping the node', async () => {
    expect((await berth_words(['anchor', '~/feeds/feed_6/pl-dircopy_9'])).status).toBe('ok');
    expect(readFileSync(join(anchors, 'pl-dircopy_9', 'PACS_S1', 'img1.dcm'), 'utf8')).toBe('DICM1');
    expect(berthState_read(anchors).anchors[0]).toMatchObject({ node: 9, feed: 6 });
  });

  it('a file that fails once is tried again, and the anchor is made', async () => {
    mockOpen.mockResolvedValueOnce({ ok: false });
    const result = await berth_words(['anchor', '~/uploads/weights']);
    expect(result.status).toBe('ok');
    expect(readFileSync(join(anchors, 'weights', 'model.pt'), 'utf8')).toBe('MODEL');
    // The failed attempt's bytes are not counted twice.
    expect(mockProgress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'complete', current: 5, total: 5 }));
  });

  it('a file that fails again is named, and nothing is anchored', async () => {
    const opened = mockOpen.getMockImplementation();
    mockOpen.mockImplementation(async (path: string) => (path.endsWith('model.pt') ? { ok: false } : (opened as (p: string) => Promise<unknown>)(path)) as never);
    const result = await berth_words(['anchor', '~/uploads/weights']);
    mockOpen.mockImplementation(opened as never);
    expect(strip(result.renderedErr)).toBe('berth: anchor: weights: 1 file of 1 failed: model.pt (cannot read /home/alice/uploads/weights/model.pt); nothing anchored\n');
    expect(process.exitCode).toBe(1);
    expect(readdirSync(anchors)).toEqual([]);
  });
});

describe('berth anchor: files at once', () => {
  const MANY: string = '/home/alice/uploads/many';
  let inFlight: number = 0;
  let most: number = 0;
  let openFake: ((path: string) => Promise<unknown>) | undefined;

  beforeEach(() => {
    for (let index: number = 0; index < 12; index++) cubeFile_put(`${MANY}/f${index}.dcm`, `file ${index}`);
    inFlight = 0;
    most = 0;
    const opened = mockOpen.getMockImplementation() as (path: string) => Promise<unknown>;
    openFake = opened;
    mockOpen.mockImplementation((async (path: string) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 2); });
      inFlight--;
      return opened(path);
    }) as never);
  });

  afterEach(async () => {
    for (let index: number = 0; index < 12; index++) cubeFiles.delete(`${MANY}/f${index}.dcm`);
    mockOpen.mockImplementation(openFake as never);
    const { variable_unset } = await import('../src/core/variables.js');
    variable_unset('TRANSFER_JOBS');
  });

  it('moves 8 at a time by default, and every byte arrives', async () => {
    expect((await berth_words(['anchor', '~/uploads/many'])).status).toBe('ok');
    expect(most).toBe(8);
    expect(readdirSync(join(anchors, 'many'))).toHaveLength(12);
    expect(mockProgress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'complete', current: 74, total: 74 }));
  });

  it('takes -j N, and -j 1 is one at a time', async () => {
    expect((await berth_words(['anchor', '-j', '1', '~/uploads/many'])).status).toBe('ok');
    expect(most).toBe(1);
    most = 0;
    expect((await berth_words(['anchor', '--jobs', '3', '~/uploads/many', 'again'])).status).toBe('ok');
    expect(most).toBe(3);
  });

  it('refuses -j above 32 in the parser, before anything is read', async () => {
    const result = await berth_words(['anchor', '-j', '33', '~/uploads/many']);
    expect(result.status).toBe('error');
    expect(strip(result.renderedErr)).toContain('at most 32');
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('takes the session\'s TRANSFER_JOBS when the line gives none, and refuses one that is not a number of jobs', async () => {
    const { variable_set, textAnswer_make } = await import('../src/core/variables.js');
    variable_set('TRANSFER_JOBS', textAnswer_make('2', 'TRANSFER_JOBS=2'));
    expect((await berth_words(['anchor', '~/uploads/many'])).status).toBe('ok');
    expect(most).toBe(2);
    variable_set('TRANSFER_JOBS', textAnswer_make('lots', 'TRANSFER_JOBS=lots'));
    const result = await berth_words(['anchor', '~/uploads/many', 'again']);
    expect(strip(result.renderedErr)).toBe('berth: anchor: TRANSFER_JOBS is lots; it says how many files move at once, a whole number from 1 to 32\n');
    expect(process.exitCode).toBe(1);
  });
});

describe('the state file', () => {
  it('holds every anchor with its path, node, feed, files and time, and the last close', async () => {
    await berth_words(['anchor', '~/uploads/weights']);
    const raw: Record<string, unknown> = JSON.parse(readFileSync(join(anchors, BERTH_STATE_FILE), 'utf8')) as Record<string, unknown>;
    expect(raw).toEqual({
      version: 1,
      anchors: [{ name: 'weights', path: '/home/alice/uploads/weights', node: null, feed: null, files: [{ name: 'model.pt', size: 5 }], anchoredAt: expect.any(String) }],
      lastClosedAt: null,
      closed: [],
    });
  });

  it('is written whole through a temporary file, and reads back as written', () => {
    const state = { version: 1, anchors: [], lastClosedAt: '2026-11-13T12:00:00.000Z', closed: [{ name: 'a/b.txt', size: 3, sha256: 'f'.repeat(64) }] };
    berthState_write(anchors, state);
    expect(readdirSync(anchors)).toEqual([BERTH_STATE_FILE]);
    expect(berthState_read(anchors)).toEqual(state);
    const updated = berthState_update(anchors, (now) => ({ ...now, lastClosedAt: null }));
    expect(updated.lastClosedAt).toBeNull();
    expect(berthState_read(anchors).lastClosedAt).toBeNull();
  });

  it('reads as empty when it is not there, and refuses one that is not a berth\'s state', async () => {
    expect(berthState_read(anchors)).toEqual({ version: 1, anchors: [], lastClosedAt: null, closed: [] });
    writeFileSync(join(anchors, BERTH_STATE_FILE), '{ not json');
    expect(() => berthState_read(anchors)).toThrow(BerthStateError);
    writeFileSync(join(anchors, BERTH_STATE_FILE), JSON.stringify({ anchors: [{ name: 'x' }], lastClosedAt: null }));
    expect(() => berthState_read(anchors)).toThrow('an anchor wants');
    writeFileSync(join(anchors, BERTH_STATE_FILE), JSON.stringify({ anchors: [{ name: 'x', path: '/p', node: null, feed: null, anchoredAt: 't', files: [{ name: 1 }] }], lastClosedAt: null }));
    expect(() => berthState_read(anchors)).toThrow('a file entry wants');
    writeFileSync(join(anchors, BERTH_STATE_FILE), JSON.stringify({ anchors: 'none' }));
    expect(() => berthState_read(anchors)).toThrow('not a berth state');
    const listed = await berth_words([]);
    expect(strip(listed.renderedErr)).toContain(`berth: ${join(anchors, BERTH_STATE_FILE)}: not a berth state`);
  });

  it('reads a state with no closed list as none closed, and a list it cannot read as null, never refusing the berth', async () => {
    writeFileSync(join(anchors, BERTH_STATE_FILE), JSON.stringify({ anchors: [], lastClosedAt: '2026-11-13T12:00:00.000Z' }));
    expect(berthState_read(anchors).closed).toEqual([]);
    const good = { name: 'a.txt', size: 3, sha256: 'a'.repeat(64) };
    for (const closed of [[{ ...good, sha256: 'x' }], [{ name: 'a.txt', size: 3 }], [{ ...good, size: -1 }], [good, good], 'all']) {
      writeFileSync(join(anchors, BERTH_STATE_FILE), JSON.stringify({ anchors: [], lastClosedAt: null, closed }));
      expect(berthState_read(anchors).closed).toBeNull();
    }
    expect((await berth_words([])).status).toBe('ok');
    expect((await berth_words(['anchor', '~/uploads/weights'])).status).toBe('ok');
    expect(berthState_read(anchors).anchors).toHaveLength(1);
  });
});

describe('berth: the listing', () => {
  it('says there are no anchors, and that the berth never closed', async () => {
    const result = await berth_words([]);
    expect(strip(result.rendered)).toBe(`no anchors in ${anchors}; berth anchor [-y] [--refresh] [--jobs <N>] <path> [name] downloads one\nlast close: never\n`);
  });

  it('lists name, path, node or none, files, size and time, and when the berth last closed', async () => {
    await berth_words(['anchor', `${NODE_DATA}/sub-01`]);
    await berth_words(['anchor', '~/uploads/weights']);
    berthState_update(anchors, (state) => ({ ...state, lastClosedAt: '2026-11-13T12:00:00.000Z' }));
    const lines: string[] = strip((await berth_words([])).rendered).split('\n');
    expect(lines[0]).toMatch(/^NAME\s+PATH\s+NODE\s+FILES\s+SIZE\s+ANCHORED$/);
    expect(lines[1]).toMatch(new RegExp(`^sub-01\\s+${NODE_DATA}/sub-01\\s+pl-fshack_41\\s+2\\s+10 B\\s+\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d$`));
    expect(lines[2]).toMatch(/^weights\s+\/home\/alice\/uploads\/weights\s+none\s+1\s+5 B\s+\d{4}-\d\d-\d\d \d\d:\d\d$/);
    expect(lines[3]).toMatch(/^last close: 2026-11-1[34] \d\d:\d\d$/);
  });
});

describe('berth drop', () => {
  it('removes one anchor with no question, and keeps the others', async () => {
    await berth_words(['anchor', `${NODE_DATA}/sub-01`]);
    await berth_words(['anchor', '~/uploads/weights']);
    const result = await berth_words(['drop', 'sub-01']);
    expect(strip(result.rendered)).toBe(`dropped sub-01; ChRIS still holds ${NODE_DATA}/sub-01\n`);
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(existsSync(join(anchors, 'sub-01'))).toBe(false);
    expect(existsSync(join(anchors, 'weights', 'model.pt'))).toBe(true);
    expect(berthState_read(anchors).anchors.map((anchor) => anchor.name)).toEqual(['weights']);
  });

  it('refuses a name it does not hold, and a missing name', async () => {
    expect(strip((await berth_words(['drop', 'sub-01'])).renderedErr)).toBe('berth: drop: no anchor named sub-01\n');
    expect(process.exitCode).toBe(1);
    expect(strip((await berth_words(['drop'])).renderedErr)).toBe('berth: drop: missing operand <name>; usage: berth drop <name>\n');
  });
});

describe('berth clear', () => {
  it('with nothing unclosed in outgoing, removes every anchor without a question', async () => {
    await berth_words(['anchor', `${NODE_DATA}/sub-01`]);
    await berth_words(['anchor', '~/uploads/weights']);
    const result = await berth_words(['clear']);
    expect(strip(result.rendered)).toBe(`cleared 2 anchors and emptied ${outgoing}\n`);
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(readdirSync(anchors)).toEqual([BERTH_STATE_FILE]);
    expect(berthState_read(anchors).anchors).toEqual([]);
    expect(existsSync(outgoing)).toBe(true);
  });

  it('asks when outgoing holds files and the berth never closed; no removes nothing', async () => {
    await berth_words(['anchor', '~/uploads/weights']);
    mkdirSync(join(outgoing, 'results'));
    writeFileSync(join(outgoing, 'results', 'seg.nii'), 'SEG');
    mockConfirm.mockResolvedValueOnce(false);
    const declined = await berth_words(['clear']);
    expect(mockConfirm).toHaveBeenCalledWith(`berth: clear: ${outgoing} holds 1 file not yet closed; remove them and every anchor?`);
    expect(strip(declined.rendered)).toBe('berth: clear: nothing removed\n');
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(outgoing, 'results', 'seg.nii'))).toBe(true);
    expect(existsSync(join(anchors, 'weights'))).toBe(true);

    process.exitCode = 0;
    expect((await berth_words(['clear'])).status).toBe('ok');
    expect(readdirSync(outgoing)).toEqual([]);
    expect(existsSync(join(anchors, 'weights'))).toBe(false);
  });

  /**
   * The SHA-256 of some text, as the state records it.
   *
   * @param text - The text.
   * @returns The hash in hex.
   */
  const sha = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');

  /**
   * Records files as the last close's.
   *
   * @param files - Each file's name and text.
   */
  function closed_record(...files: Array<[string, string]>): void {
    berthState_update(anchors, (state) => ({ ...state, lastClosedAt: '2026-11-02T00:00:00.000Z', closed: files.map(([name, text]) => ({ name, size: Buffer.byteLength(text), sha256: sha(text) })) }));
  }

  /** The question clear asks about some files. */
  const asked = (count: number): string => `berth: clear: ${outgoing} holds ${count} ${count === 1 ? 'file' : 'files'} not yet closed; remove them and every anchor?`;

  it('decides on the files the last close returned, by name, size and hash, never by time', async () => {
    const later: Date = new Date('2030-01-01T00:00:00Z');
    const earlier: Date = new Date('2000-01-01T00:00:00Z');
    writeFileSync(join(outgoing, 'old.txt'), 'old');
    utimesSync(join(outgoing, 'old.txt'), later, later);
    closed_record(['old.txt', 'old']);
    expect((await berth_words(['clear'])).status).toBe('ok');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(readdirSync(outgoing)).toEqual([]);
    expect(berthState_read(anchors).lastClosedAt).toBe('2026-11-02T00:00:00.000Z');

    writeFileSync(join(outgoing, 'old.txt'), 'OLD');
    utimesSync(join(outgoing, 'old.txt'), earlier, earlier);
    writeFileSync(join(outgoing, 'new.txt'), 'new');
    utimesSync(join(outgoing, 'new.txt'), earlier, earlier);
    mockConfirm.mockResolvedValueOnce(false);
    expect(strip((await berth_words(['clear'])).rendered)).toBe('berth: clear: nothing removed\n');
    expect(mockConfirm).toHaveBeenCalledWith(asked(2));
    expect(readFileSync(join(outgoing, 'old.txt'), 'utf8')).toBe('OLD');
    expect(readFileSync(join(outgoing, 'new.txt'), 'utf8')).toBe('new');
  });

  it('asks about every file for a state an earlier release wrote, with a last close and no closed list', async () => {
    const earlier: Date = new Date('2000-01-01T00:00:00Z');
    for (const name of ['a.txt', 'b.txt']) {
      writeFileSync(join(outgoing, name), name);
      utimesSync(join(outgoing, name), earlier, earlier);
    }
    writeFileSync(join(anchors, BERTH_STATE_FILE), JSON.stringify({ version: 1, anchors: [], lastClosedAt: '2026-11-02T00:00:00.000Z' }));
    mockConfirm.mockResolvedValueOnce(false);
    await berth_words(['clear']);
    expect(mockConfirm).toHaveBeenCalledWith(asked(2));
    expect(readdirSync(outgoing).sort()).toEqual(['a.txt', 'b.txt']);
  });

  it('says a closed list it cannot read, and asks about every file', async () => {
    writeFileSync(join(outgoing, 'a.txt'), 'a');
    const entry = { name: 'a.txt', size: 1, sha256: sha('a') };
    writeFileSync(join(anchors, BERTH_STATE_FILE), JSON.stringify({ version: 1, anchors: [], lastClosedAt: null, closed: [entry, entry] }));
    mockConfirm.mockResolvedValueOnce(false);
    await berth_words(['clear']);
    expect(dataLines).toContain(`berth: clear: ${join(anchors, BERTH_STATE_FILE)} holds a list of closed files that cannot be read; every file in ${outgoing} counts as not yet closed`);
    expect(mockConfirm).toHaveBeenCalledWith(asked(1));
    expect(existsSync(join(outgoing, 'a.txt'))).toBe(true);
  });

  it('removes only what it judged: what comes while it asks stays, and so does its folder', async () => {
    mkdirSync(join(outgoing, 'results'));
    writeFileSync(join(outgoing, 'results', 'seg.nii'), 'SEG');
    mkdirSync(join(outgoing, 'empty', 'deeper'), { recursive: true });
    mockConfirm.mockImplementationOnce(async (): Promise<boolean> => {
      writeFileSync(join(outgoing, 'results', 'late.nii'), 'LATE');
      writeFileSync(join(outgoing, 'top.txt'), 'TOP');
      return true;
    });
    const result = await berth_words(['clear']);
    expect(strip(result.rendered)).toBe(`cleared 0 anchors and ${outgoing} keeps 2 entries that came while clear ran\n`);
    expect(readdirSync(outgoing).sort()).toEqual(['results', 'top.txt']);
    expect(readdirSync(join(outgoing, 'results'))).toEqual(['late.nii']);
  });

  it('refuses a clear whose outgoing folder cannot be read, before any anchor or the state is touched', async () => {
    // As root every folder can be read.
    if (process.getuid?.() === 0) return;
    await berth_words(['anchor', '~/uploads/weights']);
    const locked: string = join(root, 'locked');
    mkdirSync(join(locked, 'outgoing'), { recursive: true });
    writeFileSync(join(locked, 'outgoing', 'work.txt'), 'work');
    chmodSync(locked, 0o000);
    process.env['MISE_BERTH_OUTGOING'] = join(locked, 'outgoing');
    const result = await berth_words(['clear']);
    chmodSync(locked, 0o755);
    expect(strip(result.renderedErr)).toBe(`berth: clear: cannot read ${join(locked, 'outgoing')} (EACCES)\n`);
    expect(process.exitCode).toBe(1);
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(existsSync(join(anchors, 'weights'))).toBe(true);
    expect(berthState_read(anchors).anchors).toHaveLength(1);
    expect(readFileSync(join(locked, 'outgoing', 'work.txt'), 'utf8')).toBe('work');
  });

  it('never removes a folder it cannot look inside, and says it kept it and why, each name told apart by its bytes', async () => {
    for (const last of [0xfe, 0xff]) {
      const odd: Buffer = Buffer.concat([Buffer.from(outgoing), Buffer.from('/run-'), Buffer.from([last])]);
      mkdirSync(odd);
      for (const name of ['a', 'b', 'c']) writeFileSync(Buffer.concat([odd, Buffer.from(`/${name}.txt`)]), name);
    }
    writeFileSync(join(outgoing, 'loose.txt'), 'loose');
    const result = await berth_words(['clear']);
    expect(mockConfirm).toHaveBeenCalledWith(asked(1));
    for (const last of [0xfe, 0xff]) expect(readdirSync(Buffer.concat([Buffer.from(outgoing), Buffer.from('/run-'), Buffer.from([last])]))).toHaveLength(3);
    expect(existsSync(join(outgoing, 'loose.txt'))).toBe(false);
    for (const shown of ['fe', 'ff']) {
      expect(dataLines).toContain(`berth: clear: kept ${outgoing}/run-\\x${shown}: a folder clear cannot look inside (its name is not UTF-8 text); remove it yourself`);
    }
    expect(strip(result.rendered)).toBe(`cleared 0 anchors and ${outgoing} keeps 2 entries\n`);
  });

  it('says a folder it could not prune as not removed, with exit status 1, never as one that came while it ran', async () => {
    // As root every folder can be written.
    if (process.getuid?.() === 0) return;
    mkdirSync(join(outgoing, 'a', 'b'), { recursive: true });
    writeFileSync(join(outgoing, 'a', 'b', 'f.txt'), 'f');
    chmodSync(join(outgoing, 'a'), 0o555);
    const result = await berth_words(['clear']);
    chmodSync(join(outgoing, 'a'), 0o755);
    expect(existsSync(join(outgoing, 'a', 'b', 'f.txt'))).toBe(false);
    expect(dataLines).toContain(`berth: clear: could not remove ${join(outgoing, 'a', 'b')} (EACCES)`);
    expect(process.exitCode).toBe(1);
    expect(strip(result.rendered)).toBe(`cleared 0 anchors and ${outgoing} keeps 1 entry\n`);
  });

  it('never removes a folder it cannot read', async () => {
    // As root every folder can be read.
    if (process.getuid?.() === 0) return;
    mkdirSync(join(outgoing, 'locked'));
    writeFileSync(join(outgoing, 'locked', 'held.txt'), 'held');
    chmodSync(join(outgoing, 'locked'), 0o000);
    const result = await berth_words(['clear']);
    chmodSync(join(outgoing, 'locked'), 0o755);
    expect(readFileSync(join(outgoing, 'locked', 'held.txt'), 'utf8')).toBe('held');
    expect(dataLines).toContain(`berth: clear: kept ${join(outgoing, 'locked')}: a folder clear cannot look inside (it cannot be read); remove it yourself`);
    expect(strip(result.rendered)).toBe(`cleared 0 anchors and ${outgoing} keeps 1 entry\n`);
  });

  it('asks about a FIFO, never opening it, and keeps it when declined', async () => {
    execFileSync('mkfifo', [join(outgoing, 'pipe')]);
    closed_record(['pipe', '']);
    mockConfirm.mockResolvedValueOnce(false);
    await berth_words(['clear']);
    expect(mockConfirm).toHaveBeenCalledWith(asked(1));
    expect(lstatSync(join(outgoing, 'pipe')).isFIFO()).toBe(true);
  });

  it('asks about a file it cannot read, though the close returned it', async () => {
    // As root every file can be read.
    if (process.getuid?.() === 0) return;
    writeFileSync(join(outgoing, 'secret.txt'), 'secret');
    closed_record(['secret.txt', 'secret']);
    chmodSync(join(outgoing, 'secret.txt'), 0o000);
    mockConfirm.mockResolvedValueOnce(false);
    await berth_words(['clear']);
    expect(mockConfirm).toHaveBeenCalledWith(asked(1));
    chmodSync(join(outgoing, 'secret.txt'), 0o644);
    expect(readFileSync(join(outgoing, 'secret.txt'), 'utf8')).toBe('secret');
  });

  it('never takes a name that is not UTF-8 text for a closed one: two such names are asked about, and removed by their bytes', async () => {
    const top: Buffer = Buffer.from(outgoing);
    for (const last of [0xff, 0xfe]) {
      writeFileSync(Buffer.concat([top, Buffer.from('/scan-'), Buffer.from([last])]), 'SCAN');
    }
    closed_record([Buffer.from([0x73, 0x63, 0x61, 0x6e, 0x2d, 0xff]).toString('utf8'), 'SCAN']);
    mockConfirm.mockResolvedValueOnce(false);
    await berth_words(['clear']);
    expect(mockConfirm).toHaveBeenCalledWith(asked(2));
    expect(readdirSync(top, { encoding: 'buffer' })).toHaveLength(2);
    expect((await berth_words(['clear'])).status).toBe('ok');
    expect(readdirSync(top, { encoding: 'buffer' })).toHaveLength(0);
  });

  it('takes no words', async () => {
    expect(strip((await berth_words(['clear', 'now'])).renderedErr)).toBe("berth: clear: unexpected operand 'now'; usage: berth clear\n");
  });
});

describe('berth: subcommands', () => {
  it('refuses one it does not know, with the usage', async () => {
    const result = await berth_words(['sail']);
    expect(strip(result.renderedErr)).toBe("berth: unknown subcommand 'sail' (anchor, close, drop, clear); usage: berth [anchor [-y] [--refresh] [--jobs <N>] <path> [name] | close [-f] [--newfeed] [--infeed <anchor>] [--name <feed>] [--title <text>] | drop <name> | clear]\n");
    expect(process.exitCode).toBe(1);
  });

  it('holds the pending state across return await and catches a delayed non-Error rejection in berth_run', async () => {
    writeFileSync(join(outgoing, 'unclosed.txt'), 'unclosed');
    let rejectConfirm: ((reason?: unknown) => void) | undefined;
    mockConfirm.mockImplementationOnce(() => new Promise<boolean>((_resolve, reject) => {
      rejectConfirm = reject;
    }));
    let settled: boolean = false;
    const pending = berth_words(['clear']).then((envelope) => {
      settled = true;
      return envelope;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(existsSync(join(outgoing, 'unclosed.txt'))).toBe(true);
    rejectConfirm?.('surface lost');
    const result = await pending;
    expect(settled).toBe(true);
    expect(result.status).toBe('error');
    expect(strip(result.renderedErr)).toBe('berth: clear: surface lost\n');
    expect(existsSync(join(outgoing, 'unclosed.txt'))).toBe(true);
  });
});
