/**
 * @file Every answer a peer store can give plugin_searchPeerStore and
 * plugin_listPeerStore: the URLs asked, the shapes read, where a walk stops,
 * and what is said on a failure. The peer store is global fetch.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn(), chrisURL_get: jest.fn() },
}));

import { ChRISPlugin } from '../src/plugins/chrisPlugins';
import { errorStack } from '../src/error/errorStack';

const mockFetch: jest.Mock = jest.fn();
const PEER: string = 'https://peer/api/v1/';

/** A fetch answer that is fine and carries a body. */
const fetchOk = (body: unknown): object => ({ ok: true, status: 200, statusText: 'OK', json: async () => body });

/** A Collection+JSON body. */
const cjBody = (items: unknown[] | undefined, links?: Array<{ rel: string; href: string }>): unknown =>
  ({ collection: { version: '1.0', href: 'h', ...(items === undefined ? {} : { items }), ...(links === undefined ? {} : { links }) } });

/** The URLs fetch was asked for. */
const asked = (): string[] => mockFetch.mock.calls.map((call: unknown[]) => String(call[0]));

let pushSpy: jest.SpyInstance;
const originalFetch: typeof fetch = global.fetch;
beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch as unknown as typeof fetch;
  pushSpy = jest.spyOn(errorStack, 'stack_push').mockImplementation(() => undefined);
});
afterEach(() => {
  pushSpy.mockRestore();
  global.fetch = originalFetch;
});

describe('plugin_searchPeerStore', () => {
  it('asks by exact name, and by version when one is given', async () => {
    mockFetch.mockResolvedValue(fetchOk({}));
    await new ChRISPlugin().plugin_searchPeerStore('pl x', '1.0/b', PEER);
    await new ChRISPlugin().plugin_searchPeerStore('pl-y', undefined, PEER);
    expect(asked()).toEqual([`${PEER}plugins/search/?name_exact=pl%20x&version=1.0%2Fb`, `${PEER}plugins/search/?name_exact=pl-y`]);
  });

  it('says the status of a refusal', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) });
    expect(await new ChRISPlugin().plugin_searchPeerStore('pl-x', undefined, PEER)).toBeNull();
    expect(pushSpy.mock.calls).toEqual([['error', 'Failed to search peer store: 404 Not Found']]);
  });

  it('a body that is neither a collection with items nor results is nothing found', async () => {
    for (const body of [null, 'text', {}, cjBody(undefined), { collection: 'flat' }]) {
      mockFetch.mockResolvedValueOnce(fetchOk(body));
      expect(await new ChRISPlugin().plugin_searchPeerStore('pl-x', undefined, PEER)).toBeNull();
    }
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it('empty or absent results are nothing found; a result with no url is given one from its id', async () => {
    mockFetch.mockResolvedValueOnce(fetchOk({ results: null }));
    expect(await new ChRISPlugin().plugin_searchPeerStore('pl-x', undefined, PEER)).toBeNull();
    mockFetch.mockResolvedValueOnce(fetchOk({ results: [] }));
    expect(await new ChRISPlugin().plugin_searchPeerStore('pl-x', undefined, PEER)).toBeNull();
    mockFetch.mockResolvedValueOnce(fetchOk({ results: [{ id: 7, name: 'pl-x' }, { id: 8, name: 'pl-x' }] }));
    expect(await new ChRISPlugin().plugin_searchPeerStore('pl-x', undefined, PEER)).toEqual({ plugin: { id: 7, name: 'pl-x' }, storeUrl: `${PEER}plugins/7/` });
  });

  it('a failure on the way is said with its message, an Error or not', async () => {
    mockFetch.mockRejectedValueOnce(new Error('offline'));
    expect(await new ChRISPlugin().plugin_searchPeerStore('pl-x', undefined, PEER)).toBeNull();
    mockFetch.mockRejectedValueOnce('dns');
    expect(await new ChRISPlugin().plugin_searchPeerStore('pl-x', undefined, PEER)).toBeNull();
    expect(pushSpy.mock.calls).toEqual([
      ['error', 'Failed to search peer store: offline'],
      ['error', 'Failed to search peer store: dns'],
    ]);
  });
});

