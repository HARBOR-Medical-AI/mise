/**
 * Pipeline package store tests: durable restore, lookup, the sweep's
 * fetch-only-unseen behavior, and the store following the identity
 * connected (its key, its readers, and fills begun before a change).
 *
 * Each test loads the store afresh, with a fresh identity epoch: before any
 * change of identity, who is connected is the saved login the connection
 * was initialised with (`savedLogin_name`).
 */
import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import { readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

const context_getSingle = jest.fn(async () => ({ user: 'mallory', URL: 'http://elsewhere.test/api/v1/' }));
const pipelines_list = jest.fn();
const pipeline_get = jest.fn();
const client_get = jest.fn(async () => ({}));
const savedLogin_name = jest.fn(async (): Promise<string | null> => CHRIS);
const pipelineManifestForPipeline_get = jest.fn();

jest.mock('../src/context/index', () => ({ context_getSingle }));
jest.mock('../src/pipelines/manifest', () => ({ pipelineManifestForPipeline_get }));
jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin'),
  pipelines_list,
  pipeline_get,
  chrisConnection: { client_get, savedLogin_name },
}));

type Store = typeof import('../src/pipelines/packages');
type Cumin = typeof import('@fnndsc/cumin');
type Diagram = typeof import('../src/pipelines/diagram');
type Share = typeof import('../src/vfs/providers/share');

/** The CUBE every identity here is on. */
const URL: string = 'http://cube.test/api/v1/';
const CHRIS: string = `chris@${URL}`;
const BOB: string = `bob@${URL}`;

const MANIFEST = {
  pipelineID: 7,
  name: 'brainy',
  rootIDs: [1],
  nodes: [{ pipingID: 1, title: 'root', pluginName: 'pl-dircopy', pluginVersion: '1.0',
    parentID: null, computeResourceName: 'host',
    parameterDefaults: [
      { name: 'label', value: 'x' },
      { name: 'plugininstances', value: '2,3' },
    ] }],
};

/** A package as the store keeps it. */
function package_make(id: number, name: string): Record<string, unknown> {
  return { id, name, manifest: { ...MANIFEST, pipelineID: id, name } };
}

let store: Store;
let cumin: Cumin;
let diagram: Diagram;
let share: Share;
let root: string;

/**
 * Writes an identity's durable file.
 *
 * @param identity - Whose file.
 * @param entries - Its packages.
 */
function file_write(identity: string, entries: unknown[]): void {
  writeFileSync(store.pipelinePackagesPath_get(identity, root), JSON.stringify({
    schema: 2, identity, savedAt: 'now', packages: entries,
  }));
}

/** @returns The ids of every package saved in an identity's file. */
async function savedIds_read(identity: string): Promise<number[]> {
  const saved = JSON.parse(await readFile(store.pipelinePackagesPath_get(identity, root), 'utf8'));
  return saved.packages.map((entry: { id: number }) => entry.id).sort();
}

/** A promise held open until released. */
function hold_make(): { held: Promise<void>; release: () => void } {
  let release: () => void = (): void => undefined;
  const held: Promise<void> = new Promise<void>((resolve: () => void): void => { release = resolve; });
  return { held, release };
}

beforeEach(() => {
  jest.clearAllMocks();
  savedLogin_name.mockResolvedValue(CHRIS);
  pipelines_list.mockResolvedValue({ ok: true, value: [] });
  pipeline_get.mockResolvedValue({});
  pipelineManifestForPipeline_get.mockImplementation(async (record: { id: number; name: string }) => (
    { ok: true, value: { ...MANIFEST, pipelineID: record.id, name: record.name } }
  ));
  root = mkdtempSync(join(tmpdir(), 'pkg-'));
  jest.isolateModules(() => {
    store = require('../src/pipelines/packages') as Store;
    cumin = require('@fnndsc/cumin') as Cumin;
    diagram = require('../src/pipelines/diagram') as Diagram;
    share = require('../src/vfs/providers/share') as Share;
  });
});

