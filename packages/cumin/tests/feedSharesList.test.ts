/**
 * @file feedShares_list: every grant across pages, names that are empty or
 * absent left out, and each refusal said. Connection mocked at the client
 * boundary.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import { chrisConnection } from '../src/connect/chrisConnection';
import { feedShares_list } from '../src/feeds/chrisFeed';
import { errorStack } from '../src/error/errorStack';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;

/** A feed whose permission list pages over the given rows. */
function feed_make(rows: Array<Record<string, unknown>>): { getUserPermissions: jest.Mock } {
  return {
    getUserPermissions: jest.fn(async (params: { limit: number; offset: number }) => ({ data: rows.slice(params.offset, params.offset + params.limit) })),
  };
}

let pushSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  pushSpy = jest.spyOn(errorStack, 'stack_push').mockImplementation(() => undefined);
});
afterEach(() => { pushSpy.mockRestore(); });

describe('feedShares_list', () => {
  it('says so when not connected', async () => {
    mockClientGet.mockResolvedValue(null);
    expect((await feedShares_list(3)).ok).toBe(false);
    expect(pushSpy.mock.calls).toEqual([['error', 'Not connected to ChRIS. Cannot list feed shares.']]);
  });

  it('says so when the feed is not found', async () => {
    mockClientGet.mockResolvedValue({ getFeed: jest.fn(async () => null) });
    expect((await feedShares_list(3)).ok).toBe(false);
    expect(pushSpy.mock.calls).toEqual([['error', 'Feed with ID 3 not found.']]);
  });

  it('walks every page of grants, leaving out empty and absent names', async () => {
    const rows: Array<Record<string, unknown>> = Array.from({ length: 205 }, (_unused: unknown, i: number): Record<string, unknown> => ({ username: `u${i}` }));
    rows[3] = { username: '' };
    rows[150] = { username: null };
    rows[204] = {};
    const feed = feed_make(rows);
    mockClientGet.mockResolvedValue({ getFeed: jest.fn(async () => feed) });
    const listed = await feedShares_list(3);
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value).toHaveLength(202);
      expect(listed.value[0]).toBe('u0');
      expect(listed.value).not.toContain('');
      expect(listed.value.at(-1)).toBe('u203');
    }
    expect(feed.getUserPermissions.mock.calls).toEqual([[{ limit: 100, offset: 0 }], [{ limit: 100, offset: 100 }], [{ limit: 100, offset: 200 }]]);
  });

  it('asks once more after a last full page, and stops at the empty one', async () => {
    const feed = feed_make(Array.from({ length: 100 }, (_unused: unknown, i: number): Record<string, unknown> => ({ username: `u${i}` })));
    mockClientGet.mockResolvedValue({ getFeed: jest.fn(async () => feed) });
    const listed = await feedShares_list(3);
    expect(listed.ok && listed.value.length).toBe(100);
    expect(feed.getUserPermissions).toHaveBeenCalledTimes(2);
  });

  it('keeps every name of a page far larger than asked for', async () => {
    const rows: Array<Record<string, unknown>> = Array.from({ length: 150_000 }, (_unused: unknown, i: number): Record<string, unknown> => ({ username: `u${i}` }));
    const feed = { getUserPermissions: jest.fn().mockResolvedValueOnce({ data: rows }).mockResolvedValueOnce({ data: [] }) };
    mockClientGet.mockResolvedValue({ getFeed: jest.fn(async () => feed) });
    const listed = await feedShares_list(3);
    expect(listed.ok && listed.value.length).toBe(150_000);
    expect(feed.getUserPermissions).toHaveBeenCalledTimes(2);
  });

  it('a failure on the way is said with its message, an Error or not', async () => {
    mockClientGet.mockResolvedValue({ getFeed: jest.fn().mockRejectedValueOnce(new Error('503')).mockRejectedValueOnce('gone') });
    expect((await feedShares_list(3)).ok).toBe(false);
    expect((await feedShares_list(3)).ok).toBe(false);
    expect(pushSpy.mock.calls).toEqual([
      ['error', 'Failed to list shares for feed 3: 503'],
      ['error', 'Failed to list shares for feed 3: gone'],
    ]);
  });
});
