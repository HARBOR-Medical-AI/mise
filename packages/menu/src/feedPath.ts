/**
 * @file Where a feed lives, by path: its data under an owner's
 * `~/feeds/feed_N`, and its job history projected at `/proc/jobs/feed_N`.
 *
 * Every surface and command that reads a feed id off a path, or turns one
 * place into the other, reads this grammar. A feed's data is under its
 * owner's home, which for a feed shared with the viewer is not the
 * viewer's home.
 *
 * Key components:
 * - feedId_parse: the feed id a path is in, anchored at a `feeds/feed_N` or
 *   `proc/jobs/feed_N` segment pair (or a bare `feed_N`).
 * - feedRef_parse: a feed as typed — an id, `feed_N`, or a feed path.
 * - feedPath_isData: whether a path is in a feed's data (`…/feeds/feed_N`).
 * - feedProc_path: a feed's `/proc/jobs/feed_N` projection.
 * - feedData_path: a `/proc/jobs/feed_N/…` path mapped to its owner's data.
 *
 * Typical usage:
 * ```ts
 * feedId_parse('/home/chris/feeds/feed_12/pl-dircopy_3/data'); // 12
 * feedData_path('alice', '/proc/jobs/feed_12/pl-dircopy_3/data');
 * // '/home/alice/feeds/feed_12/pl-dircopy_3/data'
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/** A feed id anchored at `feeds/feed_N` or `proc/jobs/feed_N`, segment by segment. */
const FEED_IN_PATH: RegExp = /(?:^|\/)(?:feeds|proc\/jobs)\/feed_(\d+)(?:\/|$)/;

/** A feed named alone: `feed_N`, with an optional trailing slash. */
const FEED_NAMED: RegExp = /^feed_(\d+)\/?$/;

/** A path inside a feed's data: under `/feeds/feed_N`. */
const FEED_DATA: RegExp = /\/feeds\/feed_\d+(?:\/|$)/;

/** The projection root of every feed's job history. */
const PROC_JOBS: string = '/proc/jobs/';

/**
 * The feed id a path is in.
 *
 * The id is read only where the grammar puts it: after a `feeds/` segment
 * (an owner's data, `~/feeds/feed_N`) or a `proc/jobs/` pair (the job
 * projection), or as a bare `feed_N`. A `feed_N` folder elsewhere — say
 * inside a node's output — is not a feed.
 *
 * @param path - A path, absolute or as typed.
 * @returns The feed id, or null when the path is not in a feed.
 *
 * @example
 * ```ts
 * feedId_parse('/proc/jobs/feed_7/pl-x_9'); // 7
 * feedId_parse('feed_7');                    // 7
 * feedId_parse('/home/u/data/feed_7');       // null
 * ```
 */
export function feedId_parse(path: string): number | null {
  const match: RegExpExecArray | null = FEED_IN_PATH.exec(path) ?? FEED_NAMED.exec(path);
  return match === null ? null : Number(match[1]);
}

/**
 * A feed as an operator names it on a command line: a bare id, a `feed_N`
 * name, or any path `feedId_parse` reads a feed from. Feed 0 does not exist.
 *
 * @param text - What the operator typed.
 * @returns The feed id, or null when nothing in it names a feed.
 *
 * @example
 * ```ts
 * feedRef_parse('12');                // 12
 * feedRef_parse('/proc/jobs/feed_12'); // 12
 * feedRef_parse('0');                 // null
 * ```
 */
export function feedRef_parse(text: string): number | null {
  const feedID: number | null = /^\d+$/.test(text) ? Number(text) : feedId_parse(text);
  return feedID !== null && feedID > 0 ? feedID : null;
}

/**
 * Whether a path is in a feed's data, the place a run appends to the feed
 * rather than starting a new one: anything under `/feeds/feed_N`, the feed
 * root included.
 *
 * @param path - An absolute path.
 * @returns True under `/feeds/feed_N`; false elsewhere, `/proc/jobs` included.
 *
 * @example
 * ```ts
 * feedPath_isData('/home/chris/feeds/feed_12/pl-dircopy_3'); // true
 * feedPath_isData('/proc/jobs/feed_12');                     // false
 * ```
 */
export function feedPath_isData(path: string): boolean {
  return FEED_DATA.test(path);
}

/**
 * A feed's job-history projection.
 *
 * @param feedId - The feed id.
 * @returns `/proc/jobs/feed_<feedId>`.
 *
 * @example
 * ```ts
 * feedProc_path(12); // '/proc/jobs/feed_12'
 * ```
 */
export function feedProc_path(feedId: number): string {
  return `${PROC_JOBS}feed_${String(feedId)}`;
}

/**
 * The data a `/proc/jobs` path projects: the same feed and nodes under
 * the feed owner's `~/feeds`. The owner, not the viewer: a feed shared
 * with the viewer keeps its data in the home of whoever owns it.
 *
 * @param owner - The feed's owner (a CUBE user name).
 * @param procPath - A path at or under `/proc/jobs/feed_N`.
 * @returns `/home/<owner>/feeds/feed_N/…`, or null when `procPath` is not under `/proc/jobs/feed_N`.
 *
 * @example
 * ```ts
 * feedData_path('alice', '/proc/jobs/feed_3/pl-x_4/data'); // '/home/alice/feeds/feed_3/pl-x_4/data'
 * feedData_path('alice', '/home/bob/feeds/feed_3');        // null
 * ```
 */
export function feedData_path(owner: string, procPath: string): string | null {
  if (!procPath.startsWith(PROC_JOBS) || !/^feed_\d+(?:\/|$)/.test(procPath.slice(PROC_JOBS.length))) return null;
  return `/home/${owner}/feeds/${procPath.slice(PROC_JOBS.length)}`;
}