describe('plugin_listPeerStore', () => {
  it('lists from the search endpoint with search parameters, and from the plain one with none or empty ones', async () => {
    mockFetch.mockResolvedValue(fetchOk(cjBody([])));
    await new ChRISPlugin().plugin_listPeerStore(PEER, { name: 'pl-x', type: 'ds' });
    await new ChRISPlugin().plugin_listPeerStore(PEER, {});
    await new ChRISPlugin().plugin_listPeerStore(PEER);
    expect(asked()).toEqual([
      `${PEER}plugins/search/?limit=100&name=pl-x&type=ds`,
      `${PEER}plugins/?limit=100`,
      `${PEER}plugins/?limit=100`,
    ]);
  });

  it('flattens each item\'s data, adds its href as url when it has one, and keeps an item with no data', async () => {
    mockFetch.mockResolvedValueOnce(fetchOk(cjBody([
      { href: 'https://peer/p/1/', data: [{ name: 'name', value: 'pl-a' }, { name: 'version', value: '1' }] },
      { href: '', data: [{ name: 'name', value: 'pl-b' }] },
      { href: 'https://peer/p/3/' },
    ])));
    expect(await new ChRISPlugin().plugin_listPeerStore(PEER)).toEqual([
      { name: 'pl-a', version: '1', url: 'https://peer/p/1/' },
      { name: 'pl-b' },
      { url: 'https://peer/p/3/' },
    ]);
  });

  it('stops without a next link, at a next link to the page itself, and at a body that is not a collection with items', async () => {
    const item: object = { href: 'https://peer/p/1/', data: [] };
    mockFetch.mockResolvedValueOnce(fetchOk(cjBody([item], [{ rel: 'prev', href: 'x' }])));
    expect(await new ChRISPlugin().plugin_listPeerStore(PEER)).toHaveLength(1);
    mockFetch.mockResolvedValueOnce(fetchOk(cjBody([item], [{ rel: 'next', href: `${PEER}plugins/?limit=100` }])));
    expect(await new ChRISPlugin().plugin_listPeerStore(PEER)).toHaveLength(1);
    mockFetch.mockResolvedValueOnce(fetchOk(cjBody([item], [{ rel: 'next', href: `${PEER}plugins/?offset=100` }])))
      .mockResolvedValueOnce(fetchOk({ results: [] }));
    expect(await new ChRISPlugin().plugin_listPeerStore(PEER)).toHaveLength(1);
    mockFetch.mockResolvedValueOnce(fetchOk(cjBody(undefined, [{ rel: 'next', href: 'y' }])));
    expect(await new ChRISPlugin().plugin_listPeerStore(PEER)).toEqual([]);
    expect(mockFetch).toHaveBeenCalledTimes(5);
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it('stops at the page bound and says the listing was cut short', async () => {
    let page: number = 0;
    mockFetch.mockImplementation(async (): Promise<object> => {
      page += 1;
      return fetchOk(cjBody([{ href: `https://peer/p/${page}/` }], [{ rel: 'next', href: `${PEER}plugins/?offset=${page}` }]));
    });
    const plugins: Record<string, unknown>[] | null = await new ChRISPlugin().plugin_listPeerStore(PEER);
    expect(plugins).toHaveLength(500);
    expect(mockFetch).toHaveBeenCalledTimes(500);
    expect(pushSpy.mock.calls).toEqual([['warning', 'Peer store listing truncated after 500 pages (500 plugins); the store\'s pagination links may be cyclic.']]);
  });

  it('a refusal on a later page is no list, and says why', async () => {
    mockFetch.mockResolvedValueOnce(fetchOk(cjBody([{ href: 'a' }], [{ rel: 'next', href: 'b' }])))
      .mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Unavailable', json: async () => ({}) });
    expect(await new ChRISPlugin().plugin_listPeerStore(PEER)).toBeNull();
    expect(pushSpy.mock.calls).toEqual([['error', 'Failed to fetch from peer store: Unavailable']]);
  });

  it('a failure on the way is said with its message, an Error or not', async () => {
    mockFetch.mockRejectedValueOnce(new Error('offline'));
    expect(await new ChRISPlugin().plugin_listPeerStore(PEER)).toBeNull();
    mockFetch.mockRejectedValueOnce('dns');
    expect(await new ChRISPlugin().plugin_listPeerStore(PEER)).toBeNull();
    expect(pushSpy.mock.calls).toEqual([
      ['error', 'Error listing peer store: offline'],
      ['error', 'Error listing peer store: dns'],
    ]);
  });
});
