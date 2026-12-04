/**
 * @file A kept thing's spec and state are one document: a declaration is one
 * write, a refused write leaves the pair as it was, every writer of a record
 * carries the spec forward, and a folder kept before the spec moved in is
 * settled once, by the name it is enumerated under, its legacy `spec.yaml`
 * removed only when the document holds its exact bytes on disk.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClusterStore, type ClusterRecord } from '../src/cluster/state.js';
import { SPEC_DEFAULT, specYaml_render } from '../src/cluster/spec.js';
import { VmStore, type VmRecord } from '../src/vm/state.js';
import { keptFolders_settle, type SettleReport } from '../src/kept/specStore.js';
import { NetStore } from '../src/net/state.js';
import { keptStores_settle, stratusBackend_make } from '../src/backend.js';
import { FakeDriver, fakeCloud_sample } from '../src/cloud/fake/driver.js';
import { vmSpecYaml_render, type VmSpec } from '../src/vm/spec.js';
import { vmDeclared_adopt, type VmKept } from '../src/vm/keep.js';

let root: string;

beforeEach(() => { root = fs.mkdtempSync(join(tmpdir(), 'stratus-doc-')); });
afterEach(() => {
  jest.restoreAllMocks();
  for (const name of fs.existsSync(root) ? fs.readdirSync(root, { recursive: true }) as string[] : []) {
    try { fs.chmodSync(join(root, name), 0o700); } catch { /* a file */ }
  }
  fs.rmSync(root, { recursive: true, force: true });
});

/** A VM's spec. */
const SPEC: VmSpec = { net: 'net-a', open: [80, 443], vcpu: 2, memory: 8, disk: 50, data: 50, dataBackup: 'none', os: 'ubuntu-26.04' } as unknown as VmSpec;

/** A cluster's first record. */
const cluster = (name: string): ClusterRecord => ({ name, created: '2026-01-01T00:00:00.000Z', region: 'us-ashburn-1', baseDomain: 'example.org', steps: {}, ids: {} });

/** The files of a kept folder, temporaries included. */
const files = (folder: string): string[] => fs.readdirSync(folder).sort();

