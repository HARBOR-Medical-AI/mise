/**
 * @file The /proc feed index: the roster's full walk and single-feed reads.
 *
 * Walks the owned-and-shared and the public feed collections into the
 * roster, joining a walk already in flight; ensures what one path needs
 * before the provider answers it; and reads, adopts and judges one feed:
 * its row asked of CUBE live, its jobs' status, whether it has settled and
 * where its delta cursor stands.
 *
 * Key components:
 * - procFeeds_index, procCache_build: the full walk of the feed index.
 * - cache_ensure, cacheFor_ensure: what a whole-tree read, or one path, needs.
 * - procFeed_probe, procFeedAbsent_probe, feedMeta_ensure, procFeed_ensureLoaded: one feed, read and adopted.
 * - arrivalsUnseen_mark, rosterTotal_bump: what an arrival changes.
 * - feedStatus_refresh, feedCached_isSettled, feedCursor_derive: one feed's jobs, judged.
 *
 * Typical usage:
 * ```typescript
 * await cacheFor_ensure('/proc/jobs/feed_7');
 * ```
 *
 * Dependencies: `@fnndsc/cumin` (cache, feed and instance list contracts), `./book`, `./rows`,
 * `./feedTopology`, `./catchup`, `./path`.
 *
 * @module
 */

import {
  chrisConnection,
  errorStack,
  feedsPage_get,
  identityCache_usable,
  listPages_walk,
  pluginInstancesPage_get,
  procCache_get,
  publicFeedsPage_get,
  status_isTerminal,
  type FeedData,
  type ListPage,
  type PluginInstanceData,
  type ProcCache,
  type ProcFeed,
  type ProcInstance,
} from '@fnndsc/cumin';

import { book_get, PAGE, type FeedPageFetch, type ProcBookkeeping, type RosterTotals } from './book.js';
import { procTopologyCatchup_enqueue, procTopologyCatchup_roster } from './catchup.js';
import { feedInstances_ensureLoaded } from './feedTopology.js';
import { procPath_parse } from './path.js';
import { feedRow_fetch, instanceMetrics_extract, isoNewest_pick, procFeed_create, type FeedRow } from './rows.js';

/**
 * Indexes one complete paginated CUBE feed collection into the shared cache.
 *
 * @param page_fetch - Fetches one page of the collection.
 * @param indexed - The feeds indexed so far, keyed by id; this walk adds to it.
 * @returns The collection's total as the walk latched it, or null when no page carried one.
 *
 * @example
 * const total: number | null = await procFeeds_index((params) => feedsPage_get(client, params), indexed);
 */
export async function procFeeds_index(page_fetch: FeedPageFetch, indexed: Map<number, ProcFeed>): Promise<number | null> {
  let total: number | null = null;
  for await (const step of listPages_walk(
    (offset: number, limit: number): Promise<ListPage<FeedData>> => page_fetch({ limit, offset }),
    { pageSize: PAGE },
  )) {
    total = step.total ?? total;
    for (const feed of step.items) {
      const procFeed: ProcFeed = procFeed_create(feed);
      indexed.set(procFeed.id, procFeed);
    }
  }
  return total;
}

/**
 * Builds the feed index, joining a walk already in flight. A cold boot
 * walks it behind the listening daemon (#1280), so a `/proc` read can
 * arrive before it lands: the read waits on that walk instead of starting
 * a second one.
 *
 * @returns IDs whose topology is new, changed, or currently active.
 *
 * @example
 * const targets: number[] = await procCache_build();
 */
export function procCache_build(): Promise<number[]> {
  // The walk that is joined is the session's own identity's. Work begun under another identity, or done as
  // another user, walks for itself into a tree of its own, and neither joins this one nor is joined.
  if (!identityCache_usable()) return procCache_buildRun();
  const book: ProcBookkeeping = book_get();
  if (book.procCacheBuildPromise) return book.procCacheBuildPromise;
  const build: Promise<number[]> = procCache_buildRun().finally((): void => {
    if (book.procCacheBuildPromise === build) book.procCacheBuildPromise = null;
  });
  book_get().procCacheBuildPromise = build;
  return build;
}

