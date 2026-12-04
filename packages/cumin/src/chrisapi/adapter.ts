/**
 * @file ChRIS API adapter — the single seam between cumin and `@fnndsc/chrisapi`.
 *
 * This module is the only place in cumin that imports `@fnndsc/chrisapi` and
 * the only place allowed to cast against its objects. The chrisapi typings
 * lag the real API surface (missing methods, untyped `data` payloads), so
 * every other module works through the small set of generics exported here:
 * lifecycle (`authToken_get`, `client_create`), payload extractors
 * (`listData_get`, `itemData_get`, `items_get`, `collectionItems_get`),
 * dynamic dispatch for methods absent from the typings (`resource_call`),
 * client-shape helpers (`client_authGet`, `client_adminUrlEnsure`), and the
 * multipart posts chrisapi cannot stream (`client_adminPluginUpload`,
 * `client_userFileUpload`).
 *
 * Domain modules pass their own target type `T`; the adapter performs the
 * cast. This keeps the unsafe surface auditable in one file and gives tests
 * a single boundary to stub.
 *
 * @module
 */

import { Readable } from 'node:stream';

import { pace_isPageMethod, pace_note } from './pace.js';
import { rows_check, shape_object, ShapeError, type Shape } from './shape.js';
import Client, { ListResource, PACSRetrieve, Request } from '@fnndsc/chrisapi';

/**
 * The chrisapi Client class, re-exported as a value.
 *
 * Kept as a value (not `export type`) because downstream packages call
 * static methods such as `Client.getAuthToken` through cumin's public API.
 */
export { Client };

export type {
  ListResource,
  Resource,
  ItemResource,
  User,
  Group,
  GroupUser,
  GroupUserList,
  UserGroupList,
  GroupList,
  ComputeResourceList,
  PluginInstance,
  PluginList,
  Feed,
  CommentList,
  Note,
  Comment,
  FileBrowserFolder,
  UserFile,
  PACSFile,
  PipelineSourceFile,
  PipelineSourceFileList,
  Tag,
  TagList,
  Tagging,
  FeedTagList,
  FeedTaggingList,
  TagFeedList,
} from '@fnndsc/chrisapi';

/**
 * Authentication slice of a connected chrisapi Client.
 *
 * The chrisapi typings omit the `auth` property although it exists at
 * runtime on every connected client.
 *
 * @property cubeUrl - Base URL of the CUBE instance, when present.
 * @property token - The bearer token for the current session.
 */
export interface ClientAuth {
  cubeUrl?: string;
  token: string;
  [key: string]: unknown;
}

/**
 * Requests an authentication token from a CUBE auth endpoint.
 *
 * @param authUrl - Full URL of the CUBE `auth-token/` endpoint.
 * @param user - Username to authenticate as.
 * @param password - Password for the user.
 * @returns The bearer token string.
 * @throws {Error} Propagates chrisapi/network errors (e.g. bad credentials).
 */
export async function authToken_get(
  authUrl: string,
  user: string,
  password: string,
): Promise<string> {
  return Client.getAuthToken(authUrl, user, password);
}

/**
 * Creates a chrisapi Client bound to a CUBE URL and bearer token.
 *
 * @param url - Base URL of the CUBE API (e.g. `https://cube/api/v1/`).
 * @param token - Bearer token obtained from `authToken_get`.
 * @returns A connected Client instance.
 */
export function client_create(url: string, token: string): Client {
  return rootLinks_share(new Client(url, { token }));
}

/**
 * How long a client waits for a page of the feed list. The API root is the
 * feed list, and CUBE counts every visible feed's jobs before it answers a
 * page: for an identity that sees thousands of feeds that can take longer
 * than chrisapi's 30 s default (#1280, FNNDSC/ChRIS_ultron_backEnd#746).
 */
export const FEED_LIST_TIMEOUT_MS: number = 120_000;

/** How long a token check waits: it reads one small page. */
export const TOKEN_CHECK_TIMEOUT_MS: number = 30_000;

/** How a client whose root read is shared is marked, so it is wrapped once. */
const ROOT_SHARED: unique symbol = Symbol('rootLinks_shared');

/** The one method the share wraps, and the mark it leaves. */
interface RootLinksClient {
  setUrls?: (timeout?: number) => Promise<unknown>;
  [ROOT_SHARED]?: boolean;
}

/**
 * Makes a client read its API root once, for every caller, at the feed
 * list's timeout. chrisapi reads the root to learn its links the first
 * time any call lacks one, at its 30 s default, and calls that arrive
 * together each start their own read. A read that fails is not kept: the
 * next caller asks again. Idempotent.
 *
 * @param client - A chrisapi Client.
 * @returns The same client, its `setUrls` shared.
 */
