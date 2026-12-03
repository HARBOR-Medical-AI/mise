/**
 * @file Feed visits and the roster's sync: the /proc tree's freshness.
 *
 * Every visit is a cheap delta, never a re-crawl. A visit to a loaded feed
 * reads its row, and only when something moved walks the nodes created or
 * finished since its cursor and the ones still running. A visit to the
 * roster reads each collection's newest page and holds its total against
 * the last walk's, promoting itself to the full index walk when a total
 * moved otherwise or the roster has aged.
 *
 * Key components:
 * - feedVisit_sync: one loaded feed brought up to date, visits joined and coalesced.
 * - procRoster_sync, procRoster_syncWithin, procRoster_syncStart: the roster brought up to date.
 * - procRoster_bootSync: a restored roster brought into service at boot.
 *
 * Typical usage:
 * ```typescript
 * await procRoster_syncWithin(ROSTER_LIST_BUDGET_MS);
 * ```
 *
 * Dependencies: `@fnndsc/cumin` (cache, feed and instance list contracts), `./book`, `./rows`,
 * `./feedIndex`, `./catchup`.
 *
 * @module
 */

import {
  chrisConnection,
  errorStack,
  feed_isActive,
  feedsPage_get,
  feedTopology_changed,
  identityCache_usable,
  listPages_walk,
  pluginInstancesPage_get,
  procCache_get,
  publicFeedsPage_get,
  type FeedData,
  type ListPage,
  type PluginInstanceData,
  type ProcCache,
  type ProcFeed,
  type ProcRosterSyncKind,
} from '@fnndsc/cumin';

import {
  book_get,
  FEED_RECHECK_MS,
  FEED_VISIT_COALESCE_MS,
  PAGE,
  ROSTER_DELTA_MIN_MS,
  ROSTER_DELTA_PAGE,
  ROSTER_FULL_WALK_MS,
  type FeedPageFetch,
  type FeedVisit,
  type RosterPeek,
  type RosterTotals,
} from './book.js';
import { procTopologyCatchup_roster } from './catchup.js';
import { arrivalsUnseen_mark, feedCached_isSettled, feedCursor_derive, procCache_build, procFeeds_index } from './feedIndex.js';
import { isoNewest_pick, procFeed_create, procInstanceRow_merge } from './rows.js';

/**
 * Walks one filtered plugin-instance listing for a feed, merging every row.
 *
 * @param cache - The process cache.
 * @param client - Connected chrisapi client.
 * @param params - CUBE filter params beyond feed_id/limit/offset.
 * @param feedID - The feed being walked.
 * @param cursor - The cursor to advance with the rows' timestamps.
 * @returns The advanced cursor.
 */
async function feedRows_merge(
  cache: ProcCache,
  client: NonNullable<Awaited<ReturnType<typeof chrisConnection.client_get>>>,
  params: Record<string, unknown>,
  feedID: number,
  cursor: string | null,
): Promise<string | null> {
  let newest: string | null = cursor;
  for await (const step of listPages_walk(
    (offset: number, limit: number): Promise<ListPage<PluginInstanceData>> =>
      pluginInstancesPage_get(client, { ...params, feed_id: feedID, limit, offset }),
    { pageSize: PAGE },
  )) {
    for (const inst of step.items) {
      procInstanceRow_merge(cache, inst);
      newest = isoNewest_pick(newest, inst.start_date);
      newest = isoNewest_pick(newest, inst.end_date);
    }
  }
  return newest;
}

/**
 * Brings one already-loaded feed up to date with CUBE at the cost the change
 * warrants: a settled feed pays one feed-row fetch per {@link FEED_RECHECK_MS};
 * a feed with running work pays that fetch on every visit; and only when the
 * counters moved (or work is running) does the visit walk the delta —
 * `min_end_date` from the cursor, which yields nodes created OR finished since
 * (CUBE stamps end_date at creation and again at completion) — followed by an
 * `active=true` sweep for the nodes still in flight.
 *
 * Concurrent visits share one in-flight sync, and visits within
 * {@link FEED_VISIT_COALESCE_MS} of each other share the first one's result
 * (a pane tick and an `ls` in the same second are one visit). Failures are
 * surfaced as warnings and never fail the visit: the cache stays as it was.
 *
 * @param feedID - A feed whose topology is already loaded.
 * @param force - Ignore the settled-feed throttle (an explicit refresh).
 * @returns True when the cache reflects CUBE as of this visit (including a
 *   visit that needed no wire), false when the sync failed.
 */
