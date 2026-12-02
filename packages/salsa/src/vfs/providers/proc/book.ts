/**
 * @file The bookkeeping of the /proc tree's reading.
 *
 * What has been visited and when, what is being read now, and where an
 * interrupted walk left off, kept per identity; and the tunables that pace
 * the reading (page sizes, re-check intervals, the roster's budgets).
 *
 * Key components:
 * - ProcBookkeeping, book_get: one identity's bookkeeping, the one instance.
 * - FeedVisit, RosterTotals, RosterPeek, ProcTopologySweepState: its parts.
 * - FeedPageFetch: one page of a feed collection.
 * - PAGE, FEED_WALK_IN_FLIGHT, FEED_RECHECK_MS, ROSTER_FULL_WALK_MS,
 *   FEED_VISIT_COALESCE_MS, ROSTER_DELTA_PAGE, ROSTER_LIST_BUDGET_MS,
 *   ROSTER_DELTA_MIN_MS: the reading's pace.
 *
 * Typical usage:
 * ```typescript
 * book_get().feedVisits.delete(feedID);
 * ```
 *
 * Dependencies: `@fnndsc/cumin` (identityOwned_make, the wire types).
 *
 * @module
 */

import { identityOwned_make, type FeedData, type ListPage, type ProcFeed } from '@fnndsc/cumin';

/** Fetches one page of a paginated feed collection through the wire contract. */
export type FeedPageFetch = (params: Record<string, unknown>) => Promise<ListPage<FeedData>>;

/** Rows per page of a CUBE list walk. */
export const PAGE: number = 100;
/** Pages of one feed's topology walk fetched at once (PACS plural's precedent: four). */
export const FEED_WALK_IN_FLIGHT: number = 4;
/** How long a settled feed's counters are trusted before a visit re-checks them. */
export const FEED_RECHECK_MS: number = 10 * 60 * 1000;
/** How old the roster may be before a visit walks the whole feed index again. */
export const ROSTER_FULL_WALK_MS: number = 10 * 60 * 1000;
/** Visits to one feed closer together than this share the first visit's result. */
export const FEED_VISIT_COALESCE_MS: number = 1000;
/**
 * Rows of a collection's newest page a roster delta reads. CUBE orders feeds
 * newest first, so the page holds every feed newer than the roster unless
 * more than this many arrived between two visits; it is small because the
 * surfaces re-ask the roster on a timer.
 */
export const ROSTER_DELTA_PAGE: number = 20;

/**
 * How long listing `/proc/jobs` waits for the roster's sync before answering
 * from the cache: long enough for a quick CUBE to show a feed shared since
 * the last look, short enough that a slow one is never felt.
 */
export const ROSTER_LIST_BUDGET_MS: number = 250;

/** The least time between two unforced roster deltas. */
export const ROSTER_DELTA_MIN_MS: number = 60 * 1000;

/**
 * Per-feed visit bookkeeping. Session memory only — never checkpointed; a
 * restart simply re-derives the cursor from the cached instance timestamps.
 *
 * @example
 * const visit: FeedVisit = { checkedAt: Date.now(), cursor: null };
 */
export interface FeedVisit {
  /** Wall-clock ms of the last feed-row check. */
  checkedAt: number;
  /**
   * Newest CUBE timestamp seen on this feed's rows, the `min_end_date` lower
   * bound for the next delta walk; null when no row has carried a timestamp
   * yet (the next delta is then a full walk).
   */
  cursor: string | null;
}


/**
 * Each feed collection's total as the last walk read it: the yardstick a
 * roster delta holds its newest page against. A total that moved by more
 * than the page's newer rows account for means a feed arrived or left
 * without a new id — a share, an unshare, a deletion — which only a full
 * walk can place. Null until a walk has read the collection (a restored
 * roster has no yardstick yet; its first delta takes what it reads).
 *
 * @example
 * const totals: RosterTotals = { owned: 12, public: null };
 */
export interface RosterTotals {
  /** The owned-and-shared collection (`/api/v1/`). */
  owned: number | null;
  /** The public collection; null as well when its source failed. */
  public: number | null;
}


/**
 * What a roster delta reads from one collection's newest page.
 *
 * @example
 * const peek: RosterPeek = { newer: [], total: 12, overflow: false };
 */
