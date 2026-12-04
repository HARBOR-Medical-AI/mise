/**
 * @file Tests for the chrisapi adapter seam.
 *
 * chrisapi itself is mocked: these tests verify that the adapter routes
 * lifecycle calls, extracts payloads, guards resource kinds, and dispatches
 * untyped methods exactly as the domain modules rely on.
 */

const mockGetAuthToken = jest.fn();
const mockRetrieveDelete = jest.fn();
const clientConstructorArgs: Array<[string, { token: string }]> = [];
const retrieveConstructorArgs: Array<[string, Record<string, unknown>]> = [];

jest.mock('@fnndsc/chrisapi', () => {
  class MockClient {
    static getAuthToken = mockGetAuthToken;
    url: string;
    auth: { token: string };
    constructor(url: string, auth: { token: string }) {
      this.url = url;
      this.auth = auth;
      clientConstructorArgs.push([url, auth]);
    }
  }
  class MockListResource {}
  class MockPACSRetrieve {
    delete = mockRetrieveDelete;
    constructor(url: string, auth: Record<string, unknown>) {
      retrieveConstructorArgs.push([url, auth]);
    }
  }
  return {
    __esModule: true,
    default: MockClient,
    ListResource: MockListResource,
    PACSRetrieve: MockPACSRetrieve,
  };
});

import { ListResource } from '@fnndsc/chrisapi';
import {
  Client,
  ClientAuth,
  authToken_get,
  client_create,
  client_authGet,
  client_adminUrlEnsure,
  apiRoot_parse,
  resource_isList,
  listData_get,
  itemData_get,
  items_get,
  collectionItems_get,
  resource_call,
  resource_invoke,
  pacsRetrieve_deleteByUrl,
  rootLinks_share,
  token_verify,
  FEED_LIST_TIMEOUT_MS,
  TOKEN_CHECK_TIMEOUT_MS,
} from '../src/chrisapi/adapter';
import { shape_nullable, shape_build, ShapeError, type Shape } from '../src/chrisapi/shape';

beforeEach(() => {
  jest.clearAllMocks();
  clientConstructorArgs.length = 0;
  retrieveConstructorArgs.length = 0;
});

describe('lifecycle', () => {
  it('authToken_get posts the credentials to CUBE itself, following no redirect, rather than through Client.getAuthToken', async () => {
    const fetchSpy: jest.SpyInstance = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"token":"TOKEN"}', { status: 200 }));
    try {
      const token: string = await authToken_get('https://cube/api/v1/auth-token/', 'chris', 'pw');
      expect(token).toBe('TOKEN');
      expect(mockGetAuthToken).not.toHaveBeenCalled();
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://cube/api/v1/auth-token/');
      expect(init).toMatchObject({ method: 'POST', redirect: 'manual', body: JSON.stringify({ username: 'chris', password: 'pw' }) });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('client_create constructs a Client with url and token', () => {
    const client: Client = client_create('https://cube/api/v1/', 'TOKEN');
    expect(client).toBeInstanceOf(Client);
    expect(clientConstructorArgs).toEqual([['https://cube/api/v1/', { token: 'TOKEN' }]]);
  });

  it('client_authGet reads the runtime auth slice', () => {
    const client: Client = client_create('https://cube/api/v1/', 'TOKEN');
    const auth: ClientAuth = client_authGet(client);
    expect(auth).toEqual({ token: 'TOKEN' });
  });
});

describe('client_adminUrlEnsure', () => {
  it('returns an already-present admin URL without calling setUrls', async () => {
    const setUrls = jest.fn();
    const client = { url: 'https://cube/api/v1/', adminUrl: 'https://cube/chris-admin/api/v1/', setUrls } as unknown as Client;
    expect(await client_adminUrlEnsure(client)).toBe('https://cube/chris-admin/api/v1/');
    expect(setUrls).not.toHaveBeenCalled();
  });

  it.each([
    ['blank', '   '],
    ['off-origin', 'https://evil.example/chris-admin/api/v1/'],
    ['naming a user', 'https://chris:pw@cube/chris-admin/api/v1/'],
  ])('refuses a held admin link that is %s, asking nothing', async (_label: string, held: string) => {
    const fetchSpy: jest.SpyInstance = jest.spyOn(global, 'fetch');
    try {
      const client = { url: 'https://cube/api/v1/', auth: { token: 'T' }, adminUrl: held } as unknown as Client;
      expect(await client_adminUrlEnsure(client)).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('refuses, and does not keep, an admin link the root advertises off its origin', async () => {
    const fetchSpy: jest.SpyInstance = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ collection: { links: [{ rel: 'admin', href: 'https://evil.example/chris-admin/api/v1/' }] } }), { status: 200 }),
    );
    try {
      const client = { url: 'https://cube/api/v1/', auth: { token: 'T' }, adminUrl: undefined as string | undefined };
      expect(await client_adminUrlEnsure(client as unknown as Client)).toBeNull();
      expect(client.adminUrl).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('learns the admin URL from the root through the guarded request, never through setUrls', async () => {
    const fetchSpy: jest.SpyInstance = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ collection: { links: [{ rel: 'admin', href: 'https://cube/chris-admin/api/v1/' }] } }), { status: 200 }),
    );
    try {
      const client = { url: 'https://cube/api/v1/', auth: { token: 'T' }, adminUrl: undefined as string | undefined, setUrls: jest.fn() };
      expect(await client_adminUrlEnsure(client as unknown as Client)).toBe('https://cube/chris-admin/api/v1/');
      expect(client.adminUrl).toBe('https://cube/chris-admin/api/v1/');
      expect(client.setUrls).not.toHaveBeenCalled();
      expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns null when the root cannot be read or names no admin URL', async () => {
    const fetchSpy: jest.SpyInstance = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 403 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ collection: { links: [] } }), { status: 200 }));
    try {
      const client = { url: 'https://cube/api/v1/', auth: { token: 'T' } } as unknown as Client;
      expect(await client_adminUrlEnsure(client)).toBeNull();
      expect(await client_adminUrlEnsure(client)).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns null when the client holds no API root', async () => {
    expect(await client_adminUrlEnsure({} as unknown as Client)).toBeNull();
  });
});

