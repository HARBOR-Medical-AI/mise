/**
 * @file Acting on a proved holder by its id: a folder through the client's
 * getter by id, a file by id, a link at CUBE's own address for its id, and
 * whether each is gone, each asked of the thing itself. The client is the
 * installed chrisapi `Client`, its lists the SDK's own `ListResource`s; only
 * the wire is a stand-in: the SDK's `Request` (what CUBE would answer a
 * search or a getter), and `fetch` (what CUBE answers at an item's address).
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import Client, { Request } from '@fnndsc/chrisapi';

import { chrisConnection } from '../src/connect/chrisConnection';
import { ChrisIO } from '../src/io/chrisIO';
import { errorStack } from '../src/error/errorStack';
import {
  HolderClient,
  folder_moveById,
  folder_pathById,
  holder_isGone,
  itemHref_matches,
  itemUrl_build,
  link_deleteById,
} from '../src/io/holderIO';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;
const io: ChrisIO = new ChrisIO();

/** The API root every case's client was made with. */
const ROOT: string = 'https://cube/api/v1/';

/** One folder as CUBE's collection+json names it. */
function folderItem_make(id: number, path: string): Record<string, unknown> {
  return { href: `${ROOT}filebrowser/${String(id)}/`, data: [{ name: 'id', value: id }, { name: 'path', value: path }], links: [] };
}

/** A collection CUBE would answer, with its items, and a next link and a total when asked for. */
function collection_make(items: unknown[], more: { next?: boolean; total?: number } = {}): Record<string, unknown> {
  return {
    href: `${ROOT}filebrowser/search/`,
    items,
    links: more.next === true ? [{ rel: 'next', href: `${ROOT}filebrowser/search/?offset=1` }] : [],
    ...(more.total === undefined ? {} : { total: more.total }),
  };
}

/** A real client whose folder list's address is known, so no root is fetched. */
function client_make(): Client {
  const client: Client = new Client(ROOT, { token: 'TOKEN' });
  Object.assign(client, { fileBrowserUrl: `${ROOT}filebrowser/`, userFilesUrl: `${ROOT}userfiles/` });
  return client;
}

/** What the SDK's GET gets: a body, or a thrown failure. */
let requestGet: jest.SpyInstance;
/** The SDK's PUT and DELETE. */
let requestPut: jest.SpyInstance;
let requestDelete: jest.SpyInstance;
/** `fetch`, at an item's address. */
let fetchSpy: jest.SpyInstance;

/** Answers every GET through the SDK with one collection (or none: `{}`). */
function sdk_answer(collection: Record<string, unknown> | null): void {
  requestGet.mockImplementation(async () => ({ data: collection === null ? {} : { collection } }) as never);
}

/** Answers `fetch` with statuses in turn (the last repeats). */
function fetch_answer(...statuses: number[]): void {
  let next: number = 0;
  fetchSpy.mockImplementation(async (): Promise<Response> => {
    const status: number = statuses[Math.min(next, statuses.length - 1)] ?? 500;
    next++;
    return new Response(null, { status });
  });
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  errorStack.stack_clear();
  requestGet = jest.spyOn(Request.prototype, 'get').mockRejectedValue(new Error('no answer set'));
  requestPut = jest.spyOn(Request.prototype, 'put').mockImplementation(async () => ({ data: {} }) as never);
  requestDelete = jest.spyOn(Request.prototype, 'delete').mockImplementation(async () => ({ data: {} }) as never);
  fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('no answer set'));
});

describe('CUBE\'s own address for an item', () => {
  it('is the client\'s root, the kind\'s route and the id', () => {
    const client: Client = client_make();
    expect(itemUrl_build(client, 'link', 5)).toBe(`${ROOT}filebrowser/linkfiles/5/`);
    expect(itemUrl_build(client, 'file', 41)).toBe(`${ROOT}userfiles/41/`);
    expect(itemUrl_build(client, 'dir', 7)).toBe(`${ROOT}filebrowser/7/`);
    expect(itemUrl_build(client, 'link', 0)).toBeNull();
    expect(itemUrl_build(new Client('not a url', { token: 'T' }), 'link', 5)).toBeNull();
  });

  it('matches only that origin, that route and that id', () => {
    const client: Client = client_make();
    expect(itemHref_matches(client, 'link', 5, `${ROOT}filebrowser/linkfiles/5/`)).toBe(true);
    expect(itemHref_matches(client, 'link', 5, 'https://elsewhere/api/v1/filebrowser/linkfiles/5/')).toBe(false);
    expect(itemHref_matches(client, 'link', 5, 'http://cube/api/v1/filebrowser/linkfiles/5/')).toBe(false);
    expect(itemHref_matches(client, 'link', 5, `${ROOT}userfiles/5/`)).toBe(false);
    expect(itemHref_matches(client, 'link', 5, `${ROOT}filebrowser/linkfiles/6/`)).toBe(false);
    expect(itemHref_matches(client, 'link', 5, `${ROOT}filebrowser/linkfiles/5/?x=1`)).toBe(false);
    expect(itemHref_matches(client, 'link', 5, 'not a url')).toBe(false);
  });
});