describe('pipeline package store', () => {
  it('restores a durable file and finds packages by name, slug, and id', async () => {
    file_write(CHRIS, [
      { ...package_make(7, 'brainy'), slug: 'brainy_x1', authors: 'a' },
      { id: 9, name: 'broken (no manifest)' },
    ]);
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all().map((p) => p.id)).toEqual([7]);
    expect(store.pipelinePackage_find('brainy')?.id).toBe(7);
    expect(store.pipelinePackage_find('brainy_x1')?.id).toBe(7);
    expect(store.pipelinePackage_find('7')?.id).toBe(7);
    expect(store.pipelinePackage_find('unknown')).toBeNull();
  });

  it('sweeps only unseen pipelines and persists the grown store', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    pipelines_list.mockResolvedValue({ ok: true, value: [
      { id: 7, name: 'brainy' },
      { id: 8, name: 'newcomer', authors: 'b' },
    ] });

    await store.pipelinePackages_sweep(root);

    expect(pipeline_get).toHaveBeenCalledTimes(1);
    expect(pipeline_get).toHaveBeenCalledWith(expect.anything(), 8);
    expect(store.pipelinePackage_find('newcomer')?.id).toBe(8);
    expect(await savedIds_read(CHRIS)).toEqual([7, 8]);
    expect(store.pipelinePackages_all().map((p) => p.name)).toEqual(['brainy', 'newcomer']);
  });

  it('serves a diagram straight from the package store, wire-free', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    await store.pipelinePackages_restore(root);
    const result = await diagram.pipelineDiagram_get('brainy');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.pipelineID).toBe(7);
      expect(result.value.rootIDs).toEqual([1]);
      expect(result.value.nodes[0]).toMatchObject({
        id: 1,
        pluginName: 'pl-dircopy',
        parentID: null,
        joinParentIDs: [2, 3],
        arguments: [
          { name: 'label', value: 'x' },
          { name: 'plugininstances', value: '2,3' },
        ],
      });
    }
  });
});

describe('the store is keyed by who is authenticated', () => {
  it('restores, on a cold start, the saved login of the connection and not the selected context', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    file_write(`mallory@http://elsewhere.test/api/v1/`, [package_make(66, 'mallorys')]);
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all().map((p) => p.id)).toEqual([7]);
  });

  it('restores nothing and saves nothing on a cold start with no saved token', async () => {
    savedLogin_name.mockResolvedValue(null);
    file_write(CHRIS, [package_make(7, 'brainy')]);
    pipelines_list.mockResolvedValue({ ok: true, value: [{ id: 8, name: 'newcomer' }] });
    await store.pipelinePackages_sweep(root);
    expect(store.pipelinePackages_all()).toEqual([]);
    expect(pipelines_list).not.toHaveBeenCalled();
  });

  it('asks again for the saved login after a cold lookup found nobody', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    savedLogin_name.mockResolvedValueOnce(null);
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all()).toEqual([]);
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all().map((p) => p.id)).toEqual([7]);
    expect(savedLogin_name).toHaveBeenCalledTimes(2);
  });

  it('keeps its key for the epoch when another process moves the saved login', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    await store.pipelinePackages_restore(root);
    savedLogin_name.mockResolvedValue('mallory@http://elsewhere.test/api/v1/');
    pipelines_list.mockResolvedValue({ ok: true, value: [{ id: 8, name: 'newcomer' }] });
    await store.pipelinePackages_sweep(root);
    expect(await savedIds_read(CHRIS)).toEqual([7, 8]);
    expect(existsSync(store.pipelinePackagesPath_get('mallory@http://elsewhere.test/api/v1/', root))).toBe(false);
  });

  it('restores nothing, reads nothing and saves nothing after a completed logout', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    await store.pipelinePackages_restore(root);
    cumin.identityEpoch_raise(null);
    expect(store.pipelinePackage_find('brainy')).toBeNull();
    pipelines_list.mockResolvedValue({ ok: true, value: [{ id: 8, name: 'newcomer' }] });
    await store.pipelinePackages_sweep(root);
    expect(store.pipelinePackages_all()).toEqual([]);
    expect(pipelines_list).not.toHaveBeenCalled();
  });

  it('follows a login held for the session only, whatever the saved context still names', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    file_write(BOB, [package_make(8, 'bobs')]);
    cumin.identityEpoch_raise(BOB);
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all().map((p) => p.id)).toEqual([8]);
  });

  it('keeps two users of one CUBE in files of their own', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    file_write(BOB, [package_make(8, 'bobs')]);
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all().map((p) => p.id)).toEqual([7]);
    cumin.identityEpoch_raise(BOB);
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all().map((p) => p.id)).toEqual([8]);
  });
});

describe('the store is read only by its own identity', () => {
  it('answers nothing to work done as another user, and its own identity after', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    await store.pipelinePackages_restore(root);
    const elevated = await cumin.identityElevated_run({}, async () => {
      await store.pipelinePackages_restore(root);
      return { found: store.pipelinePackage_find('brainy'), all: store.pipelinePackages_all() };
    });
    expect(elevated).toEqual({ found: null, all: [] });
    expect(store.pipelinePackage_find('brainy')?.id).toBe(7);
  });
});