describe('apiRoot_parse', () => {
  it.each([
    ['https://cube/api/v1', 'https://cube/api/v1/'],
    ['https://cube/api/v1/', 'https://cube/api/v1/'],
    ['https://cube/api/v1?x=1#f', 'https://cube/api/v1/'],
    ['https://cube/api/v1/?x=1', 'https://cube/api/v1/'],
    ['https://cube#f', 'https://cube/'],
  ])('reads %s as the root %s, its query and fragment gone before the slash', (raw: string, root: string) => {
    expect(apiRoot_parse(raw).href).toBe(root);
  });

  it.each(['', '   ', 'ftp://cube/api/v1/', 'not a url'])('refuses %j, naming no address', (raw: string) => {
    expect(() => apiRoot_parse(raw)).toThrow('not an http or https address');
  });
});

describe('resource_isList', () => {
  it('accepts a ListResource instance', () => {
    const list: ListResource = new (ListResource as unknown as new () => ListResource)();
    expect(resource_isList(list)).toBe(true);
  });

  it('rejects plain objects and null', () => {
    expect(resource_isList({})).toBe(false);
    expect(resource_isList(null)).toBe(false);
  });
});

interface Row { id: number; name: string }

/** A row whose id is read as a number and whose name as text. */
const ROW: Shape<Row> = shape_build<Row>('a row')(['id', 'number'], ['name', 'string']);

