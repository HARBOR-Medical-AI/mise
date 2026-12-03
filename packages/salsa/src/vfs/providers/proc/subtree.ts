/**
 * @file The walk of a /proc subtree from the cache.
 *
 * `find` under `/proc/jobs` is answered from the cache, asking CUBE
 * nothing: a feed's `status`, `title` and `note` and its root jobs; a job's
 * `status`, `params`, `log`, its `data` link when it has output space, and
 * its children; each job carrying its status, plugin and pipeline run for a
 * test to ask. A feed whose jobs are not indexed yet is left to the walk.
 *
 * Key components:
 * - SubtreeWalk: one walk's cache and what it has gathered.
 * - subtreeFeed_add: a feed's files and jobs, or the feed left to the walk.
 * - subtreeJobInside_add: a job's files, its data link and its children.
 *
 * Typical usage:
 * ```typescript
 * const walk: SubtreeWalk = { cache: procCache_get(), entries: [], unanswered: [] };
 * subtreeFeed_add(walk, 5, '', 1);
 * ```
 *
 * Dependencies: `@fnndsc/cumin` (the cache), `@fnndsc/fond` (the subtree's shape).
 *
 * @module
 */

import type { ProcCache, ProcInstance } from '@fnndsc/cumin';
import type { VFSSubtreeEntry } from '@fnndsc/fond';

/**
 * One subtree walk: the cache it reads and what it has gathered, in
 * listing order.
 *
 * @example
 * ```ts
 * const walk: SubtreeWalk = { cache: procCache_get(), entries: [], unanswered: [] };
 * ```
 */
export interface SubtreeWalk {
  /** The cache the walk reads. */
  readonly cache: ProcCache;
  /** Every entry found, in the order its listings give it. */
  readonly entries: VFSSubtreeEntry[];
  /** Folders (`rel` paths) whose contents must be walked instead. */
  readonly unanswered: string[];
}

/**
 * Adds one virtual file.
 *
 * @param walk - The walk.
 * @param rel - Its folder, relative to the subtree's root ('' for the root).
 * @param name - The file's name.
 * @param depth - Its depth below the root.
 */
function subtreeFile_add(walk: SubtreeWalk, rel: string, name: string, depth: number): void {
  walk.entries.push({ rel: rel === '' ? name : `${rel}/${name}`, depth, item: { name, type: 'file', size: 0, owner: '', date: '' } });
}

/**
 * A job's attributes for a test to ask: its status, its plugin, and which
 * pipeline run made it ('' for a direct run; absent until a row said).
 *
 * @param inst - The job.
 * @returns The attributes.
 */
function jobAttrs_build(inst: ProcInstance): Record<string, string> {
  return {
    status: inst.status ?? 'unknown',
    plugin: inst.pluginName,
    ...(inst.pipelineName !== undefined ? { pipeline: inst.pipelineName ?? '' } : {}),
    ...(inst.workflowID !== undefined ? { workflow: inst.workflowID === null ? '' : String(inst.workflowID) } : {}),
  };
}

/**
 * Adds one job, and everything inside it; nothing for a job the cache lacks.
 *
 * @param walk - The walk.
 * @param id - The job's id.
 * @param rel - Its folder, relative to the subtree's root.
 * @param depth - Its depth below the root.
 */
function subtreeJob_add(walk: SubtreeWalk, id: number, rel: string, depth: number): void {
  const inst: ProcInstance | undefined = walk.cache.instance_get(id);
  if (inst === undefined) return;
  const name: string = `${inst.pluginName}_${id}`;
  const here: string = rel === '' ? name : `${rel}/${name}`;
  walk.entries.push({
    rel: here, depth,
    item: { name, type: 'job', size: 0, owner: '', date: inst.startedAt ?? '', status: inst.status ?? 'unknown' },
    attrs: jobAttrs_build(inst),
  });
  subtreeJobInside_add(walk, id, here, depth + 1);
}

/**
 * Adds what is inside a job: its files, its `data` link when it has output
 * space, and its children; nothing for a job the cache lacks.
 *
 * @param walk - The walk.
 * @param id - The job's id.
 * @param rel - The job's own folder, relative to the subtree's root.
 * @param depth - The depth of what is inside it.
 *
 * @example
 * ```ts
 * subtreeJobInside_add({ cache: procCache_get(), entries: [], unanswered: [] }, 10, '', 1);
 * ```
 */
export function subtreeJobInside_add(walk: SubtreeWalk, id: number, rel: string, depth: number): void {
  const inst: ProcInstance | undefined = walk.cache.instance_get(id);
  if (inst === undefined) return;
  for (const name of ['status', 'params', 'log']) subtreeFile_add(walk, rel, name, depth);
  if (inst.outputPath !== null) walk.entries.push({ rel: `${rel}/data`, depth, item: { name: 'data', type: 'link', size: 0, owner: '', date: '' } });
  for (const child of walk.cache.children_get(id)) subtreeJob_add(walk, child, rel, depth);
}

/**
 * Adds what is inside a feed: its files and its root jobs; a feed whose
 * jobs are not indexed yet is left to the walk.
 *
 * @param walk - The walk.
 * @param id - The feed's id.
 * @param rel - The feed's own folder, relative to the subtree's root.
 * @param depth - The depth of what is inside it.
 *
 * @example
 * ```ts
 * subtreeFeed_add({ cache: procCache_get(), entries: [], unanswered: [] }, 5, 'feed_5', 2);
 * ```
 */
export function subtreeFeed_add(walk: SubtreeWalk, id: number, rel: string, depth: number): void {
  if (!walk.cache.topologyLoaded_has(id)) { walk.unanswered.push(rel); return; }
  for (const name of ['status', 'title', 'note']) subtreeFile_add(walk, rel, name, depth);
  for (const root of walk.cache.feedRoots_get(id)) subtreeJob_add(walk, root, rel, depth);
}
