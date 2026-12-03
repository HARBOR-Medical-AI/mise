/**
 * @file The /proc path grammar.
 *
 * Names the parts of a `/proc/jobs/...` path: the feed, the job, the
 * virtual file, and the remainder beneath a job's `data` link. Both the
 * provider and the reading of the tree (a path naming one feed needs that
 * feed alone) parse paths with it.
 *
 * Key components:
 * - PROC_JOBS_PREFIX: the mount point.
 * - INSTANCE_FILES, FEED_FILES: the virtual files in a job's and a feed's folder.
 * - procPath_parse: a path's feed, job, virtual file and data remainder.
 *
 * Typical usage:
 * ```typescript
 * const { feedID, instanceID } = procPath_parse('/proc/jobs/feed_7/pl-dircopy_12');
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/** Virtual filenames inside each instance directory. */
export const INSTANCE_FILES: ReadonlySet<string> = new Set(['status', 'params', 'log', 'data']);
/** Virtual filenames inside each feed directory. */
export const FEED_FILES: ReadonlySet<string> = new Set(['status', 'title', 'note']);

/** Where the jobs tree is mounted. */
export const PROC_JOBS_PREFIX: string = '/proc/jobs';

/**
 * Parses a `/proc/jobs` path into the feed, job and virtual file it names.
 *
 * @param pathStr - An absolute `/proc/jobs/...` path, without a trailing slash.
 * @returns The feed id, the job id, the virtual file, and the remainder below
 *   a job's `data` link; each null when the path does not name one.
 *
 * @example
 * procPath_parse('/proc/jobs/feed_7/pl-dircopy_12/status');
 * // { feedID: 7, instanceID: 12, virtualFile: 'status', dataRemainder: null }
 */
export function procPath_parse(pathStr: string): {
  feedID: number | null;
  instanceID: number | null;
  virtualFile: string | null;
  /**
   * Set when the path descends THROUGH an instance's `data` link: the
   * portion after `data`, '' for the link itself. Everything under the
   * link belongs to the link's CFS target, not to `/proc`.
   */
  dataRemainder: string | null;
} {
  const parts: string[] = procRelative_read(pathStr).split('/').filter(Boolean);
  let feedID: number | null = null;
  let instanceID: number | null = null;
  let virtualFile: string | null = null;
  let dataRemainder: string | null = null;

  if (parts.length >= 1) {
    const feedMatch: RegExpMatchArray | null = parts[0].match(/^feed_(\d+)$/);
    if (feedMatch) feedID = parseInt(feedMatch[1], 10);
  }

  // A `data` segment directly after an instance segment starts the link's
  // subtree: the instance is the one before it, whatever follows is the
  // remainder inside the CFS target.
  for (let index: number = 2; index < parts.length; index++) {
    if (parts[index] !== 'data') continue;
    const inst: number | null = segmentInstance_parse(parts[index - 1]);
    if (inst === null) continue;
    instanceID = inst;
    virtualFile = 'data';
    dataRemainder = parts.slice(index + 1).join('/');
    return { feedID, instanceID, virtualFile, dataRemainder };
  }

  if (parts.length >= 2) {
    const lastPart: string = parts[parts.length - 1];
    if (FEED_FILES.has(lastPart) || INSTANCE_FILES.has(lastPart)) {
      virtualFile = lastPart;
      if (parts.length >= 3) instanceID = segmentInstance_parse(parts[parts.length - 2]);
    } else {
      instanceID = segmentInstance_parse(lastPart);
    }
  }

  return { feedID, instanceID, virtualFile, dataRemainder };
}

/**
 * A path below the mount, without the mount: '' for the mount itself, and
 * a path outside it as it stands.
 *
 * @param pathStr - An absolute path, without a trailing slash.
 * @returns The path relative to `/proc/jobs`.
 */
function procRelative_read(pathStr: string): string {
  if (pathStr === PROC_JOBS_PREFIX) return '';
  if (pathStr.startsWith(`${PROC_JOBS_PREFIX}/`)) return pathStr.slice(PROC_JOBS_PREFIX.length + 1);
  return pathStr;
}

/**
 * The job id a path segment names by its `_<id>` suffix (`pl-dircopy_12`).
 *
 * @param segment - One segment of a path.
 * @returns The id, or null when the segment names no job.
 */
function segmentInstance_parse(segment: string): number | null {
  const instMatch: RegExpMatchArray | null = segment.match(/_(\d+)$/);
  return instMatch ? parseInt(instMatch[1], 10) : null;
}