describe('payload extractors', () => {
  it('listData_get returns the rows, each held to the shape', () => {
    const rows: Row[] = listData_get({ data: [{ id: 1, name: 'a' }] }, ROW);
    expect(rows).toEqual([{ id: 1, name: 'a' }]);
  });

  it('listData_get returns [] when there is no data at all, or no list', () => {
    expect(listData_get({ data: undefined }, ROW)).toEqual([]);
    expect(listData_get({ data: null }, ROW)).toEqual([]);
    expect(listData_get({}, ROW)).toEqual([]);
    expect(listData_get(null, ROW)).toEqual([]);
    expect(listData_get(undefined, ROW)).toEqual([]);
  });

  it('listData_get refuses data that is there and is not a list: a malformed collection is not an empty one', () => {
    expect(() => listData_get({ data: { id: 1 } }, ROW)).toThrow(ShapeError);
    expect(() => listData_get({ data: { id: 1 } }, ROW)).toThrow('CUBE answered a list of a row whose data is an object, where an array is read');
    expect(() => listData_get({ data: 'rows' }, ROW)).toThrow('whose data is a string');
  });

  it('listData_get fails as a whole on a row that is not what is read, naming the row, and drops none', () => {
    expect(() => listData_get({ data: [{ id: 1, name: 'a' }, { id: '2', name: 'b' }, { id: 3, name: 'c' }] }, ROW))
      .toThrow('CUBE answered a list of a row whose data[1].id is a string, where a number is read');
    expect(() => listData_get({ data: [{ name: 'a' }] }, ROW)).toThrow('whose data[0].id is missing');
    expect(() => listData_get({ data: [null] }, ROW)).toThrow('whose data[0] is null');
  });

  it('itemData_get returns the data, held to the shape', () => {
    expect(itemData_get({ data: { id: 2, name: 'b' } }, ROW)).toEqual({ id: 2, name: 'b' });
  });

  it('itemData_get returns null for missing data or item', () => {
    expect(itemData_get({}, ROW)).toBeNull();
    expect(itemData_get({ data: null }, ROW)).toBeNull();
    expect(itemData_get(null, ROW)).toBeNull();
  });

  it('itemData_get refuses data that is there and is not what is read', () => {
    expect(() => itemData_get({ data: { id: 2 } }, ROW)).toThrow('CUBE answered a row whose data.name is missing, where a string is read');
    expect(() => itemData_get({ data: 7 }, ROW)).toThrow('CUBE answered a row whose data is a number, where an object (a row) is read');
  });

  it('items_get returns what getItems() answers, each held to the shape', () => {
    const list = { getItems: (): Row[] => [{ id: 3, name: 'c' }] };
    expect(items_get(list, ROW)).toEqual([{ id: 3, name: 'c' }]);
  });

  it('items_get calls getItems on the list itself', () => {
    const list = { rows: [{ id: 3, name: 'c' }], getItems(this: { rows: Row[] }): Row[] { return this.rows; } };
    expect(items_get(list, ROW)).toEqual([{ id: 3, name: 'c' }]);
  });

  it('items_get returns [] when getItems yields nothing or the list is absent', () => {
    expect(items_get({ getItems: (): null => null }, ROW)).toEqual([]);
    expect(items_get(null, ROW)).toEqual([]);
    expect(items_get(undefined, ROW)).toEqual([]);
  });

  it('items_get refuses a list with no getItems to call, items that are not a list, and an item that is not what is read', () => {
    expect(() => items_get({}, ROW)).toThrow('CUBE answered a list of a row whose getItems is missing, where a function is read');
    expect(() => items_get({ getItems: 'no' }, ROW)).toThrow('whose getItems is a string, where a function is read');
    expect(() => items_get({ getItems: (): unknown => ({}) }, ROW)).toThrow('whose items is an object, where an array is read');
    expect(() => items_get({ getItems: (): unknown[] => [{ id: 1, name: 2 }] }, ROW)).toThrow('whose items[0].name is a number, where a string is read');
  });

  it('collectionItems_get returns embedded collection items, each held to the shape', () => {
    const resource = { collection: { items: [{ id: 4, name: 'd' }] } };
    expect(collectionItems_get(resource, ROW)).toEqual([{ id: 4, name: 'd' }]);
  });

  it('collectionItems_get returns [] when the collection or its items are missing', () => {
    expect(collectionItems_get({}, ROW)).toEqual([]);
    expect(collectionItems_get({ collection: {} }, ROW)).toEqual([]);
    expect(collectionItems_get(null, ROW)).toEqual([]);
  });

  it('collectionItems_get refuses items that are there and are not a list of the shape', () => {
    expect(() => collectionItems_get({ collection: { items: {} } }, ROW)).toThrow('whose collection.items is an object, where an array is read');
    expect(() => collectionItems_get({ collection: { items: [{ id: 4 }] } }, ROW)).toThrow('whose collection.items[0].name is missing');
  });


  it('collectionItems_get refuses a collection that is there and is not a document', () => {
    expect(() => collectionItems_get({ collection: 'gone' }, ROW)).toThrow('whose collection is a string, where an object is read');
    expect(() => collectionItems_get({ collection: [] }, ROW)).toThrow('whose collection is an array, where an object is read');
    expect(() => collectionItems_get({ collection: 7 }, ROW)).toThrow('whose collection is a number, where an object is read');
  });
});

