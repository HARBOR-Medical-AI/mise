/**
 * @file The tags index read behind feedTags_readByFeed: the user's tags
 * across pages, tags without a name passed over, and when what was read is
 * kept. Connection mocked at the client boundary.
 */
jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import { chrisConnection } from '../src/connect/chrisConnection';
import { feedTags_readByFeed, feedTagsMap_forget } from '../src/feeds/chrisTags';
import { identityElevated_run, identityEpoch_raise, identityScope_run } from '../src/connect/identityEpoch';
import { errorStack } from '../src/error/errorStack';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;

/** A tag resource whose feeds come back in one page. */
function tag_make(data: unknown, feeds: number[], reads: string[], onRead: () => void = (): void => undefined): object {
  return {
    data,
    getTaggedFeeds: async (): Promise<object> => {
      reads.push(`feeds ${JSON.stringify(data)}`);
      onRead();
      return { data: feeds.map((id: number) => ({ id })), totalCount: feeds.length, hasNextPage: false };
    },
  };
}

beforeEach(() => {
  mockClientGet.mockReset();
  feedTagsMap_forget();
  while (errorStack.stack_pop() !== undefined) { /* drain */ }
});

describe('the tags index read', () => {
  it('reads the user\'s tags across pages, an empty page included, and passes over tags with no name', async () => {
    const reads: string[] = [];
    const pages: object[] = [
      { hasNextPage: true, getItems: () => [tag_make({ id: 1, name: 'urgent', color: '#f00' }, [12, 13], reads), tag_make(null, [14], reads)] },
      { hasNextPage: true, getItems: () => null },
      { hasNextPage: false, getItems: () => [tag_make({ id: 2, name: '', color: '#0f0' }, [15], reads), tag_make({ id: 3, color: '#00f' }, [16], reads), tag_make({ id: 4, name: 'review', color: '#888' }, [12], reads)] },
    ];
    const getTags: jest.Mock = jest.fn(async () => pages.shift());
    mockClientGet.mockResolvedValue({ getTags });
    const result = await feedTags_readByFeed(1_000);
    expect(result.ok && [...result.value.entries()]).toEqual([[12, ['urgent', 'review']], [13, ['urgent']]]);
    expect(getTags.mock.calls).toEqual([[{ limit: 100, offset: 0 }], [{ limit: 100, offset: 100 }], [{ limit: 100, offset: 200 }]]);
    expect(reads).toEqual([
      'feeds {"id":1,"name":"urgent","color":"#f00"}',
      'feeds {"id":4,"name":"review","color":"#888"}',
    ]);
  });

  it('keeps nothing read by work done as another user, or by work begun before the identity changed', async () => {
    const reads: string[] = [];
    const client: object = { getTags: async () => ({ hasNextPage: false, getItems: () => [tag_make({ id: 1, name: 'urgent', color: '#f00' }, [12], reads)] }) };
    mockClientGet.mockResolvedValue(client);
    await identityElevated_run({}, () => feedTags_readByFeed(1_000));
    await feedTags_readByFeed(1_000);
    expect(reads).toHaveLength(2);

    feedTagsMap_forget();
    const changing: string[] = [];
    mockClientGet.mockResolvedValue({ getTags: async () => ({ hasNextPage: false, getItems: () => [tag_make({ id: 1, name: 'urgent', color: '#f00' }, [12], changing, () => identityEpoch_raise())] }) });
    const during = await identityScope_run(() => feedTags_readByFeed(1_000));
    expect(during.ok && [...during.value.keys()]).toEqual([12]);
    await feedTags_readByFeed(1_000);
    expect(changing).toHaveLength(2);
  });

  it('says a refusal that is not an Error', async () => {
    mockClientGet.mockResolvedValue({ getTags: async () => { throw 'down'; } });
    expect((await feedTags_readByFeed()).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toMatch(/\| Failed to read the tags: down$/);
  });
});
