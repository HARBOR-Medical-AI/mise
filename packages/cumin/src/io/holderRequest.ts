/**
 * @file CUBE's own address for one thing it holds, and one request there.
 *
 * Every request that acts on a proved holder, or asks after one, goes to an
 * address built here from three things alone: the API root the client was
 * made with, CUBE's route for the kind (CUBE's `core/api.py`), and the
 * proved id. An address a listing row or a search row carried is never
 * asked: it came from a listing, the token goes with every request, and a
 * row whose address names anything else is refused before anything is
 * asked. No request follows a redirect, and none waits longer than
 * chrisapi's own default (30 s).
 *
 * Key components:
 * - StoreKind, StoreHolder: what holds a path, as a proof names it.
 * - itemUrl_build, itemHref_matches, itemHref_refusal: CUBE's address for an item, and a row's address checked against it.
 * - userFilesUrl_build: CUBE's address for a new user file.
 * - folderListUrl_build, folderSearchUrl_build: a folder's own collections, and the search for the folder at a path.
 * - cube_ask: one request, with the client's token, no redirect followed, a deadline held.
 * - answerItem_read, itemFields_read, answerRefusal_read, refusalWords_read, answerList_read: what an answer carries.
 * - itemStatus_probe: what CUBE answers at an item's address.
 *
 * Typical usage:
 * ```ts
 * const url: string | null = itemUrl_build(client, 'file', 41);
 * const answer: CubeAnswer | null = url === null ? null : await cube_ask(client, url, 'GET');
 * ```
 *
 * Dependencies: the chrisapi adapter (the client's token and API root) and
 * the platform's `fetch`.
 *
 * @module
 */

import { client_authGet, type Client } from "../chrisapi/adapter.js";

/** How long one request may take: chrisapi's own default. */
export const REQUEST_TIMEOUT_MS: number = 30_000;

/** What CUBE holds at a path: a folder, a file or a link. */
export type StoreKind = "dir" | "file" | "link";

/**
 * One thing holding a path, as a whole listing of its parent named it.
 *
 * @example
 * ```ts
 * const holder: StoreHolder = { kind: 'link', id: 5, href: 'https://cube/api/v1/filebrowser/linkfiles/5/' };
 * ```
 */
export interface StoreHolder {
  /** A folder, a file or a link. */
  readonly kind: StoreKind;
  /** Its id in CUBE. */
  readonly id: number;
  /** Its own REST address, as its listing row carried it; null when the row carried none. */
  readonly href: string | null;
}

/**
 * Where CUBE acts on one item of a kind, below its API root
 * (`v1/filebrowser/<pk>/`, `v1/userfiles/<pk>/`,
 * `v1/filebrowser/linkfiles/<pk>/`).
 */
const ITEM_ROUTES: Readonly<Record<StoreKind, string>> = { dir: "filebrowser", file: "userfiles", link: "filebrowser/linkfiles" };

/**
 * The routes a listing row of a kind may name as its own: the one acted at,
 * and for a file the folder listing's own (`v1/filebrowser/files/<pk>/`),
 * the same file.
 */
const ROW_ROUTES: Readonly<Record<StoreKind, readonly string[]>> = {
  dir: ["filebrowser"],
  file: ["userfiles", "filebrowser/files"],
  link: ["filebrowser/linkfiles"],
};

/** A kind in an operator's word. */
const KIND_WORDS: Readonly<Record<StoreKind, string>> = { dir: "folder", file: "file", link: "link" };

/** A folder's own collections, below its address (`children/`, `files/`, `linkfiles/`). */
export type FolderList = "children" | "files" | "linkfiles";

/**
 * What CUBE answered one request with.
 *
 * @example
 * ```ts
 * const answer: CubeAnswer = { status: 404, body: null };
 * ```
 */
export interface CubeAnswer {
  /** The HTTP status (a redirect's own). */
  readonly status: number;
  /** The body, read as JSON; null when there was none, or it was not JSON. */
  readonly body: unknown;
}