describe('resource_invoke and resource_call', () => {
  const obj = {
    base: 10,
    shift: async function (this: { base: number }, n: number): Promise<number> {
      return this.base + n;
    },
    row: async (): Promise<unknown> => ({ id: 5, name: 'e' }),
    broken: async (): Promise<unknown> => ({ id: 'five' }),
    nothing: async (): Promise<unknown> => null,
  };

  it('resource_invoke dispatches an untyped method with arguments and this-binding, and answers unknown', async () => {
    const answered: unknown = await resource_invoke(obj, 'shift', 5);
    expect(answered).toBe(15);
  });

  it('resource_call holds the answer to a shape', async () => {
    const row: Row = await resource_call(obj, ROW, 'row');
    expect(row).toEqual({ id: 5, name: 'e' });
    await expect(resource_call(obj, ROW, 'broken')).rejects.toThrow('CUBE answered a row whose id is a string, where a number is read');
    await expect(resource_call(obj, ROW, 'nothing')).rejects.toThrow('CUBE answered with null where a row (an object) is read');
    expect(await resource_call(obj, shape_nullable(ROW), 'nothing')).toBeNull();
  });

  it('both throw a descriptive error for a missing method', async () => {
    await expect(resource_invoke({}, 'nope')).rejects.toThrow("no method 'nope'");
    await expect(resource_call({}, ROW, 'nope')).rejects.toThrow("no method 'nope'");
  });
});

describe('pacsRetrieve_deleteByUrl', () => {
  it('constructs the retrieve from URL and auth, then deletes it', async () => {
    const auth: ClientAuth = { token: 'TOKEN', cubeUrl: 'https://cube/' };
    await pacsRetrieve_deleteByUrl('https://cube/api/v1/pacsfiles/retrieves/7/', auth);
    expect(retrieveConstructorArgs).toEqual([['https://cube/api/v1/pacsfiles/retrieves/7/', auth]]);
    expect(mockRetrieveDelete).toHaveBeenCalled();
  });
});

describe('rootLinks_share', () => {
  const client_with = (setUrls: jest.Mock): { setUrls: (timeout?: number) => Promise<unknown> } =>
    rootLinks_share({ setUrls } as unknown as Client) as unknown as { setUrls: (timeout?: number) => Promise<unknown> };

  it('reads the root once for callers that arrive together, at the feed list timeout', async () => {
    const setUrls: jest.Mock = jest.fn(async () => 'root');
    const client = client_with(setUrls);
    await Promise.all([client.setUrls(), client.setUrls(), client.setUrls(30000)]);
    expect(setUrls).toHaveBeenCalledTimes(1);
    expect(setUrls).toHaveBeenCalledWith(FEED_LIST_TIMEOUT_MS);
    await client.setUrls();
    expect(setUrls).toHaveBeenCalledTimes(1);
  });

  it('keeps no failed read: the next caller asks again', async () => {
    const setUrls: jest.Mock = jest.fn()
      .mockRejectedValueOnce(new Error('No server response!'))
      .mockResolvedValueOnce('root');
    const client = client_with(setUrls);
    await expect(client.setUrls()).rejects.toThrow('No server response!');
    await expect(client.setUrls()).resolves.toBe('root');
    expect(setUrls).toHaveBeenCalledTimes(2);
  });

  it('wraps a client once, and leaves one without setUrls as it is', () => {
    const setUrls: jest.Mock = jest.fn(async () => 'root');
    const target = { setUrls } as unknown as Client;
    const wrapped = rootLinks_share(target) as unknown as { setUrls: unknown };
    const shared: unknown = wrapped.setUrls;
    rootLinks_share(target);
    expect(wrapped.setUrls).toBe(shared);
    const bare = {} as Client;
    expect(rootLinks_share(bare)).toBe(bare);
  });
});

describe('token_verify', () => {
  let fetchSpy: jest.SpyInstance | undefined;
  afterEach(() => { fetchSpy?.mockRestore(); fetchSpy = undefined; });

  it('asks users/ with the token, not the API root, following no redirect', async () => {
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (): Promise<Response> => new Response('{}', { status: 200 }));
    await token_verify('https://cube/api/v1/', 'TOKEN');
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://cube/api/v1/users/');
    expect(new Headers(init.headers).get('Authorization')).toBe('Token TOKEN');
    expect(init.redirect).toBe('manual');
    expect(TOKEN_CHECK_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it('passes CUBE\'s refusal through, its status on the error', async () => {
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (): Promise<Response> => new Response('{"detail":"Invalid token."}', { status: 401 }));
    const refused: unknown = await token_verify('https://cube/api/v1/', 'BAD').catch((error: unknown) => error);
    expect((refused as { response?: { status?: number } }).response?.status).toBe(401);
    // CUBE's own words are not echoed.
    expect((refused as Error).message).toBe('CUBE refused the token check (HTTP 401)');
  });

  it('passes a failed connection through as fetch reports it, its cause kept', async () => {
    const failure: Error = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) });
    fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(failure);
    await expect(token_verify('https://cube/api/v1/', 'TOKEN')).rejects.toBe(failure);
  });
});