export function rootLinks_share(client: Client): Client {
  const wrapped: RootLinksClient = client as RootLinksClient;
  if (wrapped[ROOT_SHARED] === true || typeof wrapped.setUrls !== 'function') return client;
  wrapped[ROOT_SHARED] = true;
  const read: (timeout?: number) => Promise<unknown> = wrapped.setUrls.bind(client);
  let pending: Promise<unknown> | null = null;
  wrapped.setUrls = (): Promise<unknown> => {
    if (pending === null) {
      pending = read(FEED_LIST_TIMEOUT_MS).catch((error: unknown): never => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };
  return client;
}

/**
 * Proves a token against CUBE without reading its root. chrisapi's own
 * check (`getUser`) reads the root first to learn the user's link, and the
 * root is the feed list (#1280); `users/` answers at once, and CUBE refuses
 * a token it does not know there with a 401.
 *
 * @param url - Base URL of the CUBE API, ending in `/`.
 * @param token - The token to prove.
 * @param timeout - How long to wait for the answer.
 * @throws {Error} chrisapi's error: carrying CUBE's response when it
 *   refused, "No server response!" when nothing came back.
 */
export async function token_verify(url: string, token: string, timeout: number = TOKEN_CHECK_TIMEOUT_MS): Promise<void> {
  await new Request({ token }, 'application/vnd.collection+json', timeout).get(`${url}users/`);
}

/**
 * Reads the runtime `auth` slice of a connected client.
 *
 * @param client - A connected chrisapi Client.
 * @returns The client's auth object (token and, when present, cubeUrl).
 */
export function client_authGet(client: Client): ClientAuth {
  return (client as unknown as { auth: ClientAuth }).auth;
}

/**
 * Resolves the admin URL of a client, populating client URLs if needed.
 *
 * Non-admin users have no admin link; for them this resolves to null.
 *
 * @param client - A connected chrisapi Client.
 * @returns The admin URL string, or null when the user has no admin access.
 */
export async function client_adminUrlEnsure(client: Client): Promise<string | null> {
  const slice: { adminUrl?: string; setUrls?: () => Promise<void> } =
    client as unknown as { adminUrl?: string; setUrls?: () => Promise<void> };
  if (!slice.adminUrl && typeof slice.setUrls === 'function') {
    // Deliberate absorption: setUrls failing and "no admin link" have the
    // same meaning for this probe (no admin access), and callers surface the
    // null with their own authorization message.
    await slice.setUrls().catch(() => undefined);
  }
  return slice.adminUrl ?? null;
}

/**
 * The API root a client was made with, as a URL: http or https, with no
 * query or fragment.
 *
 * @param client - The client.
 * @returns The root, ending in a slash; null when the client holds none usable.
 *
 * @example
 * ```ts
 * apiRoot_read(client)?.origin; // 'https://cube'
 * ```
 */
export function apiRoot_read(client: Client): URL | null {
  const raw: unknown = Reflect.get(client, 'url');
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const root: URL = new URL(raw.endsWith('/') ? raw : `${raw}/`);
    if (root.protocol !== 'https:' && root.protocol !== 'http:') return null;
    root.search = '';
    root.hash = '';
    return root;
  } catch {
    return null;
  }
}

/**
 * Refuses an answer that is a redirect: a request carrying the token goes to
 * one address of CUBE's own and is never sent on, so a redirect is not
 * followed (the request asked for `redirect: 'manual'`) and ends it.
 *
 * @param response - What CUBE answered.
 * @param what - The request, in an operator's words (`the upload`).
 * @param origin - CUBE's own origin, which the request went to.
 * @throws {Error} When the answer is a redirect; its target is never named, as it may carry a user, a query or a fragment.
 */
function redirectAnswer_refuse(response: Response, what: string, origin: string): void {
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    throw new Error(`CUBE answered ${what} with a redirect (HTTP ${String(response.status)}), which was not followed; ${what} goes only to CUBE's own address, at ${origin}`);
  }
}

/**
 * The address of one administrative request: the administrative endpoint
 * CUBE's root advertised, with the path below it, held to the origin of the
 * API root the client was made with. The admin link is not trusted for more:
 * CUBE's root names it, and the administrator's token goes with every
 * request there.
 *
 * @param client - Connected CUBE client whose token authorizes the request.
 * @param path - Relative path below the endpoint; empty for the endpoint itself.
 * @returns The address.
 * @throws {Error} When the client has no administrative endpoint, no usable
 *   API root, or the address is outside the API root's origin.
 */
