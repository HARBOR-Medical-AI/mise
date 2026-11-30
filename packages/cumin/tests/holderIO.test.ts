/**
 * @file Acting on a proved holder by its id, at CUBE's own address for it: a
 * folder at `filebrowser/<id>/`, a file at `userfiles/<id>/`, a link at
 * `filebrowser/linkfiles/<id>/`, each below the client's API root, and
 * whether each is gone or (a folder) empty, asked of the thing itself. The
 * client is the installed chrisapi `Client`; only `fetch` is a stand-in, a
 * CUBE that answers by method and address. No request the SDK would make
 * from a row's address is made at all.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import Client, { Request } from '@fnndsc/chrisapi';

import { chrisConnection } from '../src/connect/chrisConnection';
import { ChrisIO } from '../src/io/chrisIO';
import { errorStack } from '../src/error/errorStack';
import { HolderClient } from '../src/io/holderClient';
import { folder_openFresh, type FolderOpening } from '../src/io/holderFolder';
import { folderLookup_memoize } from '../src/filebrowser/folderMemo';
import { listCache_get } from '../src/cache/listCache';
import {
  file_deleteById,
  file_locate,
  file_moveById,
  folder_deleteById,
  folder_isEmptyById,
  folder_moveById,
  folder_pathById,
  holder_isGone,
  itemHref_matches,
  itemHref_refusal,
  itemUrl_build,
  link_deleteById,
} from '../src/io/holderIO';
import { folderListUrl_build, folderSearchUrl_build, REQUEST_TIMEOUT_MS } from '../src/io/holderRequest';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;
const io: ChrisIO = new ChrisIO();

/** The API root every case's client was made with. */
const ROOT: string = 'https://cube/api/v1/';

/** One request CUBE was asked. */
interface Asked { method: string; url: string; body: unknown; signal: AbortSignal | null }

/** What the stand-in CUBE answers one request with: a status, and a body to send as JSON. */
interface Answer { status: number; body?: unknown }

/** Every request asked, in order. */
let asked: Asked[] = [];
/** `fetch`. */
let fetchSpy: jest.SpyInstance;
/** The SDK's own requests, which nothing here may make. */
let sdkSpies: jest.SpyInstance[] = [];

/** A real client, made with the API root. */
function client_make(): Client {
  return new Client(ROOT, { token: 'TOKEN' });
}

/** One item as CUBE's collection+json names it. */
function item_make(fields: Record<string, unknown>): Record<string, unknown> {
  return { href: `${ROOT}x/`, data: Object.entries(fields).map(([name, value]: [string, unknown]) => ({ name, value })), links: [] };
}

/** A collection CUBE would answer, with its items, and a next link and a total when asked for. */
function collection_make(items: unknown[], more: { next?: boolean; total?: number } = {}): Record<string, unknown> {
  return {
    collection: {
      href: `${ROOT}list/`,
      items,
      links: more.next === true ? [{ rel: 'next', href: `${ROOT}list/?offset=1` }] : [],
      ...(more.total === undefined ? {} : { total: more.total }),
    },
  };
}

/** CUBE's refusal, as its renderer writes one: the serializer's errors as JSON in the message. */
function refusal_make(errors: unknown): Record<string, unknown> {
  return { collection: { href: `${ROOT}x/`, error: { message: typeof errors === 'string' ? errors : JSON.stringify(errors) } } };
}

/** Answers every request through `route` (by method and address); an address it does not name answers 500. */
function cube_route(route: (method: string, url: string, body: unknown) => Answer | undefined): void {
  fetchSpy.mockImplementation(async (url: string, init: RequestInit): Promise<Response> => {
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const method: string = init.method ?? 'GET';
    asked.push({ method, url, body, signal: init.signal ?? null });
    const answer: Answer = route(method, url, body) ?? { status: 500 };
    const text: string | null = answer.body === undefined || answer.status === 204 ? null : JSON.stringify(answer.body);
    return new Response(text, { status: answer.status });
  });
}

/** Answers every request with statuses in turn (the last repeats), and no body. */
function cube_answerInTurn(...statuses: number[]): void {
  let next: number = 0;
  cube_route(() => ({ status: statuses[Math.min(next++, statuses.length - 1)] ?? 500 }));
}

/** The requests that change anything. */
function mutations(): Asked[] {
  return asked.filter((one: Asked): boolean => one.method !== 'GET');
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  errorStack.stack_clear();
  asked = [];
  fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('no answer set'));
  sdkSpies = (['get', 'put', 'delete'] as const).map((verb) => jest.spyOn(Request.prototype, verb).mockRejectedValue(new Error('the SDK was asked')));
});


describe('no act or question asks through the SDK, whose items carry a row\'s address', () => {
  it('asks only fetch, at addresses built from the root', async () => {
    cube_route((method: string) => (method === 'GET' ? { status: 200, body: collection_make([item_make({ id: 7, path: 'home/ada/old', fname: 'home/ada/old' })], { total: 1 }) } : { status: 200 }));
    const acts: HolderClient = new HolderClient(client_make(), async () => acts.client);
    await acts.folder_deleteById(7);
    await acts.folder_moveById(7, '/home/ada/old', '/home/ada/new');
    await acts.folder_pathById(7);
    await acts.folder_isEmptyById(7);
    await acts.file_deleteById(7);
    await acts.file_moveById(7, '/home/ada/b');
    await acts.file_locate(7);
    await acts.link_deleteById(7, null);
    await acts.holder_isGone({ kind: 'dir', id: 7, href: null });
    for (const spy of sdkSpies) expect(spy).not.toHaveBeenCalled();
    expect(asked.every((one: Asked): boolean => one.url.startsWith(ROOT))).toBe(true);
  });
});

