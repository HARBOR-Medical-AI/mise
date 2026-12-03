/**
 * @file The /proc tree's global topology sweep.
 *
 * One paginated walk of every plugin instance across all feeds, reconciling
 * the cache to the instance set it reads; or, after a checkpoint restore, a
 * reconciliation scoped to the feeds the feed index found new, changed or
 * active. A failed sweep keeps where it stopped for `proc retry`, and a
 * finished one starts the quiet settlement tails (join edges, data facts,
 * pipeline packages).
 *
 * Key components:
 * - procTopology_warmup, procTopology_reconcileFeeds, procTopology_retry: start, scope, resume.
 * - procTopology_status, procTopology_await, ProcTopologyStatus: its lifecycle.
 * - procCache_refresh: the cache rebuilt, whole or for one feed.
 * - procDataFacts_start: the data facts of every feed that has none.
 * - procVisitState_reset: all visit bookkeeping forgotten.
 *
 * Typical usage:
 * ```typescript
 * void procTopology_warmup();
 * ```
 *
 * Dependencies: `@fnndsc/cumin` (cache, instance list contract), `../../../dag/feedJoins`,
 * `../../../dag/feedData`, `../../../pipelines/packages`, `./book`, `./rows`, `./feedTopology`,
 * `./catchup`, `./feedIndex`.
 *
 * @module
 */

import {
  chrisConnection,
  listPages_walk,
  pluginInstancesPage_get,
  procCache_get,
  type ListPage,
  type PluginInstanceData,
  type ProcCache,
} from '@fnndsc/cumin';

import { book_get, PAGE, type ProcTopologySweepState } from './book.js';
import { procTopologyCatchup_reset } from './catchup.js';
import { cache_ensure, procCache_build } from './feedIndex.js';
import { dataFactsIO_get, feedInstances_ensureLoaded, procFeed_evict } from './feedTopology.js';
import { procInstance_buildFromRow } from './rows.js';
import { procDataFacts_sweep } from '../../../dag/feedData.js';
import { procJoins_sweep } from '../../../dag/feedJoins.js';
import { pipelinePackages_sweep } from '../../../pipelines/packages.js';

/** Lifecycle states for the session's global topology sweep. */
export type ProcTopologyState = 'idle' | 'running' | 'complete' | 'failed';

/**
 * Observable lifecycle of the session's global topology sweep.
 *
 * @example
 * const status: ProcTopologyStatus = procTopology_status();
 */
export interface ProcTopologyStatus {
  /** Current topology sweep lifecycle state. */
  state: ProcTopologyState;
  /** Failure reason when `state` is `failed`. */
  failure?: string;
}

/**
 * Forgets all visit bookkeeping (tests, and a cache cleared underneath us).
 */
export function procVisitState_reset(): void {
  book_get().procCacheBuildPromise = null;
  book_get().feedVisits.clear();
  book_get().feedVisitInflight.clear();
  book_get().rosterWalkedAt = 0;
  book_get().rosterSyncInflight = null;
  book_get().rosterSyncInflightFull = false;
  book_get().rosterSyncedAt = 0;
  book_get().pipelineBackfill = null;
  Object.assign(book_get().pipelineBackfillProgress, { pages: 0, read: 0, running: false });
  book_get().rosterTotals = { owned: null, public: null };
  procTopologyCatchup_reset();
}

/**
 * Latches a sweep's total the first time a page reports one, while the
 * total is still unknown (0), and starts the progress from it.
 *
 * @param cache - The cache.
 * @param state - The sweep's pagination and reconciliation state (mutated).
 * @param stepTotal - The total the page reports, or null when it reports none.
 */
function sweepTotal_latch(cache: ProcCache, state: ProcTopologySweepState, stepTotal: number | null): void {
  if (state.total === 0 && stepTotal !== null) {
    state.total = stepTotal;
    if (state.total > 0) cache.warmup_progress(0, state.total);
  }
}

/**
 * Records one instance row a sweep read: counted as fetched always, kept
 * in the cache, and seen with its feed, only when its feed is one the
 * cache knows.
 *
 * @param cache - The cache.
 * @param state - The sweep's pagination and reconciliation state (mutated).
 * @param inst - The instance row.
 */
function sweepInstance_record(cache: ProcCache, state: ProcTopologySweepState, inst: PluginInstanceData): void {
  const instanceID: number = Number(inst.id);
  const feedID: number = Number(inst.feed_id);
  state.fetchedInstanceIDs.add(instanceID);

  if (!cache.feed_get(feedID)) return;

  cache.instance_add(procInstance_buildFromRow(inst));
  state.seenInstanceIDs.add(instanceID);
  state.seenFeedIDs.add(feedID);
}

/**
 * Background topology warm-up — single paginated sweep of all plugin instances
 * across all feeds. Replaces the per-feed fan-out that was O(feeds) round trips.
 *
 * Scoped per-feed loads may run concurrently for navigation; the completed
 * global sweep reconciles the cache to its authoritative instance set.
 *
 * @param state - Private pagination and reconciliation state for this sweep.
 * @returns A promise that settles when the complete topology has been reconciled.
 * @throws {Error} When not connected.
 */