async function adminAddress_build(client: Client, path: string): Promise<URL> {
  const advertised: string | null = await client_adminUrlEnsure(client);
  if (!advertised) throw new Error('Administrator privileges are required.');
  const root: URL | null = apiRoot_read(client);
  if (root === null) throw new Error("the client holds no API root of CUBE's own to hold the administrative address to; nothing was sent");
  let address: URL | null = null;
  try {
    address = new URL(path, new URL(advertised.endsWith('/') || path === '' ? advertised : `${advertised}/`, root));
  } catch {
    address = null;
  }
  if (address === null || address.origin !== root.origin || address.username !== '' || address.password !== '') {
    // The foreign address is never named: it may carry a user, a query or a fragment.
    throw new Error(`CUBE advertised an administrative address outside its own origin (${root.origin}); the administrator's token goes only there, so nothing was sent`);
  }
  return address;
}

/** What one administrative request was answered with: where it went, and CUBE's answer. */
interface AdminAnswer {
  /** The address asked. */
  readonly url: string;
  /** The HTTP status. */
  readonly status: number;
  /** Whether the status is a success. */
  readonly ok: boolean;
  /** The body, as text. */
  readonly text: string;
}

/** What one administrative request sends, beside the token and `Accept`. */
interface AdminInit {
  /** The HTTP method. */
  readonly method: 'GET' | 'POST';
  /** The body, for a POST. */
  readonly body?: BodyInit;
  /** Headers beside the token and `Accept`. */
  readonly headers?: Record<string, string>;
}

/** One field of a Collection+JSON template. */
interface AdminTemplateField {
  /** The field's name. */
  readonly name: string;
  /** Its value. */
  readonly value: string;
}

/**
 * One administrative request, with the client's token, at an address held
 * to CUBE's own origin, following no redirect.
 *
 * Sent directly rather than through chrisapi's Request: that follows
 * redirects, and on a refusal whose body is not Collection+JSON (Django
 * REST's field errors are plain JSON) chrisapi replaces CUBE's reason with
 * "Bad server response!".
 *
 * @param client - Connected CUBE client whose token authorizes the request.
 * @param path - Relative path below the administrative endpoint; empty for the endpoint itself.
 * @param init - The method, the body and any headers beside the token and `Accept`.
 * @returns The answer's status and body text, the answer not a redirect.
 * @throws {Error} When the address is refused, or CUBE answers with a redirect.
 */
async function admin_send(client: Client, path: string, init: AdminInit): Promise<AdminAnswer> {
  const address: URL = await adminAddress_build(client, path);
  const headers: Headers = new Headers(init.headers);
  headers.set('Authorization', `Token ${client_authGet(client).token}`);
  headers.set('Accept', 'application/vnd.collection+json');
  const response: Response = await fetch(address.href, { method: init.method, headers, body: init.body, redirect: 'manual' });
  redirectAnswer_refuse(response, 'the administrative request', address.origin);
  return { url: address.href, status: response.status, ok: response.ok, text: await response.text() };
}

/**
 * Executes a collection+json request against an administrative CUBE child URL.
 *
 * @param client - Connected CUBE client whose token authorizes the request.
 * @param path - Relative path below CUBE's advertised administrative endpoint.
 * @param method - Supported HTTP method.
 * @param data - Optional Collection+JSON template fields for a POST request.
 * @returns The decoded HTTP response document.
 * @throws {Error} When the client has no administrative endpoint, the endpoint
 *   is outside the API root's origin, CUBE answers with a redirect, or refuses.
 *
 * @example
 * ```ts
 * const created: unknown = await client_adminRequest(client, 'users/', 'post', { username: 'ada', email: 'ada@x', password: 'pw' });
 * ```
 */
export async function client_adminRequest(
  client: Client,
  path: string,
  method: 'get' | 'post',
  data?: Record<string, string>,
): Promise<unknown> {
  const fields: AdminTemplateField[] = Object.entries(data ?? {}).map(([name, value]: [string, string]): AdminTemplateField => ({ name, value }));
  const template: string = JSON.stringify({ template: { data: fields } });
  const answer: AdminAnswer = method === 'get'
    ? await admin_send(client, path, { method: 'GET' })
    : await admin_send(client, path, { method: 'POST', headers: { 'Content-Type': 'application/vnd.collection+json' }, body: template });
  if (!answer.ok) throw new Error(`CUBE refused ${method.toUpperCase()} ${answer.url} (HTTP ${answer.status}): ${refusalReason_extract(answer.text)}`);
  try {
    return JSON.parse(answer.text) as unknown;
  } catch {
    throw new Error(`CUBE answered HTTP ${answer.status} with a body that is not JSON`);
  }
}

