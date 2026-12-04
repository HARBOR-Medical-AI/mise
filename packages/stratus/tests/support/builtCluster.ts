/**
 * @file A cluster built here, in a temporary folder, as a build leaves it:
 * its record with the steps it ran, its spec, and its credentials under
 * `auth/`.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SPEC_DEFAULT } from '../../src/cluster/spec.js';
import { ClusterStore, type StepRecord } from '../../src/cluster/state.js';

/** The steps a build that ran its cluster leaves done, each with its note. */
const STEPS_RUN: Readonly<Record<string, StepRecord>> = {
  compartment: { state: 'done', note: 'clusters/harbor' },
  preflight: { state: 'done', note: 'every check passed' },
  cluster: { state: 'done', note: 'Assisted Installer cluster cluster-1' },
  iso: { state: 'done', note: 'harbor-discovery.iso' },
  'infra-plan': { state: 'done', note: 'the plan adds 79' },
  'infra-apply': { state: 'done', note: 'the stack holds 79 resources' },
  run: { state: 'done', note: 'installed' },
  postinstall: { state: 'failed', note: 'the console did not answer' },
};

/**
 * Keeps clusters built here, in a store of their own.
 *
 * @param names - The clusters; each ran to its install, its postinstall failed.
 * @returns The store.
 */
export function builtClusters_make(names: ReadonlyArray<string> = ['harbor']): ClusterStore {
  const store: ClusterStore = new ClusterStore(join(mkdtempSync(join(tmpdir(), 'stratus-built-')), 'clusters'));
  for (const name of names) {
    store.create({ name, created: '2026-10-21T00:00:00.000Z', region: 'us-ashburn-1', baseDomain: 'oci.chrisproject.org', compartmentId: 'ocid1.compartment.oc1..harbor', steps: { ...STEPS_RUN }, ids: { clusterId: 'cluster-1' }, protected: true }, SPEC_DEFAULT);
    store.secret_write(name, 'kubeadmin-password', 'never shown\n');
    store.secret_write(name, 'kubeconfig', 'clusters: []\n');
  }
  return store;
}