export interface RosterPeek {
  /** The page's feeds newer than the roster's highest id. */
  newer: ProcFeed[];
  /** The collection's total as the page reported it. */
  total: number | null;
  /**
   * Every row of the page was newer and more rows exist, so feeds newer than
   * the roster may lie beyond the page.
   */
  overflow: boolean;
}

/**
 * Private continuation state retained when a topology page request fails.
 *
 * @example
 * const state: ProcTopologySweepState = {
 *   offset: 0, total: 0, fetchedInstanceIDs: new Set(), seenInstanceIDs: new Set(), seenFeedIDs: new Set(),
 * };
 */
export interface ProcTopologySweepState {
  /** The next page's offset. */
  offset: number;
  /** The listing's total as latched; 0 while unknown. */
  total: number;
  /** Every instance the sweep has read. */
  fetchedInstanceIDs: Set<number>;
  /** The instances read whose feed the roster holds. */
  seenInstanceIDs: Set<number>;
  /** The feeds those instances belong to. */
  seenFeedIDs: Set<number>;
}

/**
 * The bookkeeping of the proc tree's reading, for one identity: what has
 * been visited and when, what is being read now, where an interrupted walk
 * left off. It is one identity's. The session's own current work shares
 * one; it is made anew at each change of identity; and work begun before
 * such a change, or done as another user, has one of its own (see
 * `identityOwned_make`): so a visit begun as one identity neither tells the
 * next that a feed of the same number is fresh, nor moves its cursor, nor
 * is joined by it.
 *
 * @example
 * const book: ProcBookkeeping = book_get();
 */
export interface ProcBookkeeping {
  /** When each feed was last checked, and the newest timestamp seen on its rows. */
  feedVisits: Map<number, FeedVisit>;
  /** The visits under way, by feed, which a second asker joins. */
  feedVisitInflight: Map<number, Promise<boolean>>;
  /** When the whole roster was last walked (0: never). */
  rosterWalkedAt: number;
  /** The roster sync under way, which a second asker joins. */
  rosterSyncInflight: Promise<number[]> | null;
  /** Whether the sync in flight walks the whole index (a forced one waits out a delta, then walks). */
  rosterSyncInflightFull: boolean;
  /** When the last roster sync settled (0: none yet). */
  rosterSyncedAt: number;
  /** Each feed collection's total as the last walk read it. */
  rosterTotals: RosterTotals;
  /** The topology sweep under way. */
  procTopologyPromise: Promise<void> | null;
  /** Why the last topology sweep failed, when it did. */
  procTopologyFailure: string | undefined;
  /** Where an interrupted topology sweep left off. */
  procTopologyResumeState: ProcTopologySweepState | null;
  /** The feeds an interrupted scoped sweep still owes. */
  procTopologyScopedResumeFeedIDs: number[] | null;
  /** The feed-index walk in flight, which every caller that needs one joins. */
  procCacheBuildPromise: Promise<number[]> | null;
  /** The backfill of jobs' pipeline runs, once per identity; null until started. */
  pipelineBackfill: Promise<void> | null;
  /** How far the backfill has read: pages known so far, pages read, and whether it is reading. */
  pipelineBackfillProgress: { pages: number; read: number; running: boolean };
  /** Feeds waiting for their topology walk, in the order the roster found them. */
  topologyCatchupQueue: number[];
  /** The feeds queued, for a cheap membership test. */
  topologyCatchupQueued: Set<number>;
  /** The runner draining the queue, when one is. */
  topologyCatchupRun: Promise<void> | null;
}

/** The bookkeeping for the work that asks: see {@link ProcBookkeeping}. */
export const book_get: () => ProcBookkeeping = identityOwned_make((): ProcBookkeeping => ({
  feedVisits: new Map(),
  feedVisitInflight: new Map(),
  rosterWalkedAt: 0,
  rosterSyncInflight: null,
  rosterSyncInflightFull: false,
  rosterSyncedAt: 0,
  rosterTotals: { owned: null, public: null },
  procTopologyPromise: null,
  procTopologyFailure: undefined,
  procTopologyResumeState: null,
  procTopologyScopedResumeFeedIDs: null,
  procCacheBuildPromise: null,
  pipelineBackfill: null,
  pipelineBackfillProgress: { pages: 0, read: 0, running: false },
  topologyCatchupQueue: [],
  topologyCatchupQueued: new Set(),
  topologyCatchupRun: null,
}));