async function procTopology_run(state: ProcTopologySweepState): Promise<void> {
  await cache_ensure();
  const cache: ProcCache = procCache_get();
  cache.lifecycle_set('reconciling');
  if (state.total > 0) {
    cache.warmup_progress(state.fetchedInstanceIDs.size, state.total);
  }
  const client = await chrisConnection.client_get();
  if (!client) throw new Error('not connected');

  // state.total of 0 encodes "unknown" in the persisted sweep state; the
  // walker's null encoding is translated at this boundary so a resumed
  // sweep keeps its latched total and offset.
  for await (const step of listPages_walk(
    (offset: number, limit: number): Promise<ListPage<PluginInstanceData>> =>
      pluginInstancesPage_get(client, { limit, offset }),
    { pageSize: PAGE, startOffset: state.offset, startTotal: state.total > 0 ? state.total : null },
  )) {
    sweepTotal_latch(cache, state, step.total);

    for (const inst of step.items) {
      sweepInstance_record(cache, state, inst);
    }

    state.offset = step.offset + step.items.length;
    if (state.total > 0) cache.warmup_progress(state.fetchedInstanceIDs.size, state.total);
  }

  cache.topology_reconcile(state.seenInstanceIDs);
  for (const feedID of state.seenFeedIDs) cache.topologyLoaded_mark(feedID);
  if (state.total === 0) {
    cache.warmup_progress(state.fetchedInstanceIDs.size, state.fetchedInstanceIDs.size);
  }
  cache.warmup_complete();
}

/**
 * Creates an empty continuation for a fresh global topology sweep.
 *
 * @returns New private pagination and reconciliation state.
 */
function procTopologyState_create(): ProcTopologySweepState {
  return {
    offset: 0,
    total: 0,
    fetchedInstanceIDs: new Set<number>(),
    seenInstanceIDs: new Set<number>(),
    seenFeedIDs: new Set<number>(),
  };
}

/**
 * Starts one topology sweep from the supplied private continuation state.
 *
 * @param state - Private pagination and reconciliation state to run or resume.
 * @returns The in-flight topology sweep promise.
 */
function procTopology_start(state: ProcTopologySweepState): Promise<void> {
  book_get().procTopologyFailure = undefined;
  book_get().procTopologyResumeState = state;
  book_get().procTopologyScopedResumeFeedIDs = null;
  const sweep: Promise<void> = procTopology_run(state);
  book_get().procTopologyPromise = sweep;
  sweep.then(
    (): void => {
      if (book_get().procTopologyPromise !== sweep) return;
      book_get().procTopologyPromise = null;
      if (procCache_get().warmupComplete) {
        book_get().procTopologyFailure = undefined;
        book_get().procTopologyResumeState = null;
        procSettlementTails_run();
      } else {
        book_get().procTopologyFailure = 'the topology sweep ended before the index completed';
      }
    },
    (error: unknown): void => {
      if (book_get().procTopologyPromise !== sweep) return;
      book_get().procTopologyPromise = null;
      procCache_get().warmup_abort();
      book_get().procTopologyFailure = error instanceof Error ? error.message : String(error);
    },
  );
  return sweep;
}

/**
 * Reads the data facts of every feed that has none yet (see
 * `dag/feedData.ts`): the index's tail after a sweep, and the one a daemon
 * that restored its checkpoint starts itself, since no sweep runs then.
 *
 * @returns How many feeds were read; zero when a sweep is already under way.
 */
export async function procDataFacts_start(): Promise<number> {
  try {
    return await procDataFacts_sweep(dataFactsIO_get());
  } catch {
    return 0;
  }
}

/**
 * Kicks the quiet settlement tails once the topology index is complete:
 * every unresolved `ts` join resolves in the background (so first diagrams
 * are pure cache, and the checkpoint persists them), and the pipeline
 * package store sweeps unseen registered pipelines. Both are best-effort —
 * a failure leaves the lazy paths intact.
 */
function procSettlementTails_run(): void {
  void procJoins_sweep().catch((): void => { /* lazy resolution remains */ });
  void procDataFacts_start();
  void pipelinePackages_sweep().catch((): void => { /* lazy fetch remains */ });
}

/**
 * Runs a feed-scoped topology reconciliation selected after checkpoint restore.
 *
 * @param feedIDs - Canonical feed IDs whose topology needs a fresh load.
 * @returns A promise that settles after the supplied feeds are reconciled.
 */
async function procTopologyScoped_run(feedIDs: number[]): Promise<void> {
  const cache: ProcCache = procCache_get();
  cache.lifecycle_set('reconciling');
  for (const feedID of feedIDs) await procCache_refresh(feedID);
  cache.warmup_complete();
  procSettlementTails_run();
}

/**
 * Starts one scoped reconciliation and retains its targets for `proc retry`.
 *
 * @param feedIDs - Canonical feed IDs selected by the fresh feed index.
 * @returns The in-flight scoped reconciliation promise.
 */
