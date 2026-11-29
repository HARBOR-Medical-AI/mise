/**
 * @file Acting on one thing CUBE holds at a path, by how it was proved, never by finding it again.
 *
 * A destructive act is decided on a whole listing of the parent, and the row
 * that listing gave is the thing acted on, by its id: a folder through the
 * client's folder getter by id, a file through its getter by id, a link at
 * CUBE's own address for a link of that id (`filebrowser/linkfiles/<id>/`
 * below the API root the client was made with; chrisapi names no route for
 * it and reaches a link only by the `href` a listing gave). A row's own
 * `href` is never asked: it came from a listing, and the token goes with
 * every request, so an address is built from the client alone and a row
 * whose `href` names anything else is refused unasked. Nothing here lists a
 * parent, nothing looks an id up in the last page of a collection, and no
 * request by address follows a redirect.
 *
 * Whether an act is done is asked the same way, of the thing itself: a
 * folder by a whole, empty search for its id or its address answering 404,
 * a file or a link by its address answering 404. A replacement at the same
 * name is a different thing, and is left alone.
 *
 * All of it is done on one client ({@link HolderClient}): the one the proof
 * was made with, which a caller asks is still the session's before it acts.
 *
 * Key components:
 * - StoreHolder: one thing holding a path, as a proof names it.
 * - HolderClient: the acts below, bound to one client.
 * - itemUrl_build, itemHref_matches, itemStatus_probe: CUBE's own address for an item, and what it answers there.
 * - folder_deleteById, folder_pathById, folder_moveById: a folder, by id.
 * - link_deleteById: a link, at CUBE's address for its id.
 * - file_deleteById, file_locate, file_moveById: a file, by id.
 * - holder_isGone: whether the thing a delete was asked of is gone.
 *
 * Typical usage:
 * ```ts
 * const acts: HolderClient = new HolderClient(client, async () => chrisConnection.client_get());
 * if (await acts.current_is()) await acts.folder_deleteById(7);
 * ```
 *
 * Dependencies: the chrisapi adapter (the client's getters by id, its token
 * and its API root) and cumin's error stack, where a failure's reason is
 * left.
 *
 * @module
 */

import {
  client_authGet,
  itemData_get,
  resource_invoke,
  shape_build,
  type Client,
  type FileBrowserFolder,
  type ListResource,
  type Shape,
  type UserFile,
} from "../chrisapi/adapter.js";
import { errorStack } from "../error/errorStack.js";
import { Err, Ok, type Result } from "../utils/result.js";

/** The status CUBE answers for a resource that is not there. */
const HTTP_NOT_FOUND: number = 404;

/** The status CUBE answers for a resource that is there. */
const HTTP_OK: number = 200;

/** The status CUBE answers a request it read and refused for what it carried. */
const HTTP_BAD_REQUEST: number = 400;

/** What CUBE holds at a path: a folder, a file or a link. */
export type StoreKind = "dir" | "file" | "link";

/**
 * Where CUBE serves one item of a kind, below its API root (CUBE's
 * `core/api.py`: `v1/filebrowser/<pk>/`, `v1/userfiles/<pk>/`,
 * `v1/filebrowser/linkfiles/<pk>/`).
 */
const ITEM_ROUTES: Readonly<Record<StoreKind, string>> = { dir: "filebrowser", file: "userfiles", link: "filebrowser/linkfiles" };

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

/** A file's data, where its path is read. */
interface FileData {
  fname?: string | null;
}

/** A folder's data, where its path is read. */
interface FolderData {
  path?: string | null;
}

/** A file's path, read through a shape. */
const FILE_DATA_SHAPE: Shape<FileData> = shape_build<FileData>("a file")(["fname", "string?|null"]);

/** A folder's path, read through a shape. */
const FOLDER_DATA_SHAPE: Shape<FolderData> = shape_build<FolderData>("a folder")(["path", "string?|null"]);

/**
 * Reads the HTTP status out of a rejected client call.
 *
 * @param error - The thrown value.
 * @returns The status, or null when the failure carried none.
 */
function status_read(error: unknown): number | null {
  if (error === null || typeof error !== "object") return null;
  const response: unknown = Reflect.get(error, "response");
  const status: unknown = response !== null && typeof response === "object" ? Reflect.get(response, "status") ?? Reflect.get(error, "status") : Reflect.get(error, "status");
  return typeof status === "number" ? status : null;
}

/**
 * A failure's words.
 *
 * @param error - The thrown value.
 * @returns Its message.
 */