/**
 * What one request may carry, and what may end it early.
 *
 * @example
 * ```ts
 * const asked: CubeRequest = { template: { upload_path: '/home/ada/b.txt' } };
 * ```
 */
export interface CubeRequest {
  /** The fields a PUT sends, as a collection+json template. */
  readonly template?: Readonly<Record<string, string>>;
  /** Ends the request early, beside its own deadline. */
  readonly signal?: AbortSignal;
}

/** One field of a collection+json template. */
interface TemplateField {
  /** The field's name. */
  readonly name: string;
  /** Its value. */
  readonly value: string;
}

/**
 * The API root a client was made with, as a URL: http or https, with no
 * query or fragment.
 *
 * @param client - The client.
 * @returns The root, ending in a slash; null when the client holds none usable.
 */
function apiRoot_read(client: Client): URL | null {
  const raw: unknown = Reflect.get(client, "url");
  if (typeof raw !== "string" || raw === "") return null;
  try {
    const root: URL = new URL(raw.endsWith("/") ? raw : `${raw}/`);
    if (root.protocol !== "https:" && root.protocol !== "http:") return null;
    root.search = "";
    root.hash = "";
    return root;
  } catch {
    return null;
  }
}

/**
 * An address below the client's API root, for one id.
 *
 * @param client - The client.
 * @param route - The route, below the root.
 * @param id - The id.
 * @returns The address, or null for an id that is not a positive whole number or a client with no usable root.
 */
function routeUrl_build(client: Client, route: string, id: number): string | null {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const root: URL | null = apiRoot_read(client);
  return root === null ? null : new URL(`${route}/${String(id)}/`, root).href;
}

/**
 * CUBE's own address for one item: the client's API root, the kind's route,
 * and the id.
 *
 * @param client - The client the item was proved with.
 * @param kind - What the item is.
 * @param id - Its id.
 * @returns The address, or null for an id that is not a positive whole number or a client with no usable root.
 *
 * @example
 * ```ts
 * itemUrl_build(client, 'link', 5); // 'https://cube/api/v1/filebrowser/linkfiles/5/'
 * ```
 */
export function itemUrl_build(client: Client, kind: StoreKind, id: number): string | null {
  return routeUrl_build(client, ITEM_ROUTES[kind], id);
}

/**
 * CUBE's own address for a new user file: the client's API root and the
 * file route, never the address the root's own answer advertised.
 *
 * @param client - The client the upload is made on.
 * @returns The address, or null for a client with no usable root.
 *
 * @example
 * ```ts
 * userFilesUrl_build(client); // 'https://cube/api/v1/userfiles/'
 * ```
 */
export function userFilesUrl_build(client: Client): string | null {
  const root: URL | null = apiRoot_read(client);
  return root === null ? null : new URL(`${ITEM_ROUTES.file}/`, root).href;
}

/**
 * One page of a folder's collection: how many rows, from which.
 *
 * @example
 * ```ts
 * const page: PageAsk = { limit: 100, offset: 200 };
 * ```
 */
export interface PageAsk {
  /** The rows the page holds at most. */
  readonly limit: number;
  /** The rows before it; none named when absent. */
  readonly offset?: number;
}

/**
 * The address of one of a folder's own collections: the folder's address
 * and the collection's name, never the link a row gave. Asked for one row
 * unless a page is named.
 *
 * @param client - The client.
 * @param id - The folder's id.
 * @param list - Which collection.
 * @param page - The page asked for; one row when not given.
 * @returns The address, or null as {@link itemUrl_build}.
 *
 * @example
 * ```ts
 * folderListUrl_build(client, 7, 'files'); // 'https://cube/api/v1/filebrowser/7/files/?limit=1'
 * ```
 */