export async function feedVisit_sync(feedID: number, force: boolean = false): Promise<boolean> {
  // As with the walk: only the session's own identity's work joins a visit in flight, or leaves one to be joined.
  const shared: boolean = identityCache_usable();
  const inflight: Promise<boolean> | undefined = shared ? book_get().feedVisitInflight.get(feedID) : undefined;
  if (inflight) return inflight;
  const run: Promise<boolean> = feedVisit_run(feedID, force)
    .then((): boolean => true)
    .catch((error: unknown): boolean => {
      const msg: string = error instanceof Error ? error.message : String(error);
      errorStack.stack_push('warning', `proc feed_${feedID}: live sync failed (${msg}); showing cached state`);
      return false;
    })
    // Its own entry only: a visit that outlived a change of identity does not remove the next identity's.
    .finally((): void => { if (book_get().feedVisitInflight.get(feedID) === run) book_get().feedVisitInflight.delete(feedID); });
  if (shared) book_get().feedVisitInflight.set(feedID, run);
  return run;
}

/**
 * Whether a settled feed was checked recently enough to need no visit:
 * within its re-check window.
 *
 * @param settled - Whether the feed is settled.
 * @param visit - Its last visit, if any.
 * @param now - The time now, in ms.
 * @returns True when the feed may be left as cached.
 */
function settledVisit_isFresh(settled: boolean, visit: FeedVisit | undefined, now: number): boolean {
  return settled && visit !== undefined && now - visit.checkedAt < FEED_RECHECK_MS;
}

/**
 * One visit's work: the feed's row, then, when it moved, the delta walk.
 *
 * @param feedID - A feed whose topology is already loaded.
 * @param force - Ignore the settled-feed throttle.
 * @returns Settles when the visit's work is done.
 */
async function feedVisit_run(feedID: number, force: boolean): Promise<void> {
  const cache: ProcCache = procCache_get();
  const feed: ProcFeed | undefined = cache.feed_get(feedID);
  if (!feed || !cache.topologyLoaded_has(feedID)) return;

  const visit: FeedVisit | undefined = book_get().feedVisits.get(feedID);
  const settled: boolean = feedCached_isSettled(cache, feedID) && !feed_isActive(feed);
  const now: number = Date.now();
  if (!force && visit_isCoalesced(visit, now)) return;
  if (!force && settledVisit_isFresh(settled, visit, now)) return;

  const client = await chrisConnection.client_get();
  if (!client) return;

  const page: ListPage<FeedData> = await feedsPage_get(client, { id: feedID, limit: 1, offset: 0 });
  const row: FeedData | undefined = page.data[0];
  let moved: boolean = !settled || force;
  if (row) {
    const fresh: ProcFeed = procFeed_create(row);
    if (feedTopology_changed(feed, fresh)) moved = true;
    cache.feed_add(fresh);
  }
  if (!moved) {
    book_get().feedVisits.set(feedID, { checkedAt: now, cursor: visit?.cursor ?? null });
    return;
  }

  return feedDelta_walk(cache, client, feedID, visit);
}

/**
 * Whether a feed was visited within the last coalescing window: a visit
 * straight after another shares its answer.
 *
 * @param visit - Its last visit, if any.
 * @param now - The time now, in ms.
 * @returns True when the visit is that recent.
 */
function visit_isCoalesced(visit: FeedVisit | undefined, now: number): boolean {
  return visit !== undefined && now - visit.checkedAt < FEED_VISIT_COALESCE_MS;
}

/**
 * A moved feed's delta walk: the rows that ended since its cursor (all of
 * them without one), then its active rows, the visit recorded with the
 * cursor reached.
 *
 * @param cache - The cache.
 * @param client - The connected client.
 * @param feedID - The feed.
 * @param visit - Its last visit, if any, for its cursor.
 */
