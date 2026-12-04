/**
 * @file Unit tests for the words of a feed's tags: its targets and the dump.
 * The lines are parsed against their declarations
 * (`xattr-builtin.test.ts`).
 */
import { describe, it, expect } from '@jest/globals';
import { feedRef_parse } from '@fnndsc/menu';
import { xattr_render } from '../src/builtins/fs/xattr.args.js';

describe('targets and rendering', () => {
  it('resolves a feed by id, feed_N, a /feeds/ path, or its /proc projection', () => {
    expect(feedRef_parse('12')).toBe(12);
    expect(feedRef_parse('feed_12')).toBe(12);
    expect(feedRef_parse('/home/me/feeds/feed_12/pl-dircopy_3')).toBe(12);
    expect(feedRef_parse('/proc/jobs/feed_12')).toBe(12);
    expect(feedRef_parse('/home/me/uploads')).toBeNull();
  });

  it("renders getfattr's dump shape, quoting a value's quotes", () => {
    expect(xattr_render('feed_12', ['urgent', 'say "hi"'])).toBe('# file: feed_12\ntag="urgent"\ntag="say \\"hi\\""');
    expect(xattr_render('feed_12', [])).toBe('# file: feed_12');
  });
});