/**
 * Builds the feed index (fast). Fetches owned/shared and public feeds with job counters.
 * Instance topology is loaded separately via procTopology_warmup().
 *
 * @returns IDs whose topology is new, changed, or currently active.
 * @throws {Error} When not connected.
 */
async function procCache_buildRun(): Promise<number[]> {
  const cache: ProcCache = procCache_get();

  const client = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'procCache_build: not connected');
    throw new Error('not connected');
  }

  const indexed: Map<number, ProcFeed> = new Map();
  const ownedTotal: number | null = await procFeeds_index(
    (params: Record<string, unknown>): Promise<ListPage<FeedData>> => feedsPage_get(client, params),
    indexed,
  );
  // Older CUBEs lack a public-feeds endpoint: the contract answers null
  // without a wire call, and an empty first page ends the index loop.
  const publicBefore: number = indexed.size;
  let publicTotal: number | null = await procFeeds_index(
    async (params: Record<string, unknown>): Promise<ListPage<FeedData>> =>
      (await publicFeedsPage_get(client, params)) ?? { data: [], totalCount: 0 },
    indexed,
  );

  // An empty public walk while the cache already holds public feeds is a
  // failed SOURCE, not an authoritative absence: reconciling against it
  // would amputate every public feed from the roster (and the checkpoint
  // watcher would persist the amputation). Keep what we know and say so.
  if (indexed.size === publicBefore) {
    const knownPublic: ProcFeed[] = cache.feeds_find('').filter((feed: ProcFeed): boolean => feed.public);
    if (knownPublic.length > 0) {
      errorStack.stack_push(
        'warning',
        `proc roster: public-feeds source returned nothing while ${knownPublic.length} public feeds are known; keeping them`,
      );
      for (const feed of knownPublic) indexed.set(feed.id, feed);
      // No yardstick from a failed source: the next delta takes what it reads.
      publicTotal = null;
    }
  }
  book_get().rosterTotals = { owned: ownedTotal, public: publicTotal };

  const knownBefore: Set<number> = new Set(cache.feedIDs_get());
  const reconciliationTargets: number[] = cache.feeds_reconcile(Array.from(indexed.values()));
  for (const feedID of reconciliationTargets) book_get().feedVisits.delete(feedID);
  // Feeds the walk brought in — created since, or shared to this identity —
  // are annunciated; a first build has no "before", so nothing arrives.
  if (knownBefore.size > 0) {
    const arrived: number[] = Array.from(indexed.keys()).filter((feedID: number): boolean => !knownBefore.has(feedID));
    cache.arrivals_note(arrived);
    await arrivalsUnseen_mark(cache, arrived);
  }
  cache.built_set();
  book_get().rosterWalkedAt = Date.now();
  // The feeds this walk leaves without topology — arrivals, and a restored
  // roster's feeds whose shards were never written — land behind the prompt.
  procTopologyCatchup_roster(cache);
  return reconciliationTargets;
}

/**
 * Ensures the feed index is built, building it on first access.
 *
 * @example
 * await cache_ensure();
 */
export async function cache_ensure(): Promise<void> {
  if (!procCache_get().built) {
    await procCache_build();
  }
}

/**
 * Ensures what one path needs. `/proc/jobs` itself needs the whole index. A
 * path naming one feed needs that feed alone: its row is read and kept while
 * the index builds on behind, so a fresh session's `ls /proc/jobs/feed_N` (or
 * a `cd` into its `data`) answers in that feed's time, not every feed's
 * (#1364: minutes before the first line, with the index warming).
 *
 * @param pathStr - The path asked for.
 *
 * @example
 * await cacheFor_ensure('/proc/jobs/feed_7');
 */