async function feedDelta_walk(cache: ProcCache, client: NonNullable<Awaited<ReturnType<typeof chrisConnection.client_get>>>, feedID: number, visit: FeedVisit | undefined): Promise<void> {
  let cursor: string | null = visit?.cursor ?? feedCursor_derive(cache, feedID);
  const since: Record<string, unknown> = cursor ? { min_end_date: cursor } : {};
  cursor = await feedRows_merge(cache, client, since, feedID, cursor);
  cursor = await feedRows_merge(cache, client, { active: true }, feedID, cursor);
  book_get().feedVisits.set(feedID, { checkedAt: Date.now(), cursor });
}

/**
 * Brings the feed roster up to date on a `/proc/jobs` visit. While the roster
 * is younger than {@link ROSTER_FULL_WALK_MS} this is a delta: feeds whose id
 * exceeds the highest known one, from both the owned/shared and the public
 * collections (one call each when nothing is new). Once older, it is the full
 * index walk, which is the only way a feed shared later, or one deleted, is
 * seen. A roster still owned by warmup (not yet `current`) is left alone.
 *
 * @param force - Walk the whole index regardless of age.
 * @returns Feed IDs the sync brought in or found changed: after a full
 *   walk, the reconciliation targets (new, changed, or active feeds); after
 *   a delta, the newly seen feeds. Empty when nothing moved or the roster
 *   was left alone.
 */
export async function procRoster_sync(force: boolean = false): Promise<number[]> {
  // Work begun under another identity, or done as another user, syncs for itself: it neither joins the
  // session's sync nor leaves its own to be joined, and its end touches none of the session's bookkeeping.
  if (!identityCache_usable()) {
    return procRoster_run(force).catch((error: unknown): number[] => {
      const msg: string = error instanceof Error ? error.message : String(error);
      errorStack.stack_push('warning', `proc roster: live sync failed (${msg}); showing cached roster`);
      return [];
    });
  }
  if (book_get().rosterSyncInflight) {
    // A forced walk asked during a delta is not that delta: it waits for it,
    // then walks (the operator's REFRESH would otherwise see nothing new).
    const under: Promise<number[]> = book_get().rosterSyncInflight as Promise<number[]>;
    if (!force || book_get().rosterSyncInflightFull) return under;
    await under.catch((): number[] => []);
    return procRoster_sync(true);
  }
  const cache: ProcCache = procCache_get();
  const kind: ProcRosterSyncKind | null = procRosterSync_kind(cache, force);
  if (rosterDelta_throttled(kind, force)) return [];
  if (kind !== null) cache.rosterSync_progress(kind);
  const run: Promise<number[]> = procRoster_run(force)
    .catch((error: unknown): number[] => {
      const msg: string = error instanceof Error ? error.message : String(error);
      errorStack.stack_push('warning', `proc roster: live sync failed (${msg}); showing cached roster`);
      return [];
    })
    .finally((): void => {
      // Its own bookkeeping only: a sync that outlived a change of identity leaves the next identity's as it is.
      if (book_get().rosterSyncInflight !== run) return;
      book_get().rosterSyncInflight = null; book_get().rosterSyncInflightFull = false; book_get().rosterSyncedAt = Date.now(); cache.rosterSync_clear();
    });
  book_get().rosterSyncInflight = run;
  book_get().rosterSyncInflightFull = kind === 'full';
  return run;
}

/**
 * Whether an unforced delta comes too soon after the last sync to be worth
 * a word to CUBE: every `/proc/jobs` listing (and every `cd` into a feed,
 * which lists it) would otherwise ask, and the surfaces re-ask on a timer.
 * REFRESH forces one; a full walk is never throttled.
 *
 * @param kind - The sync that would run.
 * @param force - Whether the operator asked for it.
 * @returns True when it is skipped.
 */
function rosterDelta_throttled(kind: ProcRosterSyncKind | null, force: boolean): boolean {
  if (force || kind !== 'delta' || book_get().rosterSyncedAt === 0) return false;
  const since: number = Date.now() - book_get().rosterSyncedAt;
  return since >= 0 && since < ROSTER_DELTA_MIN_MS;
}

