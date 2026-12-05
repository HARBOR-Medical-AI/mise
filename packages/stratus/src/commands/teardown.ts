/**
 * @file `cluster teardown <name>`: removes what a cluster built here, after
 * showing what goes and asking for the cluster's name (docs/stratus.adoc, D6).
 *
 * @module
 */
import { readFileSync } from 'node:fs';

import { repl_question, sink_dataLine } from '@fnndsc/brasa/core';
import { envelope_error, envelope_ok, STRATUS_PROMPT_PURPOSES, type CommandEnvelope } from '@fnndsc/menu';
import chalk from 'chalk';

import { clusterState_show, job_runFollowed, type BuildCommandContext } from './build.js';
import { verifyReach_default } from './verify.js';
import type { ShownCluster } from '../cluster/view.js';
import { TEARDOWN_STEPS, type CloudBuilder, type TeardownStep } from '../cloud/builder.js';
import { foundClusters_describe, foundRecord_make } from '../cluster/found.js';
import { clusterLock_refresh } from '../cluster/keep.js';
import { SPEC_DEFAULT } from '../cluster/spec.js';
import { HOURS_PER_MONTH, money_words, spend_read } from '../cluster/spend.js';
import type { ClusterRecord, TeardownStepRecord } from '../cluster/state.js';
import { teardownJob_id } from '../cluster/steps.js';
import { clusterVolumes_read, teardownRun_make } from '../cluster/teardown.js';
import { tierRefusal_get } from '../tier.js';

/**
 * Writes the leftover record for a GONE cluster found in the tenancy so
 * teardown can remove what remains.
 *
 * @param context - The session.
 * @param name - The cluster.
 * @param found - The cluster found in the tenancy.
 * @param record - Its existing record here, or null.
 * @returns The stored cluster and record, or the refusal envelope.
 */
function teardownLeftover_keep(
  context: BuildCommandContext,
  name: string,
  found: ShownCluster,
  record: ClusterRecord | null,
): { /** The stored cluster. */ cluster: ShownCluster; /** Its record. */ record: ClusterRecord } | { /** The refusal envelope. */ envelope: CommandEnvelope } {
  const refused: CommandEnvelope | null = tierRefusal_get('cluster teardown', name);
  if (refused !== null) return { envelope: refused };
  // The record now carries only what the tenancy still holds (its stack, its compartment): what an earlier pass removed is not asked for again.
  const leftover: ClusterRecord = foundRecord_make(found, new Date().toISOString(), false);
  if (record === null) context.store.create(leftover, found.found?.spec ?? SPEC_DEFAULT);
  else context.store.record_write({ ...leftover, created: record.created, ...(record.adopted !== undefined ? { adopted: record.adopted } : {}) });
  const nextCluster: ShownCluster | null = context.clusters.cluster_read(name);
  const nextRecord: ClusterRecord | null = context.store.record_read(name);
  if (nextCluster === null || nextRecord === null) return { envelope: envelope_error('', undefined, `cluster teardown: ${name}: could not be kept here\n`) };
  return { cluster: nextCluster, record: nextRecord };
}

/**
 * Resolves a cluster for teardown when the session keeps nothing of it or when
 * it was torn down here and may have left its tag in the tenancy (docs/stratus.adoc, D15).
 *
 * @param context - The session.
 * @param builder - The cloud's build half.
 * @param name - The cluster.
 * @param record - The cluster's record here, or null.
 * @returns The cluster and its record, or the envelope to answer.
 */
