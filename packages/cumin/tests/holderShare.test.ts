/**
 * @file feedFolder_refusal: a feed CUBE shows this identity whose folder it
 * refuses is told apart from an absence, by the feed's own answer and a 403
 * at its folder's address.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import Client from '@fnndsc/chrisapi';

import { feedFolder_refusal, feedPath_read, feedShareRefusal_say, type FeedShareRefusal } from '../src/io/holderShare';

const ROOT: string = 'https://cube/api/v1/';
const TARGET: string = '/home/ada/feeds/feed_7/pl-dircopy_9/pl-pacs_query_10/data';

/**
 * A feed's collection+json answer.
 *
 * @param folderHref - The address its `folder` link gives.
 * @returns The body.
 */
function feedBody_make(folderHref: string): unknown {
  return {
    collection: {
      items: [{
        data: [{ name: 'id', value: 7 }, { name: 'name', value: 'study' }, { name: 'owner_username', value: 'ada' }],
        links: [{ rel: 'folder', href: folderHref }, { rel: 'note', href: `${ROOT}note7/` }],
      }],
    },
  };
}

/**
 * A fetch that answers by address.
 *
 * @param answers - Status and body per address.
 * @returns The spy.
 */
function fetch_answer(answers: Record<string, [number, unknown]>): jest.SpyInstance {
  return jest.spyOn(global, 'fetch').mockImplementation(async (input: string | URL | Request): Promise<Response> => {
    const url: string = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const [status, body] = answers[url] ?? [404, { detail: 'Not found.' }];
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  });
}

let fetchSpy: jest.SpyInstance | undefined;
afterEach(() => { fetchSpy?.mockRestore(); fetchSpy = undefined; });

describe('feedPath_read', () => {
  it('reads the owner and the feed under a feeds folder, at any depth', () => {
    expect(feedPath_read(TARGET)).toEqual({ owner: 'ada', feedId: 7 });
    expect(feedPath_read('/home/ada/feeds/feed_7')).toEqual({ owner: 'ada', feedId: 7 });
  });

  it.each(['/home/ada/uploads/x', '/home/ada/feeds/feed_7x', '/proc/jobs/feed_7', '/home/ada/feeds/feed_0'])('reads no feed in %s', (target: string) => {
    expect(feedPath_read(target)).toBeNull();
  });
});

describe('feedFolder_refusal', () => {
  const client: Client = new Client(ROOT, { token: 'T' });

  it('names the refusal when the feed answers and its folder answers 403', async () => {
    fetchSpy = fetch_answer({
      [`${ROOT}7/`]: [200, feedBody_make(`${ROOT}filebrowser/70/`)],
      [`${ROOT}filebrowser/70/`]: [403, { detail: 'You do not have permission to perform this action.' }],
    });
    expect(await feedFolder_refusal(client, TARGET)).toEqual({ feedId: 7, feedName: 'study', owner: 'ada', folderId: 70 });
  });

  it('is no refusal when the folder is given', async () => {
    fetchSpy = fetch_answer({
      [`${ROOT}7/`]: [200, feedBody_make(`${ROOT}filebrowser/70/`)],
      [`${ROOT}filebrowser/70/`]: [200, { collection: { items: [] } }],
    });
    expect(await feedFolder_refusal(client, TARGET)).toBeNull();
  });

  it('is no refusal when the feed itself is not shown (no share at all)', async () => {
    fetchSpy = fetch_answer({ [`${ROOT}7/`]: [404, { detail: 'Not found.' }] });
    expect(await feedFolder_refusal(client, TARGET)).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('never follows a folder address that is not CUBE\'s own', async () => {
    fetchSpy = fetch_answer({ [`${ROOT}7/`]: [200, feedBody_make('https://elsewhere/api/v1/filebrowser/70/')] });
    expect(await feedFolder_refusal(client, TARGET)).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('asks nothing for a path under no feed', async () => {
    fetchSpy = fetch_answer({});
    expect(await feedFolder_refusal(client, '/home/ada/uploads/x')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('feedShareRefusal_say', () => {
  it('says Permission denied, what is shared, and who can mend it', () => {
    const refused: FeedShareRefusal = { feedId: 7, feedName: 'study', owner: 'ada', folderId: 70 };
    expect(feedShareRefusal_say(refused)).toBe('Permission denied: feed_7 "study" is shared with you by ada, but CUBE refuses its folder (filebrowser 70); ada can share it again');
  });

  it('leaves out a name the feed has not got', () => {
    expect(feedShareRefusal_say({ feedId: 7, feedName: '', owner: 'ada', folderId: 70 })).toBe('Permission denied: feed_7 is shared with you by ada, but CUBE refuses its folder (filebrowser 70); ada can share it again');
  });
});