/**
 * Which roster walk a sync would run now, or null when the cache is not in service.
 *
 * @param cache - The process cache.
 * @param force - Whether the operator asked for the full walk.
 * @returns `full`, `delta`, or null.
 */
function procRosterSync_kind(cache: ProcCache, force: boolean): ProcRosterSyncKind | null {
  if (!cache.built || cache.lifecycle_get().state !== 'current') return null;
  return force || Date.now() - book_get().rosterWalkedAt >= ROSTER_FULL_WALK_MS ? 'full' : 'delta';
}

/**
 * Waits for the roster's sync at most `budgetMs`: a quick CUBE lands what it
 * found in the answer (a share is seen on the next look), a slow one is left
 * to land behind it, announced as arrivals, and the listing answers from the
 * cache. A listing never waits on CUBE longer than the budget.
 *
 * @param budgetMs - How long the caller may wait.
 *
 * @example
 * await procRoster_syncWithin(ROSTER_LIST_BUDGET_MS);
 */
export async function procRoster_syncWithin(budgetMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const budget: Promise<void> = new Promise((resolve: () => void): void => {
    timer = setTimeout(resolve, budgetMs);
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    await Promise.race([procRoster_sync().then((): void => undefined), budget]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Starts the roster's sync and returns at once. The roster is index
 * movement: a command that lists it answers from the cache now, the walk
 * runs off the session's lane (deduped with any sync in flight), the
 * prompt names it while it runs, and arrivals land as they do today.
 *
 * @param force - Whether to run the full walk regardless of the timer.
 * @returns The walk started or already in flight, or `none` when the cache is not in service.
 */
export function procRoster_syncStart(force: boolean = false): ProcRosterSyncKind | 'none' {
  const cache: ProcCache = procCache_get();
  const inflight: ProcRosterSyncKind | null = cache.rosterSync_get();
  if (inflight === 'delta' && force) {
    // The operator's REFRESH during a delta: the whole walk follows it.
    void procRoster_sync(true);
    return 'full';
  }
  if (inflight !== null) return inflight;
  const kind: ProcRosterSyncKind | null = procRosterSync_kind(cache, force);
  if (kind === null || rosterDelta_throttled(kind, force)) return 'none';
  void procRoster_sync(force);
  return kind;
}

/**
 * One roster sync's work: the full walk when forced or aged, a delta otherwise.
 *
 * @param force - Walk the whole index regardless of age.
 * @returns The feed IDs the sync brought in or found changed.
 */
async function procRoster_run(force: boolean): Promise<number[]> {
  const cache: ProcCache = procCache_get();
  if (!cache.built || cache.lifecycle_get().state !== 'current') return [];

  if (force || Date.now() - book_get().rosterWalkedAt >= ROSTER_FULL_WALK_MS) {
    return procCache_build();
  }

  const client = await chrisConnection.client_get();
  if (!client) return [];
  return procRosterDelta_run(cache, client);
}

/**
 * One collection's newest page, read unfiltered. CUBE orders feeds newest
 * first, so the page carries every feed newer than the roster's highest id
 * unless more than a page arrived, and its total is the collection's whole
 * count — the yardstick a share, an unshare or a deletion moves.
 *
 * @param page_fetch - Fetches one page of the collection.
 * @param maxKnown - The roster's highest feed id (0 for an empty roster).
 * @returns The newer feeds, the total, and whether the page overflowed.
 */
async function rosterCollection_peek(page_fetch: FeedPageFetch, maxKnown: number): Promise<RosterPeek> {
  const page: ListPage<FeedData> = await page_fetch({ limit: ROSTER_DELTA_PAGE, offset: 0 });
  const rows: ProcFeed[] = page.data.map(procFeed_create);
  const newer: ProcFeed[] = rows.filter((feed: ProcFeed): boolean => feed.id > maxKnown);
  const overflow: boolean = rows.length > 0 && newer.length === rows.length
    && page.totalCount !== null && page.totalCount > rows.length;
  return { newer, total: page.totalCount, overflow };
}

/**
 * Whether a collection's total moved by more than its newer rows account
 * for: a feed arrived or left under the newest page, which only the full
 * walk can place. An overflowed page, or a collection without a yardstick,
 * cannot say.
 *
 * @param collection - The collection peeked.
 * @param peek - What its newest page read.
 * @returns True when the total moved.
 */
function rosterTotal_moved(collection: keyof RosterTotals, peek: RosterPeek): boolean {
  const expected: number | null = book_get().rosterTotals[collection];
  if (expected === null || peek.total === null || peek.overflow) return false;
  return peek.total !== expected + peek.newer.length;
}

/**
 * Brings the roster up to date without walking the whole index: each
 * collection's newest page is read, its feeds newer than the roster are
 * adopted, and its total is held against the last walk's. A total that
 * moved otherwise — a feed shared to this identity, one unshared, one
 * deleted — promotes the visit to the full walk, which places it. A page
 * that overflowed is followed by the walk of everything newer than the
 * roster, by id.
 *
 * @param cache - The process cache.
 * @param client - Connected chrisapi client.
 * @returns The feed IDs added; after a promotion, the full walk's reconciliation targets.
 */
async function procRosterDelta_run(
  cache: ProcCache,
  client: NonNullable<Awaited<ReturnType<typeof chrisConnection.client_get>>>,
): Promise<number[]> {
  const knownIDs: number[] = cache.feedIDs_get();
  const maxKnown: number = knownIDs.length > 0 ? Math.max(...knownIDs) : 0;
  const ownedFetch: FeedPageFetch = (params: Record<string, unknown>): Promise<ListPage<FeedData>> =>
    feedsPage_get(client, params);
  const publicFetch: FeedPageFetch = async (params: Record<string, unknown>): Promise<ListPage<FeedData>> =>
    (await publicFeedsPage_get(client, params)) ?? { data: [], totalCount: 0 };

  const owned: RosterPeek = await rosterCollection_peek(ownedFetch, maxKnown);
  const pub: RosterPeek = await rosterCollection_peek(publicFetch, maxKnown);
  if (rosterTotal_moved('owned', owned) || rosterTotal_moved('public', pub)) {
    cache.rosterSync_progress('full');
    return procCache_build();
  }

  const fresh: Map<number, ProcFeed> = new Map();
  for (const feed of [...owned.newer, ...pub.newer]) fresh.set(feed.id, feed);
  if (owned.overflow || pub.overflow) {
    const minID: number = maxKnown + 1;
    await procFeeds_index(
      (params: Record<string, unknown>): Promise<ListPage<FeedData>> => ownedFetch({ ...params, min_id: minID }),
      fresh,
    );
    await procFeeds_index(
      (params: Record<string, unknown>): Promise<ListPage<FeedData>> => publicFetch({ ...params, min_id: minID }),
      fresh,
    );
  }
  book_get().rosterTotals = { owned: owned.total, public: pub.total };
  for (const feed of fresh.values()) cache.feed_add(feed);
  cache.arrivals_note(Array.from(fresh.keys()));
  await arrivalsUnseen_mark(cache, Array.from(fresh.keys()));
  procTopologyCatchup_roster(cache);
  return Array.from(fresh.keys());
}

/**
 * Brings a restored roster into service at boot without walking the whole
 * feed index: feeds newer than the highest restored id are added (one call
 * per collection when nothing is new), and the cache is marked built so
 * visits can begin. Counters of restored feeds stay as checkpointed until a
 * visit or the full walk the host runs in the background afterwards.
 *
 * @returns The feed IDs added.
 * @throws {Error} When not connected or the roster is empty (nothing was
 *   restored) — the host then falls back to the full index build.
 */
export async function procRoster_bootSync(): Promise<number[]> {
  const cache: ProcCache = procCache_get();
  if (cache.feedIDs_get().length === 0) throw new Error('no restored roster to bring into service');
  const client = await chrisConnection.client_get();
  if (!client) throw new Error('not connected');
  const added: number[] = await procRosterDelta_run(cache, client);
  cache.built_set();
  return added;
}