function procTopologyScoped_start(feedIDs: number[]): Promise<void> {
  const targets: number[] = [...feedIDs];
  book_get().procTopologyFailure = undefined;
  book_get().procTopologyResumeState = null;
  book_get().procTopologyScopedResumeFeedIDs = targets;
  const sweep: Promise<void> = procTopologyScoped_run(targets);
  book_get().procTopologyPromise = sweep;
  sweep.then(
    (): void => {
      if (book_get().procTopologyPromise !== sweep) return;
      book_get().procTopologyPromise = null;
      if (procCache_get().warmupComplete) {
        book_get().procTopologyFailure = undefined;
        book_get().procTopologyScopedResumeFeedIDs = null;
      } else {
        book_get().procTopologyFailure = 'the scoped topology reconciliation ended before the index completed';
      }
    },
    (error: unknown): void => {
      if (book_get().procTopologyPromise !== sweep) return;
      book_get().procTopologyPromise = null;
      procCache_get().warmup_abort();
      book_get().procTopologyFailure = error instanceof Error ? error.message : String(error);
    },
  );
  return sweep;
}

/**
 * Starts or joins the session's global plugin-instance topology sweep.
 *
 * @returns The single in-flight sweep promise.
 */
export function procTopology_warmup(): Promise<void> {
  const sweeping: Promise<void> | null = book_get().procTopologyPromise;
  if (sweeping) return sweeping;
  return procTopology_start(procTopologyState_create());
}

/**
 * Reconciles topology only for feed IDs selected by a restored-cache feed-index
 * comparison. This preserves the checkpointed topology for unchanged terminal
 * feeds while refreshing new, changed, and active feeds from CUBE.
 *
 * @param feedIDs - Canonical CUBE feed IDs whose topology must be reloaded.
 * @returns A promise that resolves after all supplied feeds have been refreshed.
 */
export function procTopology_reconcileFeeds(feedIDs: number[]): Promise<void> {
  const sweeping: Promise<void> | null = book_get().procTopologyPromise;
  if (sweeping) return sweeping;
  return procTopologyScoped_start(feedIDs);
}

/**
 * Continues a failed topology reconciliation from its retained global page or
 * scoped feed set.
 *
 * @returns The resumed sweep promise, or the active sweep when one is running.
 * @throws {Error} When there is no failed sweep continuation to retry.
 */
export function procTopology_retry(): Promise<void> {
  const sweeping: Promise<void> | null = book_get().procTopologyPromise;
  if (sweeping) return sweeping;
  if (book_get().procTopologyFailure === undefined) {
    throw new Error('no failed topology sweep to retry');
  }
  const resume: ProcTopologySweepState | null = book_get().procTopologyResumeState;
  if (resume) return procTopology_start(resume);
  const owed: number[] | null = book_get().procTopologyScopedResumeFeedIDs;
  if (owed) return procTopologyScoped_start(owed);
  throw new Error('no failed topology sweep to retry');
}

/**
 * Reports the session topology sweep lifecycle.
 *
 * @returns A snapshot of the lifecycle state and any failure reason.
 */
export function procTopology_status(): ProcTopologyStatus {
  if (book_get().procTopologyPromise) return { state: 'running', failure: undefined };
  if (book_get().procTopologyFailure !== undefined) return { state: 'failed', failure: book_get().procTopologyFailure };
  if (procCache_get().warmupComplete) return { state: 'complete', failure: undefined };
  return { state: 'idle', failure: undefined };
}

/**
 * Waits for the active topology sweep without starting another.
 *
 * @returns A promise that resolves when the active sweep finishes, or
 * immediately when no sweep is running.
 */
export async function procTopology_await(): Promise<void> {
  const sweep: Promise<void> | null = book_get().procTopologyPromise;
  if (sweep) await sweep;
}

/**
 * Rebuilds the ProcCache, optionally scoped to one feed.
 *
 * A full refresh returns feeds whose topology merits reload after the feed-index
 * comparison. Callers performing an explicit `proc refresh` can ignore that
 * result and run a global topology sweep; restored startup uses it to stay scoped.
 *
 * @param feedID - One feed to force-refresh, or undefined for the full feed index.
 * @returns IDs whose topology is new, changed, or currently active.
 */
export async function procCache_refresh(feedID?: number): Promise<number[]> {
  if (feedID !== undefined) {
    await procFeed_evict(feedID);
    await feedInstances_ensureLoaded(feedID);
    return [feedID];
  } else {
    const activeSweep: Promise<void> | null = book_get().procTopologyPromise;
    if (activeSweep) {
      try {
        await activeSweep;
      } catch {
        // A full refresh replaces any failed sweep with a new idle lifecycle.
      }
    }
    book_get().procTopologyPromise = null;
    book_get().procTopologyFailure = undefined;
    book_get().procTopologyResumeState = null;
    book_get().procTopologyScopedResumeFeedIDs = null;
    procCache_get().warmup_reset();
    book_get().feedVisits.clear();
    return procCache_build();
  }
}