describe('a link, at CUBE\'s address for its id', () => {
  it('is deleted there, with the client\'s token, following no redirect', async () => {
    fetch_answer(204);
    expect(await link_deleteById(client_make(), 5, `${ROOT}filebrowser/linkfiles/5/`)).toEqual({ ok: true, value: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(`${ROOT}filebrowser/linkfiles/5/`, expect.objectContaining({ method: 'DELETE', redirect: 'manual' }));
    expect(new Headers((fetchSpy.mock.calls[0] as [string, RequestInit])[1].headers).get('Authorization')).toBe('Token TOKEN');
  });

  it('a row whose address is another origin, another route or another id makes no request at all', async () => {
    for (const href of ['https://attacker.example/api/v1/filebrowser/linkfiles/5/', `${ROOT}userfiles/5/`, `${ROOT}filebrowser/linkfiles/6/`]) {
      expect((await link_deleteById(client_make(), 5, href)).ok).toBe(false);
      expect((await holder_isGone(client_make(), { kind: 'link', id: 5, href })).ok).toBe(false);
    }
    expect(errorStack.stack_pop()?.message).toContain("its row's address is not CUBE's own for that link, and nothing was asked");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(requestGet).not.toHaveBeenCalled();
    expect(requestDelete).not.toHaveBeenCalled();
  });

  it('a redirect is no delete, and says what CUBE answered', async () => {
    fetch_answer(302);
    expect((await link_deleteById(client_make(), 5, null)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Failed to delete link ID 5: CUBE answered 302');
  });

  it('is gone on 404, there on 200, and unknown on a redirect, a refusal or a failure', async () => {
    const client: Client = client_make();
    fetch_answer(404, 200, 302, 403, 503);
    const link = { kind: 'link' as const, id: 5, href: `${ROOT}filebrowser/linkfiles/5/` };
    expect(await holder_isGone(client, link)).toEqual({ ok: true, value: true });
    expect(await holder_isGone(client, link)).toEqual({ ok: true, value: false });
    for (let ask: number = 0; ask < 3; ask++) expect((await holder_isGone(client, link)).ok).toBe(false);
    expect(fetchSpy.mock.calls.map((call: unknown[]) => call[0])).toEqual(Array(5).fill(`${ROOT}filebrowser/linkfiles/5/`));
  });
});

describe('a file, by its id', () => {
  it('is gone only on 404 at its address; 200 is there; 403 and 5xx are unknown', async () => {
    const client: Client = client_make();
    fetch_answer(404, 200, 403, 500);
    const file = { kind: 'file' as const, id: 41, href: null };
    expect(await holder_isGone(client, file)).toEqual({ ok: true, value: true });
    expect(await holder_isGone(client, file)).toEqual({ ok: true, value: false });
    expect((await holder_isGone(client, file)).ok).toBe(false);
    expect((await holder_isGone(client, file)).ok).toBe(false);
    expect(fetchSpy).toHaveBeenCalledWith(`${ROOT}userfiles/41/`, expect.objectContaining({ method: 'GET', redirect: 'manual' }));
  });

  it('an empty search for the id, which the SDK answers null, is not taken for an answer', async () => {
    // What made rm time out: the SDK's getter by id answers null for a file no longer there.
    sdk_answer(collection_make([], { total: 0 }));
    expect(await client_make().getUserFile(41)).toBeNull();
    fetch_answer(404);
    expect(await holder_isGone(client_make(), { kind: 'file', id: 41, href: null })).toEqual({ ok: true, value: true });
  });
});

describe('a folder, by its id', () => {
  it('is gone on a whole, empty search for its id', async () => {
    sdk_answer(collection_make([], { total: 0 }));
    expect(await holder_isGone(client_make(), { kind: 'dir', id: 7, href: null })).toEqual({ ok: true, value: true });
    expect(requestGet).toHaveBeenCalledWith(`${ROOT}filebrowser/search/`, { id: 7 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('is there when the search names it', async () => {
    sdk_answer(collection_make([folderItem_make(7, 'home/ada/x')], { total: 1 }));
    expect(await holder_isGone(client_make(), { kind: 'dir', id: 7, href: null })).toEqual({ ok: true, value: false });
  });

  it('a search with no collection, or one not whole, is no answer: its address is asked, and only a 404 there is gone', async () => {
    sdk_answer(null);
    fetch_answer(500);
    expect((await holder_isGone(client_make(), { kind: 'dir', id: 7, href: null })).ok).toBe(false);
    fetch_answer(404);
    expect(await holder_isGone(client_make(), { kind: 'dir', id: 7, href: null })).toEqual({ ok: true, value: true });
    sdk_answer(collection_make([], { next: true }));
    fetch_answer(200);
    expect(await holder_isGone(client_make(), { kind: 'dir', id: 7, href: null })).toEqual({ ok: true, value: false });
    sdk_answer(collection_make([], { total: 3 }));
    fetch_answer(403);
    expect((await holder_isGone(client_make(), { kind: 'dir', id: 7, href: null })).ok).toBe(false);
    sdk_answer(collection_make([folderItem_make(8, 'home/ada/y')]));
    expect((await holder_isGone(client_make(), { kind: 'dir', id: 7, href: null })).ok).toBe(false);
    expect(fetchSpy).toHaveBeenCalledWith(`${ROOT}filebrowser/7/`, expect.objectContaining({ redirect: 'manual' }));
  });

  it('says where it is, by its id', async () => {
    sdk_answer(collection_make([folderItem_make(7, 'home/ada/x')]));
    expect(await folder_pathById(client_make(), 7)).toEqual({ ok: true, value: '/home/ada/x' });
    sdk_answer(collection_make([]));
    expect(await folder_pathById(client_make(), 7)).toEqual({ ok: true, value: null });
  });

  it('is moved only from the path it was proved at', async () => {
    sdk_answer(collection_make([folderItem_make(7, 'home/ada/elsewhere')]));
    expect((await folder_moveById(client_make(), 7, '/home/ada/old', '/home/ada/new')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('it was proved at /home/ada/old, and CUBE says it is at /home/ada/elsewhere');
    expect(requestPut).not.toHaveBeenCalled();
    sdk_answer(collection_make([folderItem_make(7, 'home/ada/old')]));
    expect(await folder_moveById(client_make(), 7, '/home/ada/old', '/home/ada/new')).toEqual({ ok: true, value: true });
    expect(requestPut).toHaveBeenCalledWith(`${ROOT}filebrowser/7/`, { template: { data: [{ name: 'path', value: '/home/ada/new' }] } }, null);
  });

  it('is deleted by id, and asks nothing when no folder has it', async () => {
    const acts: HolderClient = new HolderClient(client_make(), async () => null);
    sdk_answer(collection_make([folderItem_make(7, 'home/ada/x')]));
    expect(await acts.folder_deleteById(7)).toEqual({ ok: true, value: true });
    expect(requestDelete).toHaveBeenCalledWith(`${ROOT}filebrowser/7/`);
    sdk_answer(collection_make([]));
    expect(await acts.folder_deleteById(7)).toEqual({ ok: true, value: false });
    expect(requestDelete).toHaveBeenCalledTimes(1);
  });
});

describe('the acts are bound to one client', () => {
  it('is the session\'s client at the binding, and says when the connection has changed since', async () => {
    const first: Client = client_make();
    mockClientGet.mockResolvedValue(first);
    const bound = await io.holderClient_bind();
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;
    expect(bound.value.client).toBe(first);
    expect(await bound.value.current_is()).toBe(true);
    mockClientGet.mockResolvedValue(client_make());
    expect(await bound.value.current_is()).toBe(false);
    // Its acts still go to the client it was bound to.
    fetch_answer(404);
    expect(await bound.value.holder_isGone({ kind: 'file', id: 41, href: null })).toEqual({ ok: true, value: true });
  });

  it('with no connection there is nothing to bind', async () => {
    mockClientGet.mockResolvedValue(null);
    expect((await io.holderClient_bind()).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('ChRIS client is not initialized');
  });
});