describe('one document', () => {
  it('a declaration is one write: the spec rides in state.json, and no spec.yaml is made', () => {
    const vms: VmStore = new VmStore(join(root, 'vms'));
    vms.declare('web', SPEC, 'ca-toronto-1');
    expect(files(vms.folder_derive('web'))).toEqual(['state.json']);
    const saved: { spec?: string; declared?: string } = JSON.parse(fs.readFileSync(join(vms.folder_derive('web'), 'state.json'), 'utf-8'));
    expect(saved.spec).toBe(vmSpecYaml_render('web', SPEC));
    expect(vms.spec_read('web')).toEqual({ spec: expect.objectContaining({ vcpu: 2 }) });
    expect(vms.record_read('web')).not.toHaveProperty('spec');
  });

  it('a redeclaration whose write is refused leaves the document byte for byte, and no temporary', () => {
    const vms: VmStore = new VmStore(join(root, 'vms'));
    vms.declare('web', SPEC, 'ca-toronto-1');
    const folder: string = vms.folder_derive('web');
    const before: string = fs.readFileSync(join(folder, 'state.json'), 'utf-8');
    fs.chmodSync(folder, 0o500);
    expect(() => vms.declare('web', { ...SPEC, vcpu: 4 }, 'ca-toronto-1')).toThrow();
    expect(() => vms.declare('web', { ...SPEC, vcpu: 8 }, 'ca-toronto-1')).toThrow();
    fs.chmodSync(folder, 0o700);
    expect(fs.readFileSync(join(folder, 'state.json'), 'utf-8')).toBe(before);
    expect(files(folder)).toEqual(['state.json']);
  });

  it('every writer carries the spec forward: a record written whole (a leftover teardown) keeps it', () => {
    const clusters: ClusterStore = new ClusterStore(join(root, 'clusters'));
    clusters.create(cluster('harbor'), SPEC_DEFAULT);
    clusters.record_write({ ...cluster('harbor'), gone: '2026-02-01T00:00:00.000Z' });
    clusters.record_update('harbor', (record: ClusterRecord): void => { record.protected = false; });
    expect(clusters.spec_read('harbor')).toEqual({ text: specYaml_render(SPEC_DEFAULT), spec: SPEC_DEFAULT });
  });

  it('a cluster is made once, its auth/ folder with it, and a spec that does not parse keeps its text', () => {
    const clusters: ClusterStore = new ClusterStore(join(root, 'clusters'));
    clusters.create(cluster('harbor'), SPEC_DEFAULT);
    expect(() => clusters.create(cluster('harbor'), SPEC_DEFAULT)).toThrow('a cluster of that name is already kept');
    expect(fs.existsSync(join(clusters.folder_derive('harbor'), 'auth'))).toBe(true);
    const state: string = join(clusters.folder_derive('harbor'), 'state.json');
    fs.writeFileSync(state, JSON.stringify({ ...cluster('harbor'), spec: 'not a key value line\n' }));
    expect(clusters.spec_read('harbor')).toMatchObject({ text: 'not a key value line\n', spec: null, error: expect.any(String) });
  });

  it('a redeclared cluster changes its spec and its declared in one write', () => {
    const clusters: ClusterStore = new ClusterStore(join(root, 'clusters'));
    clusters.create(cluster('harbor'), SPEC_DEFAULT);
    const write = jest.spyOn(fs, 'renameSync');
    const record: ClusterRecord = clusters.spec_declare('harbor', { ...SPEC_DEFAULT, workers: { ...SPEC_DEFAULT.workers, count: 5 } }, '2026-03-01T00:00:00.000Z');
    expect(write).toHaveBeenCalledTimes(1);
    expect(record.declared).toBe('2026-03-01T00:00:00.000Z');
    expect(clusters.spec_read('harbor')?.spec).toMatchObject({ workers: { count: 5 } });
  });
});