/**
 * What an administrative plugin upload registers: a descriptor's JSON text,
 * or the URL of a plugin in another CUBE, which CUBE fetches itself.
 */
export type PluginAdminSource =
  | { readonly descriptor: string }
  | { readonly storeUrl: string };

/**
 * Registers one plugin through CUBE's administrative upload, at the
 * advertised endpoint held to the API root's origin, following no redirect.
 *
 * Posted as multipart directly rather than through chrisapi: on a refusal
 * whose body is not Collection+JSON (Django REST's field errors are plain
 * JSON), chrisapi replaces CUBE's reason with "Bad server response!", and
 * a sync that names why each plugin failed needs that reason.
 *
 * @param client - Connected CUBE client whose token authorizes the upload.
 * @param computeNames - Compute resources to register the plugin on.
 * @param source - The descriptor text (field `fname`) or a store URL (field `plugin_store_url`).
 * @returns The registered plugin's fields, decoded from the Collection+JSON item.
 * @throws {Error} When the client has no administrative endpoint, the endpoint
 *   is outside the API root's origin, CUBE answers with a redirect, or CUBE
 *   refuses (its reason in the message).
 *
 * @example
 * ```ts
 * const plugin: Record<string, unknown> = await client_adminPluginUpload(client, ['host'], { descriptor: json });
 * ```
 */
export async function client_adminPluginUpload(
  client: Client,
  computeNames: string[],
  source: PluginAdminSource,
): Promise<Record<string, unknown>> {
  const form: FormData = new FormData();
  form.append('compute_names', computeNames.join(','));
  if ('descriptor' in source) {
    form.append('fname', new Blob([source.descriptor], { type: 'application/json' }), 'descriptor.json');
  } else {
    form.append('plugin_store_url', source.storeUrl);
  }
  const answer: AdminAnswer = await admin_send(client, '', { method: 'POST', body: form });
  if (!answer.ok) throw new Error(`CUBE refused the plugin (HTTP ${answer.status}): ${refusalReason_extract(answer.text)}`);
  return collectionItemFields_decode(answer.text);
}

/**
 * One file to post to CUBE's user files, where, and under what.
 *
 * @example
 * ```ts
 * const upload: UserFileUpload = { url: 'https://cube/api/v1/userfiles/', uploadPath: 'home/ada/x.txt', file, signal };
 * ```
 */
export interface UserFileUpload {
  /** CUBE's own address for a new user file, built from the client's API root (cumin's `userFilesUrl_build`); null when none could be built. */
  readonly url: string | null;
  /** The file's full CUBE path, without a leading slash. */
  readonly uploadPath: string;
  /** The bytes, under the name they are sent as. */
  readonly file: File;
  /** Abandons the request (and its socket) when aborted; the abort's reason is what the upload rejects with. */
  readonly signal: AbortSignal;
  /** Asked immediately before the post, when given; false posts nothing. */
  readonly stillCurrent?: () => Promise<boolean>;
}

/**
 * What a failed fetch's cause says when no connection was made: nothing of
 * the request left. Only codes that arise before a connection exists; a lost
 * route (`ENETUNREACH`, `EHOSTUNREACH`) can also end a socket whose request
 * already arrived, so it counts as sent.
 */
const UNCONNECTED_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * Whether a fetch failed before its request left: the connection was never
 * made (refused, no such host, no route, no connection in time). Its cause
 * says so by its code, or, for several addresses tried, every one's code.
 *
 * @param error - What fetch rejected with.
 * @returns True only when no connection was made; false for anything else, which may have sent the request.
 */
function fetchUnsent_is(error: unknown): boolean {
  const cause: unknown = error !== null && typeof error === 'object' ? Reflect.get(error, 'cause') : undefined;
  if (cause === null || typeof cause !== 'object') return false;
  const code: unknown = Reflect.get(cause, 'code');
  if (typeof code === 'string') return UNCONNECTED_CODES.has(code);
  const tried: unknown = Reflect.get(cause, 'errors');
  return Array.isArray(tried) && tried.length > 0 && tried.every((one: unknown): boolean => {
    const each: unknown = one !== null && typeof one === 'object' ? Reflect.get(one, 'code') : undefined;
    return typeof each === 'string' && UNCONNECTED_CODES.has(each);
  });
}