function message_read(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A store path with a leading slash, as a proof spells it.
 *
 * @param raw - The path as CUBE sent it.
 * @returns The path, or null when CUBE sent none.
 */
function storePath_spell(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw === "") return null;
  return raw.startsWith("/") ? raw : `/${raw}`;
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
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const root: URL | null = apiRoot_read(client);
  return root === null ? null : new URL(`${ITEM_ROUTES[kind]}/${String(id)}/`, root).href;
}

/**
 * Whether an address a listing gave is CUBE's own for an item: the client's
 * origin, and exactly the kind's route for that id, with nothing after.
 *
 * @param client - The client.
 * @param kind - What the item is.
 * @param id - Its id.
 * @param href - The address the listing gave.
 * @returns True only for that address.
 *
 * @example
 * ```ts
 * itemHref_matches(client, 'link', 5, 'https://elsewhere/api/v1/filebrowser/linkfiles/5/'); // false
 * ```
 */
export function itemHref_matches(client: Client, kind: StoreKind, id: number, href: string): boolean {
  const expected: string | null = itemUrl_build(client, kind, id);
  if (expected === null) return false;
  try {
    const given: URL = new URL(href);
    const wanted: URL = new URL(expected);
    return given.origin === wanted.origin && given.pathname === wanted.pathname && given.search === "" && given.hash === "" && given.username === "" && given.password === "";
  } catch {
    return false;
  }
}

/**
 * One request to an item's own address, with the client's token, following
 * no redirect.
 *
 * @param client - The client.
 * @param url - The address, built by {@link itemUrl_build}.
 * @param method - `GET` or `DELETE`.
 * @returns The HTTP status (a redirect's own), or null when no answer came.
 */
async function item_ask(client: Client, url: string, method: "GET" | "DELETE"): Promise<number | null> {
  const token: unknown = Reflect.get(client_authGet(client), "token");
  if (typeof token !== "string" || token === "") return null;
  const headers: Headers = new Headers();
  headers.set("Authorization", `Token ${token}`);
  // What chrisapi itself asks CUBE for.
  headers.set("Accept", "application/vnd.collection+json");
  try {
    const response: Response = await fetch(url, { method, headers, redirect: "manual" });
    try {
      await response.body?.cancel();
    } catch {
      // The status is the answer; a body that will not close changes nothing.
    }
    return response.status;
  } catch {
    return null;
  }
}

/**
 * What CUBE answers at an item's own address, as the client it was proved with.
 *
 * @param client - The client.
 * @param kind - What the item is.
 * @param id - Its id.
 * @returns The HTTP status, or null when it could not be asked.
 *
 * @example
 * ```ts
 * const gone: boolean = (await itemStatus_probe(client, 'file', 41)) === 404;
 * ```
 */
export async function itemStatus_probe(client: Client, kind: StoreKind, id: number): Promise<number | null> {
  const url: string | null = itemUrl_build(client, kind, id);
  return url === null ? null : item_ask(client, url, "GET");
}

/**
 * What an item's status says of it.
 *
 * @param status - The status.
 * @returns Ok(true) on 404, Ok(false) on 200, Err on anything else.
 */
function status_settle(status: number | null): Result<boolean> {
  if (status === HTTP_NOT_FOUND) return Ok(true);
  return status === HTTP_OK ? Ok(false) : Err<boolean>();
}

/**
 * Asks CUBE to delete a folder, named by its id. CUBE accepts the request
 * (202) and removes the folder after; whether it is gone is a later
 * question ({@link holder_isGone}).
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @returns Ok(true) when the delete was asked for and accepted, Ok(false)
 *   when no folder has that id (nothing was asked), Err when CUBE could not
 *   be asked or refused (the reason stacked).
 *
 * @example
 * ```ts
 * const asked: Result<boolean> = await folder_deleteById(client, 7);
 * ```
 */
export async function folder_deleteById(client: Client, id: number): Promise<Result<boolean>> {
  try {
    const folder: FileBrowserFolder | null = await client.getFileBrowserFolder(id);
    if (folder === null) return Ok(false);
    await resource_invoke(folder, "delete");
    return Ok(true);
  } catch (error: unknown) {
    errorStack.stack_push("error", `Failed to delete folder ID ${String(id)}: ${message_read(error)}`);
    return Err<boolean>();
  }
}

