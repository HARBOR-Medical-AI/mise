/**
 * @file The backfill of jobs' pipeline runs in the /proc cache.
 *
 * Rows restored from an older checkpoint lack which pipeline run made each
 * job. The backfill reads every visible job's row once more, behind the
 * prompt and page by page across a few lanes, until every job knows.
 *
 * Key components:
 * - procPipeline_backfillStart: start the backfill, once per identity.
 * - procPipelineBackfill_status: how far it has read, for `proc stat`.
 *
 * Typical usage:
 * ```typescript
 * procPipeline_backfillStart();
 * ```
 *
 * Dependencies: `@fnndsc/cumin` (cache, instance list contract), `./book`, `./rows`.
 *
 * @module
 */

import {
  chrisConnection,
  errorStack,
  pluginInstancesPage_get,
  procCache_get,
  type ListPage,
  type PluginInstanceData,
  type ProcCache,
} from '@fnndsc/cumin';

import { book_get, PAGE } from './book.js';
import { instanceMetrics_extract } from './rows.js';

/** How many pages the pipeline backfill reads at once. */
const PIPELINE_BACKFILL_LANES: number = 6;

/**
 * How far the backfill of jobs' pipeline runs has read, for `proc stat`.
 *
 * @returns Pages known so far, pages read, and whether it is reading now.
 */
export function procPipelineBackfill_status(): { pages: number; read: number; running: boolean } {
  return { ...book_get().pipelineBackfillProgress };
}

/**
 * Runs tasks a few at a time, in the order given.
 *
 * @param tasks - The work, each started when a lane is free.
 * @param lanes - How many run at once.
 */
async function tasks_runInLanes(tasks: ReadonlyArray<() => Promise<void>>, lanes: number): Promise<void> {
  let next: number = 0;
  const lane = async (): Promise<void> => {
    for (let at: number = next++; at < tasks.length; at = next++) await (tasks[at] as () => Promise<void>)();
  };
  await Promise.all(Array.from({ length: Math.min(lanes, tasks.length) }, lane));
}

/**
 * Reads every visible job's row once more so the cache learns which
 * pipeline run made each (rows restored from an older checkpoint lack it),
 * behind the prompt: started the first time a `find` needs it, and never
 * again once every job knows. Off the lane; a failure leaves the jobs as
 * they were.
 *
 * Page by page across all lanes, not feed by feed: the unknown jobs sit in
 * a few feeds of tens of thousands of jobs each (on one account, three
 * feeds held all 118k), and a feed read one page after another kept every
 * other lane idle for hours (#1253). Each feed's first page says how long
 * it is; every page after it goes in one queue the lanes share.
 *
 * @returns Nothing; the walk runs on.
 */
export function procPipeline_backfillStart(): void {
  if (book_get().pipelineBackfill !== null) return;
  const cache: ProcCache = procCache_get();
  let unknown: boolean = false;
  for (const id of cache.feedIDs_get()) {
    for (const instID of cache.feedInstanceIDs_get(id)) {
      if (cache.instance_get(instID)?.pipelineName === undefined) { unknown = true; break; }
    }
    if (unknown) break;
  }
  if (!unknown) return;
  book_get().pipelineBackfill = (async (): Promise<void> => {
    const client = await chrisConnection.client_get();
    if (!client) return;
    book_get().pipelineBackfillProgress.running = true;
    const feeds: number[] = cache.feedIDs_get().filter((id: number): boolean =>
      cache.feedInstanceIDs_get(id).some((instID: number): boolean => cache.instance_get(instID)?.pipelineName === undefined));
    const merge = (page: ListPage<PluginInstanceData>): void => {
      for (const inst of page.data) {
        const instID: number = Number(inst.id);
        if (cache.instance_get(instID) !== undefined) cache.instanceMetrics_set(instID, instanceMetrics_extract(inst));
      }
      book_get().pipelineBackfillProgress.read += 1;
    };
    const page_read = async (feedID: number, offset: number): Promise<ListPage<PluginInstanceData>> =>
      await pluginInstancesPage_get(client, { feed_id: feedID, limit: PAGE, offset });
    const unknownIn = (feedID: number): number[] => cache.feedInstanceIDs_get(feedID)
      .filter((instID: number): boolean => cache.instance_get(instID)?.pipelineName === undefined);
    // Pages from `from` to the feed's end, queued for the lanes.
    const pages_queue = async (lists: Array<{ feedID: number; from: number; total: number }>): Promise<void> => {
      const rest: Array<{ feedID: number; offset: number }> = [];
      for (const { feedID, from, total } of lists) {
        for (let offset: number = from; offset < total; offset += PAGE) rest.push({ feedID, offset });
      }
      book_get().pipelineBackfillProgress.pages += rest.length;
      await tasks_runInLanes(rest.map(({ feedID, offset }) => async (): Promise<void> => {
        merge(await page_read(feedID, offset));
      }), PIPELINE_BACKFILL_LANES);
    };
    book_get().pipelineBackfillProgress.pages = feeds.length;
    const lists: Array<{ feedID: number; from: number; total: number }> = [];
    await tasks_runInLanes(feeds.map((feedID: number) => async (): Promise<void> => {
      const first: ListPage<PluginInstanceData> = await page_read(feedID, 0);
      merge(first);
      const total: number = first.totalCount ?? first.data.length;
      // CUBE lists a feed newest first, and the jobs an older checkpoint
      // lacks are its older ones: an earlier pass learned the newest, so a
      // pass after a restart starts where the unknown ones begin rather
      // than reading the known head again. One page before it, in case the
      // count drifted; a feed not listed newest first is read whole.
      const ids: number[] = first.data.map((row: PluginInstanceData): number => Number(row.id));
      const newestFirst: boolean = ids.every((id: number, at: number): boolean => at === 0 || id < (ids[at - 1] as number));
      const unknown: number[] = unknownIn(feedID);
      const newestUnknown: number = unknown.length === 0 ? 0 : Math.max(...unknown);
      const knownAbove: number = cache.feedInstanceIDs_get(feedID).filter((instID: number): boolean => instID > newestUnknown).length;
      const from: number = newestFirst ? Math.max(PAGE, Math.floor(knownAbove / PAGE) * PAGE - PAGE) : PAGE;
      lists.push({ feedID, from, total });
    }), PIPELINE_BACKFILL_LANES);
    await pages_queue(lists);
    // What the skip passed over and should not have: read those feeds whole.
    const missed: Array<{ feedID: number; from: number; total: number }> = lists
      .filter(({ feedID, from }: { feedID: number; from: number }): boolean => from > PAGE && unknownIn(feedID).length > 0)
      .map(({ feedID, from }: { feedID: number; from: number }) => ({ feedID, from: PAGE, total: from }));
    if (missed.length > 0) await pages_queue(missed);
  })().catch((error: unknown): void => {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('warning', `proc: reading jobs' pipeline runs failed (${msg})`);
    book_get().pipelineBackfill = null;
  }).finally((): void => {
    book_get().pipelineBackfillProgress.running = false;
  });
}
