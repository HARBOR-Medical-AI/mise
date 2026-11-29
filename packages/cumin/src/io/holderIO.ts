/**
 * @file Acting on one thing CUBE holds at a path, by how it was proved, never by finding it again.
 *
 * A destructive act is decided on a whole listing of the parent, and the row
 * that listing gave is the thing acted on: a folder by its id, a link by its
 * own address (`href`, since chrisapi has no link getter by id), a file by
 * its id. Nothing here lists a parent, and nothing looks an id up in the
 * last page of a collection (`getItem` on a loaded list finds only that
 * page's rows). Whether an act is done is asked the same way, of the thing
 * itself: a folder by id answering none, a link or a file answering 404. A
 * replacement at the same name is a different thing, and is left alone.
 *
 * Key components:
 * - StoreHolder: one thing holding a path, as a proof names it.
 * - folder_deleteById, folder_moveById: a folder, by id.
 * - link_deleteByHref: a link, by its address.
 * - holder_isGone: whether the thing a delete was asked of is gone.
 *
 * Typical usage:
 * ```ts
 * const asked: Result<boolean> = await folder_deleteById(client, 7);
 * const gone: Result<boolean> = await holder_isGone(client, { kind: 'dir', id: 7, href: null });
 * ```
 *
 * Dependencies: the chrisapi adapter (the client's folder getter by id, and
 * requests by address) and cumin's error stack, where a failure's reason is
 * left.
 *
 * @module
 */

import {
  client_authGet,
  resource_deleteByHref,
  resource_invoke,
  resource_statusByHref,
  type Client,
  type FileBrowserFolder,
  type UserFile,
} from "../chrisapi/adapter.js";
import { errorStack } from "../error/errorStack.js";
import { Err, Ok, type Result } from "../utils/result.js";

/** The status CUBE answers for a resource that is not there. */
const HTTP_NOT_FOUND: number = 404;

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
  readonly kind: 'dir' | 'file' | 'link';
  /** Its id in CUBE. */
  readonly id: number;
  /** Its own REST address, as its listing row carried it; null when the row carried none. */
  readonly href: string | null;
}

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
 * Moves (renames) a folder, named by its id, to a path.
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @param destPath - Its new path.
 * @returns Ok(true) when CUBE accepted the move, Ok(false) when no folder has
 *   that id (nothing was asked), Err when CUBE refused or could not be asked.
 *
 * @example
 * ```ts
 * const moved: Result<boolean> = await folder_moveById(client, 7, '/home/ada/archive');
 * ```
 */
export async function folder_moveById(client: Client, id: number, destPath: string): Promise<Result<boolean>> {
  try {
    const folder: FileBrowserFolder | null = await client.getFileBrowserFolder(id);
    if (folder === null) return Ok(false);
    // chrisapi's typings omit the path field; CUBE takes it for a rename.
    await resource_invoke(folder, "put", { path: destPath });
    return Ok(true);
  } catch (error: unknown) {
    errorStack.stack_push("error", `Failed to move folder ID ${String(id)} to ${destPath}: ${message_read(error)}`);
    return Err<boolean>();
  }
}

/**
 * Asks CUBE to delete a link file, named by its own address.
 *
 * @param client - The connected client.
 * @param href - The link's REST address, as its listing row carried it.
 * @returns Ok(true) when CUBE accepted the delete; Err when it refused or
 *   could not be asked (the reason stacked).
 *
 * @example
 * ```ts
 * const asked: Result<boolean> = await link_deleteByHref(client, 'https://cube/api/v1/filebrowser/linkfiles/5/');
 * ```
 */
export async function link_deleteByHref(client: Client, href: string): Promise<Result<boolean>> {
  try {
    await resource_deleteByHref(href, client_authGet(client));
    return Ok(true);
  } catch (error: unknown) {
    errorStack.stack_push("error", `Failed to delete the link at ${href}: ${message_read(error)}`);
    return Err<boolean>();
  }
}

/**
 * Whether a folder, named by id, is gone: one request.
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @returns Ok(true) when no folder has the id, Ok(false) when one still does,
 *   Err when CUBE would not say.
 */
async function folder_isGone(client: Client, id: number): Promise<Result<boolean>> {
  try {
    return Ok((await client.getFileBrowserFolder(id)) === null);
  } catch {
    return Err<boolean>();
  }
}

/**
 * Whether a file, named by id, is gone: one request, gone only on CUBE's 404.
 *
 * @param client - The connected client.
 * @param id - The file's id.
 * @returns Ok(true) on a 404, Ok(false) when the file answered, Err otherwise.
 */
async function file_isGone(client: Client, id: number): Promise<Result<boolean>> {
  try {
    const file: UserFile | null = await client.getUserFile(id);
    return file === null ? Err<boolean>() : Ok(false);
  } catch (error: unknown) {
    return status_read(error) === HTTP_NOT_FOUND ? Ok(true) : Err<boolean>();
  }
}

/**
 * Whether the thing a delete was asked of is gone, asked of that thing
 * alone: a folder by its id answering none, a link by its address and a
 * file by its id answering 404. Anything else is no answer.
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
  if (holder.kind === "file") return file_isGone(client, holder.id);
  if (holder.href === null) return Err<boolean>();
  const status: number | null = await resource_statusByHref(holder.href, client_authGet(client));
  if (status === HTTP_NOT_FOUND) return Ok(true);
  return status === 200 ? Ok(false) : Err<boolean>();
}