describe('settling a folder kept before the spec moved in', () => {
  /** A legacy folder: state.json without a spec, spec.yaml beside it. */
  const legacy_make = (folder: string, record: object, spec: string): void => {
    fs.mkdirSync(join(root, folder), { recursive: true });
    fs.writeFileSync(join(root, folder, 'state.json'), JSON.stringify(record));
    fs.writeFileSync(join(root, folder, 'spec.yaml'), spec);
  };
  const SPEC_TEXT: string = vmSpecYaml_render('web', SPEC);

  it('folds the spec in and removes spec.yaml; the spec reads the same before and after, and a teardown keeps it', () => {
    legacy_make('web', { name: 'web', created: 'c', region: 'r', declared: 'd' }, SPEC_TEXT);
    const vms: VmStore = new VmStore(root);
    const before = vms.spec_read('web');
    expect(keptFolders_settle(new VmStore(root))).toEqual([{ folder: 'web', outcome: 'folded', detail: 'spec.yaml folded into state.json' }]);
    expect(files(join(root, 'web'))).toEqual(['state.json']);
    expect(vms.spec_read('web')).toEqual(before);
    vms.record_write({ name: 'web', created: 'c', region: 'r' } as VmRecord);
    expect(vms.spec_read('web')).toEqual(before);
    expect(keptFolders_settle(new VmStore(root))).toEqual([]);
  });

  it('settles each folder by its own name: a document naming another is reported and both kept', () => {
    legacy_make('web', { name: 'web', created: 'c', region: 'r' }, SPEC_TEXT);
    legacy_make('db', { name: 'web', created: 'c', region: 'r' }, 'other: spec\n');
    const reports: SettleReport[] = keptFolders_settle(new VmStore(root));
    expect(reports).toContainEqual({ folder: 'web', outcome: 'folded', detail: 'spec.yaml folded into state.json' });
    expect(reports).toContainEqual(expect.objectContaining({ folder: 'db', outcome: 'conflict' }));
    expect(files(join(root, 'db'))).toEqual(['spec.yaml', 'state.json']);
    expect(fs.readFileSync(join(root, 'db', 'spec.yaml'), 'utf-8')).toBe('other: spec\n');
  });

  it('never removes legacy bytes the document does not hold: a differing copy is reported and kept', () => {
    legacy_make('web', { name: 'web', created: 'c', region: 'r', spec: SPEC_TEXT }, 'a different: spec\n');
    expect(keptFolders_settle(new VmStore(root))).toEqual([expect.objectContaining({ folder: 'web', outcome: 'conflict' })]);
    expect(fs.readFileSync(join(root, 'web', 'spec.yaml'), 'utf-8')).toBe('a different: spec\n');
    // A restart finds the same conflict and changes nothing.
    expect(keptFolders_settle(new VmStore(root))).toEqual([expect.objectContaining({ folder: 'web', outcome: 'conflict' })]);
  });

  it('keeps spec.yaml when the fold\'s commit is not confirmed on disk, and clears it at the next start', () => {
    legacy_make('web', { name: 'web', created: 'c', region: 'r' }, SPEC_TEXT);
    const open = fs.openSync;
    const spy = jest.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode): number => {
      if (file === join(root, 'web')) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return open(file, flags, mode);
    }) as typeof fs.openSync);
    expect(keptFolders_settle(new VmStore(root))).toEqual([expect.objectContaining({ folder: 'web', outcome: 'unconfirmed' })]);
    expect(files(join(root, 'web'))).toEqual(['spec.yaml', 'state.json']);
    spy.mockRestore();
    expect(keptFolders_settle(new VmStore(root))).toEqual([{ folder: 'web', outcome: 'cleared', detail: 'spec.yaml folded into state.json' }]);
    expect(files(join(root, 'web'))).toEqual(['state.json']);
  });

  it('leaves both files as they were when the fold cannot be written (a full disk before the rename)', () => {
    legacy_make('web', { name: 'web', created: 'c', region: 'r' }, SPEC_TEXT);
    const before: string = fs.readFileSync(join(root, 'web', 'state.json'), 'utf-8');
    jest.spyOn(fs, 'fsyncSync').mockImplementation((): void => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); });
    expect(keptFolders_settle(new VmStore(root))).toEqual([expect.objectContaining({ folder: 'web', outcome: 'failed' })]);
    jest.restoreAllMocks();
    expect(fs.readFileSync(join(root, 'web', 'state.json'), 'utf-8')).toBe(before);
    expect(files(join(root, 'web'))).toEqual(['spec.yaml', 'state.json']);
    expect(keptFolders_settle(new VmStore(root))).toEqual([expect.objectContaining({ folder: 'web', outcome: 'folded' })]);
  });

  it('refuses, never quoting, a document that does not read as the store\'s record or names another', () => {
    legacy_make('web', { name: 'web', created: 'c', region: 42, token: 'hunter2-secret' }, SPEC_TEXT);
    legacy_make('db', { name: 'hunter2-secret', created: 'c', region: 'r' }, SPEC_TEXT);
    const reports: SettleReport[] = keptFolders_settle(new VmStore(root));
    expect(reports).toEqual(expect.arrayContaining([
      { folder: 'web', outcome: 'conflict', detail: expect.stringContaining('region') },
      { folder: 'db', outcome: 'conflict', detail: expect.stringContaining('names another') },
    ]));
    expect(JSON.stringify(reports)).not.toContain('hunter2');
    expect(files(join(root, 'web'))).toEqual(['spec.yaml', 'state.json']);
    expect(files(join(root, 'db'))).toEqual(['spec.yaml', 'state.json']);
  });

  it('settles a cluster folder to a document the cluster store reads, auth/ untouched', () => {
    const record: ClusterRecord = cluster('harbor');
    legacy_make('harbor', record, specYaml_render(SPEC_DEFAULT));
    fs.mkdirSync(join(root, 'harbor', 'auth'), { mode: 0o700 });
    const clusters: ClusterStore = new ClusterStore(root);
    expect(keptFolders_settle(clusters)).toEqual([{ folder: 'harbor', outcome: 'folded', detail: 'spec.yaml folded into state.json' }]);
    expect(clusters.record_read('harbor')).toEqual(record);
    expect(clusters.spec_read('harbor')).toEqual({ text: specYaml_render(SPEC_DEFAULT), spec: SPEC_DEFAULT });
    expect(files(join(root, 'harbor'))).toEqual(['auth', 'state.json']);
  });

  it('leaves a folder already holding its spec in state.json byte for byte, and a cluster beside it is folded', () => {
    fs.mkdirSync(join(root, 'vms', 'store'), { recursive: true });
    const folded: string = JSON.stringify({ name: 'store', created: 'c', region: 'r', declared: 'd', protected: true, spec: SPEC_TEXT }, null, 2);
    fs.writeFileSync(join(root, 'vms', 'store', 'state.json'), folded);
    const vms: VmStore = new VmStore(join(root, 'vms'));
    const before = vms.spec_read('store');
    expect(keptFolders_settle(vms)).toEqual([]);
    expect(keptFolders_settle(vms)).toEqual([]);
    expect(fs.readFileSync(join(root, 'vms', 'store', 'state.json'), 'utf-8')).toBe(folded);
    expect(vms.spec_read('store')).toEqual(before);
  });

  it('reports a document that does not read, and touches nothing', () => {
    legacy_make('web', {}, SPEC_TEXT);
    fs.writeFileSync(join(root, 'web', 'state.json'), '{"name": "we');
    expect(keptFolders_settle(new VmStore(root))).toEqual([expect.objectContaining({ folder: 'web', outcome: 'conflict' })]);
    expect(fs.readFileSync(join(root, 'web', 'state.json'), 'utf-8')).toBe('{"name": "we');
  });
  it('refuses a legacy spec.yaml whose bytes are not UTF-8 text, both files kept byte for byte', () => {
    legacy_make('web', { name: 'web', created: 'c', region: 'r' }, '');
    const bytes: Buffer = Buffer.concat([Buffer.from('os: ubuntu\nnote: '), Buffer.from([0xff, 0xfe, 0x80]), Buffer.from('\n')]);
    fs.writeFileSync(join(root, 'web', 'spec.yaml'), bytes);
    const state: string = fs.readFileSync(join(root, 'web', 'state.json'), 'utf-8');
    expect(keptFolders_settle(new VmStore(root))).toEqual([{ folder: 'web', outcome: 'conflict', detail: 'spec.yaml is not UTF-8 text; both kept as they are' }]);
    expect(fs.readFileSync(join(root, 'web', 'spec.yaml')).equals(bytes)).toBe(true);
    expect(fs.readFileSync(join(root, 'web', 'state.json'), 'utf-8')).toBe(state);
  });

  it('a redeclaration retires a legacy spec.yaml once its write is confirmed, so the settle finds nothing to refuse', () => {
    legacy_make('web', { name: 'web', created: 'c', region: 'r' }, 'stale: spec\n');
    const vms: VmStore = new VmStore(root);
    vms.declare('web', SPEC, 'r');
    expect(files(join(root, 'web'))).toEqual(['state.json']);
    expect(keptFolders_settle(vms)).toEqual([]);
    const record: ClusterRecord = cluster('harbor');
    legacy_make('harbor', record, 'stale: spec\n');
    const clusters: ClusterStore = new ClusterStore(root);
    clusters.spec_declare('harbor', SPEC_DEFAULT);
    expect(files(join(root, 'harbor'))).toEqual(['state.json']);
    expect(clusters.spec_read('harbor')).toEqual({ text: specYaml_render(SPEC_DEFAULT), spec: SPEC_DEFAULT });
  });

  it('a declaration adopted from the vault never removes a legacy spec.yaml: a refused folder keeps both for the operator', () => {
    const declared = (spec: VmSpec): string => vmSpecYaml_render('web', spec);
    const specA: VmSpec = { ...SPEC, vcpu: 2 };
    const specB: VmSpec = { ...SPEC, vcpu: 4 };
    const specC: VmSpec = { ...SPEC, vcpu: 8 };
    fs.mkdirSync(join(root, 'web'));
    fs.writeFileSync(join(root, 'web', 'state.json'), JSON.stringify({ name: 'web', created: 'c', region: 'r', declared: '2026-01-01T00:00:00.000Z', spec: declared(specA) }));
    fs.writeFileSync(join(root, 'web', 'spec.yaml'), declared(specB));
    const vms: VmStore = new VmStore(root);
    // At start, A against B: refused, both kept.
    expect(keptFolders_settle(vms).map((report: SettleReport): string => report.outcome)).toEqual(['conflict']);
    // A status reads C from the vault, newer: the cache takes it, and B stays where the operator left it.
    expect(vmDeclared_adopt(vms, 'web', { declared: { at: '2026-06-01T00:00:00.000Z', spec: specC } } as unknown as VmKept)).toBe(true);
    expect(fs.readFileSync(join(root, 'web', 'spec.yaml'), 'utf-8')).toBe(declared(specB));
    expect(vms.spec_read('web')).toMatchObject({ spec: specC });
    expect(keptFolders_settle(vms).map((report: SettleReport): string => report.outcome)).toEqual(['conflict']);
  });

  it('a redeclaration whose commit is not confirmed keeps the legacy spec.yaml', () => {
    legacy_make('web', { name: 'web', created: 'c', region: 'r' }, 'stale: spec\n');
    const open = fs.openSync;
    jest.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode): number => {
      if (file === join(root, 'web')) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return open(file, flags, mode);
    }) as typeof fs.openSync);
    new VmStore(root).declare('web', SPEC, 'r');
    expect(files(join(root, 'web'))).toEqual(['spec.yaml', 'state.json']);
  });
});

