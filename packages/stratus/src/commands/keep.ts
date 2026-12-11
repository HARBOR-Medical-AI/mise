/**
 * @file `cluster keep <name> [kinds...]`: what is left in a torn-down
 * cluster's compartment on purpose.
 *
 * A teardown can leave parts of a cluster behind for a reason: the DNS zone
 * its names lived under, which the next cluster on the same domain takes, or a
 * bucket kept for its contents. Kept on purpose, they do not hold the cluster
 * out of retirement: a cluster GONE with nothing left but what is kept is
 * retired, listed apart as history; one with more left reads its leftovers.
 * The line writes this host's record of the cluster and nothing in the
 * tenancy. Bare, it says what is kept.
 *
 * Key components:
 * - KEEPABLE_KINDS: what a teardown can leave on purpose.
 * - clusterKeep_run: `cluster keep`.
 *
 * Typical usage:
 * ```ts
 * const answer: CommandEnvelope = await clusterKeep_run(context, 'harbor', ['dns', 'buckets']);
 * ```
 *
 * Dependencies: the session's cluster records (`cluster/state.ts`).
 */
import { envelope_error, envelope_ok, type CommandEnvelope } from '@fnndsc/menu';

import type { BuildCommandContext } from './build.js';
import type { ResourceKind } from '../cloud/driver.js';
import type { ClusterRecord } from '../cluster/state.js';

/** The kinds a teardown can leave on purpose: what its compartment can still hold after it. */
export const KEEPABLE_KINDS: ReadonlyArray<ResourceKind> = ['dns', 'buckets', 'networks', 'subnets', 'securitygroups', 'loadbalancers', 'volumes', 'instances'];

/**
 * `cluster keep <name> [kinds...]`.
 *
 * @param context - The session.
 * @param name - The cluster.
 * @param kinds - The kinds kept, `none` for none; absent, say what is kept.
 * @returns The envelope.
 * @example
 * await clusterKeep_run(context, 'harbor', ['dns', 'buckets']);
 */
export function clusterKeep_run(context: BuildCommandContext, name: string, kinds: ReadonlyArray<string> | undefined): Promise<CommandEnvelope> {
  const record: ClusterRecord | null = context.store.record_read(name);
  if (record === null) return Promise.resolve(envelope_error('', undefined, `cluster keep: ${name}: no such cluster kept here\n`));
  if (kinds === undefined || kinds.length === 0) {
    const kept: string[] = record.kept ?? [];
    return Promise.resolve(envelope_ok(`${name}: ${kept.length === 0 ? 'nothing kept on purpose' : `kept on purpose: ${kept.join(', ')}`}\n`));
  }
  if (kinds.includes('none') && kinds.length > 1) return Promise.resolve(envelope_error('', undefined, `cluster keep: none stands alone: it keeps nothing\n`));
  const next: string[] = kinds.includes('none') ? [] : [...new Set(kinds)];
  context.store.record_update(name, (current: ClusterRecord): void => { current.kept = next; current.keptAt = new Date().toISOString(); });
  return Promise.resolve(envelope_ok(`${name}: ${next.length === 0 ? 'nothing kept on purpose' : `kept on purpose: ${next.join(', ')}`} (this host's record; the tenancy is not touched)\n`));
}