/**
 * Where a folder, named by its id, is now.
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @returns Its path with a leading slash; null when no folder has the id;
 *   Err when CUBE could not be asked or named no path (the reason stacked).
 *
 * @example
 * ```ts
 * const at: Result<string | null> = await folder_pathById(client, 7);
 * ```
 */
export async function folder_pathById(client: Client, id: number): Promise<Result<string | null>> {
  try {
    const folder: FileBrowserFolder | null = await client.getFileBrowserFolder(id);
    if (folder === null) return Ok(null);
    const at: string | null = storePath_spell(itemData_get(folder, FOLDER_DATA_SHAPE)?.path);
    if (at !== null) return Ok(at);
    errorStack.stack_push("error", `CUBE named no path for folder ID ${String(id)}`);
  } catch (error: unknown) {
    errorStack.stack_push("error", `Could not learn where folder ID ${String(id)} is: ${message_read(error)}`);
  }
  return Err<string | null>();
}

/**
 * Moves (renames) a folder, named by its id, from the path it was proved
 * at: the folder the id names now is asked where it is, and moved only
 * when that is still the proved path.
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @param provedPath - The path it was proved at.
 * @param destPath - Its new path.
 * @returns Ok(true) when CUBE accepted the move, Ok(false) when no folder has
 *   that id (nothing was asked), Err when it is no longer at the proved
 *   path, or CUBE refused or could not be asked (the reason stacked).
 *
 * @example
 * ```ts
 * const moved: Result<boolean> = await folder_moveById(client, 7, '/home/ada/old', '/home/ada/archive');
 * ```
 */
export async function folder_moveById(client: Client, id: number, provedPath: string, destPath: string): Promise<Result<boolean>> {
  try {
    const folder: FileBrowserFolder | null = await client.getFileBrowserFolder(id);
    if (folder === null) return Ok(false);
    const at: string | null = storePath_spell(itemData_get(folder, FOLDER_DATA_SHAPE)?.path);
    if (at !== provedPath) {
      errorStack.stack_push("error", `Did not move folder ID ${String(id)}: it was proved at ${provedPath}, and CUBE says it is ${at === null ? "nowhere it names" : `at ${at}`}`);
      return Err<boolean>();
    }
    // chrisapi's typings omit the path field; CUBE takes it for a rename.
    await resource_invoke(folder, "put", { path: destPath });
    return Ok(true);
  } catch (error: unknown) {
    errorStack.stack_push("error", `Failed to move folder ID ${String(id)} to ${destPath}: ${message_read(error)}`);
    return Err<boolean>();
  }
}

/**
 * Asks CUBE to delete a link file, at CUBE's own address for its id. A row
 * whose `href` names any other address is refused, and nothing is asked.
 *
 * @param client - The connected client.
 * @param id - The link's id.
 * @param href - The address its listing row carried, checked and never asked; null when it carried none.
 * @returns Ok(true) when CUBE accepted the delete; Err when it refused, could
 *   not be asked, or the row's address is not CUBE's (the reason stacked).
 *
 * @example
 * ```ts
 * const asked: Result<boolean> = await link_deleteById(client, 5, 'https://cube/api/v1/filebrowser/linkfiles/5/');
 * ```
 */
export async function link_deleteById(client: Client, id: number, href: string | null): Promise<Result<boolean>> {
  const url: string | null = itemUrl_build(client, "link", id);
  if (url === null || (href !== null && !itemHref_matches(client, "link", id, href))) {
    errorStack.stack_push("error", `Did not delete link ID ${String(id)}: its row's address is not CUBE's own for that link, and nothing was asked`);
    return Err<boolean>();
  }
  const status: number | null = await item_ask(client, url, "DELETE");
  if (status !== null && status >= 200 && status < 300) return Ok(true);
  errorStack.stack_push("error", `Failed to delete link ID ${String(id)}: ${status === null ? "CUBE could not be asked" : `CUBE answered ${String(status)}`}`);
  return Err<boolean>();
}

/**
 * Deletes one file by its id, without listing anything.
 *
 * @param client - The connected client.
 * @param id - The file's id.
 * @returns Ok(true) when CUBE accepted the delete; Err when no file has the
 *   id, or CUBE refused (the reason stacked).
 *
 * @example
 * ```ts
 * const asked: Result<boolean> = await file_deleteById(client, 41);
 * ```
 */