export async function cacheFor_ensure(pathStr: string): Promise<void> {
  const cache: ProcCache = procCache_get();
  if (cache.built) return;
  const { feedID } = procPath_parse(pathStr.replace(/\/$/, ''));
  if (feedID === null) {
    await cache_ensure();
    return;
  }
  // The index lands behind the prompt; this read does not wait for it.
  procCache_build().catch((): void => { /* named on the error stack by the build */ });
  if (cache.feed_get(feedID) !== undefined) return;
  const client = await chrisConnection.client_get();
  if (!client) return;
  const row: FeedRow | null = await feedRow_fetch(client, feedID);
  if (row !== null) cache.feed_add(procFeed_create(row.feed));
}

/**
 * Ensures instance topology is loaded for a feed without clearing existing data.
 * Use this from proc find — it respects already-loaded feeds and the in-flight map.
 * Use procCache_refresh(feedID) only when a forced reload is desired.
 */
export async function procFeed_ensureLoaded(feedID: number): Promise<void> {
  const cache: ProcCache = procCache_get();
  if (!cache.feed_get(feedID)) {
    cache.feed_add({
      id: feedID, title: `feed_${feedID}`, ownerUsername: '', public: false, creationDate: '',
      finishedJobs: 0, erroredJobs: 0, startedJobs: 0,
      scheduledJobs: 0, cancelledJobs: 0, createdJobs: 0,
    });
  }
  await feedInstances_ensureLoaded(feedID);
}

/**
 * Ensures a feed's metadata (title + job counters, needed for aggregate status) is cached
 * with real values. No-op when the feed is already present with real metadata; fetches one
 * `getFeeds({id})` only when the feed is missing or a zero-counter placeholder. Does NOT
 * touch instance topology — reuse of the warm cache is the whole point.
 *
 * @param feedID - Feed whose metadata to ensure.
 */
export async function feedMeta_ensure(feedID: number): Promise<void> {
  const cache: ProcCache = procCache_get();
  const existing: ProcFeed | undefined = cache.feed_get(feedID);
  if (existing && existing.creationDate !== '') return;
  await procFeed_probe(feedID);
}

/**
 * Asks CUBE for one feed, live, and adopts it into the roster: the way a
 * feed shared to this identity, or made public, since the roster was
 * walked is seen when it is asked for by name or id. A feed the roster
 * already holds has its row refreshed. The yardsticks move with an
 * adoption, so the next delta does not walk again for what this ask found.
 *
 * @param feedID - The feed to ask for.
 * @returns The feed as the roster now holds it, or null when CUBE lists it
 *   in neither collection for this identity — not shared, or shared to a
 *   group the identity is not in.
 * @throws {Error} When not connected.
 */
export async function procFeed_probe(feedID: number): Promise<ProcFeed | null> {
  const cache: ProcCache = procCache_get();
  const client = await chrisConnection.client_get();
  if (!client) throw new Error('not connected');
  const row: FeedRow | null = await feedRow_fetch(client, feedID);
  if (row === null) return null;
  const feed: ProcFeed = procFeed_create(row.feed);
  const known: boolean = cache.feed_get(feedID) !== undefined;
  cache.feed_add(feed);
  if (!known) {
    rosterTotal_bump(row.collection);
    // A public feed is in the public collection whichever one listed it first.
    if (feed.public && row.collection === 'owned') rosterTotal_bump('public');
    cache.arrivals_note([feedID]);
    await arrivalsUnseen_mark(cache, [feedID]);
    procTopologyCatchup_enqueue([feedID]);
  }
  return feed;
}

/**
 * Marks arrivals shared with this identity as NEW since the last visit: a
 * feed another identity owns and has not made public. A feed this
 * identity made is not news to it, and a public feed anyone on CUBE made
 * is not addressed to it; neither is marked.
 *
 * @param cache - The process cache.
 * @param feedIDs - The feeds that just arrived.
 *
 * @example
 * await arrivalsUnseen_mark(cache, [7]);
 */