/**
 * Posts one file to CUBE's user files, the multipart form chrisapi's
 * `uploadFile` sends, over fetch, at the address given and no other: no
 * redirect is followed.
 *
 * fetch reads a form's file only as the connection takes its bytes, so a
 * file whose reads are watched (cumin's `upload_watchStalls`) shows the
 * upload's real progress; chrisapi's own client reads the whole file before
 * it is sent, and holds a fixed 30 s deadline over the whole request.
 *
 * @param client - Connected CUBE client whose token authorizes the upload.
 * @param upload - The address, the path, the bytes, the signal, and the question asked before the post.
 * @param sent - Told once the post has left, when given: CUBE answered, or
 *   the request failed after it went out (anything but a failure to connect).
 * @returns The new file's fields (`id`, `fname`, …), decoded from the Collection+JSON item.
 * @throws {Error} When no address was built, the connection changed, CUBE
 *   answers with a redirect or refuses (its reason in the message), or the signal's reason.
 */
export async function client_userFileUpload(client: Client, upload: UserFileUpload, sent?: () => void): Promise<Record<string, unknown>> {
  if (upload.url === null) throw new Error("no address of CUBE's own can be built for the upload; nothing was asked");
  const form: FormData = new FormData();
  form.append('upload_path', upload.uploadPath);
  form.append('fname', upload.file);
  const headers: Headers = new Headers();
  headers.set('Authorization', `Token ${client_authGet(client).token}`);
  headers.set('Accept', 'application/vnd.collection+json');
  if (upload.stillCurrent !== undefined && !await upload.stillCurrent()) {
    throw new Error('the connection to CUBE changed after the place was proved; nothing was asked');
  }
  let response: Response;
  try {
    response = await fetch(upload.url, { method: 'POST', headers, body: form, redirect: 'manual', signal: upload.signal });
  } catch (error: unknown) {
    if (!fetchUnsent_is(error)) sent?.();
    throw error;
  }
  sent?.();
  redirectAnswer_refuse(response, 'the upload', new URL(upload.url).origin);
  const text: string = await response.text();
  if (!response.ok) throw new Error(`CUBE refused the upload (HTTP ${response.status}): ${refusalReason_extract(text)}`);
  return collectionItemFields_decode(text);
}

/**
 * Decodes the first item of a Collection+JSON document into its fields.
 *
 * @param text - The response body.
 * @returns The item's `name`/`value` pairs as a record; empty when the body holds no item.
 */
export function collectionItemFields_decode(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  const items: unknown = (parsed as { collection?: { items?: unknown } } | null)?.collection?.items;
  const first: unknown = Array.isArray(items) ? items[0] : undefined;
  const data: unknown = (first as { data?: unknown } | undefined)?.data;
  const fields: Record<string, unknown> = {};
  if (Array.isArray(data)) {
    for (const datum of data) {
      const pair: { name?: unknown; value?: unknown } = datum as { name?: unknown; value?: unknown };
      if (typeof pair.name === 'string') fields[pair.name] = pair.value;
    }
  }
  return fields;
}

/**
 * CUBE's own words for a refusal, from whatever body it sent: a
 * Collection+JSON error, Django REST field errors (\`{"username": ["…"]}\`)
 * or a \`detail\`, else the body itself.
 *
 * @param body - The response body, as text.
 * @returns The reason, one line.
 */
export function refusalReason_extract(body: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // An HTML error page (Django's own 403 or 500) says why in its text:
    // the title, the heading, the first paragraph. Styles and scripts go.
    const text: string = body
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return text.slice(0, 300) || 'no reason given';
  }
  const record: Record<string, unknown> = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  const collection: { error?: { message?: unknown } } | undefined = record['collection'] as { error?: { message?: unknown } } | undefined;
  if (collection?.error?.message !== undefined) return refusalReason_extract(String(collection.error.message));
  if (typeof record['detail'] === 'string') return record['detail'];
  const parts: string[] = Object.entries(record).map(([field, value]): string =>
    `${field}: ${Array.isArray(value) ? value.map(String).join(' ') : String(value)}`);
  return parts.length > 0 ? parts.join('; ') : 'no reason given';
}

/**
 * Narrows an arbitrary resource to a chrisapi ListResource.
 *
 * @param resource - Any value to test.
 * @returns True when the value is a ListResource instance.
 */
export function resource_isList(resource: unknown): resource is ListResource {
  return resource instanceof ListResource;
}

/**
 * One page of a collection CUBE answered, held as the SDK holds a page it
 * fetched itself, so a walk over the SDK's pages reads it unchanged.
 *
 * @param url - The address the page was asked at.
 * @param client - The client it was asked with.
 * @param collection - The answer's collection+json `collection`.
 * @returns The page.
 *
 * @example
 * ```ts
 * const page: ListResource = listResource_wrap(url, client, { items: [], links: [] });
 * ```
 */
export function listResource_wrap(url: string, client: Client, collection: object): ListResource {
  const page: ListResource = new ListResource(url, client_authGet(client));
  Object.assign(page, { collection });
  return page;
}

