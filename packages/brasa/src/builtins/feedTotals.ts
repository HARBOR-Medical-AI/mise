/**
 * @file A feed's totals, derived from resident nodes: the roster's SIZE and
 * TIME. Pure over the cache, no wire, no imports beyond types — so a test
 * can load it without the proc builtin's whole graph.
 *
 * @module
 */
import type { ProcCache, ProcInstance } from '@fnndsc/cumin';

/** A feed's totals as the roster reports them. */
export interface FeedTotals {
  sizeBytes?: number;
  wallSeconds?: number;
}

/** Running accumulator of byte and timestamp observations across a feed's instances. */
interface FeedTotalsSpan {
  /** Sum of observed output bytes. */
  bytes: number;
  /** Whether at least one instance reported `outputBytes`. */
  hasBytes: boolean;
  /** Earliest `startedAt` timestamp observed. */
  start: string | undefined;
  /** Latest `finishedAt` timestamp observed. */
  end: string | undefined;
  /** True while every started instance has also finished. */
  allEnded: boolean;
}

/**
 * Folds one plugin instance's output bytes and timestamps into the feed span.
 *
 * @param span - The accumulator for the feed.
 * @param inst - The plugin instance to fold.
 */
function instanceTotals_accumulate(span: FeedTotalsSpan, inst: ProcInstance): void {
  if (inst.outputBytes !== undefined) {
    span.bytes += inst.outputBytes;
    span.hasBytes = true;
  }
  if (inst.startedAt && (span.start === undefined || inst.startedAt < span.start)) {
    span.start = inst.startedAt;
  }
  if (inst.finishedAt) {
    if (span.end === undefined || inst.finishedAt > span.end) span.end = inst.finishedAt;
  } else if (inst.startedAt) {
    span.allEnded = false;
  }
}

/**
 * Derives a feed's totals from its resident nodes — no wire: the sum of
 * output bytes, and the wall span from the first start to the last end
 * (to now while a node still runs). A feed whose topology is not resident
 * has no totals, and says so by their absence — never a zero.
 *
 * @param cache - The process cache.
 * @param feedID - The feed.
 * @returns The totals that could be derived.
 */
export function feedTotals_derive(
  cache: Pick<ProcCache, 'topologyLoaded_has' | 'feedInstanceIDs_get' | 'instance_get'>,
  feedID: number,
): FeedTotals {
  if (!cache.topologyLoaded_has(feedID)) return {};
  const span: FeedTotalsSpan = { bytes: 0, hasBytes: false, start: undefined, end: undefined, allEnded: true };
  for (const id of cache.feedInstanceIDs_get(feedID)) {
    const inst: ProcInstance | undefined = cache.instance_get(id);
    if (inst) instanceTotals_accumulate(span, inst);
  }
  const totals: FeedTotals = {};
  if (span.hasBytes) totals.sizeBytes = span.bytes;
  if (span.start !== undefined) {
    const until: number = span.allEnded && span.end !== undefined ? Date.parse(span.end) : Date.now();
    totals.wallSeconds = Math.max(0, Math.round((until - Date.parse(span.start)) / 1000));
  }
  return totals;
}