async function teardownLeftover_resolve(
  context: BuildCommandContext,
  builder: CloudBuilder,
  name: string,
  record: ClusterRecord | null,
): Promise<{ /** The cluster. */ cluster: ShownCluster; /** Its record. */ record: ClusterRecord } | { /** The envelope to answer. */ envelope: CommandEnvelope }> {
  const torn: string | undefined = record?.gone;
  const gone_reply = (): CommandEnvelope => envelope_ok(`${name}: already torn down (${(torn ?? '').slice(0, 16)}); nothing of it is left in the tenancy\n`);
  const missing_reply = (): CommandEnvelope => torn !== undefined ? gone_reply() : envelope_error('', undefined, `cluster teardown: ${name}: no such cluster\n`);
  const region: string | null = context.region();
  if (region === null) return { envelope: missing_reply() };
  let found: ShownCluster | undefined;
  try {
    found = (await foundClusters_describe(context.driver, builder, region, context.store.names_list().filter((kept: string): boolean => kept !== name))).find((entry: ShownCluster): boolean => entry.name === name);
  } catch (error: unknown) {
    return { envelope: envelope_error('', undefined, `cluster teardown: ${name}: the tenancy was not searched: ${error instanceof Error ? error.message : String(error)}\n`) };
  }
  if (found === undefined) return { envelope: missing_reply() };
  if (found.found?.condition !== 'GONE') return { envelope: envelope_error('', undefined, `cluster teardown: ${name}: found in the tenancy, not adopted: cluster adopt ${name} first\n`) };
  return teardownLeftover_keep(context, name, found, record);
}

/**
 * The teardown steps an earlier pass already finished or skipped.
 *
 * @param record - The cluster's record.
 * @param stackRef - Its stack id, if any.
 * @param inStack - How many resources the stack holds, or null.
 * @returns The kept steps and the set of steps already done.
 */
function teardownSteps_done(record: ClusterRecord, stackRef: string | undefined, inStack: number | null): { /** The kept steps. */ kept: Record<string, TeardownStepRecord>; /** Steps already done. */ done: Set<TeardownStep> } {
  const kept: Record<string, TeardownStepRecord> = record.teardown?.steps ?? {};
  const done: Set<TeardownStep> = new Set(TEARDOWN_STEPS.filter((step: TeardownStep): boolean => kept[step]?.state === 'done' || kept[step]?.state === 'skipped'));
  if (stackRef !== undefined && inStack === 0) done.add('destroy');
  return { kept, done };
}

/**
 * Reads the volumes a cluster made for its claims before the destroy takes it away.
 *
 * @param context - The session.
 * @param name - The cluster.
 * @param kubeconfigPath - The kubeconfig's path on the host, or undefined.
 * @param stackEmpty - Whether the stack was already destroyed.
 * @returns The volume ids, or the refusal envelope when the cluster could not be read.
 */
async function teardownVolumes_read(context: BuildCommandContext, name: string, kubeconfigPath: string | undefined, stackEmpty: boolean): Promise<{ /** The volume OCIDs. */ volumeIds: string[] } | { /** The refusal envelope. */ envelope: CommandEnvelope }> {
  if (kubeconfigPath === undefined || stackEmpty) return { volumeIds: [] };
  try {
    const volumeIds: string[] = await clusterVolumes_read((context.verifyReach ?? verifyReach_default()).kube_make(readFileSync(kubeconfigPath, 'utf-8')));
    return { volumeIds };
  } catch (error: unknown) {
    const why: string = `cannot read the cluster's volumes (${error instanceof Error ? error.message : String(error)}): refusing, they would be left billing`;
    // Kept on the record, so a screen coming back says the teardown was refused, and why, until one starts.
    context.store.record_update(name, (current: ClusterRecord): void => { current.teardownRefused = { at: new Date().toISOString(), why }; });
    return { envelope: envelope_error('', undefined, `cluster teardown: ${name}: ${why}\n`) };
  }
}

/**
 * The opening line of the teardown plan, with its zone, resume note, and adoption note.
 *
 * @param name - The cluster.
 * @param record - Its record.
 * @param done - The steps an earlier pass finished.
 * @returns The header line.
 */
function teardownHeader_line(name: string, record: ClusterRecord, done: ReadonlySet<TeardownStep>): string {
  const resumes: boolean = record.teardown !== undefined && done.size > 0;
  const resumeNote: string = resumes ? chalk.gray(`  (stopped ${record.teardown?.started.slice(0, 16) ?? ''}; resumes at the first step not done)`) : '';
  const adoptNote: string = record.adopted !== undefined ? chalk.gray(`  (adopted from ${record.adopted.from})`) : '';
  const zone: string = record.baseDomain === '' ? '(no zone known)' : `${name}.${record.baseDomain}`;
  return `${chalk.bold(name)}  ${zone}  teardown${resumeNote}${adoptNote}`;
}

