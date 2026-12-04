import {
  path_isInFeed,
  path_extractPluginInstanceID,
  path_extractFeedID,
  path_findLatestDircopy,
} from '../src/path/chrisPath';

describe('path_isInFeed()', () => {
  it('returns true for a path inside a feed directory', () => {
    expect(path_isInFeed('/home/chris/feeds/feed_123/pl-dircopy_456/data/')).toBe(true);
  });

  it('returns true when the feed segment is anywhere in the path', () => {
    expect(path_isInFeed('/x/feeds/feed_1/')).toBe(true);
  });

  it('returns false for a non-feed path', () => {
    expect(path_isInFeed('/home/chris/uploads/data/')).toBe(false);
  });

  it('returns false when feed_ has no numeric id', () => {
    expect(path_isInFeed('/home/chris/feeds/feed_abc/')).toBe(false);
  });

  it('returns true for the feed root without a trailing slash', () => {
    expect(path_isInFeed('/home/chris/feeds/feed_123')).toBe(true);
  });
});

describe('path_extractPluginInstanceID()', () => {
  it('does not mistake a feed directory for a plugin instance directory', () => {
    expect(path_extractPluginInstanceID('/home/chris/feeds/feed_123')).toBeNull();
  });

  it('extracts the id from a deep subdirectory', () => {
    expect(
      path_extractPluginInstanceID('/home/chris/feeds/feed_123/pl-dircopy_456/data/sub/dir/')
    ).toBe(456);
  });

  it('extracts the id from the data directory (nearest ancestor wins)', () => {
    expect(
      path_extractPluginInstanceID('/home/chris/feeds/feed_123/pl-dcm2niix_789/data/')
    ).toBe(789);
  });

  it('returns the nearest instance dir when several are ancestors', () => {
    expect(
      path_extractPluginInstanceID('/feeds/feed_1/pl-a_10/pl-b_20/data/')
    ).toBe(20);
  });

  it('returns null when no ancestor matches the instance pattern', () => {
    expect(path_extractPluginInstanceID('/home/chris/uploads/data/')).toBeNull();
  });

  it('returns null at the filesystem root', () => {
    expect(path_extractPluginInstanceID('/')).toBeNull();
  });

  it('never reads a folder inside a node\'s output as a node, however it is named (#1268)', () => {
    expect(path_extractPluginInstanceID('/home/chris/feeds/feed_5598/pl-dircopy_734517/data/subject_01')).toBe(734517);
    expect(path_extractPluginInstanceID('/home/chris/feeds/feed_5598/pl-dircopy_734517/pl-dymap_734518/data/sub_7/run_2')).toBe(734518);
    expect(path_extractPluginInstanceID('/home/chris/feeds/feed_5598/pl-dircopy_734517')).toBe(734517);
    expect(path_extractPluginInstanceID('/home/chris/feeds/feed_5598/pl-dircopy_734517/data')).toBe(734517);
  });

  it('reads nothing outside a feed, and stops at a segment that is not a node', () => {
    expect(path_extractPluginInstanceID('/home/chris/uploads/scan_3')).toBeNull();
    expect(path_extractPluginInstanceID('/home/chris/feeds/feed_1/notes/pl-x_9')).toBeNull();
    expect(path_extractPluginInstanceID('/proc/jobs/feed_7/pl-dircopy_70/pl-x_71')).toBe(71);
  });
});

describe('path_extractFeedID()', () => {
  it('extracts the feed id', () => {
    expect(path_extractFeedID('/home/chris/feeds/feed_123/pl-dircopy_456/data/')).toBe(123);
  });

  it('extracts a feed id from any feed directory segment', () => {
    expect(path_extractFeedID('/proc/jobs/feed_123')).toBe(123);
    expect(path_extractFeedID('/proc/jobs/feed_123/pl-dircopy_456')).toBe(123);
    expect(path_extractFeedID('/home/chris/feeds/feed_123')).toBe(123);
  });

  it('returns null when there is no feed segment', () => {
    expect(path_extractFeedID('/home/chris/uploads/data/')).toBeNull();
  });

  it('returns null when feed_ has no numeric id', () => {
    expect(path_extractFeedID('/home/chris/feeds/feed_x/')).toBeNull();
  });

  it('reads feed_N only where a feed lives, as menu feedId_parse does', () => {
    // A folder merely named feed_N is not a feed, and the feeds/ segment wins over an outer one.
    expect(path_extractFeedID('/home/u/data/feed_7')).toBeNull();
    expect(path_extractFeedID('/x/feed_7/feeds/feed_3/pl-a_5')).toBe(3);
    expect(path_extractFeedID('feed_9')).toBe(9);
  });
});

describe('path_findLatestDircopy()', () => {
  it('returns null when no dircopy plugin is present', () => {
    expect(path_findLatestDircopy(['pl-other-v1.0.0', 'pl-foo-v2.0.0'])).toBeNull();
  });

  it('returns the sole dircopy plugin when only one exists', () => {
    expect(path_findLatestDircopy(['pl-dircopy-v1.0.0', 'pl-other-v1.0.0'])).toBe(
      'pl-dircopy-v1.0.0'
    );
  });

  it('returns the highest version across major/minor/patch', () => {
    const plugins = [
      'pl-dircopy-v1.0.0',
      'pl-dircopy-v2.1.0',
      'pl-dircopy-v2.1.5',
      'pl-dircopy-v2.0.9',
      'pl-other-v9.9.9',
    ];
    expect(path_findLatestDircopy(plugins)).toBe('pl-dircopy-v2.1.5');
  });

  it('compares minor when majors tie, patch when minors tie', () => {
    expect(
      path_findLatestDircopy(['pl-dircopy-v3.2.1', 'pl-dircopy-v3.4.0', 'pl-dircopy-v3.4.1'])
    ).toBe('pl-dircopy-v3.4.1');
  });

  it('falls back to the first when every version string is unparseable', () => {
    // Both start with pl-dircopy-v (so they pass the filter) but neither matches
    // the strict X.Y.Z version pattern -> version parsing yields nothing.
    const plugins = ['pl-dircopy-v1.0', 'pl-dircopy-vbeta'];
    expect(path_findLatestDircopy(plugins)).toBe('pl-dircopy-v1.0');
  });
});
