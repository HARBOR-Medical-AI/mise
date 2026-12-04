/**
 * @file `berth close`: the outgoing folder uploaded to a fake CUBE and made
 * one node; every placement the anchors decide, the refusal of anchors that
 * point two ways and both flags that settle it, an empty outgoing folder,
 * berth.json, the running-process question, a changed input said and
 * recorded, an attach that fails keeping the upload, lastClosedAt, and the
 * files a close records as closed, which `berth clear` decides on.
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, join, posix } from 'node:path';

import { errorStack } from '@fnndsc/fond';
import { ansi_strip } from '@fnndsc/menu';

import { cuminMock_install } from './support/cuminMock.js';

/** The fake CUBE's files under anchored paths: path to size. */
const cubeFiles: Map<string, number> = new Map();
/** Folders the fake CUBE lists only in part, with the error it leaves beside the rows. */
const cubeCut: Map<string, string> = new Map();
/** What the fake upload received: ChRIS path to content. */
const uploaded: Map<string, string> = new Map();
/** Local file names the fake upload fails on. */
const uploadFailures: Set<string> = new Set();
/** What happens in the berth once the fake upload has sent one top-level entry, by that entry's local path. */
let uploadAfter: ((local: string) => void) | null = null;
/** Whether the fake CUBE refuses to list the folders a close uploads to. */
let berthListRefused: boolean = false;

/**
 * Lists one folder of the fake CUBE as the dispatcher would.
 *
 * @param folder - The folder.
 * @returns Its entries, or a failure when nothing is under it.
 */
function cubeFolder_list(folder: string): { ok: true; value: Array<{ name: string; type: string; size: number; owner: string; date: string }> } | { ok: false } {
  const prefix: string = `${folder}/`;
  const entries: Map<string, { name: string; type: string; size: number; owner: string; date: string }> = new Map();
  for (const [path, size] of cubeFiles) {
    if (!path.startsWith(prefix)) continue;
    const rest: string[] = path.slice(prefix.length).split('/');
    const name: string = rest[0] as string;
    entries.set(name, rest.length === 1 ? { name, type: 'file', size, owner: 'alice', date: '' } : { name, type: 'dir', size: 0, owner: 'alice', date: '' });
  }
  return entries.size === 0 ? { ok: false } : { ok: true, value: [...entries.values()] };
}

/**
 * The fake upload: every file under a local path, kept by the ChRIS path it lands at.
 *
 * @param local - A local file or folder.
 * @param target - The ChRIS folder it goes into, keeping its name.
 * @returns The summary the real upload gives.
 */
function upload_fake(local: string, target: string): { transferredCount: number; transferSize: number; failedCount: number } {
  let transferredCount: number = 0;
  let transferSize: number = 0;
  let failedCount: number = 0;
  const walk = (path: string, remote: string): void => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name), `${remote}/${name}`);
      return;
    }
    let content: string;
    try {
      if (uploadFailures.has(basename(path))) throw new Error('refused');
      // The real uploader waits for ever on a FIFO; the double fails it unread.
      if (!statSync(path).isFile()) throw new Error('not a regular file');
      content = readFileSync(path, 'utf8');
    } catch {
      failedCount += 1;
      return;
    }
    uploaded.set(remote, content);
    cubeFiles.set(remote, Buffer.byteLength(content));
    transferredCount += 1;
    transferSize += Buffer.byteLength(content);
  };
  walk(local, `${target}/${basename(local)}`);
  return { transferredCount, transferSize, failedCount };
}

const mockUpload = jest.fn(async (local: string, target: string, _options: unknown) => {
  const sent: { transferredCount: number; transferSize: number; failedCount: number } = upload_fake(local, target);
  uploadAfter?.(local);
  return sent;
});
let instanceNext: number = 100;
let feedNext: number = 20;
const mockPluginRun = jest.fn(async (_selector: string, _parameters: Record<string, unknown>): Promise<Record<string, unknown> | null> => {
  const id: number = instanceNext++;
  return { id, plugin_name: 'pl-dsdircopy', feed_id: 5 };
});
const mockFeedCreate = jest.fn(async (_dirs: string[], _params: Record<string, unknown>) => {
  const id: number = instanceNext++;
  return { id: feedNext++, name: 'x', owner_username: 'alice', pluginInstance: { data: { id } } };
});
const mockFeedRename = jest.fn(async (_feed: number, _name: string) => ({ ok: true, value: true }));
const mockConfirm = jest.fn(async (_prompt: string): Promise<boolean> => true);
const mockProcesses = jest.fn((_folder: string): Array<{ pid: number; command: string; open: string[] }> => []);
const mockInstanceAdd = jest.fn();
const mockCacheAdd = jest.fn();
const mockFollow = jest.fn();
const mockInvalidate = jest.fn();
const dataLines: string[] = [];

jest.unstable_mockModule('../src/core/paths.js', () => ({ path_resolve: async (typed: string): Promise<string> => typed, storePath_resolve: async (typed: string): Promise<string> => typed }));
/** The home the session names; '/' with no session. */
let homeNamed: string = '/home/alice';
/** The ChRIS backend's argument kinds (an anchor's name), filled once its module loads. */
const backendKinds: { kinds: ReadonlyArray<unknown> } = { kinds: [] };
jest.unstable_mockModule('../src/core/backend.js', () => ({ backendInstalled_get: () => ({ session: { home_get: async (): Promise<string> => homeNamed }, argumentKinds: backendKinds.kinds }) }));
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: () => ({
    list: async (folder: string) => {
      if (berthListRefused && folder.startsWith('/home/alice/berth/')) return { ok: false };
      const cut: string | undefined = cubeCut.get(folder);
      if (cut !== undefined) errorStack.stack_push('error', cut);
      return cubeFolder_list(folder);
    },
  }),
}));
jest.unstable_mockModule('@fnndsc/chili/commands/fs/upload.js', () => ({ files_uploadWithProgress: mockUpload }));
cuminMock_install(() => ({
  path_extractFeedID: (): number | null => null,
  path_extractPluginInstanceID: (): number | null => null,
  procCache_get: () => ({ instance_add: mockInstanceAdd }),
  listCache_get: () => ({ cache_invalidateTree: mockInvalidate, cache_invalidate: mockInvalidate }),
  feed_rename: mockFeedRename,
}));
jest.unstable_mockModule('@fnndsc/salsa', () => ({ plugin_run: mockPluginRun, feed_create: mockFeedCreate, job_statusFetch: jest.fn(), fileContent_getBinaryStream: jest.fn() }));
jest.unstable_mockModule('../src/core/question.js', () => ({ repl_confirm: mockConfirm }));
jest.unstable_mockModule('../src/core/sink.js', () => ({
  sink_get: () => ({ progress_write: jest.fn(), data_write: jest.fn(), err_write: jest.fn(), status_write: jest.fn() }),
  sink_dataLine: (text: string): void => { dataLines.push(text); },
}));
jest.unstable_mockModule('../src/builtins/berth/berthProcesses.js', () => ({ processesOwn_list: mockProcesses }));
jest.unstable_mockModule('../src/builtins/feedCreation.js', () => ({ newFeed_cacheAdd: mockCacheAdd, run_follow: mockFollow }));