export async function file_deleteById(client: Client, id: number): Promise<Result<boolean>> {
  try {
    const userFile: UserFile | null = await client.getUserFile(id);
    if (!userFile) {
      errorStack.stack_push("error", `File not found with ID ${String(id)}`);
      return Err<boolean>();
    }
    await resource_invoke(userFile, "_delete");
    return Ok(true);
  } catch (error: unknown) {
    errorStack.stack_push("error", `Failed to delete file ID ${String(id)}: ${message_read(error)}`);
    return Err<boolean>();
  }
}

/**
 * Where a file is now, asked of CUBE by the file's id.
 *
 * @param client - The connected client.
 * @param id - The file's id.
 * @returns The file's path with a leading slash; null when CUBE says the
 *   file is not there (404); Err when CUBE could not be asked or would not
 *   say, which is neither (the reason stacked).
 *
 * @example
 * ```ts
 * const where: Result<string | null> = await file_locate(client, 41);
 * ```
 */
export async function file_locate(client: Client, id: number): Promise<Result<string | null>> {
  let status: number | null = null;
  try {
    const userFile: UserFile | null = await client.getUserFile(id);
    const at: string | null = storePath_spell(itemData_get(userFile, FILE_DATA_SHAPE)?.fname);
    if (at !== null) return Ok(at);
  } catch (error: unknown) {
    status = status_read(error);
  }
  // The client answers a refusal with null as readily as an absence, so
  // CUBE is asked plainly what it thinks of this id.
  status ??= await itemStatus_probe(client, "file", id);
  if (status === HTTP_NOT_FOUND) return Ok(null);
  errorStack.stack_push("error", `Could not learn where file ID ${String(id)} is${status === null ? "" : ` (HTTP ${String(status)})`}`);
  return Err<string | null>();
}

/** The older rename field, which a CUBE that wants it names as missing. */
const LEGACY_RENAME_FIELD: string = "path";

/**
 * What a CUBE that reads the older field says when a rename did not carry
 * it. CUBE's serializers raise this, under `non_field_errors`, when an
 * update names neither `public` nor the rename field they read: "At least
 * one of the fields 'public' or 'path' must be provided."
 */
const LEGACY_FIELD_MISSING: RegExp = /At least one of the fields 'public' or 'path' must be provided/;

/**
 * What CUBE's serializers say of a field they require and did not get: the
 * whole message, since CUBE writes path names into its other refusals and
 * a folder may be called `required`.
 */
const FIELD_REQUIRED: string = "This field is required.";

/**
 * The messages a refusal's body carries under one key.
 *
 * @param body - The body of a 400.
 * @param key - The key.
 * @returns Its messages as text; none when the key is absent.
 */
function refusalMessages_read(body: object, key: string): string[] {
  const said: unknown = Reflect.get(body, key);
  if (said === undefined || said === null) return [];
  return (Array.isArray(said) ? said : [said]).map((one: unknown): string => String(one));
}

/**
 * Whether a failed rename was refused because CUBE does not read the field
 * it was spelt with.
 *
 * Only then is the other spelling worth a request: CUBE read this one and
 * did nothing with it. Two answers are that evidence and nothing else is:
 * CUBE's own sentence that neither `public` nor `path` was provided, or
 * the field `path` reported as required. A 400 about the value of either
 * field (a name that is not valid, a destination that is held) is CUBE
 * knowing the field and refusing the move; it would refuse it again.
 *
 * @param error - The thrown value.
 * @returns True for an HTTP 400 that says the older field was not sent.
 */
function fieldRefusal_detect(error: unknown): boolean {
  if (status_read(error) !== HTTP_BAD_REQUEST || error === null || typeof error !== "object") return false;
  const response: unknown = Reflect.get(error, "response");
  const body: unknown = response !== null && typeof response === "object" ? Reflect.get(response, "data") : undefined;
  if (typeof body === "string") return LEGACY_FIELD_MISSING.test(body);
  if (body === null || typeof body !== "object") return false;
  if (refusalMessages_read(body, "non_field_errors").some((said: string): boolean => LEGACY_FIELD_MISSING.test(said))) return true;
  return refusalMessages_read(body, LEGACY_RENAME_FIELD).some((said: string): boolean => said.trim() === FIELD_REQUIRED);
}