describe('settling at daemon start', () => {
  const SPEC_TEXT: string = vmSpecYaml_render('web', SPEC);
  const legacy_put = (at: string, name: string): void => {
    fs.mkdirSync(join(at, name), { recursive: true });
    fs.writeFileSync(join(at, name, 'state.json'), JSON.stringify({ name, created: 'c', region: 'r' }));
    fs.writeFileSync(join(at, name, 'spec.yaml'), SPEC_TEXT);
  };

  it('making the backend settles nothing; the daemon settles its stores once', () => {
    legacy_put(join(root, 'vms'), 'web');
    const vms: VmStore = new VmStore(join(root, 'vms'));
    const made = stratusBackend_make({ driver: new FakeDriver(fakeCloud_sample()), configDir: join(root, 'config'), store: new ClusterStore(join(root, 'clusters')), nets: new NetStore(join(root, 'nets')), vms });
    expect(files(join(root, 'vms', 'web'))).toEqual(['spec.yaml', 'state.json']);
    keptStores_settle([made.store, made.nets, made.vms]);
    expect(files(join(root, 'vms', 'web'))).toEqual(['state.json']);
  });

  it('a root that cannot be listed is said, and the other stores settle on', () => {
    fs.writeFileSync(join(root, 'clusters'), 'not a folder');
    legacy_put(join(root, 'vms'), 'web');
    const said: string[] = [];
    jest.spyOn(process.stderr, 'write').mockImplementation(((chunk: string): boolean => { said.push(String(chunk)); return true; }) as typeof process.stderr.write);
    expect(() => keptStores_settle([new ClusterStore(join(root, 'clusters')), new VmStore(join(root, 'vms'))])).not.toThrow();
    jest.restoreAllMocks();
    expect(said.join('')).toContain(`${join(root, 'clusters')}/.: not listed (ENOTDIR)`);
    expect(files(join(root, 'vms', 'web'))).toEqual(['state.json']);
  });
});