/**
 * The lines a cluster teardown prints before asking for its name.
 *
 * @param name - The cluster.
 * @param record - Its record.
 * @param inStack - How many resources the stack holds, or null.
 * @param volumeCount - How many volumes the cluster named.
 * @param hasKubeconfig - Whether the cluster has a kubeconfig.
 * @param done - The steps an earlier pass finished.
 * @param kept - The kept teardown steps.
 * @returns The lines.
 */
function teardownPlan_lines(
  name: string,
  record: ClusterRecord,
  inStack: number | null,
  volumeCount: number,
  hasKubeconfig: boolean,
  done: ReadonlySet<TeardownStep>,
  kept: Readonly<Record<string, TeardownStepRecord>>,
): string[] {
  const stackRef: string | undefined = record.ids['stackRef'];
  const stackEmpty: boolean = done.has('destroy');
  const mark = (step: TeardownStep): string => done.has(step) ? chalk.gray(`  (done ${kept[step]?.ended?.slice(11, 16) ?? 'by an earlier pass'})`) : '';
  const stackWords: string = stackRef === undefined ? 'no stack: nothing was applied' : stackEmpty ? 'nothing in the stack: an earlier pass destroyed it' : `the stack's ${inStack ?? '?'} resources, by a destroy job`;
  const volumeNote: string = !hasKubeconfig ? ' (no cluster to ask)' : stackEmpty ? ' (the cluster is gone; an earlier pass removed the ones it named)' : '';
  return [
    teardownHeader_line(name, record, done),
    `  ${chalk.red('−')} ${stackWords}${mark('destroy')}`,
    ...(record.baseDomain === '' ? [] : [`  ${chalk.red('−')} the DNS records api, api-int and *.apps${mark('dns')}`]),
    ...(record.ids['isoObject'] !== undefined ? [`  ${chalk.red('−')} the image ${record.ids['isoObject']} and its link${mark('image')}`] : []),
    `  ${chalk.red('−')} ${volumeCount} volume${volumeCount === 1 ? '' : 's'} the cluster made for its claims${volumeNote}, and any block volume left in its compartment with the attribution tag${mark('volumes')}`,
    ...(stackRef !== undefined ? [`  ${chalk.red('−')} the stack itself${mark('stack')}`] : []),
    `  ${chalk.red('−')} its compartment and the image bucket in it when stratus made them (clusters/${name}); another's keeps itself and loses the tag${mark('compartment')}`,
    ...(record.ids['clusterId'] !== undefined ? [`  ${chalk.red('−')} the installer's cluster and infra-env${mark('installer')}`] : []),
    chalk.gray('  Nothing else is touched: the zone, the tag namespace and what other clusters made stay.'),
  ];
}

/**
 * The words saying what stops billing when a cluster is torn down.
 *
 * @param context - The session.
 * @param record - The cluster's record.
 * @returns The billing words for the teardown prompt.
 */
async function teardownStops_words(context: BuildCommandContext, record: ClusterRecord): Promise<string> {
  if (record.compartmentId === undefined) return 'billing stops';
  try {
    const spend = await spend_read(context.driver, record.compartmentId, record.region, new Date());
    if (spend.hourly > 0) return `${money_words(spend.hourly * HOURS_PER_MONTH, spend.currency)} a month stops billing (${money_words(spend.hourly, spend.currency)} an hour, as the tenancy is priced now)`;
  } catch {
    // Not priced now: the question says billing stops, without a figure.
  }
  return 'billing stops';
}

/**
 * Resolves the cluster and record to tear down, checks its protection lock in
 * the tenancy, and checks the session's tier.
 *
 * @param context - The session.
 * @param name - The cluster.
 * @returns The builder, the cluster, and its record, or the envelope to answer.
 */
