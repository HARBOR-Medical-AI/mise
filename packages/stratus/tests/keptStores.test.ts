/**
 * @file The host's kept folders, the same for clusters, networks and VMs:
 * one folder per name, a record written whole and owner-only, its own files
 * beside it, and a change to a record that is not kept refused in the
 * store's own noun.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClusterStore, type ClusterRecord } from '../src/cluster/state.js';
import { SPEC_DEFAULT } from '../src/cluster/spec.js';
import { NetStore } from '../src/net/state.js';
import { VmStore } from '../src/vm/state.js';
import { keptRecordSchema, SpecStore, type KeptRecord, type SpecCodec } from '../src/kept/specStore.js';

let root: string;

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'stratus-kept-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** A cluster's first record. */
const cluster = (name: string): ClusterRecord => ({ name, created: '2026-01-01T00:00:00.000Z', region: 'us-ashburn-1', baseDomain: 'example.org', steps: {}, ids: {} });

describe('a change to a record that is not kept', () => {
  it('is refused as no such cluster, network or VM, and nothing is written', () => {
    const clusters: ClusterStore = new ClusterStore(join(root, 'clusters'));
    const nets: NetStore = new NetStore(join(root, 'nets'));
    const vms: VmStore = new VmStore(join(root, 'vms'));
    let changed: number = 0;
    const change = (): void => { changed += 1; };
    expect(() => clusters.record_update('gone', change)).toThrow(new Error('gone: no such cluster'));
    expect(() => nets.record_update('gone', change)).toThrow(new Error('gone: no such network'));
    expect(() => vms.record_update('gone', change)).toThrow(new Error('gone: no such VM'));
    expect(changed).toBe(0);
    expect([clusters.names_list(), nets.names_list(), vms.names_list()]).toStrictEqual([[], [], []]);
  });

  it('reads the store\'s noun only when it refuses', () => {
    let reads: number = 0;
    const codec: SpecCodec<Record<string, never>> = { get noun(): string { reads += 1; return 'thing'; }, render: (): string => 'x: 1\n', parse: (): { spec: Record<string, never> } => ({ spec: {} }) };
    const store: SpecStore<Record<string, never>, KeptRecord> = new SpecStore(join(root, 'things'), codec, keptRecordSchema);
    store.declare('t', {}, 'r');
    store.declare('t', {}, 'r');
    store.record_update('t', (): void => undefined);
    expect(reads).toBe(0);
    expect(() => store.record_update('u', (): void => undefined)).toThrow(new Error('u: no such thing'));
    expect(reads).toBe(1);
  });
});

describe('the kept folders', () => {
  it('a cluster: made once, its record and files written whole and owner-only, listed by name', () => {
    const store: ClusterStore = new ClusterStore(join(root, 'clusters'));
    expect(store.names_list()).toStrictEqual([]);
    store.create(cluster('b'), SPEC_DEFAULT);
    store.create(cluster('a'), SPEC_DEFAULT);
    expect(() => store.create(cluster('a'), SPEC_DEFAULT)).toThrow(`a: a cluster of that name is already kept (${join(root, 'clusters', 'a')})`);
    expect(store.names_list()).toStrictEqual(['a', 'b']);
    expect(store.folder_derive('a')).toBe(join(root, 'clusters', 'a'));
    const updated: ClusterRecord = store.record_update('a', (record: ClusterRecord): void => { record.ids['stack'] = 's1'; });
    expect(updated.ids).toStrictEqual({ stack: 's1' });
    expect(store.record_read('a')).toStrictEqual({ ...cluster('a'), ids: { stack: 's1' } });
    expect(store.record_read('c')).toBeNull();
    store.file_write('a', 'plan.json', '{}');
    expect(store.file_read('a', 'plan.json')).toBe('{}');
    expect(store.file_read('a', 'none.json')).toBeNull();
    expect(statSync(join(root, 'clusters', 'a', 'plan.json')).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, 'clusters', 'a', 'state.json')).mode & 0o777).toBe(0o600);
    store.secret_write('a', 'kubeconfig', 'k');
    expect(store.secret_read('a', 'kubeconfig')).toBe('k');
    expect(store.secrets_list('a')).toStrictEqual([{ name: 'kubeconfig', hostPath: join(root, 'clusters', 'a', 'auth', 'kubeconfig') }]);
    expect(store.spec_read('a')?.spec).toStrictEqual(SPEC_DEFAULT);
    // Nothing temporary is left beside what was written.
    expect(readdirSync(join(root, 'clusters', 'a')).sort()).toStrictEqual(['auth', 'plan.json', 'spec.yaml', 'state.json']);
  });

  it('a network: declared, declared again, its own files written, read and removed', () => {
    const store: NetStore = new NetStore(join(root, 'nets'));
    const first = store.declare('n', { cidr: '10.0.0.0/16' } as Parameters<NetStore['declare']>[1], 'us-ashburn-1');
    expect(first).toMatchObject({ name: 'n', region: 'us-ashburn-1' });
    expect(first.declared).toBe(first.created);
    const again = store.declare('n', { cidr: '10.0.0.0/16' } as Parameters<NetStore['declare']>[1], 'eu-frankfurt-1');
    expect(again.region).toBe('us-ashburn-1');
    expect(store.names_list()).toStrictEqual(['n']);
    store.file_write('n', 'plan.json', 'p');
    expect(store.file_read('n', 'plan.json')).toBe('p');
    expect(statSync(join(root, 'nets', 'n', 'plan.json')).mode & 0o777).toBe(0o600);
    store.file_remove('n', 'plan.json');
    store.file_remove('n', 'plan.json');
    expect(store.file_read('n', 'plan.json')).toBeNull();
    expect(store.spec_read('gone')).toBeNull();
    expect(readdirSync(join(root, 'nets', 'n')).sort()).toStrictEqual(['spec.yaml', 'state.json']);
  });
});