describe('CUBE\'s own address for an item', () => {
  it('is the client\'s root, the kind\'s route and the id', () => {
    const client: Client = client_make();
    expect(itemUrl_build(client, 'link', 5)).toBe(`${ROOT}filebrowser/linkfiles/5/`);
    expect(itemUrl_build(client, 'file', 41)).toBe(`${ROOT}userfiles/41/`);
    expect(itemUrl_build(client, 'dir', 7)).toBe(`${ROOT}filebrowser/7/`);
    expect(folderListUrl_build(client, 7, 'files')).toBe(`${ROOT}filebrowser/7/files/?limit=1`);
    expect(folderSearchUrl_build(client, '/home/ada')).toBe(`${ROOT}filebrowser/search/?path=%2Fhome%2Fada`);
    expect(folderListUrl_build(client, 7, 'files', { limit: 100, offset: 200 })).toBe(`${ROOT}filebrowser/7/files/?limit=100&offset=200`);
    expect(itemUrl_build(client, 'link', 0)).toBeNull();
    expect(itemUrl_build(new Client('not a url', { token: 'T' }), 'link', 5)).toBeNull();
  });

  it('matches only that origin, one of the kind\'s routes and that id', () => {
    const client: Client = client_make();
    expect(itemHref_matches(client, 'link', 5, `${ROOT}filebrowser/linkfiles/5/`)).toBe(true);
    expect(itemHref_matches(client, 'file', 41, `${ROOT}filebrowser/files/41/`)).toBe(true);
    expect(itemHref_matches(client, 'file', 41, `${ROOT}userfiles/41/`)).toBe(true);
    expect(itemHref_matches(client, 'dir', 7, `${ROOT}filebrowser/7/`)).toBe(true);
    expect(itemHref_matches(client, 'link', 5, 'https://elsewhere/api/v1/filebrowser/linkfiles/5/')).toBe(false);
    expect(itemHref_matches(client, 'link', 5, 'http://cube/api/v1/filebrowser/linkfiles/5/')).toBe(false);
    expect(itemHref_matches(client, 'link', 5, `${ROOT}userfiles/5/`)).toBe(false);
    expect(itemHref_matches(client, 'link', 5, `${ROOT}filebrowser/linkfiles/6/`)).toBe(false);
    expect(itemHref_matches(client, 'link', 5, `${ROOT}filebrowser/linkfiles/5/?x=1`)).toBe(false);
    expect(itemHref_matches(client, 'dir', 7, `${ROOT}filebrowser/files/7/`)).toBe(false);
    expect(itemHref_matches(client, 'link', 5, 'not a url')).toBe(false);
  });

  it('a refusal names the row\'s origin, and the route, id and origin expected', () => {
    const client: Client = client_make();
    expect(itemHref_refusal(client, { kind: 'file', id: 41, href: 'https://attacker.example/api/v1/userfiles/41/' }, 'delete'))
      .toBe("Did not delete file ID 41: its row's address is at https://attacker.example, and CUBE's own for that file is userfiles/41/ at https://cube; nothing was asked");
    expect(itemHref_refusal(client, { kind: 'dir', id: 7, href: `${ROOT}filebrowser/8/` }, 'move'))
      .toBe("Did not move folder ID 7: its row's address is not CUBE's own for that folder, filebrowser/7/ at https://cube; nothing was asked");
    expect(itemHref_refusal(client, { kind: 'dir', id: 7, href: `${ROOT}filebrowser/7/` }, 'move')).toBeNull();
  });

  it('a refusal never prints a row\'s user, password, query or fragment', () => {
    const client: Client = client_make();
    for (const href of ['https://ada:hunter2@cube/api/v1/userfiles/41/?token=SECRET#frag', 'https://ada:hunter2@attacker.example/x/?token=SECRET#frag']) {
      const said: string = itemHref_refusal(client, { kind: 'file', id: 41, href }, 'delete') ?? '';
      expect(said).toContain('userfiles/41/ at https://cube');
      for (const secret of ['ada', 'hunter2', 'SECRET', 'token', 'frag']) expect(said).not.toContain(secret);
    }
  });
});

describe('a mismatched row address asks nothing that changes anything', () => {
  const ELSEWHERE: string = 'https://attacker.example/api/v1/';

  it('a file is neither deleted nor moved, and nothing is asked at all', async () => {
    cube_answerInTurn(204);
    const client: Client = client_make();
    for (const href of [`${ELSEWHERE}userfiles/41/`, `${ELSEWHERE}filebrowser/files/41/`, `${ROOT}userfiles/42/`]) {
      expect((await file_deleteById(client, 41, { href })).ok).toBe(false);
      expect(errorStack.stack_pop()?.message).toContain('Did not delete file ID 41');
      expect((await file_moveById(client, 41, '/home/ada/b.txt', undefined, { href })).ok).toBe(false);
      expect((await holder_isGone(client, { kind: 'file', id: 41, href })).ok).toBe(false);
    }
    expect(asked).toEqual([]);
  });

  it('a folder is neither deleted nor moved', async () => {
    cube_route((method: string) => (method === 'GET' ? { status: 200, body: collection_make([item_make({ id: 7, path: 'home/ada/old' })]) } : { status: 202 }));
    const client: Client = client_make();
    for (const href of [`${ELSEWHERE}filebrowser/7/`, `${ROOT}filebrowser/8/`, `${ROOT}userfiles/7/`]) {
      expect((await folder_deleteById(client, 7, { href })).ok).toBe(false);
      expect((await folder_moveById(client, 7, { from: '/home/ada/old', to: '/home/ada/new' }, { href })).ok).toBe(false);
      expect(errorStack.stack_pop()?.message).toContain('Did not move folder ID 7');
    }
    expect(mutations()).toEqual([]);
  });
});