export function folderListUrl_build(client: Client, id: number, list: FolderList, page: PageAsk = { limit: 1 }): string | null {
  const folder: string | null = itemUrl_build(client, "dir", id);
  if (folder === null) return null;
  const url: URL = new URL(`${list}/`, folder);
  url.searchParams.set("limit", String(page.limit));
  if (page.offset !== undefined) url.searchParams.set("offset", String(page.offset));
  return url.href;
}

/**
 * The address of CUBE's search for the folder at one path.
 *
 * @param client - The client.
 * @param folderPath - The folder's path, as a proof spells it.
 * @returns The address, or null for a client with no usable root.
 *
 * @example
 * ```ts
 * folderSearchUrl_build(client, '/home/ada'); // 'https://cube/api/v1/filebrowser/search/?path=%2Fhome%2Fada'
 * ```
 */
export function folderSearchUrl_build(client: Client, folderPath: string): string | null {
  const root: URL | null = apiRoot_read(client);
  if (root === null) return null;
  const url: URL = new URL("filebrowser/search/", root);
  url.searchParams.set("path", folderPath);
  return url.href;
}

/**
 * Whether an address a listing gave is CUBE's own for an item: the client's
 * origin, and exactly one of the kind's routes for that id, with nothing after.
 *
 * @param client - The client.
 * @param kind - What the item is.
 * @param id - Its id.
 * @param href - The address the listing gave.
 * @returns True only for such an address.
 *
 * @example
 * ```ts
 * itemHref_matches(client, 'link', 5, 'https://elsewhere/api/v1/filebrowser/linkfiles/5/'); // false
 * ```
 */
export function itemHref_matches(client: Client, kind: StoreKind, id: number, href: string): boolean {
  let given: URL;
  try {
    given = new URL(href);
  } catch {
    return false;
  }
  if (given.search !== "" || given.hash !== "" || given.username !== "" || given.password !== "") return false;
  return ROW_ROUTES[kind].some((route: string): boolean => {
    const expected: string | null = routeUrl_build(client, route, id);
    if (expected === null) return false;
    const wanted: URL = new URL(expected);
    return given.origin === wanted.origin && given.pathname === wanted.pathname;
  });
}

/**
 * An address's origin, in words.
 *
 * @param href - The address.
 * @returns Its origin, or a word that it has none.
 */
function origin_describe(href: string): string {
  try {
    return new URL(href).origin;
  } catch {
    return "no origin (not an address)";
  }
}

/**
 * Why an act on an item is not asked: no address of CUBE's own can be built
 * for it, or its row named another, the refusal naming both origins.
 *
 * @param client - The client.
 * @param holder - The item, as its proof named it.
 * @param act - The act, for the words (`delete`, `move`).
 * @returns The refusal's words, or null when the act may be asked.
 *
 * @example
 * ```ts
 * itemHref_refusal(client, { kind: 'file', id: 41, href: 'https://elsewhere/x/' }, 'delete');
 * // "Did not delete file ID 41: its row's address is at https://elsewhere, and CUBE's own for that file is at https://cube; nothing was asked"
 * ```
 */
export function itemHref_refusal(client: Client, holder: StoreHolder, act: string): string | null {
  const word: string = KIND_WORDS[holder.kind];
  const url: string | null = itemUrl_build(client, holder.kind, holder.id);
  const head: string = `Did not ${act} ${word} ID ${String(holder.id)}`;
  if (url === null) return `${head}: no address of CUBE's own can be built for it; nothing was asked`;
  if (holder.href === null || itemHref_matches(client, holder.kind, holder.id, holder.href)) return null;
  // The row's address is never printed whole: it may carry a user, a query
  // or a fragment. Its origin is all of it said, beside the route expected.
  const given: string = origin_describe(holder.href);
  const wanted: string = origin_describe(url);
  const expected: string = `${ITEM_ROUTES[holder.kind]}/${String(holder.id)}/ at ${wanted}`;
  const where: string = given === wanted ? `is not CUBE's own for that ${word}, ${expected}` : `is at ${given}, and CUBE's own for that ${word} is ${expected}`;
  return `${head}: its row's address ${where}; nothing was asked`;
}