const { errorStack } = await import('@fnndsc/fond');
backendKinds.kinds = (await import('../src/chris/kinds.js')).chrisArgumentKinds;
const { builtin_berth } = await import('../src/builtins/berth/berth.js');
const { berthState_read, berthState_write } = await import('../src/builtins/berth/berthState.js');
const { anchorChanges_compare, berthSource_read } = await import('../src/builtins/berth/berthRecord.js');
const { anchorPrefixes_refuse } = await import('../src/builtins/berth/berthClose.js');

/** Colour codes, gone. */
const strip = (text: string | undefined): string => ansi_strip(text ?? '');

/** Made-up anchors: two under one node, one under another, two with none. */
const SUB01 = { name: 'sub-01', path: '/home/alice/feeds/feed_5/pl-dircopy_7/pl-fshack_41/data/sub-01', node: 41, feed: 5, files: [{ name: 't1.nii', size: 4 }], anchoredAt: '2026-11-13T10:00:00.000Z' };
const SUB02 = { name: 'sub-02', path: '/home/alice/feeds/feed_5/pl-dircopy_7/pl-fshack_41/data/sub-02', node: 41, feed: 5, files: [{ name: 't1.nii', size: 3 }], anchoredAt: '2026-11-13T10:01:00.000Z' };
const SEG = { name: 'seg', path: '/home/alice/feeds/feed_8/pl-dircopy_80/pl-unet_81/data', node: 81, feed: 8, files: [{ name: 'mask.nii', size: 2 }], anchoredAt: '2026-11-13T10:02:00.000Z' };
const WEIGHTS = { name: 'weights', path: '/home/alice/uploads/weights', node: null, feed: null, files: [{ name: 'model.pt', size: 5 }], anchoredAt: '2026-11-13T10:03:00.000Z' };
const ATLAS = { name: 'atlas', path: '/PUBLIC/atlas', node: null, feed: null, files: [{ name: 'w.bin', size: 5 }], anchoredAt: '2026-11-13T10:04:00.000Z' };

/** The folder a close uploads to: the person's berth folder and a uuid. */
const FOLDER: RegExp = /^\/home\/alice\/berth\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let root: string;
let anchors: string;
let outgoing: string;
let cwdBefore: string;

/**
 * Stands anchors in the berth's state.
 *
 * @param standing - The anchors.
 */
function anchors_stand(...standing: Array<typeof SUB01 | typeof WEIGHTS>): void {
  berthState_write(anchors, { version: 1, anchors: standing, lastClosedAt: null, closed: [] });
}

/**
 * The berth.json the close left in the outgoing folder.
 *
 * @returns Its parsed content.
 */
function record_read(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(outgoing, 'berth.json'), 'utf8')) as Record<string, unknown>;
}

/**
 * The folder the close uploaded to, from its first upload call.
 *
 * @returns The folder.
 */
function folder_uploaded(): string {
  return mockUpload.mock.calls[0]?.[1] as string;
}

beforeEach(() => {
  jest.clearAllMocks();
  dataLines.length = 0;
  uploaded.clear();
  uploadFailures.clear();
  uploadAfter = null;
  berthListRefused = false;
  cubeFiles.clear();
  cubeCut.clear();
  instanceNext = 100;
  feedNext = 20;
  homeNamed = '/home/alice';
  process.exitCode = 0;
  root = mkdtempSync(join(tmpdir(), 'berth-close-'));
  anchors = join(root, 'anchors');
  outgoing = join(root, 'outgoing');
  mkdirSync(anchors);
  mkdirSync(join(outgoing, 'results'), { recursive: true });
  writeFileSync(join(outgoing, 'results', 'seg.nii'), 'SEGMENT');
  writeFileSync(join(outgoing, 'notes.md'), 'notes');
  process.env['MISE_BERTH_ANCHORS'] = anchors;
  process.env['MISE_BERTH_OUTGOING'] = outgoing;
  delete process.env['MISE_BERTH_IMAGE'];
  cubeFiles.set('/home/alice/uploads/weights/model.pt', 5);
  cubeFiles.set('/PUBLIC/atlas/w.bin', 5);
  // A folder outside any git repository, so the record names no source.
  cwdBefore = process.cwd();
  mkdirSync(join(root, 'home'));
  process.chdir(join(root, 'home'));
});

afterEach(() => {
  process.chdir(cwdBefore);
  rmSync(root, { recursive: true, force: true });
  delete process.env['MISE_BERTH_ANCHORS'];
  delete process.env['MISE_BERTH_OUTGOING'];
  delete process.env['MISE_BERTH_IMAGE'];
});