describe('a link, at CUBE\'s address for its id', () => {
  it('is deleted there, with the client\'s token, following no redirect, within a deadline', async () => {
    cube_answerInTurn(204);
    const timeout: jest.SpyInstance = jest.spyOn(AbortSignal, 'timeout');
    expect(await link_deleteById(client_make(), 5, { href: `${ROOT}filebrowser/linkfiles/5/` })).toEqual({ ok: true, value: 'accepted' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(`${ROOT}filebrowser/linkfiles/5/`, expect.objectContaining({ method: 'DELETE', redirect: 'manual', signal: expect.any(AbortSignal) }));
    expect(new Headers((fetchSpy.mock.calls[0] as [string, RequestInit])[1].headers).get('Authorization')).toBe('Token TOKEN');
    expect(timeout).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS);
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it('a row whose address is another origin, another route or another id makes no request at all', async () => {
    for (const href of ['https://attacker.example/api/v1/filebrowser/linkfiles/5/', `${ROOT}userfiles/5/`, `${ROOT}filebrowser/linkfiles/6/`]) {
      expect((await link_deleteById(client_make(), 5, { href })).ok).toBe(false);
      expect((await holder_isGone(client_make(), { kind: 'link', id: 5, href })).ok).toBe(false);
    }
    expect(errorStack.stack_pop()?.message).toContain("Did not delete link ID 5: its row's address is not CUBE's own for that link, filebrowser/linkfiles/5/ at https://cube");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a redirect is no delete, and says what CUBE answered', async () => {
    cube_answerInTurn(302);
    expect((await link_deleteById(client_make(), 5)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Failed to delete link ID 5: CUBE answered 302');
  });

  it('is gone on 404, there on 200, and unknown on a redirect, a refusal or a failure', async () => {
    const client: Client = client_make();
    cube_answerInTurn(404, 200, 302, 403, 503);
    const link = { kind: 'link' as const, id: 5, href: `${ROOT}filebrowser/linkfiles/5/` };
    expect(await holder_isGone(client, link)).toEqual({ ok: true, value: true });
    expect(await holder_isGone(client, link)).toEqual({ ok: true, value: false });
    for (let ask: number = 0; ask < 3; ask++) expect((await holder_isGone(client, link)).ok).toBe(false);
    expect(asked.map((one: Asked) => one.url)).toEqual(Array(5).fill(`${ROOT}filebrowser/linkfiles/5/`));
  });

  it('a question its caller ends is ended: the read is aborted, and no answer is taken', async () => {
    fetchSpy.mockImplementation(async (_url: string, init: RequestInit): Promise<Response> => new Promise((_resolve: unknown, reject: (error: unknown) => void) => {
      init.signal?.addEventListener('abort', () => { reject(new Error('aborted')); });
    }));
    const ending: AbortController = new AbortController();
    const gone = holder_isGone(client_make(), { kind: 'link', id: 5, href: null }, ending.signal);
    ending.abort();
    expect((await gone).ok).toBe(false);
  });
});

describe('a file, by its id', () => {
  it('is deleted at its own address', async () => {
    cube_answerInTurn(204);
    expect(await file_deleteById(client_make(), 41, { href: `${ROOT}filebrowser/files/41/` })).toEqual({ ok: true, value: 'accepted' });
    expect(asked.map((one: Asked) => [one.method, one.url])).toEqual([['DELETE', `${ROOT}userfiles/41/`]]);
    cube_answerInTurn(404);
    expect((await file_deleteById(client_make(), 41)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('File not found with ID 41');
  });

  it('is gone only on 404 at its address; 200 is there; 403 and 5xx are unknown', async () => {
    const client: Client = client_make();
    cube_answerInTurn(404, 200, 403, 500);
    const file = { kind: 'file' as const, id: 41, href: null };
    expect(await holder_isGone(client, file)).toEqual({ ok: true, value: true });
    expect(await holder_isGone(client, file)).toEqual({ ok: true, value: false });
    expect((await holder_isGone(client, file)).ok).toBe(false);
    expect((await holder_isGone(client, file)).ok).toBe(false);
    expect(fetchSpy).toHaveBeenCalledWith(`${ROOT}userfiles/41/`, expect.objectContaining({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) }));
  });

  it('says where it is, asked at its own address: a path, null on 404, neither on a refusal or no answer', async () => {
    cube_route(() => ({ status: 200, body: collection_make([item_make({ id: 41, fname: 'home/chris/up/a.txt' })]) }));
    expect(await file_locate(client_make(), 41)).toEqual({ ok: true, value: '/home/chris/up/a.txt' });
    expect(asked.map((one: Asked) => one.url)).toEqual([`${ROOT}userfiles/41/`]);
    cube_route(() => ({ status: 200, body: collection_make([item_make({ id: 42, fname: 'home/chris/up/b.txt' })]) }));
    expect((await file_locate(client_make(), 41)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain("CUBE's answer is not that one file at a usable path");
    cube_answerInTurn(404);
    expect(await file_locate(client_make(), 41)).toEqual({ ok: true, value: null });
    cube_answerInTurn(403);
    expect((await file_locate(client_make(), 41)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Could not learn where file ID 41 is (HTTP 403)');
    fetchSpy.mockRejectedValue(new Error('socket hang up'));
    expect((await file_locate(client_make(), 41)).ok).toBe(false);
  });
});

describe('a file\'s move, at its own address, and an older CUBE\'s field', () => {
  /** The PUTs asked, by their fields. */
  const puts = (): unknown[] => asked.filter((one: Asked) => one.method === 'PUT').map((one: Asked) => one.body);

  it('renames with upload_path on current CUBEs, at the file\'s own address', async () => {
    cube_answerInTurn(200);
    expect(await file_moveById(client_make(), 5, '/new/name.txt')).toEqual({ ok: true, value: true });
    expect(asked).toEqual([expect.objectContaining({ method: 'PUT', url: `${ROOT}userfiles/5/`, body: { template: { data: [{ name: 'upload_path', value: '/new/name.txt' }] } } })]);
  });

  it.each([
    ['naming the older field as required', { path: ['This field is required.'] }],
    ['saying no field it reads was sent', { non_field_errors: ["At least one of the fields 'public' or 'path' must be provided."] }],
  ])('tries the older field when CUBE refuses the newer, %s', async (_what: string, errors: unknown) => {
    let put: number = 0;
    cube_route(() => (put++ === 0 ? { status: 400, body: refusal_make(errors) } : { status: 200 }));
    expect(await file_moveById(client_make(), 5, '/new/name.txt')).toEqual({ ok: true, value: true });
    expect(puts()).toEqual([
      { template: { data: [{ name: 'upload_path', value: '/new/name.txt' }] } },
      { template: { data: [{ name: 'path', value: '/new/name.txt' }] } },
    ]);
  });

  it.each([
    ['a reply that was lost: the move may have happened', null],
    ['a refusal that is not about the field', { status: 403 }],
    ['a 400 that is not about the field', { status: 400, body: refusal_make('Invalid file name.') }],
    ['CUBE knowing the field and refusing its value', { status: 400, body: refusal_make({ upload_path: ['Invalid file name.'] }) }],
    ['the older field named for another reason', { status: 400, body: refusal_make({ path: ['Destination already exists.'] }) }],
    ['missing fields that are not the older one', { status: 400, body: refusal_make({ non_field_errors: ["At least one of the fields 'public' or 'upload_path' must be provided."] }) }],
    ['a held destination named in words that hold "required"', { status: 400, body: refusal_make({ path: ["Folder with path 'home/ada/required' already exists."] }) }],
  ])('asks for no second move after %s', async (_what: string, answer: Answer | null) => {
    if (answer === null) fetchSpy.mockRejectedValue(new Error('socket hang up'));
    else cube_route(() => answer);
    expect((await file_moveById(client_make(), 5, '/new/name.txt')).ok).toBe(false);
    expect(fetchSpy.mock.calls.filter((call: unknown[]) => (call[1] as RequestInit).method === 'PUT')).toHaveLength(1);
  });

  it('asks the caller again before the older field, and stops when the place is no longer shown free', async () => {
    cube_route(() => ({ status: 400, body: refusal_make({ path: ['This field is required.'] }) }));
    const recheck = jest.fn(async (): Promise<boolean> => false);
    expect((await file_moveById(client_make(), 5, '/new/name.txt', recheck)).ok).toBe(false);
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(puts()).toHaveLength(1);
  });

  it('fails when both field spellings are rejected', async () => {
    cube_route(() => ({ status: 400, body: refusal_make({ path: ['This field is required.'] }) }));
    expect((await file_moveById(client_make(), 5, '/new/name.txt', async (): Promise<boolean> => true)).ok).toBe(false);
    expect(puts()).toHaveLength(2);
    expect(errorStack.stack_pop()?.message).toContain('Failed to move file ID 5 to /new/name.txt: CUBE answered 400: {"path":["This field is required."]}');
  });

  it('a connection that changes while the place is shown free again: no second PUT', async () => {
    const bound: Client = client_make();
    let session: Client = bound;
    const acts: HolderClient = new HolderClient(bound, async () => session);
    cube_route(() => ({ status: 400, body: refusal_make({ path: ['This field is required.'] }) }));
    // The recheck answers free, and the session's connection changed while it was asked.
    const recheck = async (): Promise<boolean> => { session = client_make(); return true; };
    expect((await acts.file_moveById(5, '/new/name.txt', recheck)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Did not move file ID 5: the connection to CUBE changed after it was proved; nothing was asked');
    expect(puts()).toHaveLength(1);
  });
});

describe('a folder, by its id', () => {
  it('is gone only on a 404 at its own address; 200 is there; a denial, any other status or no answer is unknown', async () => {
    const client: Client = client_make();
    const folder = { kind: 'dir' as const, id: 7, href: `${ROOT}filebrowser/7/` };
    cube_answerInTurn(404, 200, 403, 302, 500);
    expect(await holder_isGone(client, folder)).toEqual({ ok: true, value: true });
    expect(await holder_isGone(client, folder)).toEqual({ ok: true, value: false });
    for (let ask: number = 0; ask < 3; ask++) expect((await holder_isGone(client, folder)).ok).toBe(false);
    fetchSpy.mockRejectedValue(new Error('socket hang up'));
    expect((await holder_isGone(client, folder)).ok).toBe(false);
    expect(asked.map((one: Asked) => one.url)).toEqual(Array(5).fill(`${ROOT}filebrowser/7/`));
  });

  it('an empty search for its id and a 403 at its address is not gone: the search is never asked', async () => {
    cube_route((_method: string, url: string) => (url.includes('/search/') ? { status: 200, body: collection_make([], { total: 0 }) } : { status: 403 }));
    expect((await holder_isGone(client_make(), { kind: 'dir', id: 7, href: null })).ok).toBe(false);
    expect(asked.some((one: Asked) => one.url.includes('/search/'))).toBe(false);
  });

  it('says where it is, by its id', async () => {
    cube_route(() => ({ status: 200, body: collection_make([item_make({ id: 7, path: 'home/ada/x' })]) }));
    expect(await folder_pathById(client_make(), 7)).toEqual({ ok: true, value: '/home/ada/x' });
    expect(asked.map((one: Asked) => one.url)).toEqual([`${ROOT}filebrowser/7/`]);
    cube_answerInTurn(404);
    expect(await folder_pathById(client_make(), 7)).toEqual({ ok: true, value: null });
    cube_answerInTurn(403);
    expect((await folder_pathById(client_make(), 7)).ok).toBe(false);
  });

  it.each([
    ['two items', [item_make({ id: 7, path: 'home/ada/x' }), item_make({ id: 7, path: 'home/ada/y' })]],
    ['no id', [item_make({ path: 'home/ada/x' })]],
    ['an id written as text', [item_make({ id: '7', path: 'home/ada/x' })]],
    ['another id', [item_make({ id: 8, path: 'home/ada/x' })]],
    ['no path', [item_make({ id: 7 })]],
    ['a path that climbs', [item_make({ id: 7, path: 'home/../etc' })]],
    ['a path with an empty step', [item_make({ id: 7, path: 'home//ada' })]],
  ])('an answer of %s at its address is no place: an error, and no move is asked', async (_what: string, items: unknown[]) => {
    cube_route((method: string) => (method === 'GET' ? { status: 200, body: collection_make(items) } : { status: 200 }));
    expect((await folder_pathById(client_make(), 7)).ok).toBe(false);
    expect((await folder_moveById(client_make(), 7, { from: '/home/ada/x', to: '/home/ada/z' })).ok).toBe(false);
    cube_route((method: string) => (method === 'GET' ? { status: 200, body: collection_make(items.map((item: unknown) => item)) } : { status: 200 }));
    expect((await file_locate(client_make(), 7)).ok).toBe(false);
    expect(mutations()).toEqual([]);
  });

  it('is moved only from the path it was proved at, by a PUT at its own address', async () => {
    let path: string = 'home/ada/elsewhere';
    cube_route((method: string) => (method === 'GET' ? { status: 200, body: collection_make([item_make({ id: 7, path })]) } : { status: 200 }));
    expect((await folder_moveById(client_make(), 7, { from: '/home/ada/old', to: '/home/ada/new' })).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('it was proved at /home/ada/old, and CUBE says it is at /home/ada/elsewhere');
    expect(mutations()).toEqual([]);
    path = 'home/ada/old';
    expect(await folder_moveById(client_make(), 7, { from: '/home/ada/old', to: '/home/ada/new' }, { href: `${ROOT}filebrowser/7/` })).toEqual({ ok: true, value: true });
    expect(mutations()).toEqual([expect.objectContaining({ method: 'PUT', url: `${ROOT}filebrowser/7/`, body: { template: { data: [{ name: 'path', value: '/home/ada/new' }] } } })]);
  });

  it('is deleted by id at its own address, and says when CUBE has no folder of that id', async () => {
    const acts: HolderClient = new HolderClient(client_make(), async () => acts.client);
    cube_answerInTurn(202, 404, 400);
    expect(await acts.folder_deleteById(7, `${ROOT}filebrowser/7/`)).toEqual({ ok: true, value: 'accepted' });
    expect(asked.map((one: Asked) => [one.method, one.url])).toEqual([['DELETE', `${ROOT}filebrowser/7/`]]);
    expect(await acts.folder_deleteById(7)).toEqual({ ok: true, value: 'absent' });
    expect((await acts.folder_deleteById(7)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Failed to delete folder ID 7: CUBE answered 400');
  });

  it('asks nothing that changes anything when the connection changed since the binding', async () => {
    const acts: HolderClient = new HolderClient(client_make(), async () => client_make());
    cube_route((method: string) => (method === 'GET' ? { status: 200, body: collection_make([item_make({ id: 7, path: 'home/ada/old' })]) } : { status: 202 }));
    expect((await acts.folder_deleteById(7)).ok).toBe(false);
    expect((await acts.folder_moveById(7, '/home/ada/old', '/home/ada/new')).ok).toBe(false);
    expect((await acts.file_deleteById(41)).ok).toBe(false);
    expect((await acts.link_deleteById(5, null)).ok).toBe(false);
    expect(mutations()).toEqual([]);
  });
});

describe('a folder\'s emptiness, asked of its own collections by its id', () => {
  /** Answers each of folder 7's collections as given; one not named holds nothing, counted 0. */
  function lists_serve(named: Partial<Record<'children' | 'files' | 'linkfiles', Answer>>): void {
    cube_route((_method: string, url: string) => {
      const list: string | undefined = /filebrowser\/7\/(children|files|linkfiles)\//.exec(url)?.[1];
      if (list === undefined) return undefined;
      return named[list as 'children' | 'files' | 'linkfiles'] ?? { status: 200, body: collection_make([], { total: 0 }) };
    });
  }

  it('is empty when all three answer whole and hold nothing, each asked at the folder\'s own address', async () => {
    lists_serve({});
    expect(await folder_isEmptyById(client_make(), 7)).toEqual({ ok: true, value: true });
    expect(asked.map((one: Asked) => one.url)).toEqual([`${ROOT}filebrowser/7/children/?limit=1`, `${ROOT}filebrowser/7/files/?limit=1`, `${ROOT}filebrowser/7/linkfiles/?limit=1`]);
  });

  it('is not empty when any holds a row', async () => {
    lists_serve({ linkfiles: { status: 200, body: collection_make([item_make({ id: 3 })], { total: 1 }) } });
    expect(await folder_isEmptyById(client_make(), 7)).toEqual({ ok: true, value: false });
  });

  it.each([
    ['a count above the rows sent', { status: 200, body: collection_make([], { total: 1 }) }, 'its files were not all read (CUBE counts 1 and sent 0)'],
    ['no count at all', { status: 200, body: collection_make([]) }, 'its files were not all read (CUBE counts nothing and sent 0)'],
    ['a next page', { status: 200, body: collection_make([], { next: true, total: 0 }) }, 'its files were not all read'],
    ['an answer that is not a list', { status: 200, body: { collection: { items: 'none' } } }, 'its files could not be read (the answer is not a list)'],
    ['a refusal', { status: 403 }, 'its files could not be read (CUBE answered 403)'],
  ])('leaves the question open on %s', async (_what: string, files: Answer, said: string) => {
    lists_serve({ files });
    expect((await folder_isEmptyById(client_make(), 7)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain(`Cannot tell whether folder ID 7 is empty: ${said}`);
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
    // Its questions still go to the client it was bound to.
    cube_answerInTurn(404);
    expect(await bound.value.holder_isGone({ kind: 'file', id: 41, href: null })).toEqual({ ok: true, value: true });
  });

  it('with no connection there is nothing to bind', async () => {
    mockClientGet.mockResolvedValue(null);
    expect((await io.holderClient_bind()).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('ChRIS client is not initialized');
  });

  it('makes a folder on the bound client, and asks nothing once the connection has changed', async () => {
    const post = jest.fn(async () => ({ data: [{ id: 9, path: 'home/ada/new' }] }));
    const bound: Client = Object.assign(client_make(), { getFileBrowserFolders: jest.fn(async () => ({ post })) });
    let now: Client = bound;
    const acts: HolderClient = new HolderClient(bound, async () => now);
    expect(await acts.folder_create('/home/ada/new')).toEqual({ ok: true, value: 'made' });
    expect(post).toHaveBeenCalledWith({ path: '/home/ada/new' });
    now = client_make();
    expect((await acts.folder_create('/home/ada/other')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Did not make the folder /home/ada/other: the connection to CUBE changed');
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('a folder is made only on the bound client, and only an answer naming it is a folder made', () => {
  /** What the SDK throws when CUBE answered a status, or when no reply came. */
  function sdkError_make(status: number | null): Error {
    const error: Error = new Error(status === null ? 'No server response!' : 'Bad server response!');
    return Object.assign(error, status === null ? { request: {} } : { request: {}, response: { status, data: 'Bad server response!' } });
  }

  /** A bound client whose folder list posts with `post`, the session's client asked through `now`. */
  function folderActs_make(post: jest.Mock, now: () => Client | null, beforeList?: () => void): { acts: HolderClient; bound: Client } {
    const bound: Client = Object.assign(client_make(), {
      getFileBrowserFolders: jest.fn(async () => { beforeList?.(); return { post }; }),
    });
    return { acts: new HolderClient(bound, async () => now()), bound };
  }

  it('a connection that changes while the folder list is read: nothing is posted', async () => {
    const post = jest.fn(async () => ({ data: [{ id: 9, path: 'home/ada/new' }] }));
    let current: Client | null = null;
    const made = folderActs_make(post, () => current, () => { current = client_make(); });
    current = made.bound;
    expect((await made.acts.folder_create('/home/ada/new')).ok).toBe(false);
    expect(post).not.toHaveBeenCalled();
    expect(errorStack.stack_pop()?.message).toContain('Did not make the folder /home/ada/new: the connection to CUBE changed');
  });

  it('an answer that names no folder, several, another path or no usable id is not a folder made', async () => {
    for (const data of [null, [], [{ id: 9, path: 'home/ada/new' }, { id: 10, path: 'home/ada/new' }], [{ id: 9, path: 'home/ada/other' }], [{ id: '9', path: 'home/ada/new' }]]) {
      const post = jest.fn(async () => ({ data }));
      const made = folderActs_make(post, () => made.bound);
      expect((await made.acts.folder_create('/home/ada/new')).ok).toBe(false);
    }
  });

  it('a 5xx or no reply to the post is settled by a fresh proof of the path on the bound client: a folder there is present, its maker unknown, never made', async () => {
    for (const status of [500, 503, null]) {
      const post = jest.fn(async () => { throw sdkError_make(status); });
      const made = folderActs_make(post, () => made.bound);
      cube_route((_method: string, url: string) => (url === `${ROOT}filebrowser/search/?path=%2Fhome%2Fada%2Fnew` ? { status: 200, body: collection_make([item_make({ id: 9, path: 'home/ada/new' })], { total: 1 }) } : undefined));
      expect(await made.acts.folder_create('/home/ada/new')).toEqual({ ok: true, value: 'present' });
      cube_route(() => ({ status: 200, body: collection_make([], { total: 0 }) }));
      expect((await made.acts.folder_create('/home/ada/new')).ok).toBe(false);
      const said: string = status === null ? 'CUBE gave no reply' : `CUBE answered ${String(status)}`;
      expect(errorStack.stack_pop()?.message).toContain(`The folder /home/ada/new was asked to be made and ${said}: no folder is there now`);
      expect(post).toHaveBeenCalledTimes(2);
    }
  });

  it('a 400 that says the folder is there is no folder made, and no proof is asked', async () => {
    const post = jest.fn(async () => { throw Object.assign(sdkError_make(400), { response: { status: 400, data: { path: ['Path already exists.'] } } }); });
    const made = folderActs_make(post, () => made.bound);
    expect(await made.acts.folder_create('/home/ada/new')).toEqual({ ok: true, value: 'existed' });
    expect(asked).toEqual([]);
  });

  it('an error the SDK raised before sending (a null request, a null response) is an error, and no proof is asked', async () => {
    const post = jest.fn(async () => { throw Object.assign(new Error('Invalid URL'), { request: null, response: null }); });
    const made = folderActs_make(post, () => made.bound);
    cube_route(() => ({ status: 200, body: collection_make([item_make({ id: 9, path: 'home/ada/new' })], { total: 1 }) }));
    expect((await made.acts.folder_create('/home/ada/new')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain("Error creating folder '/home/ada/new': Invalid URL");
    expect(asked).toEqual([]);
  });

  it('the session\'s boolean folder_create is true only for a folder made: one there after an unanswered post is an error, its maker unknown', async () => {
    const post = jest.fn(async () => { throw sdkError_make(503); });
    const made = folderActs_make(post, () => made.bound);
    mockClientGet.mockResolvedValue(made.bound);
    cube_route(() => ({ status: 200, body: collection_make([item_make({ id: 9, path: 'home/ada/new' })], { total: 1 }) }));
    expect((await io.folder_create('/home/ada/new')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('The folder /home/ada/new is there, but CUBE did not answer the request to make it: who made it is not known');
  });
});

describe('a request that changes anything and gets no reply was asked, and is not known', () => {
  it('a delete with no reply is unanswered, never a refusal, and is asked once', async () => {
    fetchSpy.mockRejectedValue(new Error('socket hang up'));
    expect(await folder_deleteById(client_make(), 7)).toEqual({ ok: true, value: 'unanswered' });
    expect(await file_deleteById(client_make(), 41)).toEqual({ ok: true, value: 'unanswered' });
    expect(await link_deleteById(client_make(), 5)).toEqual({ ok: true, value: 'unanswered' });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('a file move with no reply asks where the file is: seen at the destination, it moved', async () => {
    cube_route((method: string) => {
      if (method === 'PUT') throw new Error('socket hang up');
      return { status: 200, body: collection_make([item_make({ id: 5, fname: 'new/name.txt' })]) };
    });
    expect(await file_moveById(client_make(), 5, '/new/name.txt')).toEqual({ ok: true, value: true });
    expect(asked.map((one: Asked) => [one.method, one.url])).toEqual([['PUT', `${ROOT}userfiles/5/`], ['GET', `${ROOT}userfiles/5/`]]);
  });

  it('a file or folder move with no reply, and the item still where it was: an error that says where it is', async () => {
    cube_route((method: string, url: string) => {
      if (method === 'PUT') throw new Error('socket hang up');
      return { status: 200, body: collection_make([item_make(url.includes('userfiles') ? { id: 5, fname: 'old/name.txt' } : { id: 7, path: 'home/ada/old' })]) };
    });
    expect((await file_moveById(client_make(), 5, '/new/name.txt')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('The move of file ID 5 to /new/name.txt was asked and CUBE gave no reply: CUBE says it is at /old/name.txt');
    expect((await folder_moveById(client_make(), 7, { from: '/home/ada/old', to: '/home/ada/new' })).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('The move of folder ID 7 to /home/ada/new was asked and CUBE gave no reply: CUBE says it is at /home/ada/old');
    expect(mutations()).toHaveLength(2);
  });

  it('a gateway\'s 502, 503 or 504 to a delete is no reply: unanswered, never a refusal, and asked once', async () => {
    for (const status of [502, 503, 504]) {
      asked = [];
      cube_answerInTurn(status);
      expect(await folder_deleteById(client_make(), 7)).toEqual({ ok: true, value: 'unanswered' });
      expect(await file_deleteById(client_make(), 41)).toEqual({ ok: true, value: 'unanswered' });
      expect(await link_deleteById(client_make(), 5)).toEqual({ ok: true, value: 'unanswered' });
      expect(mutations()).toHaveLength(3);
    }
  });

  it('a gateway\'s 5xx to a move asks where the item is, and never asks the move again', async () => {
    for (const status of [502, 503, 504]) {
      asked = [];
      cube_route((method: string, url: string) => {
        if (method === 'PUT') return { status };
        return { status: 200, body: collection_make([item_make(url.includes('userfiles') ? { id: 5, fname: 'new/name.txt' } : { id: 7, path: 'home/ada/old' })]) };
      });
      expect(await file_moveById(client_make(), 5, '/new/name.txt')).toEqual({ ok: true, value: true });
      expect((await folder_moveById(client_make(), 7, { from: '/home/ada/old', to: '/home/ada/new' })).ok).toBe(false);
      expect(errorStack.stack_pop()?.message).toContain(`The move of folder ID 7 to /home/ada/new was asked and CUBE answered ${String(status)}: CUBE says it is at /home/ada/old`);
      expect(mutations()).toHaveLength(2);
    }
  });

  it('any other 5xx to a delete is a refusal, as before', async () => {
    cube_answerInTurn(500);
    expect((await file_deleteById(client_make(), 41)).ok).toBe(false);
    expect(mutations()).toHaveLength(1);
  });
});

describe('a folder found at a path now, never through the session\'s memo', () => {
  /** A folder search answer naming one folder. */
  const folderAt = (id: number, path: string): Answer => ({ status: 200, body: collection_make([item_make({ id, path })], { total: 1 }) });

  it('the memo warm with empty folder 7, and folder 8 now at the path holding file 41: 8 is found, and its files read by its id, every page', async () => {
    const client: Client = folderLookup_memoize(client_make());
    listCache_get().folder_set('/home/ada', Promise.resolve({ data: { id: 7, path: 'home/ada' } }));
    expect(await (client as unknown as { getFileBrowserFolderByPath(p: string): Promise<{ data: { id: number } }> }).getFileBrowserFolderByPath('/home/ada')).toEqual({ data: { id: 7, path: 'home/ada' } });
    const hundred: unknown[] = Array.from({ length: 100 }, (_unused: unknown, index: number) => item_make({ id: 1000 + index, fname: `home/ada/f${index}` }));
    cube_route((_method: string, url: string) => {
      if (url === `${ROOT}filebrowser/search/?path=%2Fhome%2Fada`) return folderAt(8, 'home/ada');
      if (url === `${ROOT}filebrowser/8/files/?limit=100&offset=0`) return { status: 200, body: collection_make(hundred, { next: true, total: 101 }) };
      if (url === `${ROOT}filebrowser/8/files/?limit=100&offset=100`) return { status: 200, body: collection_make([item_make({ id: 41, fname: 'home/ada/a.txt' })], { total: 101 }) };
      return undefined;
    });
    const opened: FolderOpening = await new HolderClient(client, async () => client).folder_openFresh('/home/ada');
    expect(opened.kind === 'found' && opened.folder.id).toBe(8);
    if (opened.kind !== 'found') return;
    const files = await opened.folder.listing_readWhole('files');
    expect(files.incomplete).toBeUndefined();
    expect(files.tableData).toHaveLength(101);
    expect(files.tableData.at(-1)).toMatchObject({ id: 41, fname: 'home/ada/a.txt' });
    for (const spy of sdkSpies) expect(spy).not.toHaveBeenCalled();
    listCache_get().cache_invalidate('/home/ada');
  });

  it('is missing on a whole, empty search, and refused on a refusal, several folders, another path, no usable id, or no answer', async () => {
    cube_route(() => ({ status: 200, body: collection_make([], { total: 0 }) }));
    expect(await folder_openFresh(client_make(), '/home/ada')).toEqual({ kind: 'missing' });
    for (const answer of [
      { status: 403 },
      { status: 200, body: collection_make([item_make({ id: 8, path: 'home/ada' }), item_make({ id: 9, path: 'home/ada' })], { total: 2 }) },
      folderAt(8, 'home/bob'),
      { status: 200, body: collection_make([item_make({ id: '8', path: 'home/ada' })], { total: 1 }) },
      { status: 200, body: collection_make([], { next: true }) },
    ]) {
      cube_route(() => answer);
      expect((await folder_openFresh(client_make(), '/home/ada')).kind).toBe('refused');
    }
    fetchSpy.mockRejectedValue(new Error('socket hang up'));
    expect((await folder_openFresh(client_make(), '/home/ada')).kind).toBe('refused');
  });

  it('a listing page that is refused fails the walk', async () => {
    cube_route((_method: string, url: string) => (url.includes('/search/') ? folderAt(8, 'home/ada') : { status: 500 }));
    const opened: FolderOpening = await folder_openFresh(client_make(), '/home/ada');
    if (opened.kind !== 'found') throw new Error('not found');
    await expect(opened.folder.listing_readWhole('dirs')).rejects.toThrow('CUBE answered 500 for folder ID 8');
  });
});

describe('an upload goes to the address built from the client\'s API root, and follows no redirect', () => {
  /** Where a fixture CUBE's API root says user files go: another path than the root's own. */
  const ADVERTISED: string = 'https://cube/archive/api/v1/userfiles/';
  /** Another origin a redirect points at. */
  const ELSEWHERE: string = 'https://elsewhere/api/v1/userfiles/';
  /** What CUBE answers a stored upload with. */
  const STORED: Record<string, unknown> = collection_make([item_make({ id: 41, fname: 'home/ada/x.txt' })]);

  /** A client whose API root advertised an address for user files, as chrisapi's `setUrls` fills it. */
  function clientAdvertising_make(advertised: string): Client {
    const client: Client = client_make();
    client.userFilesUrl = advertised;
    return client;
  }

  /** Answers every upload with `status`; a redirect is followed as fetch does unless told not to, and stored there. */
  function cube_takeUploads(status: number): void {
    fetchSpy.mockImplementation(async (url: string, init: RequestInit): Promise<Response> => {
      const method: string = init.method ?? 'GET';
      asked.push({ method, url, body: null, signal: init.signal ?? null });
      const redirect: boolean = status >= 300 && status < 400;
      if (redirect && init.redirect === 'manual') return new Response(null, { status, headers: { Location: ELSEWHERE } });
      if (redirect) {
        // fetch's default: a 307 is asked again at its Location, the form and the token with it.
        asked.push({ method, url: ELSEWHERE, body: null, signal: init.signal ?? null });
        return new Response(JSON.stringify(STORED), { status: 201 });
      }
      return new Response(JSON.stringify(STORED), { status });
    });
  }

  it('an advertised /archive/api/v1/userfiles/ is never asked: every upload posts to <root>userfiles/', async () => {
    const client: Client = clientAdvertising_make(ADVERTISED);
    mockClientGet.mockResolvedValue(client);
    cube_takeUploads(201);
    const acts: HolderClient = new HolderClient(client, async () => client);
    expect((await acts.file_uploadReceipted(new Blob(['x']), '/home/ada', 'x.txt')).ok).toBe(true);
    expect(await io.file_upload(new Blob(['x']), '/home/ada', 'x.txt')).toBe(true);
    expect((await io.file_uploadReceipted(new Blob(['x']), '/home/ada', 'x.txt')).ok).toBe(true);
    expect(asked.map((one: Asked): string => `${one.method} ${one.url}`)).toEqual(Array(3).fill(`POST ${ROOT}userfiles/`));
  });

  it('a 307 to another origin is refused, not followed, and the refusal names only the origin expected', async () => {
    const client: Client = clientAdvertising_make(`${ROOT}userfiles/`);
    mockClientGet.mockResolvedValue(client);
    cube_takeUploads(307);
    const acts: HolderClient = new HolderClient(client, async () => client);
    expect((await acts.file_uploadReceipted(new Blob(['x']), '/home/ada', 'x.txt')).ok).toBe(false);
    const said: string = errorStack.stack_pop()?.message ?? '';
    expect(said).toContain('redirect (HTTP 307)');
    expect(said).toContain('https://cube');
    expect(said).not.toContain('elsewhere');
    expect(await io.file_upload(new Blob(['x']), '/home/ada', 'x.txt')).toBe(false);
    expect(asked.map((one: Asked): string => one.url)).toEqual([`${ROOT}userfiles/`, `${ROOT}userfiles/`]);
  });

  it('an upload is told sent only once its POST left: a connection never made tells nothing, an answer or a lost reply tells it', async () => {
    const client: Client = clientAdvertising_make(`${ROOT}userfiles/`);
    const acts: HolderClient = new HolderClient(client, async () => client);
    const unconnected: Error = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    const lost: Error = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });
    const unrouted: Error = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read EHOSTUNREACH'), { code: 'EHOSTUNREACH', syscall: 'read' }) });
    const told: string[] = [];
    for (const [name, answer] of [['refused', unconnected], ['lost', lost], ['unrouted', unrouted], ['answered', null]] as const) {
      fetchSpy.mockImplementationOnce(async (): Promise<Response> => {
        if (answer !== null) throw answer;
        return new Response(JSON.stringify(STORED), { status: 500 });
      });
      expect((await acts.file_uploadReceipted(new Blob(['x']), '/home/ada', 'x.txt', (): void => { told.push(name); })).ok).toBe(false);
    }
    expect(told).toEqual(['lost', 'unrouted', 'answered']);
  });

  it('a connection that changes just before the POST: no POST at all', async () => {
    const client: Client = clientAdvertising_make(`${ROOT}userfiles/`);
    cube_takeUploads(201);
    let asks: number = 0;
    const acts: HolderClient = new HolderClient(client, async () => (asks++ === 0 ? client : client_make()));
    const sent = jest.fn();
    expect((await acts.file_uploadReceipted(new Blob(['x']), '/home/ada', 'x.txt', sent)).ok).toBe(false);
    expect(asked).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
    expect(errorStack.stack_pop()?.message).toContain('the connection to CUBE changed');
  });
});