/**
 * Moves (renames) a file by its id.
 *
 * The rename field drifted across CUBE versions: newer servers take
 * `upload_path`, older ones `path` (chrisapi types neither). The current
 * name is tried first. The older one is tried only when CUBE answered the
 * first request and refused it as a field it does not read: a request whose
 * reply was lost may have moved the file, and one refused for another
 * reason will be refused again, so a second write then would be a move
 * nobody checked. Such a failure is answered as Err, and the caller asks
 * where the file is.
 *
 * @param client - The connected client.
 * @param id - The file's id.
 * @param destPath - The target path including filename.
 * @param recheck - Asked before the second spelling is tried, when given:
 *   whether the move may still be made. False stops the move.
 * @returns Ok(true) when CUBE accepted the move; Err otherwise, which does
 *   not say the file stayed where it was.
 *
 * @example
 * ```ts
 * const moved: Result<boolean> = await file_moveById(client, 41, '/home/ada/b.txt');
 * ```
 */
export async function file_moveById(client: Client, id: number, destPath: string, recheck?: () => Promise<boolean>): Promise<Result<boolean>> {
  try {
    const userFile: UserFile | null = await client.getUserFile(id);
    if (!userFile) {
      errorStack.stack_push("error", `File not found with ID ${String(id)}`);
      return Err<boolean>();
    }
    try {
      await resource_invoke(userFile, "put", { upload_path: destPath });
      return Ok(true);
    } catch (first: unknown) {
      if (!fieldRefusal_detect(first)) throw first;
    }
    if (recheck !== undefined && !await recheck()) {
      errorStack.stack_push("error", `Did not move file ID ${String(id)} to ${destPath}: the place could not be shown free a second time`);
      return Err<boolean>();
    }
    await resource_invoke(userFile, "put", { path: destPath });
    return Ok(true);
  } catch (error: unknown) {
    errorStack.stack_push("error", `Failed to move file ID ${String(id)} to ${destPath}: ${message_read(error)}`);
    return Err<boolean>();
  }
}

/**
 * What a search for one folder id answered: gone only when the answer is
 * whole (a collection with items and links, no next page, no count above
 * what it holds) and empty; there when it names a folder of that id; no
 * answer for anything else.
 *
 * @param list - The search's list.
 * @param id - The folder's id.
 * @returns True gone, false there, null when the answer says neither.
 */
function folderSearch_read(list: ListResource, id: number): boolean | null {
  const collection: unknown = Reflect.get(list, "collection");
  if (collection === null || typeof collection !== "object") return null;
  const items: unknown = Reflect.get(collection, "items");
  const links: unknown = Reflect.get(collection, "links");
  if (!Array.isArray(items) || !Array.isArray(links)) return null;
  if (items.length > 0) {
    const found: unknown = list.getItem(id);
    return found === null ? null : false;
  }
  return list.hasNextPage || list.totalCount > 0 ? null : true;
}

/**
 * Whether a folder, named by id, is gone: a whole, empty search for the id,
 * or CUBE's 404 at its address. A search with no collection, or one that
 * is not whole, is no answer, and the address is asked instead.
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @returns Ok(true) gone, Ok(false) there, Err when CUBE would not say.
 */
async function folder_isGone(client: Client, id: number): Promise<Result<boolean>> {
  try {
    const said: boolean | null = folderSearch_read(await client.getFileBrowserFolders({ id }), id);
    if (said !== null) return Ok(said);
  } catch {
    // No answer from the search; the folder's own address is asked.
  }
  return status_settle(await itemStatus_probe(client, "dir", id));
}

/**
 * Whether the thing a delete was asked of is gone, asked of that thing
 * alone: a folder by its id ({@link folder_isGone}), a file or a link at
 * CUBE's own address for its id answering 404. A link whose row's address
 * is not CUBE's is not asked. Anything else is no answer.
 *
 * @param client - The connected client.
 * @param holder - The thing deleted, as its proof named it.
 * @returns Ok(true) when it is gone, Ok(false) when it is still there, Err
 *   when CUBE gave no answer that says either (nothing is stacked: a caller
 *   that asks again decides what an unanswered question comes to).
 *
 * @example
 * ```ts
 * const gone: Result<boolean> = await holder_isGone(client, { kind: 'file', id: 41, href: null });
 * ```
 */
export async function holder_isGone(client: Client, holder: StoreHolder): Promise<Result<boolean>> {
  if (holder.kind === "dir") return folder_isGone(client, holder.id);
  if (holder.kind === "link" && holder.href !== null && !itemHref_matches(client, "link", holder.id, holder.href)) return Err<boolean>();
  return status_settle(await itemStatus_probe(client, holder.kind, holder.id));
}