/**
 * The signal one request is ended by: its own deadline, and the caller's.
 *
 * @param signal - The caller's, when given.
 * @returns The two as one.
 */
function requestSignal_build(signal: AbortSignal | undefined): AbortSignal {
  const deadline: AbortSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal === undefined ? deadline : AbortSignal.any([deadline, signal]);
}

/**
 * A response's body, read as JSON.
 *
 * @param response - The response.
 * @returns The body, or null when there was none or it was not JSON.
 */
async function body_read(response: Response): Promise<unknown> {
  try {
    const text: string = await response.text();
    return text === "" ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * One request to an address of CUBE's own, with the client's token,
 * following no redirect and ending at its deadline.
 *
 * @param client - The client.
 * @param url - The address, built here.
 * @param method - `GET`, `PUT` or `DELETE`.
 * @param asked - A PUT's fields, and a signal that ends the request early.
 * @returns What CUBE answered, or null when no answer came (none could be asked, or none in time).
 *
 * @example
 * ```ts
 * const answer: CubeAnswer | null = await cube_ask(client, url, 'PUT', { template: { path: '/home/ada/new' } });
 * ```
 */
export async function cube_ask(client: Client, url: string, method: "GET" | "PUT" | "DELETE", asked: CubeRequest = {}): Promise<CubeAnswer | null> {
  const auth: unknown = client_authGet(client);
  const token: unknown = auth !== null && typeof auth === "object" ? Reflect.get(auth, "token") : undefined;
  if (typeof token !== "string" || token === "") return null;
  const headers: Headers = new Headers();
  headers.set("Authorization", `Token ${token}`);
  // What chrisapi itself asks CUBE for, and sends it.
  headers.set("Accept", "application/vnd.collection+json");
  const init: RequestInit = { method, headers, redirect: "manual", signal: requestSignal_build(asked.signal) };
  if (asked.template !== undefined) {
    headers.set("Content-Type", "application/vnd.collection+json");
    const data: TemplateField[] = Object.entries(asked.template).map(([name, value]: [string, string]): TemplateField => ({ name, value }));
    init.body = JSON.stringify({ template: { data } });
  }
  try {
    const response: Response = await fetch(url, init);
    return { status: response.status, body: await body_read(response) };
  } catch {
    return null;
  }
}

/**
 * The collection an answer carries.
 *
 * @param body - The answer's body.
 * @returns The collection, or null when it carries none.
 */
function collection_read(body: unknown): object | null {
  if (body === null || typeof body !== "object") return null;
  const collection: unknown = Reflect.get(body, "collection");
  return collection !== null && typeof collection === "object" ? collection : null;
}

/**
 * The fields of the one item an answer for an item carries: exactly one,
 * since a detail address that answers with none, or with several, has not
 * said which thing it is.
 *
 * @param body - The answer's body.
 * @returns Its fields by name, or null when it carries no item, or more than one.
 *
 * @example
 * ```ts
 * answerItem_read(answer.body)?.fname; // 'home/ada/a.txt'
 * ```
 */
export function answerItem_read(body: unknown): Record<string, unknown> | null {
  const items: unknown = Reflect.get(collection_read(body) ?? {}, "items");
  return Array.isArray(items) && items.length === 1 ? itemFields_read(items[0]) : null;
}

/**
 * The fields of one collection+json item, by name.
 *
 * @param item - The item, as a collection carries it.
 * @returns Its fields, or null when it is no item.
 *
 * @example
 * ```ts
 * itemFields_read({ data: [{ name: 'id', value: 7 }] }); // { id: 7 }
 * ```
 */
export function itemFields_read(item: unknown): Record<string, unknown> | null {
  const data: unknown = item !== null && typeof item === "object" ? Reflect.get(item, "data") : undefined;
  if (!Array.isArray(data)) return null;
  const fields: Record<string, unknown> = {};
  for (const one of data) {
    if (one === null || typeof one !== "object") continue;
    const name: unknown = Reflect.get(one, "name");
    if (typeof name === "string") fields[name] = Reflect.get(one, "value");
  }
  return fields;
}

/**
 * A refusal's words, short: the message of a collection's error, or a body
 * that is no collection; nothing for anything else.
 *
 * @param body - The answer's body.
 * @returns The words, or an empty string.
 *
 * @example
 * ```ts
 * refusalWords_read(answer.body); // '{"path":["This field is required."]}'
 * ```
 */
export function refusalWords_read(body: unknown): string {
  if (body === null || typeof body !== "object") return typeof body === "string" ? body.slice(0, 200) : "";
  const said: unknown = collection_read(body) === null ? body : answerRefusal_read(body);
  if (said === body && collection_read(body) !== null) return "";
  return (typeof said === "string" ? said : JSON.stringify(said)).slice(0, 200);
}

/**
 * What a refusal says, as CUBE's serializers said it: the message of a
 * collection's error, read as JSON when it is (CUBE writes a field's
 * refusals so), else the body as it came.
 *
 * @param body - The refusal's body.
 * @returns What it says.
 *
 * @example
 * ```ts
 * answerRefusal_read(answer.body); // { path: ['This field is required.'] }
 * ```
 */
export function answerRefusal_read(body: unknown): unknown {
  const error: unknown = Reflect.get(collection_read(body) ?? {}, "error");
  const message: unknown = error !== null && typeof error === "object" ? Reflect.get(error, "message") : undefined;
  if (typeof message !== "string") return body;
  try {
    return JSON.parse(message);
  } catch {
    return message;
  }
}

/**
 * One page of a collection, as an answer carries it.
 *
 * @example
 * ```ts
 * const page: ListPage = { items: [], more: false, total: 0 };
 * ```
 */
export interface ListPage {
  /** The rows on the page. */
  readonly items: readonly unknown[];
  /** Whether a link of rel `next` says a page follows. */
  readonly more: boolean;
  /** The count CUBE reported; null when it reported none. */
  readonly total: number | null;
}

/**
 * The page a collection's answer carries.
 *
 * @param body - The answer's body.
 * @returns The page, or null when it carries no items and links to read.
 *
 * @example
 * ```ts
 * const empty: boolean = answerList_read(answer.body)?.items.length === 0;
 * ```
 */
export function answerList_read(body: unknown): ListPage | null {
  const collection: object | null = collection_read(body);
  if (collection === null) return null;
  const items: unknown = Reflect.get(collection, "items");
  const links: unknown = Reflect.get(collection, "links");
  if (!Array.isArray(items) || !Array.isArray(links)) return null;
  const more: boolean = links.some((link: unknown): boolean => link !== null && typeof link === "object" && Reflect.get(link, "rel") === "next");
  const total: unknown = Reflect.get(collection, "total");
  return { items, more, total: typeof total === "number" ? total : null };
}

/**
 * What CUBE answers at an item's own address, as the client it was proved with.
 *
 * @param client - The client.
 * @param kind - What the item is.
 * @param id - Its id.
 * @param signal - Ends the question early, when given.
 * @returns The HTTP status, or null when it could not be asked.
 *
 * @example
 * ```ts
 * const gone: boolean = (await itemStatus_probe(client, 'file', 41)) === 404;
 * ```
 */
export async function itemStatus_probe(client: Client, kind: StoreKind, id: number, signal?: AbortSignal): Promise<number | null> {
  const url: string | null = itemUrl_build(client, kind, id);
  if (url === null) return null;
  const answer: CubeAnswer | null = await cube_ask(client, url, "GET", signal === undefined ? {} : { signal });
  return answer?.status ?? null;
}