async function teardownTarget_prepare(
  context: BuildCommandContext,
  name: string,
): Promise<{ /** The cloud builder. */ builder: CloudBuilder; /** The cluster. */ cluster: ShownCluster; /** Its record. */ record: ClusterRecord } | { /** The envelope to answer. */ envelope: CommandEnvelope }> {
  let cluster: ShownCluster | null = context.clusters.cluster_read(name);
  let record: ClusterRecord | null = context.store.record_read(name);
  const builder = context.builder;
  if (builder === null || builder.teardown_run === undefined) return { envelope: envelope_error('', undefined, 'cluster teardown: this cloud cannot tear a cluster down yet\n') };
  if (cluster === null || record === null || record.gone !== undefined) {
    const resolved = await teardownLeftover_resolve(context, builder, name, record);
    if ('envelope' in resolved) return resolved;
    cluster = resolved.cluster;
    record = resolved.record;
  }
  if (record.gone !== undefined) return { envelope: envelope_ok(`${name}: already torn down (${record.gone.slice(0, 16)})\n`) };
  // The lock as the tenancy keeps it now: one set since on another host stops the teardown here.
  if ((await clusterLock_refresh(builder, context.store, name)).protected !== false) {
    return { envelope: envelope_error('', undefined, `cluster teardown: ${name}: Operation not permitted: protected (cluster protect ${name} off lifts it, as its own line)\n`) };
  }
  const refused: CommandEnvelope | null = tierRefusal_get('cluster teardown', name);
  if (refused !== null) return { envelope: refused };
  return { builder, cluster, record };
}

/**
 * `cluster teardown <name>`.
 *
 * @param context - The session.
 * @param name - The cluster.
 * @returns The envelope.
 */
export async function clusterTeardown_run(context: BuildCommandContext, name: string): Promise<CommandEnvelope> {
  const prepared = await teardownTarget_prepare(context, name);
  if ('envelope' in prepared) return prepared.envelope;
  const { builder, cluster, record } = prepared;
  const stackRef: string | undefined = record.ids['stackRef'];
  const inStack: number | null = stackRef !== undefined && builder.stackResources_count !== undefined ? await builder.stackResources_count({ region: record.region, stackRef }) : null;
  const { kept, done } = teardownSteps_done(record, stackRef, inStack);
  const kubeconfig = cluster.secrets.find((secret): boolean => secret.name === 'kubeconfig');
  const volumes = await teardownVolumes_read(context, name, kubeconfig?.hostPath, done.has('destroy'));
  if ('envelope' in volumes) return volumes.envelope;
  const { volumeIds } = volumes;
  for (const line of teardownPlan_lines(name, record, inStack, volumeIds.length, kubeconfig !== undefined, done, kept)) sink_dataLine(line);
  const stops: string = await teardownStops_words(context, record);
  const goes: string = `the stack's ${inStack ?? '?'} resources, ${volumeIds.length} volume${volumeIds.length === 1 ? '' : 's'} it made for its claims, its DNS records, its image and its compartment`;
  const answer: string = (await repl_question(`Destroy what ${name} built: ${goes}? Its data goes with it and cannot be had back; ${stops}. Type the cluster's name to go on:`, { purpose: STRATUS_PROMPT_PURPOSES.clusterTeardown, subject: { cluster: name } })).trim();
  if (answer !== name) return envelope_ok(`${chalk.gray(`not torn down: '${answer}' is not ${name}`)}\n`);
  // The cluster's state is shown as the task starts (TEARING DOWN, with the task to follow), as each step begins and
  // ends, and as it ends (GONE), so a surface watching redraws without asking; the task's own lines stream to whoever follows.
  const shown = (): void => clusterState_show(context, name);
  const ran = await job_runFollowed(teardownJob_id(name), `teardown ${name}`, teardownRun_make(context.store, builder, context.deps?.installer ?? null, name, volumeIds, done, shown), shown);
  clusterState_show(context, name);
  if ('error' in ran) return envelope_error('', undefined, `cluster teardown: ${ran.error}\n`);
  return envelope_ok(`${name}: torn down\n`);
}