/**
 * The acts on proved holders, bound to one client: the one the proof was
 * made with. Every act and every question after it goes to that client,
 * and {@link HolderClient.current_is} says whether it is still the
 * session's, which a caller asks before it changes anything.
 *
 * @example
 * ```ts
 * const acts: HolderClient = new HolderClient(client, async () => chrisConnection.client_get());
 * const gone: Result<boolean> = await acts.holder_isGone({ kind: 'dir', id: 7, href: null });
 * ```
 */
export class HolderClient {
  /** The client every act goes to. */
  readonly client: Client;

  /** Asks the session for its client now. */
  private readonly current: () => Promise<Client | null>;

  /**
   * @param client - The client the proof was made with.
   * @param current - How the session's client now is asked.
   */
  constructor(client: Client, current: () => Promise<Client | null>) {
    this.client = client;
    this.current = current;
  }

  /**
   * Whether the session's client is still this one.
   *
   * @returns False when the connection changed since the binding.
   *
   * @example
   * ```ts
   * if (!await acts.current_is()) return refuse();
   * ```
   */
  async current_is(): Promise<boolean> {
    return (await this.current()) === this.client;
  }

  /**
   * {@link folder_deleteById}, on this client.
   *
   * @param id - The folder's id.
   * @returns As {@link folder_deleteById}.
   *
   * @example
   * ```ts
   * const asked: Result<boolean> = await acts.folder_deleteById(7);
   * ```
   */
  async folder_deleteById(id: number): Promise<Result<boolean>> {
    return folder_deleteById(this.client, id);
  }

  /**
   * {@link folder_pathById}, on this client.
   *
   * @param id - The folder's id.
   * @returns As {@link folder_pathById}.
   *
   * @example
   * ```ts
   * const at: Result<string | null> = await acts.folder_pathById(7);
   * ```
   */
  async folder_pathById(id: number): Promise<Result<string | null>> {
    return folder_pathById(this.client, id);
  }

  /**
   * {@link folder_moveById}, on this client.
   *
   * @param id - The folder's id.
   * @param provedPath - The path it was proved at.
   * @param destPath - Its new path.
   * @returns As {@link folder_moveById}.
   *
   * @example
   * ```ts
   * const moved: Result<boolean> = await acts.folder_moveById(7, '/home/ada/old', '/home/ada/new');
   * ```
   */
  async folder_moveById(id: number, provedPath: string, destPath: string): Promise<Result<boolean>> {
    return folder_moveById(this.client, id, provedPath, destPath);
  }

  /**
   * {@link link_deleteById}, on this client.
   *
   * @param id - The link's id.
   * @param href - The address its row carried.
   * @returns As {@link link_deleteById}.
   *
   * @example
   * ```ts
   * const asked: Result<boolean> = await acts.link_deleteById(5, null);
   * ```
   */
  async link_deleteById(id: number, href: string | null): Promise<Result<boolean>> {
    return link_deleteById(this.client, id, href);
  }

  /**
   * {@link file_deleteById}, on this client.
   *
   * @param id - The file's id.
   * @returns As {@link file_deleteById}.
   *
   * @example
   * ```ts
   * const asked: Result<boolean> = await acts.file_deleteById(41);
   * ```
   */
  async file_deleteById(id: number): Promise<Result<boolean>> {
    return file_deleteById(this.client, id);
  }

  /**
   * {@link file_locate}, on this client.
   *
   * @param id - The file's id.
   * @returns As {@link file_locate}.
   *
   * @example
   * ```ts
   * const where: Result<string | null> = await acts.file_locate(41);
   * ```
   */
  async file_locate(id: number): Promise<Result<string | null>> {
    return file_locate(this.client, id);
  }

  /**
   * {@link file_moveById}, on this client.
   *
   * @param id - The file's id.
   * @param destPath - Its new path.
   * @param recheck - Asked before an older CUBE's second spelling.
   * @returns As {@link file_moveById}.
   *
   * @example
   * ```ts
   * const moved: Result<boolean> = await acts.file_moveById(41, '/home/ada/b.txt');
   * ```
   */
  async file_moveById(id: number, destPath: string, recheck?: () => Promise<boolean>): Promise<Result<boolean>> {
    return file_moveById(this.client, id, destPath, recheck);
  }

  /**
   * {@link holder_isGone}, on this client.
   *
   * @param holder - The thing deleted.
   * @returns As {@link holder_isGone}.
   *
   * @example
   * ```ts
   * const gone: Result<boolean> = await acts.holder_isGone({ kind: 'file', id: 41, href: null });
   * ```
   */
  async holder_isGone(holder: StoreHolder): Promise<Result<boolean>> {
    return holder_isGone(this.client, holder);
  }
}
