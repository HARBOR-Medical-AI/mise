/**
 * @file cumin's mirrors of menu's feed grammar stay equal to menu's.
 *
 * cumin is CommonJS and menu is ESM-only (docs/menu.adoc, "The module-format
 * split", #230), so cumin cannot import menu's values and keeps its own
 * copies of the settled CUBE statuses and the feed path predicates. brasa
 * depends on both, so the parity is pinned here until cumin reads menu.
 *
 * @module
 */

import { describe, it, expect } from '@jest/globals';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DAG_NODE_STATUSES, DAG_SETTLED_STATUSES, dagStatus_isSettled, feedId_parse, feedPath_isData } from '@fnndsc/menu';

// cumin's own modules, loaded by Node itself: its whole index through jest's
// CommonJS bridge recurses past the stack, and only these two are compared.
const nodeRequire: NodeRequire = createRequire(import.meta.url);
const cuminDist: string = path.dirname(nodeRequire.resolve('@fnndsc/cumin'));
const { PROC_TERMINAL_STATUSES, status_isTerminal } = nodeRequire(path.join(cuminDist, 'cache/procCache.js')) as {
  PROC_TERMINAL_STATUSES: ReadonlySet<string>;
  status_isTerminal: (status: string | null | undefined) => boolean;
};
const { path_isInFeed, path_extractFeedID } = nodeRequire(path.join(cuminDist, 'path/chrisPath.js')) as {
  path_isInFeed: (dirPath: string) => boolean;
  path_extractFeedID: (dirPath: string) => number | null;
};

describe("cumin's mirrors of menu's feed grammar", () => {
  it('settle the same CUBE statuses', () => {
    expect([...PROC_TERMINAL_STATUSES].sort()).toEqual([...DAG_SETTLED_STATUSES].sort());
    for (const status of [...DAG_NODE_STATUSES, 'running', '', null, undefined]) {
      expect(status_isTerminal(status)).toBe(dagStatus_isSettled(status));
    }
  });

  it("place the same paths in a feed's data", () => {
    const paths: string[] = [
      '/home/chris/feeds/feed_12', '/home/chris/feeds/feed_12/pl-dircopy_3/data', '/SHARED/x/feeds/feed_4299',
      '/proc/jobs/feed_12', '/home/chris/feeds', '/home/chris/feeds/feed_', '/home/chris/feeds/feed_12x', '/home/u/data/feed_7',
    ];
    for (const path of paths) expect(path_isInFeed(path)).toBe(feedPath_isData(path));
  });

  it('read the same feed id off a feed data path', () => {
    const paths: string[] = [
      '/home/chris/feeds/feed_12', '/home/chris/feeds/feed_12/pl-dircopy_3/data', '/home/chris/uploads', '/proc/jobs/feed_12/pl-a_5',
      '/home/u/data/feed_7', '/x/feed_7/feeds/feed_3/pl-a_5', 'feed_9', 'feed_9/', 'feed_9/pl-a_5', '/home/chris/feeds/feed_12x',
    ];
    for (const path of paths) {
      expect(path_extractFeedID(path)).toBe(feedId_parse(path));
    }
  });
});