// What an answer must look like before it is used as its type: every reader below takes a shape, and those
// who read through this seam get the means to write one from it.
export { rows_check, shape_build, shape_nullable, shape_object, ShapeError, type Shape, type ShapeField } from './shape.js';

/**
 * Anything that may carry a `data` payload.
 *
 * @example
 * const logs: DataCarrier = await resource_call(resource, DATA_CARRIER_SHAPE, 'getLogs');
 */
export interface DataCarrier {
  /** The payload, when there is one; read through a shape of its own. */
  data?: unknown;
}

/**
 * A list resource, as far as its items are read.
 *
 * @example
 * const page: ItemsCarrier = await client.getGroups();
 */
export interface ItemsCarrier {
  /** What is called for the items; looked at before it is called. */
  getItems?: unknown;
}

/**
 * Anything that may carry a `data` payload: held only to being an object,
 * its `data` read through `listData_get` or `itemData_get` with a shape of
 * its own.
 */
export const DATA_CARRIER_SHAPE: Shape<DataCarrier> = shape_object<DataCarrier>('a resource');

/**
 * Reads the `data` of a list resource as rows of a shape.
 *
 * Absence and malformation are two answers. No `data` at all (or no list)
 * is an empty list. `data` that is there and is not an array, or a row
 * that is not what the shape says is read, is a `ShapeError`: a listing
 * short by rows it does not mention is never returned.
 *
 * @param list - A chrisapi list resource (or anything carrying `data`).
 * @param shape - The shape of a row.
 * @returns The rows; empty when there is no `data`.
 * @throws {ShapeError} When `data` is present and is not a list of the shape.
 */
export function listData_get<T>(list: { data?: unknown } | null | undefined, shape: Shape<T>): T[] {
  const data: unknown = list?.data;
  if (data === undefined || data === null) return [];
  return rows_check(data, shape, 'data');
}

/**
 * Reads the `data` of an item resource as a shape.
 *
 * @param item - A chrisapi item resource (or anything carrying `data`).
 * @param shape - The shape of the data.
 * @returns The data; null when there is none.
 * @throws {ShapeError} When `data` is present and is not what the shape says is read.
 */
export function itemData_get<T>(item: { data?: unknown } | null | undefined, shape: Shape<T>): T | null {
  const data: unknown = item?.data;
  return data === undefined || data === null ? null : shape.value_check(data, 'data');
}

/**
 * Reads the items of a list resource as a shape each.
 *
 * @param list - A chrisapi list resource exposing `getItems()`; null or undefined for none.
 * @param shape - The shape of an item.
 * @returns The items; empty when there is no list, or it has no items.
 * @throws {ShapeError} When the list has no `getItems` to call, what it returns is not a list, or an item is not what the shape says is read.
 */
export function items_get<T>(list: ItemsCarrier | null | undefined, shape: Shape<T>): T[] {
  if (list === undefined || list === null) return [];
  const read: unknown = list.getItems;
  if (typeof read !== 'function') throw new ShapeError(`a list of ${shape.what}`, 'getItems', read === undefined ? 'missing' : `a ${typeof read}`, 'a function');
  const items: unknown = (read as () => unknown).call(list);
  if (items === undefined || items === null) return [];
  return rows_check(items, shape, 'items');
}

/**
 * Reads the collection+json items embedded in a resource as a shape each.
 *
 * @param resource - A chrisapi resource carrying a `collection` document.
 * @param shape - The shape of an item.
 * @returns The items; empty when there is no collection, or it has no items.
 * @throws {ShapeError} When the collection is present and is not a document, or its items are present and are not a list of the shape.
 */
export function collectionItems_get<T>(
  resource: { collection?: unknown } | null | undefined,
  shape: Shape<T>,
): T[] {
  const collection: unknown = resource?.collection;
  if (collection === undefined || collection === null) return [];
  // A collection that is there and is not a document is malformed, not empty.
  if (typeof collection !== 'object' || Array.isArray(collection)) throw new ShapeError(`a list of ${shape.what}`, 'collection', Array.isArray(collection) ? 'an array' : `a ${typeof collection}`, 'an object');
  const items: unknown = (collection as { items?: unknown }).items;
  if (items === undefined || items === null) return [];
  return rows_check(items, shape, 'collection.items');
}