describe('an identity with no file of its own', () => {
  it('is swept once by an ordinary listing, and a file kept under the CUBE alone is never restored', async () => {
    const cacheHome: string | undefined = process.env['XDG_CACHE_HOME'];
    process.env['XDG_CACHE_HOME'] = root;
    try {
      const legacyRoot: string = join(root, 'chell', 'pipelines');
      require('fs').mkdirSync(legacyRoot, { recursive: true });
      writeFileSync(join(legacyRoot, `packages-${require('crypto').createHash('sha256').update(URL).digest('hex').slice(0, 16)}-v1.json`),
        JSON.stringify({ schema: 1, savedAt: 'then', packages: [package_make(99, 'legacy')] }));
      pipelines_list.mockResolvedValue({ ok: true, value: [{ id: 7, name: 'brainy' }] });
      const provider = new share.ShareVfsProvider();
      const listed = await provider.list('/usr/share/packages');
      expect(listed.ok && listed.value.map((item) => item.name)).toEqual(['brainy']);
      await provider.list('/usr/share/packages');
      expect(pipelines_list).toHaveBeenCalledTimes(1);
    } finally {
      if (cacheHome === undefined) delete process.env['XDG_CACHE_HOME'];
      else process.env['XDG_CACHE_HOME'] = cacheHome;
    }
  });
});

describe('a rebuild in place of a missing file', () => {
  it('is asked again by the next read when the registry could not be read, and recovers', async () => {
    pipelines_list.mockResolvedValueOnce({ ok: false });
    pipelines_list.mockResolvedValueOnce({ ok: true, value: [{ id: 7, name: 'brainy' }] });
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all()).toEqual([]);
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all().map((p) => p.id)).toEqual([7]);
    expect(pipelines_list).toHaveBeenCalledTimes(2);
  });

  it('is not asked again when the registry was read and is empty', async () => {
    await store.pipelinePackages_restore(root);
    await store.pipelinePackages_restore(root);
    expect(store.pipelinePackages_all()).toEqual([]);
    expect(pipelines_list).toHaveBeenCalledTimes(1);
    expect(await savedIds_read(CHRIS)).toEqual([]);
  });

  it('is the one pass of a cold sweep: the registry is asked once', async () => {
    pipelines_list.mockResolvedValue({ ok: true, value: [{ id: 7, name: 'brainy' }] });
    await store.pipelinePackages_sweep(root);
    expect(pipelines_list).toHaveBeenCalledTimes(1);
    expect(await savedIds_read(CHRIS)).toEqual([7]);
  });
});

describe('fills begun before a change of identity', () => {
  it('keeps nothing of a sweep whose manifest is held across the change', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    await store.pipelinePackages_restore(root);
    const { held, release } = hold_make();
    pipelines_list.mockResolvedValue({ ok: true, value: [{ id: 7, name: 'brainy' }, { id: 8, name: 'chris-only' }] });
    pipelineManifestForPipeline_get.mockImplementationOnce(async () => { await held; return { ok: true, value: MANIFEST }; });
    const sweeping: Promise<void> = store.pipelinePackages_sweep(root);
    await new Promise((resolve) => setImmediate(resolve));
    cumin.identityEpoch_raise(BOB);
    file_write(BOB, [package_make(5, 'bobs')]);
    await store.pipelinePackages_restore(root);
    release();
    await sweeping;
    expect(store.pipelinePackages_all().map((p) => p.id)).toEqual([5]);
    expect(await savedIds_read(CHRIS)).toEqual([7]);
    expect(await savedIds_read(BOB)).toEqual([5]);
  });

  it('fills nothing from a restore whose key lookup is held across the change', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    file_write(BOB, [package_make(8, 'bobs')]);
    const { held, release } = hold_make();
    savedLogin_name.mockImplementationOnce(async () => { await held; return CHRIS; });
    const restoring: Promise<void> = store.pipelinePackages_restore(root);
    cumin.identityEpoch_raise(BOB);
    const bobs: Promise<void> = store.pipelinePackages_restore(root);
    release();
    await Promise.all([restoring, bobs]);
    expect(store.pipelinePackages_all().map((p) => p.id)).toEqual([8]);
  });

  it('fills nothing from a restore in flight inside a scope across the change', async () => {
    file_write(CHRIS, [package_make(7, 'brainy')]);
    cumin.identityEpoch_raise(CHRIS);
    const restoring: Promise<void> = cumin.identityScope_run(() => store.pipelinePackages_restore(root));
    cumin.identityEpoch_raise(BOB);
    await restoring;
    expect(store.pipelinePackages_all()).toEqual([]);
  });
});