export async function arrivalsUnseen_mark(cache: ProcCache, feedIDs: number[]): Promise<void> {
  if (feedIDs.length === 0) return;
  // Who this identity is decides what is news; not knowing, nothing is marked.
  let me: string | null = null;
  try {
    me = await chrisConnection.user_get();
  } catch {
    return;
  }
  if (me === null) return;
  cache.unseen_add(feedIDs.filter((feedID: number): boolean => {
    const feed: ProcFeed | undefined = cache.feed_get(feedID);
    return feed !== undefined && !feed.public && feed.ownerUsername !== '' && feed.ownerUsername !== me;
  }));
}

/**
 * Asks CUBE for a feed the roster lacks, on a visit to its path, and says
 * on the error stack when the ask itself failed; an absent feed is a null.
 *
 * @param feedID - The feed to ask for.
 * @returns The adopted feed, or null.
 *
 * @example
 * const feed: ProcFeed | null = await procFeedAbsent_probe(7);
 */
export async function procFeedAbsent_probe(feedID: number): Promise<ProcFeed | null> {
  try {
    return await procFeed_probe(feedID);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('warning', `proc: asking CUBE for feed_${feedID} failed (${msg})`);
    return null;
  }
}

/**
 * Moves one collection's yardstick by one adopted feed; an unknown yardstick stays unknown.
 *
 * @param collection - The collection that gained the feed.
 */
function rosterTotal_bump(collection: keyof RosterTotals): void {
  const total: number | null = book_get().rosterTotals[collection];
  if (total !== null) book_get().rosterTotals[collection] = total + 1;
}

/**
 * Refreshes volatile job status for one feed via a single paginated LIST sweep.
 *
 * The plugin-instance list response carries `status`, so one feed-scoped list call
 * updates every node — far cheaper than per-node detail fetches. Terminal statuses
 * are frozen by {@link ProcCache.status_update} and never regress.
 *
 * @param feedID - Feed whose instance statuses should be refreshed.
 */
export async function feedStatus_refresh(feedID: number): Promise<void> {
  const cache: ProcCache = procCache_get();
  const client = await chrisConnection.client_get();
  if (!client) return;

  for await (const step of listPages_walk(
    (offset: number, limit: number): Promise<ListPage<PluginInstanceData>> =>
      pluginInstancesPage_get(client, { feed_id: feedID, limit, offset }),
    { pageSize: PAGE },
  )) {
    for (const inst of step.items) {
      cache.status_update(Number(inst.id), String(inst.status ?? 'unknown'));
      cache.instanceMetrics_set(Number(inst.id), instanceMetrics_extract(inst));
    }
  }
}

/**
 * Whether every cached instance of a feed carries a terminal status. A fully
 * settled feed can only change by having work appended to it, which the
 * feed-row counters reveal.
 *
 * @param cache - The process cache.
 * @param feedID - The feed to inspect.
 * @returns True when no cached instance could still change status.
 */
export function feedCached_isSettled(cache: ProcCache, feedID: number): boolean {
  for (const id of cache.feedInstanceIDs_get(feedID)) {
    const inst: ProcInstance | undefined = cache.instance_get(id);
    if (inst === undefined || !status_isTerminal(inst.status)) return false;
  }
  return true;
}

/**
 * Derives a feed's delta cursor from what the cache already holds: the newest
 * start or end timestamp across its instances.
 *
 * @param cache - The process cache.
 * @param feedID - The feed whose rows to scan.
 * @returns The newest timestamp, or null when no row carried one.
 *
 * @example
 * const cursor: string | null = feedCursor_derive(cache, 7);
 */
export function feedCursor_derive(cache: ProcCache, feedID: number): string | null {
  let newest: string | null = null;
  for (const id of cache.feedInstanceIDs_get(feedID)) {
    const inst: ProcInstance | undefined = cache.instance_get(id);
    if (!inst) continue;
    newest = isoNewest_pick(newest, inst.startedAt);
    newest = isoNewest_pick(newest, inst.finishedAt);
  }
  return newest;
}