/**
 * Invokes a method on a chrisapi object that its typings do not declare,
 * and hands back what it answered as it is: unknown.
 *
 * Used for client/resource methods that exist at runtime but are missing or
 * mistyped in `@fnndsc/chrisapi` (e.g. `createWorkflow`,
 * `getPipelineSourceFiles`, `_post`, `put` with a `path` body). For a call
 * whose answer is not read (a delete, a put), or is read only after checks
 * of the caller's own. A caller that reads the answer as a type uses
 * `resource_call`, which holds it to a shape.
 *
 * @param obj - The chrisapi object to dispatch on.
 * @param methodName - Name of the runtime method to invoke.
 * @param args - Arguments forwarded to the method.
 * @returns The method's resolved value, unchecked and untyped.
 * @throws {Error} When the named method does not exist on the object.
 */
export async function resource_invoke(
  obj: object,
  methodName: string,
  ...args: unknown[]
): Promise<unknown> {
  const method: unknown = (obj as Record<string, unknown>)[methodName];
  if (typeof method !== 'function') {
    throw new Error(`chrisapi object has no method '${methodName}'`);
  }
  if (!pace_isPageMethod(methodName)) {
    return (method as (...callArgs: unknown[]) => Promise<unknown>).apply(obj, args);
  }
  // A page fetch is timed: the pace register is how a surface turns a
  // walk's page count into minutes.
  const startedAt: number = performance.now();
  const result: unknown = await (method as (...callArgs: unknown[]) => Promise<unknown>).apply(obj, args);
  pace_note(Math.round(performance.now() - startedAt));
  return result;
}

/**
 * Invokes a method on a chrisapi object and holds what it answers to a shape.
 *
 * @param obj - The chrisapi object to dispatch on.
 * @param shape - The shape of the answer.
 * @param methodName - Name of the runtime method to invoke.
 * @param args - Arguments forwarded to the method.
 * @returns The answer, as the shape's type.
 * @throws {Error} When the named method does not exist on the object.
 * @throws {ShapeError} When the answer is not what the shape says is read.
 *
 * @example
 * const logs: DataCarrier = await resource_call(resource, DATA_CARRIER_SHAPE, 'getLogs');
 */
export async function resource_call<T>(
  obj: object,
  shape: Shape<T>,
  methodName: string,
  ...args: unknown[]
): Promise<T> {
  return shape.value_check(await resource_invoke(obj, methodName, ...args));
}

/**
 * Tests whether a chrisapi object exposes a named runtime method.
 *
 * Companion to `resource_call` for methods that are legitimately optional
 * across CUBE/chrisapi versions (e.g. `getPublicFeeds`, `getLogs`).
 *
 * @param obj - The chrisapi object to probe.
 * @param methodName - Name of the method to look for.
 * @returns True when the object has a callable property of that name.
 */
export function method_exists(obj: object, methodName: string): boolean {
  return typeof (obj as Record<string, unknown>)[methodName] === 'function';
}

/**
 * Deletes a PACS retrieve resource addressed by URL.
 *
 * The chrisapi Client offers no delete-by-id for retrieves, so the resource
 * is constructed directly from its REST URL and the client's auth.
 *
 * @param retrieveUrl - Full REST URL of the retrieve resource.
 * @param auth - Auth slice of the connected client (from `client_authGet`).
 */
export async function pacsRetrieve_deleteByUrl(
  retrieveUrl: string,
  auth: ClientAuth,
): Promise<void> {
  const retrieve: PACSRetrieve = new PACSRetrieve(retrieveUrl, auth);
  await retrieve.delete();
}

/**
 * One file's bytes, from whichever CUBE resource serves them: the shape
 * cumin's downloads read (`data`, `getFileStream`, `getFileBlob`).
 *
 * @property data - The file's fields (`fname`, `fsize`, ...).
 */
export interface FileBytesSource {
  data: Record<string, unknown>;
  getFileStream(timeout?: number): Promise<unknown>;
  getFileBlob(timeout?: number): Promise<unknown>;
}

/** A refusal from CUBE that carries its HTTP status, where the file lookup reads it. */
class CubeStatusError extends Error {
  /** The HTTP status CUBE refused with. */
  readonly status: number;

  /**
   * @param message - What was refused, in an operator's words.
   * @param status - The HTTP status CUBE refused with.
   */
  constructor(message: string, status: number) {
    super(message);
    this.name = 'CubeStatusError';
    this.status = status;
  }
}

/** One request for a file's listing or its bytes, with the client's token. */
interface FileAsk {
  /** The address, already held to CUBE's own origin. */
  readonly address: URL;
  /** The media type asked for. */
  readonly accept: string;
  /** Milliseconds before the request is abandoned; 0 for no deadline. */
  readonly timeout: number;
  /** The request, in an operator's words (`the file's bytes`). */
  readonly what: string;
}

