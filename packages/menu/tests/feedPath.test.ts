/**
 * @file The feed path grammar: the forms each former copy accepted (setfacl
 * and setfattr targets, the watch subject, a cwd, a graph node's address),
 * the forms none should, and a shared feed's data under its owner's home
 * rather than the viewer's.
 *
 * @module
 */

import { describe, it, expect } from '@jest/globals';
import { feedData_path, feedId_parse, feedPath_isData, feedProc_path, feedRef_parse } from '../src/feedPath';

describe('feedId_parse', () => {
  it('reads the feed off a data path, a projection, or a bare feed_N', () => {
    expect(feedId_parse('/home/someone/feeds/feed_12/pl-dircopy_3/data')).toBe(12);
    expect(feedId_parse('/SHARED/someone/feeds/feed_4299')).toBe(4299);
    expect(feedId_parse('/home/chris/feeds/feed_12/')).toBe(12);
    expect(feedId_parse('/proc/jobs/feed_880')).toBe(880);
    expect(feedId_parse('/proc/jobs/feed_7/pl-x_9/data')).toBe(7);
    expect(feedId_parse('feed_45')).toBe(45);
    expect(feedId_parse('feed_45/')).toBe(45);
  });

  it('refuses a feed_N folder the grammar does not put a feed at', () => {
    expect(feedId_parse('/home/u/data/feed_7')).toBeNull();
    expect(feedId_parse('/home/u/feeds/feed_7/pl-x_1/data/feed_9')).toBe(7);
    expect(feedId_parse('/jobs/feed_7')).toBeNull();
    expect(feedId_parse('/feed/feed_7')).toBeNull();
    expect(feedId_parse('/home/u/feeds/feed_7x')).toBeNull();
    expect(feedId_parse('/home/u/uploads')).toBeNull();
    expect(feedId_parse('feed_x')).toBeNull();
    expect(feedId_parse('12')).toBeNull();
  });
});

describe('feedRef_parse', () => {
  it('reads a feed as typed: an id, feed_N, or a feed path', () => {
    expect(feedRef_parse('12')).toBe(12);
    expect(feedRef_parse('123')).toBe(123);
    expect(feedRef_parse('feed_12')).toBe(12);
    expect(feedRef_parse('/home/someone/feeds/feed_12/pl-dircopy_3/data')).toBe(12);
    expect(feedRef_parse('/proc/jobs/feed_880')).toBe(880);
  });

  it('refuses feed 0 and what names no feed', () => {
    expect(feedRef_parse('0')).toBeNull();
    expect(feedRef_parse('feed_0')).toBeNull();
    expect(feedRef_parse('abc')).toBeNull();
    expect(feedRef_parse('feed_x')).toBeNull();
    expect(feedRef_parse('-3')).toBeNull();
    expect(feedRef_parse('/home/someone/uploads')).toBeNull();
  });
});

describe('feedPath_isData', () => {
  it('holds under /feeds/feed_N, the feed root included', () => {
    expect(feedPath_isData('/home/chris/feeds/feed_12')).toBe(true);
    expect(feedPath_isData('/home/chris/feeds/feed_12/pl-dircopy_3/data')).toBe(true);
  });

  it('does not hold for the projection, a bare feeds folder, or a near miss', () => {
    expect(feedPath_isData('/proc/jobs/feed_12')).toBe(false);
    expect(feedPath_isData('/home/chris/feeds')).toBe(false);
    expect(feedPath_isData('/home/chris/feeds/feed_')).toBe(false);
    expect(feedPath_isData('/home/chris/feeds/feed_12x')).toBe(false);
  });
});

describe('feedProc_path and feedData_path', () => {
  it('names a feed by its projection', () => {
    expect(feedProc_path(12)).toBe('/proc/jobs/feed_12');
  });

  it("maps a projection to the owner's data — a shared feed is under its owner, not the viewer", () => {
    const viewer: string = 'bob';
    const owner: string = 'alice';
    const mapped: string | null = feedData_path(owner, '/proc/jobs/feed_12/pl-dircopy_3/data');
    expect(mapped).toBe('/home/alice/feeds/feed_12/pl-dircopy_3/data');
    expect(mapped?.startsWith(`/home/${viewer}/`)).toBe(false);
    expect(feedData_path('alice', '/proc/jobs/feed_12')).toBe('/home/alice/feeds/feed_12');
  });

  it('maps nothing that is not under a projection', () => {
    expect(feedData_path('alice', '/home/alice/feeds/feed_12')).toBeNull();
    expect(feedData_path('alice', '/proc/jobs')).toBeNull();
    expect(feedData_path('alice', '/proc/jobs/feed_x')).toBeNull();
  });
});