describe('berth close: the outgoing folder', () => {
  it('refuses an empty outgoing folder: nothing to close', async () => {
    rmSync(outgoing, { recursive: true });
    mkdirSync(outgoing);
    const result = await builtin_berth(['close']);
    expect(result.status).toBe('error');
    expect(strip(result.renderedErr)).toBe(`berth: close: ${outgoing} is empty; nothing to close\n`);
    expect(process.exitCode).toBe(1);
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('counts a folder holding only an earlier close\'s berth.json as empty', async () => {
    rmSync(outgoing, { recursive: true });
    mkdirSync(outgoing);
    writeFileSync(join(outgoing, 'berth.json'), '{}');
    expect(strip((await builtin_berth(['close'])).renderedErr)).toBe(`berth: close: ${outgoing} is empty; nothing to close\n`);
  });

  it('uploads every file of the folder into the person\'s berth files, keeping its names, and removes nothing', async () => {
    anchors_stand(SUB01);
    const result = await builtin_berth(['close']);
    expect(result.status).toBe('ok');
    const folder: string = folder_uploaded();
    expect(folder).toMatch(FOLDER);
    expect(mockUpload.mock.calls.map((call) => call[0])).toEqual([join(outgoing, 'berth.json'), join(outgoing, 'notes.md'), join(outgoing, 'results')]);
    expect([...uploaded.keys()].sort()).toEqual([`${folder}/berth.json`, `${folder}/notes.md`, `${folder}/results/seg.nii`]);
    expect(dataLines).toContain(`berth: close: uploading 2 files, 12 B, and berth.json to ${folder}`);
    expect(readFileSync(join(outgoing, 'results', 'seg.nii'), 'utf8')).toBe('SEGMENT');
    expect(berthState_read(anchors).anchors).toHaveLength(1);
  });

  it('refuses a session that names no ChRIS home, before it asks or uploads anything', async () => {
    homeNamed = '/';
    mockProcesses.mockReturnValueOnce([{ pid: 412, command: 'python train.py', open: [] }]);
    expect(strip((await builtin_berth(['close'])).renderedErr)).toBe('berth: close: the session names no ChRIS home to upload to; connect first\n');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('refuses words it does not know', async () => {
    expect(strip((await builtin_berth(['close', '--yes'])).renderedErr)).toBe("berth: close: unrecognized option '--yes'; usage: berth close [-f] [--newfeed] [--infeed <anchor>] [--name <feed>] [--title <text>]\n");
    expect(strip((await builtin_berth(['close', 'now'])).renderedErr)).toBe("berth: close: unexpected operand 'now'; usage: berth close [-f] [--newfeed] [--infeed <anchor>] [--name <feed>] [--title <text>]\n");
    expect(strip((await builtin_berth(['close', '--title'])).renderedErr)).toBe("berth: close: option '--title' wants a value (<text>); usage: berth close [-f] [--newfeed] [--infeed <anchor>] [--name <feed>] [--title <text>]\n");
    expect(mockUpload).not.toHaveBeenCalled();
  });
});

describe('berth close: where the node goes', () => {
  it('every anchor under one node: pl-dsdircopy over the upload, a child of that node', async () => {
    anchors_stand(SUB01, SUB02);
    const result = await builtin_berth(['close']);
    const folder: string = folder_uploaded();
    expect(mockFeedCreate).not.toHaveBeenCalled();
    expect(mockPluginRun).toHaveBeenCalledTimes(1);
    expect(mockPluginRun).toHaveBeenCalledWith('name_exact:pl-dsdircopy', { dir: folder, title: 'berth work', previous_id: 41 });
    expect(strip(result.rendered)).toBe(`berth: close: the work is feed 5, node 100 (pl-dsdircopy), a child of pl-fshack_41\nberth: close: its files are in ${folder}\n`);
    expect(mockInstanceAdd).toHaveBeenCalledWith({ id: 100, feedID: 5, parentID: 41, pluginName: 'pl-dsdircopy', params: null, status: 'scheduled' });
    expect(mockFollow).toHaveBeenCalledWith(5);
    expect(process.exitCode).toBe(0);
  });

  it('no anchor under your feeds: a new feed, pl-dircopy over every anchored path, the work its child', async () => {
    anchors_stand(WEIGHTS, ATLAS);
    const result = await builtin_berth(['close', '--name', 'seg run', '--title', 'unet weights']);
    const folder: string = folder_uploaded();
    expect(mockFeedCreate).toHaveBeenCalledWith(['/home/alice/uploads/weights', '/PUBLIC/atlas'], { title: 'seg run' });
    expect(mockPluginRun).toHaveBeenCalledWith('name_exact:pl-dsdircopy', { dir: folder, title: 'unet weights', previous_id: 100 });
    expect(strip(result.rendered)).toBe(`berth: close: the work is the new feed 20 "seg run", node 101 (pl-dsdircopy), a child of pl-dircopy_100 over 2 anchored paths\nberth: close: its files are in ${folder}\n`);
    expect(mockCacheAdd).toHaveBeenCalledWith({ feedID: 20, title: 'seg run', ownerUsername: 'alice', rootInstanceID: 100, child: { id: 101, pluginName: 'pl-dsdircopy' } });
    expect(mockFeedRename).not.toHaveBeenCalled();
  });

  it('a new feed is named after the title when no name is given', async () => {
    anchors_stand(WEIGHTS);
    await builtin_berth(['close', '--title=unet weights']);
    expect(mockFeedCreate).toHaveBeenCalledWith(['/home/alice/uploads/weights'], { title: 'unet weights' });
  });

  it('no anchor at all: the root of a new feed is pl-dircopy over the upload itself', async () => {
    const result = await builtin_berth(['close']);
    const folder: string = folder_uploaded();
    expect(mockFeedCreate).toHaveBeenCalledWith([folder], { title: 'berth work' });
    expect(mockPluginRun).not.toHaveBeenCalled();
    expect(strip(result.rendered)).toBe(`berth: close: the work is the new feed 20 "berth work", node 100 (pl-dircopy), its root\nberth: close: its files are in ${folder}\n`);
    expect(mockCacheAdd).toHaveBeenCalledWith({ feedID: 20, title: 'berth work', ownerUsername: 'alice', rootInstanceID: 100 });
    expect(mockFeedRename).not.toHaveBeenCalled();
  });

  it('no anchor at all, with a name: the root keeps the title and the feed takes the name', async () => {
    await builtin_berth(['close', '--name', 'seg run']);
    expect(mockFeedCreate).toHaveBeenCalledWith([folder_uploaded()], { title: 'berth work' });
    expect(mockFeedRename).toHaveBeenCalledWith(20, 'seg run');
  });
});

describe('berth close: anchors that point two ways', () => {
  it('refuses anchors of two nodes, says why and names the two choices, before anything is uploaded', async () => {
    anchors_stand(SUB01, SEG);
    const result = await builtin_berth(['close']);
    expect(result.status).toBe('error');
    expect(strip(result.renderedErr)).toBe('berth: close: the anchors are under two nodes, sub-01 (pl-fshack_41) and seg (pl-unet_81); a node has one parent: --infeed <anchor> makes the work a child of that anchor\'s node, --newfeed a new feed over every anchor\n');
    expect(process.exitCode).toBe(1);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(existsSync(join(outgoing, 'berth.json'))).toBe(false);
  });

  it('refuses a new feed over anchors where one path begins with the other, before anything is uploaded (pfcon#180)', async () => {
    const ANON = { ...WEIGHTS, name: 'SAG-anon', path: '/home/alice/upload/SAG-anon' };
    const ANON2 = { ...WEIGHTS, name: 'SAG-anon2', path: '/home/alice/upload/SAG-anon2' };
    anchors_stand(ANON2, ANON);
    const result = await builtin_berth(['close']);
    expect(result.status).toBe('error');
    expect(strip(result.renderedErr)).toBe('berth: close: anchors SAG-anon (/home/alice/upload/SAG-anon) and SAG-anon2 (/home/alice/upload/SAG-anon2) would be cancelled by CUBE: one path begins with the other, and pfcon then skips the second (HARBOR-Medical-AI/pfcon#180); rename one folder so neither path begins with the other, drop and anchor it again, then close\n');
    expect(process.exitCode).toBe(1);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockFeedCreate).not.toHaveBeenCalled();
    expect(existsSync(join(outgoing, 'berth.json'))).toBe(false);
  });

  it('lets anchors whose names only share a start through (x1 and x2), and leaves a close into a node alone', async () => {
    const X1 = { ...WEIGHTS, name: 'x1', path: '/home/alice/uploads/x1' };
    const X2 = { ...WEIGHTS, name: 'x2', path: '/home/alice/uploads/x2' };
    anchors_stand(X1, X2);
    expect((await builtin_berth(['close'])).status).toBe('ok');
    expect(() => anchorPrefixes_refuse([X1, X2])).not.toThrow();
    expect(() => anchorPrefixes_refuse([{ name: 'a', path: '/home/u/x/' }, { name: 'b', path: 'home/u/x2' }])).toThrow(/pfcon#180/);
  });

  it('refuses a node and a path with none', async () => {
    anchors_stand(SUB01, WEIGHTS);
    const result = await builtin_berth(['close']);
    expect(strip(result.renderedErr)).toBe('berth: close: sub-01 (pl-fshack_41) is under a node and weights is under none; a node has one parent: --infeed <anchor> makes the work a child of that anchor\'s node, --newfeed a new feed over every anchor\n');
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('--infeed <anchor> makes the work a child of that anchor\'s node', async () => {
    anchors_stand(SUB01, SEG, WEIGHTS);
    const result = await builtin_berth(['close', '--infeed', 'seg']);
    expect(result.status).toBe('ok');
    expect(mockPluginRun).toHaveBeenCalledWith('name_exact:pl-dsdircopy', { dir: folder_uploaded(), title: 'berth work', previous_id: 81 });
    expect(record_read()['placement']).toEqual({ kind: 'child', by: '--infeed', parent: 81, parentName: 'pl-unet_81', feed: 8, anchor: 'seg' });
  });

  it('--newfeed makes a new feed over every anchor, in every case', async () => {
    anchors_stand(SUB01, SEG, WEIGHTS);
    expect((await builtin_berth(['close', '--newfeed'])).status).toBe('ok');
    expect(mockFeedCreate).toHaveBeenCalledWith([SUB01.path, SEG.path, WEIGHTS.path], { title: 'berth work' });
    expect(mockPluginRun).toHaveBeenCalledWith('name_exact:pl-dsdircopy', { dir: folder_uploaded(), title: 'berth work', previous_id: 100 });

    jest.clearAllMocks();
    anchors_stand(SUB01, SUB02);
    expect((await builtin_berth(['close', '--newfeed', '--name', 'again'])).status).toBe('ok');
    expect(mockFeedCreate).toHaveBeenCalledWith([SUB01.path, SUB02.path], { title: 'again' });
  });

  it('refuses --infeed of an anchor with no node or not there, both flags at once, and --name for a child', async () => {
    anchors_stand(SUB01, WEIGHTS);
    expect(strip((await builtin_berth(['close', '--infeed', 'weights'])).renderedErr)).toBe('berth: close: --infeed: weights has no node; --infeed takes an anchor under a node of your feeds, or --newfeed makes a new feed\n');
    expect(strip((await builtin_berth(['close', '--infeed', 'sub-09'])).renderedErr)).toBe('berth: close: --infeed: no anchor named sub-09\n');
    expect(strip((await builtin_berth(['close', '--infeed', 'sub-01', '--newfeed'])).renderedErr)).toBe('berth: close: --infeed and --newfeed are two places; give one\n');
    expect(strip((await builtin_berth(['close', '--infeed', 'sub-01', '--name', 'x'])).renderedErr)).toBe('berth: close: --name names a new feed; the work goes into feed 5 under pl-fshack_41\n');
    expect(mockUpload).not.toHaveBeenCalled();
  });
});

describe('berth close: berth.json', () => {
  it('records who, every anchor, the session, the image, the time, the folder and where the node went', async () => {
    process.env['MISE_BERTH_IMAGE'] = 'ghcr.io/harbor-medical-ai/mise-berth:latest';
    anchors_stand(SUB01, SUB02);
    const before: number = Date.now();
    await builtin_berth(['close', '--title', 'seg run']);
    const folder: string = folder_uploaded();
    const record: Record<string, unknown> = record_read();
    expect(record).toEqual({
      version: 1,
      who: 'alice',
      session: hostname(),
      image: 'ghcr.io/harbor-medical-ai/mise-berth:latest',
      source: null,
      closedAt: expect.any(String),
      title: 'seg run',
      anchors: [{ ...SUB01, changes: null }, { ...SUB02, changes: null }],
      outgoing,
      folder,
      placement: { kind: 'child', by: 'anchors', parent: 41, parentName: 'pl-fshack_41', feed: 5, anchor: null },
      attached: { feed: 5, node: 100, plugin: 'pl-dsdircopy', root: null },
    });
    expect(Date.parse(record['closedAt'] as string)).toBeGreaterThanOrEqual(before - 1000);
  });

  it('is uploaded with the placement decided and no node yet, and the berth\'s copy gets the node', async () => {
    anchors_stand(WEIGHTS);
    await builtin_berth(['close']);
    const sent: Record<string, unknown> = JSON.parse(uploaded.get(`${folder_uploaded()}/berth.json`) ?? '{}') as Record<string, unknown>;
    expect(sent['placement']).toEqual({ kind: 'newFeed', by: 'anchors', name: 'berth work', inputs: ['/home/alice/uploads/weights'] });
    expect(sent['attached']).toBeNull();
    expect(record_read()['attached']).toEqual({ feed: 20, node: 101, plugin: 'pl-dsdircopy', root: 100 });
  });

  it('names the image as none when the berth names none', async () => {
    await builtin_berth(['close']);
    expect(record_read()['image']).toBeNull();
  });

  it('records the source commit of the git repository the session runs in, and none outside one', async () => {
    const repo: string = join(root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'train.py'), 'print(1)\n');
    git('add', 'train.py');
    git('commit', '-q', '-m', 'first');
    const commit: string = git('rev-parse', 'HEAD');
    expect(berthSource_read(join(root, 'home'))).toBeNull();
    process.chdir(repo);
    await builtin_berth(['close']);
    expect(record_read()['source']).toEqual({ repository: git('rev-parse', '--show-toplevel'), commit, dirty: false });
    writeFileSync(join(repo, 'train.py'), 'print(2)\n');
    expect(berthSource_read(repo)?.dirty).toBe(true);
  });
});

describe('berth close: processes still running', () => {
  const RUNNING = [{ pid: 412, command: 'python train.py', open: [] as string[] }, { pid: 418, command: 'vim notes.md', open: [] as string[] }];

  it('lists them with the files they hold open and asks; no closes nothing', async () => {
    mockProcesses.mockReturnValueOnce([{ ...RUNNING[0]!, open: [join(outgoing, 'results', 'seg.nii')] }, RUNNING[1]!]);
    mockConfirm.mockResolvedValueOnce(false);
    const result = await builtin_berth(['close']);
    expect(mockProcesses).toHaveBeenCalledWith(outgoing);
    expect(dataLines.slice(0, 4)).toEqual([
      'berth: close: 2 processes of yours still run in the berth:',
      `  PID  COMMAND          OPEN UNDER ${outgoing}`,
      `  412  python train.py  ${join(outgoing, 'results', 'seg.nii')}`,
      '  418  vim notes.md     -',
    ]);
    expect(mockConfirm).toHaveBeenCalledWith(`berth: close: return ${outgoing} while they run?`);
    expect(strip(result.rendered)).toBe('berth: close: nothing closed\n');
    expect(process.exitCode).toBe(1);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(berthState_read(anchors).lastClosedAt).toBeNull();
  });

  it('a question nobody can answer (a surface with its input closed) is a no, and says how to go on', async () => {
    mockProcesses.mockReturnValueOnce(RUNNING);
    mockConfirm.mockRejectedValueOnce(new Error('no input to answer the question: standard input is closed'));
    const result = await builtin_berth(['close']);
    expect(dataLines).toContain('berth: close: not answered (no input to answer the question: standard input is closed); --force returns the work while they run');
    expect(strip(result.rendered)).toBe('berth: close: nothing closed\n');
    expect(process.exitCode).toBe(1);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(berthState_read(anchors).lastClosedAt).toBeNull();
  });

  it('yes goes on', async () => {
    mockProcesses.mockReturnValueOnce([RUNNING[0]!]);
    expect((await builtin_berth(['close'])).status).toBe('ok');
    expect(mockConfirm).toHaveBeenCalledWith(`berth: close: return ${outgoing} while it runs?`);
    expect(mockUpload).toHaveBeenCalled();
  });

  it('--force answers yes: they are listed and nothing is asked', async () => {
    mockProcesses.mockReturnValueOnce(RUNNING);
    expect((await builtin_berth(['close', '--force'])).status).toBe('ok');
    expect(dataLines[0]).toBe('berth: close: 2 processes of yours still run in the berth:');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockUpload).toHaveBeenCalled();
  });

  it('asks nothing when none of yours runs', async () => {
    await builtin_berth(['close']);
    expect(mockConfirm).not.toHaveBeenCalled();
  });
});

describe('berth close: a changed input', () => {
  it('says what changed under an anchor with no node, records it, and goes on', async () => {
    anchors_stand(WEIGHTS, ATLAS);
    cubeFiles.set('/home/alice/uploads/weights/model.pt', 6);
    cubeFiles.set('/home/alice/uploads/weights/extra.pt', 1);
    cubeFiles.delete('/PUBLIC/atlas/w.bin');
    cubeFiles.set('/PUBLIC/atlas/v2.bin', 9);
    const result = await builtin_berth(['close']);
    expect(result.status).toBe('ok');
    expect(dataLines).toContain('berth: close: weights: changed in ChRIS since anchored: 1 file added, 1 file of another size; berth.json lists them');
    expect(dataLines).toContain('berth: close: atlas: changed in ChRIS since anchored: 1 file added, 1 file gone; berth.json lists them');
    const recorded = record_read()['anchors'] as Array<Record<string, unknown>>;
    expect(recorded[0]?.['changes']).toEqual({ added: ['extra.pt'], removed: [], resized: [{ name: 'model.pt', anchored: 5, atClose: 6 }], unreadable: null });
    expect(recorded[1]?.['changes']).toEqual({ added: ['v2.bin'], removed: ['w.bin'], resized: [], unreadable: null });
    expect(mockFeedCreate).toHaveBeenCalled();
  });

  it('says nothing for an anchor that did not change, and records that it was compared', async () => {
    anchors_stand(WEIGHTS);
    await builtin_berth(['close']);
    expect(dataLines.some((line: string): boolean => line.includes('changed in ChRIS'))).toBe(false);
    expect((record_read()['anchors'] as Array<Record<string, unknown>>)[0]?.['changes']).toEqual({ added: [], removed: [], resized: [], unreadable: null });
  });

  it('a path that is gone is every file gone; a path that cannot be read is said and recorded', async () => {
    anchors_stand(WEIGHTS);
    cubeFiles.clear();
    cubeFiles.set('/home/alice/uploads/notes.txt', 1);
    await builtin_berth(['close']);
    expect((record_read()['anchors'] as Array<Record<string, unknown>>)[0]?.['changes']).toEqual({ added: [], removed: ['model.pt'], resized: [], unreadable: null });

    cubeFiles.clear();
    jest.clearAllMocks();
    dataLines.length = 0;
    await builtin_berth(['close']);
    expect(dataLines).toContain('berth: close: weights: cannot compare with ChRIS: cannot list /home/alice/uploads; berth.json lists them');
    expect((record_read()['anchors'] as Array<Record<string, unknown>>)[0]?.['changes']).toEqual({ added: [], removed: [], resized: [], unreadable: 'cannot list /home/alice/uploads' });
  });

  it('a folder listed only in part is not compared: it is said and recorded, never read as files gone', async () => {
    anchors_stand(WEIGHTS);
    cubeCut.set('/home/alice/uploads/weights', 'Cannot list page 2: CUBE answered 500');
    await builtin_berth(['close']);
    const unreadable: string = 'cannot list /home/alice/uploads/weights whole: Cannot list page 2: CUBE answered 500';
    expect(dataLines).toContain(`berth: close: weights: cannot compare with ChRIS: ${unreadable}; berth.json lists them`);
    expect((record_read()['anchors'] as Array<Record<string, unknown>>)[0]?.['changes']).toEqual({ added: [], removed: [], resized: [], unreadable });
  });

  it('does not compare an anchor under a finished node', async () => {
    anchors_stand(SUB01);
    await builtin_berth(['close']);
    expect((record_read()['anchors'] as Array<Record<string, unknown>>)[0]?.['changes']).toBeNull();
  });

  it('compares by name and size', () => {
    expect(anchorChanges_compare([{ name: 'a', size: 1 }, { name: 'b', size: 2 }], [{ name: 'b', size: 3 }, { name: 'c', size: 1 }]))
      .toEqual({ added: ['c'], removed: ['a'], resized: [{ name: 'b', anchored: 2, atClose: 3 }], unreadable: null });
  });
});

describe('berth close: when it cannot attach, and the last close', () => {
  it('an attach that fails keeps the upload and says uploaded, not attached, with CUBE\'s reason', async () => {
    anchors_stand(SUB01);
    mockPluginRun.mockImplementationOnce(async () => {
      errorStack.stack_push('error', 'Error running plugin instance | pl-dsdircopy is not registered to a compute resource');
      return null;
    });
    const result = await builtin_berth(['close']);
    const folder: string = folder_uploaded();
    expect(strip(result.rendered)).toBe(`berth: close: uploaded, not attached: Error running plugin instance | pl-dsdircopy is not registered to a compute resource\nberth: close: the work stays in ${folder}\n`);
    expect(process.exitCode).toBe(1);
    expect(uploaded.has(`${folder}/results/seg.nii`)).toBe(true);
    expect(record_read()['attached']).toBeNull();
    expect(berthState_read(anchors).lastClosedAt).toBeNull();
    expect(mockFollow).not.toHaveBeenCalled();
  });

  it('a new feed whose work cannot attach says the feed its root made', async () => {
    anchors_stand(WEIGHTS);
    mockPluginRun.mockResolvedValueOnce(null);
    const result = await builtin_berth(['close']);
    expect(strip(result.rendered)).toContain('berth: close: uploaded, not attached: CUBE made no pl-dsdircopy instance; the new feed 20 holds the anchored paths under pl-dircopy_100\n');
  });

  it('a feed CUBE does not make is not attached either', async () => {
    mockFeedCreate.mockResolvedValueOnce(null as never);
    const result = await builtin_berth(['close']);
    expect(strip(result.rendered)).toContain('berth: close: uploaded, not attached: CUBE made no feed\n');
  });

  it('an upload that fails attaches nothing', async () => {
    anchors_stand(SUB01);
    uploadFailures.add('seg.nii');
    const result = await builtin_berth(['close']);
    expect(strip(result.renderedErr)).toBe(`berth: close: 1 file did not reach ${folder_uploaded()}; nothing attached, and what did reach it stays there\n`);
    expect(mockPluginRun).not.toHaveBeenCalled();
    expect(berthState_read(anchors).lastClosedAt).toBeNull();
  });

  it('a close that attached sets lastClosedAt, which clear reads, and a second close is a second node', async () => {
    anchors_stand(SUB01);
    const before: number = Date.now();
    await builtin_berth(['close']);
    const closed: string | null = berthState_read(anchors).lastClosedAt;
    expect(closed).not.toBeNull();
    expect(Date.parse(closed ?? '')).toBeGreaterThanOrEqual(before - 1000);
    // Nothing written after the close counts as unclosed: clear asks nothing.
    expect((await builtin_berth(['clear'])).status).toBe('ok');
    expect(mockConfirm).not.toHaveBeenCalled();

    writeFileSync(join(outgoing, 'again.txt'), 'again');
    anchors_stand(SUB01);
    await builtin_berth(['close']);
    expect(mockPluginRun).toHaveBeenCalledTimes(2);
    const folders: string[] = mockUpload.mock.calls.map((call) => call[1] as string);
    expect(new Set(folders).size).toBe(2);
    expect(folders.every((folder: string): boolean => FOLDER.test(folder) && posix.dirname(folder) === '/home/alice/berth')).toBe(true);
  });
});

describe('berth close, then berth clear: what the close returned', () => {
  /**
   * The SHA-256 of some text, as the state records it.
   *
   * @param text - The text.
   * @returns The hash in hex.
   */
  const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

  /**
   * The names the state records as closed, in order.
   *
   * @returns The names.
   */
  const closedNames = (): string[] => (berthState_read(anchors).closed ?? []).map((file: { name: string }): string => file.name).sort();

  /**
   * Clears with the question answered no, and checks that nothing went.
   *
   * @param count - How many files the question names.
   */
  async function clear_decline(count: number): Promise<void> {
    mockConfirm.mockResolvedValueOnce(false);
    const declined = await builtin_berth(['clear']);
    expect(mockConfirm).toHaveBeenCalledWith(`berth: clear: ${outgoing} holds ${count} ${count === 1 ? 'file' : 'files'} not yet closed; remove them and every anchor?`);
    expect(strip(declined.rendered)).toBe('berth: clear: nothing removed\n');
    expect(process.exitCode).toBe(1);
    expect(berthState_read(anchors).anchors).toHaveLength(1);
  }

  it('an unchanged, fully uploaded folder clears with no question: each file and the record are closed', async () => {
    anchors_stand(SUB01);
    await builtin_berth(['close']);
    const record: string = readFileSync(join(outgoing, 'berth.json'), 'utf8');
    const closed = [...(berthState_read(anchors).closed ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    expect(closed).toEqual([
      { name: 'berth.json', size: Buffer.byteLength(record), sha256: sha(record) },
      { name: 'notes.md', size: 5, sha256: sha('notes') },
      { name: 'results/seg.nii', size: 7, sha256: sha('SEGMENT') },
    ]);
    expect(dataLines.some((line: string): boolean => line.includes('not recorded as closed'))).toBe(false);
    expect((await builtin_berth(['clear'])).status).toBe('ok');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(readdirSync(outgoing)).toEqual([]);
  });

  it('a file written during the upload is asked about; declined, it and every anchor stay', async () => {
    anchors_stand(SUB01);
    uploadAfter = (local: string): void => {
      if (basename(local) === 'results') writeFileSync(join(outgoing, 'results', 'late.nii'), 'LATE');
    };
    await builtin_berth(['close']);
    expect(dataLines).toContain(`berth: close: ${folder_uploaded()} lists 2 of the 2 expected; 1 file appeared during the upload; 1 file not recorded as closed, so berth clear will ask about them`);
    expect(closedNames()).toEqual(['berth.json', 'notes.md', 'results/seg.nii']);
    await clear_decline(1);
    expect(readFileSync(join(outgoing, 'results', 'late.nii'), 'utf8')).toBe('LATE');
  });

  it('a file changed during the upload, to bytes of the same size, is said as changed and asked about', async () => {
    anchors_stand(SUB01);
    uploadAfter = (local: string): void => {
      if (basename(local) === 'notes.md') writeFileSync(join(outgoing, 'notes.md'), 'NOTES');
    };
    await builtin_berth(['close']);
    expect(dataLines).toContain(`berth: close: ${folder_uploaded()} lists 2 of the 2 expected; 1 file changed during the upload; 1 file not recorded as closed, so berth clear will ask about them`);
    expect(closedNames()).toEqual(['berth.json', 'results/seg.nii']);
    await clear_decline(1);
    expect(readFileSync(join(outgoing, 'notes.md'), 'utf8')).toBe('NOTES');
  });

  it('a file deleted before its upload and put back after is not listed by CUBE, and is not closed', async () => {
    anchors_stand(SUB01);
    const aside: string = join(root, 'seg.aside');
    uploadAfter = (local: string): void => {
      if (basename(local) === 'notes.md') renameSync(join(outgoing, 'results', 'seg.nii'), aside);
      if (basename(local) === 'results') renameSync(aside, join(outgoing, 'results', 'seg.nii'));
    };
    await builtin_berth(['close']);
    expect(uploaded.has(`${folder_uploaded()}/results/seg.nii`)).toBe(false);
    expect(dataLines).toContain(`berth: close: ${folder_uploaded()} lists 1 of the 2 expected; 1 file not recorded as closed, so berth clear will ask about them`);
    expect(closedNames()).toEqual(['berth.json', 'notes.md']);
    await clear_decline(1);
    expect(readFileSync(join(outgoing, 'results', 'seg.nii'), 'utf8')).toBe('SEGMENT');
  });

  it('a file replaced after the close with an older time, and a new file with an older time, are asked about', async () => {
    anchors_stand(SUB01);
    await builtin_berth(['close']);
    const yearAgo: Date = new Date(Date.now() - 365 * 24 * 3600 * 1000);
    writeFileSync(join(outgoing, 'notes.md'), 'NOTEZ');
    utimesSync(join(outgoing, 'notes.md'), yearAgo, yearAgo);
    writeFileSync(join(outgoing, 'old.txt'), 'old');
    utimesSync(join(outgoing, 'old.txt'), yearAgo, yearAgo);
    await clear_decline(2);
    expect(readFileSync(join(outgoing, 'notes.md'), 'utf8')).toBe('NOTEZ');
    expect(readFileSync(join(outgoing, 'old.txt'), 'utf8')).toBe('old');
  });

  it('refuses a close whose outgoing folder holds a FIFO, naming it, before anything is written or uploaded', async () => {
    anchors_stand(SUB01);
    execFileSync('mkfifo', [join(outgoing, 'results', 'pipe')]);
    const result = await builtin_berth(['close']);
    expect(strip(result.renderedErr)).toBe(`berth: close: an entry that cannot be uploaded (a FIFO, a socket or a device): ${join(outgoing, 'results', 'pipe')}; move or remove them first\n`);
    expect(process.exitCode).toBe(1);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(existsSync(join(outgoing, 'berth.json'))).toBe(false);
    expect(berthState_read(anchors).lastClosedAt).toBeNull();
  });

  it('a clear consumes the receipt: the same name and bytes written after it are asked about until the next close', async () => {
    anchors_stand(SUB01);
    await builtin_berth(['close']);
    expect((await builtin_berth(['clear'])).status).toBe('ok');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(berthState_read(anchors).closed).toEqual([]);
    writeFileSync(join(outgoing, 'notes.md'), 'notes');
    mockConfirm.mockResolvedValueOnce(false);
    await builtin_berth(['clear']);
    expect(mockConfirm).toHaveBeenCalledWith(`berth: clear: ${outgoing} holds 1 file not yet closed; remove them and every anchor?`);
    expect(readFileSync(join(outgoing, 'notes.md'), 'utf8')).toBe('notes');
  });

  it('refuses a close whose record path is a FIFO, naming it, before anything is written or uploaded', async () => {
    anchors_stand(SUB01);
    execFileSync('mkfifo', [join(outgoing, 'berth.json')]);
    const result = await builtin_berth(['close']);
    expect(strip(result.renderedErr)).toBe(`berth: close: ${join(outgoing, 'berth.json')} is not a regular file, and the close writes its record there; move or remove it first\n`);
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('refuses a close whose work holds a folder it cannot look inside, its name escaped', async () => {
    anchors_stand(SUB01);
    mkdirSync(Buffer.concat([Buffer.from(outgoing), Buffer.from('/run-'), Buffer.from([0xfe])]));
    const result = await builtin_berth(['close']);
    expect(strip(result.renderedErr)).toBe(`berth: close: a folder close cannot look inside (its name is not UTF-8 text, or it cannot be read): ${outgoing}/run-\\xfe; rename or remove them first\n`);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(existsSync(join(outgoing, 'berth.json'))).toBe(false);
  });

  it('refuses a FIFO behind a folder link at the top of the work, which the upload follows; its name escaped', async () => {
    anchors_stand(SUB01);
    const outside: string = join(root, 'outside');
    mkdirSync(join(outside, 'deep'), { recursive: true });
    execFileSync('mkfifo', [join(outside, 'deep', 'pipe')]);
    symlinkSync(outside, Buffer.concat([Buffer.from(outgoing), Buffer.from('/data-'), Buffer.from([0xff])]));
    const result = await builtin_berth(['close']);
    expect(strip(result.renderedErr)).toBe(`berth: close: an entry that cannot be uploaded (a FIFO, a socket or a device): ${outgoing}/data-\\xff/deep/pipe; move or remove them first\n`);
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('a healthy folder link at the top of the work still closes', async () => {
    anchors_stand(SUB01);
    const outside: string = join(root, 'outside');
    mkdirSync(join(outside, 'deep'), { recursive: true });
    writeFileSync(join(outside, 'deep', 'w.bin'), 'W');
    symlinkSync(outside, join(outgoing, 'data'));
    expect((await builtin_berth(['close'])).status).toBe('ok');
    expect(uploaded.has(`${folder_uploaded()}/data/deep/w.bin`)).toBe(true);
  });

  it('a file renamed during the upload is said as one to ask about, not two', async () => {
    anchors_stand(SUB01);
    rmSync(join(outgoing, 'results'), { recursive: true });
    rmSync(join(outgoing, 'notes.md'));
    writeFileSync(join(outgoing, 'a.txt'), 'A');
    uploadAfter = (local: string): void => {
      if (basename(local) === 'a.txt') renameSync(join(outgoing, 'a.txt'), join(outgoing, 'b.txt'));
    };
    await builtin_berth(['close']);
    expect(dataLines).toContain(`berth: close: ${folder_uploaded()} lists 1 of the 1 expected; 1 file appeared during the upload; 1 file not recorded as closed, so berth clear will ask about them`);
  });

  it('a clear that cannot remove a file keeps its record, and retires the records of what it removed', async () => {
    // As root every folder can be written.
    if (process.getuid?.() === 0) return;
    anchors_stand(SUB01);
    await builtin_berth(['close']);
    chmodSync(outgoing, 0o555);
    const result = await builtin_berth(['clear']);
    chmodSync(outgoing, 0o755);
    expect(dataLines).toContain(`berth: clear: could not remove ${join(outgoing, 'notes.md')} (EACCES)`);
    expect(process.exitCode).toBe(1);
    expect(result.status).toBe('ok');
    expect(closedNames()).toEqual(['berth.json', 'notes.md']);
    expect(existsSync(join(outgoing, 'results', 'seg.nii'))).toBe(false);
    expect((await builtin_berth(['clear'])).status).toBe('ok');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(readdirSync(outgoing)).toEqual([]);
    expect(berthState_read(anchors).closed).toEqual([]);
  });

  it('a removal stopped part way retires the records of what went and keeps the record of what could not go', async () => {
    // As root every folder can be searched.
    if (process.getuid?.() === 0) return;
    anchors_stand(SUB01);
    await builtin_berth(['close']);
    chmodSync(join(outgoing, 'results'), 0o444);
    const result = await builtin_berth(['clear']);
    chmodSync(join(outgoing, 'results'), 0o755);
    expect(result.status).toBe('ok');
    expect(process.exitCode).toBe(1);
    expect(dataLines).toContain(`berth: clear: could not remove ${join(outgoing, 'results', 'seg.nii')} (EACCES)`);
    expect(existsSync(join(outgoing, 'notes.md'))).toBe(false);
    expect(closedNames()).toEqual(['results/seg.nii']);
  });

  it('refuses a close whose folder link at the top cannot be listed, naming it', async () => {
    // As root every folder can be listed.
    if (process.getuid?.() === 0) return;
    anchors_stand(SUB01);
    const outside: string = join(root, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(outgoing, 'data'));
    chmodSync(outside, 0o000);
    const result = await builtin_berth(['close']);
    chmodSync(outside, 0o755);
    expect(strip(result.renderedErr)).toBe(`berth: close: a folder close cannot look inside (its name is not UTF-8 text, or it cannot be read): ${join(outgoing, 'data')}; rename or remove them first\n`);
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('an outgoing folder it cannot read after the upload closes nothing and leaves what clear will ask about unknown', async () => {
    // As root every folder can be read.
    if (process.getuid?.() === 0) return;
    anchors_stand(SUB01);
    uploadAfter = (local: string): void => {
      if (basename(local) === 'results') chmodSync(outgoing, 0o000);
    };
    mockPluginRun.mockImplementationOnce(async () => {
      chmodSync(outgoing, 0o755);
      return { id: instanceNext++, plugin_name: 'pl-dsdircopy', feed_id: 5 };
    });
    expect((await builtin_berth(['close'])).status).toBe('ok');
    expect(dataLines).toContain(`berth: close: cannot read ${outgoing} (EACCES) after the upload; nothing is recorded as closed, and what berth clear will ask about is not known`);
    expect(dataLines.some((line: string): boolean => line.includes('nothing to ask about'))).toBe(false);
    expect(closedNames()).toEqual(['berth.json']);
  });

  it('the record edited after the close is asked about', async () => {
    anchors_stand(SUB01);
    await builtin_berth(['close']);
    writeFileSync(join(outgoing, 'berth.json'), `${readFileSync(join(outgoing, 'berth.json'), 'utf8')} `);
    await clear_decline(1);
    expect(readFileSync(join(outgoing, 'berth.json'), 'utf8')).toMatch(/ $/);
  });

  it('an upload CUBE cannot list closes nothing but the record, and says the counts', async () => {
    anchors_stand(SUB01);
    berthListRefused = true;
    expect((await builtin_berth(['close'])).status).toBe('ok');
    const folder: string = folder_uploaded();
    expect(dataLines).toContain(`berth: close: cannot list ${folder} to check the upload (cannot list ${folder}): 2 expected, none listed; 2 files not recorded as closed, so berth clear will ask about them`);
    expect(closedNames()).toEqual(['berth.json']);
    await clear_decline(2);
  });

  it('a close that does not attach, or whose upload fails, leaves the closed files as they were', async () => {
    anchors_stand(SUB01);
    await builtin_berth(['close']);
    const first = berthState_read(anchors).closed;
    writeFileSync(join(outgoing, 'again.txt'), 'again');
    mockPluginRun.mockResolvedValueOnce(null);
    await builtin_berth(['close']);
    expect(strip(dataLines.join('\n'))).not.toContain('not recorded');
    expect(berthState_read(anchors).closed).toEqual(first);
    uploadFailures.add('again.txt');
    await builtin_berth(['close']);
    expect(berthState_read(anchors).closed).toEqual(first);
  });

  it('a file that cannot be read at the close fails the upload, and nothing is recorded closed', async () => {
    // As root every file can be read.
    if (process.getuid?.() === 0) return;
    anchors_stand(SUB01);
    chmodSync(join(outgoing, 'notes.md'), 0o000);
    const result = await builtin_berth(['close']);
    expect(strip(result.renderedErr)).toBe(`berth: close: 1 file did not reach ${folder_uploaded()}; nothing attached, and what did reach it stays there\n`);
    expect(berthState_read(anchors).closed).toEqual([]);
    chmodSync(join(outgoing, 'notes.md'), 0o644);
    await clear_decline(3);
  });

  it('a link to a file is closed through it; a link to a folder never is, and clear removes the link, not the folder', async () => {
    anchors_stand(SUB01);
    const outside: string = join(root, 'outside');
    mkdirSync(join(outside, 'dir'), { recursive: true });
    writeFileSync(join(outside, 'w.bin'), 'WEIGHT');
    writeFileSync(join(outside, 'dir', 'x.txt'), 'X');
    symlinkSync(join(outside, 'w.bin'), join(outgoing, 'w.link'));
    symlinkSync(join(outside, 'dir'), join(outgoing, 'd.link'));
    await builtin_berth(['close']);
    expect(closedNames()).toEqual(['berth.json', 'notes.md', 'results/seg.nii', 'w.link']);
    expect((await builtin_berth(['clear'])).status).toBe('ok');
    expect(mockConfirm).toHaveBeenCalledWith(`berth: clear: ${outgoing} holds 1 file not yet closed; remove them and every anchor?`);
    expect(readdirSync(outgoing)).toEqual([]);
    expect(readFileSync(join(outside, 'dir', 'x.txt'), 'utf8')).toBe('X');
    expect(readFileSync(join(outside, 'w.bin'), 'utf8')).toBe('WEIGHT');
  });
});