/**
 * One GET of a file's listing or bytes, with the client's token, following
 * no redirect: chrisapi's Request follows them, and the token would go on
 * to wherever CUBE, or anything between, pointed.
 *
 * @param client - The connected client.
 * @param ask - The address, the media type, the deadline and the request's name.
 * @returns CUBE's answer, a success.
 * @throws {Error} When CUBE answers with a redirect, or a refusal (carrying its status).
 */
async function fileAsk_send(client: Client, ask: FileAsk): Promise<Response> {
  const headers: Headers = new Headers();
  headers.set('Authorization', `Token ${client_authGet(client).token}`);
  headers.set('Accept', ask.accept);
  const response: Response = await fetch(ask.address.href, {
    headers,
    redirect: 'manual',
    signal: ask.timeout > 0 ? AbortSignal.timeout(ask.timeout) : undefined,
  });
  redirectAnswer_refuse(response, ask.what, ask.address.origin);
  if (!response.ok) throw new CubeStatusError(`CUBE refused ${ask.what} (HTTP ${String(response.status)})`, response.status);
  return response;
}

/**
 * The address a file browser listing names for a file's bytes, held to the
 * API root's origin: CUBE's listing names it, and the token goes with it.
 *
 * @param href - The `file_resource` link.
 * @param root - The API root the client was made with.
 * @returns The address.
 * @throws {Error} When the link is outside the API root's origin, or names a user.
 */
function fileResource_hold(href: string, root: URL): URL {
  let address: URL | null = null;
  try {
    address = new URL(href, root);
  } catch {
    address = null;
  }
  if (address === null || address.origin !== root.origin || address.username !== '' || address.password !== '') {
    // The foreign address is never named: it may carry a user, a query or a fragment.
    throw new Error(`CUBE named a file's bytes outside its own origin (${root.origin}); the token goes only there, so nothing was sent`);
  }
  return address;
}

/**
 * A file through the file browser (`/filebrowser/files/<id>/`), the
 * resource CUBE serves a feed's files under to everyone the feed is
 * shared with. `/userfiles/<id>/` refuses the same file (403) to anyone
 * but its owner, so a colleague's shared output could be listed and not
 * downloaded (ekanite, 2026-10-14: file 30916964, 200 here, 403 there).
 *
 * Every request goes to the API root's origin and follows no redirect: the
 * listing's address is built from the root, and the bytes' address the
 * listing names is refused when it is elsewhere.
 *
 * @param client - The connected client.
 * @param fileId - The file's id.
 * @returns The file, or null when the file browser does not serve it.
 * @throws {Error} When CUBE refuses (the status on the error), answers with
 *   a redirect, or names the bytes outside its own origin.
 *
 * @example
 * ```ts
 * const file = await filebrowserFile_get(client, 41);
 * const bytes = await file?.getFileBlob();
 * ```
 */
export async function filebrowserFile_get(client: Client, fileId: number): Promise<FileBytesSource | null> {
  const root: URL | null = apiRoot_read(client);
  if (root === null) throw new Error("the client holds no API root of CUBE's own to ask for the file; nothing was sent");
  const listing: Response = await fileAsk_send(client, {
    address: new URL(`filebrowser/files/${String(fileId)}/`, root),
    accept: 'application/vnd.collection+json',
    timeout: 30000,
    what: "the file's listing",
  });
  const document = (await listing.json()) as {
    collection?: { items?: Array<{ data?: Array<{ name: string; value: unknown }>; links?: Array<{ rel: string; href: string }> }> };
  };
  const item = document.collection?.items?.[0];
  const href: string | undefined = item?.links?.find((link: { rel: string }): boolean => link.rel === 'file_resource')?.href;
  if (item === undefined || href === undefined) return null;
  const address: URL = fileResource_hold(href, root);
  const data: Record<string, unknown> = Object.fromEntries((item.data ?? []).map((field: { name: string; value: unknown }): [string, unknown] => [field.name, field.value]));
  const bytes_ask = (timeout: number): Promise<Response> =>
    fileAsk_send(client, { address, accept: 'application/octet-stream', timeout, what: "the file's bytes" });
  return {
    data,
    getFileStream: async (timeout: number = 30000): Promise<unknown> => {
      const response: Response = await bytes_ask(timeout);
      const length: string | null = response.headers.get('content-length');
      // A Node stream, as chrisapi's own downloads give: the reader pipes it and watches it for stalls.
      const stream: unknown = Readable.from(response.body ?? []);
      return { data: stream, headers: length === null ? {} : { 'content-length': length } };
    },
    getFileBlob: async (timeout: number = 30000): Promise<unknown> =>
      (await bytes_ask(timeout)).arrayBuffer(),
  };
}
