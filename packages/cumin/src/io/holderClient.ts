/**
 * @file The acts on proved holders, bound to the one client a proof was made with.
 *
 * A proof, the act it allows and every question after the act go to one
 * client: the session's when the proof began. Every request that changes
 * anything (a delete, a move, an upload) is asked only while that client
 * is still the session's, asked immediately before the request; a
 * connection that changed stops it, unasked.
 *
 * Key components:
 * - HolderClient: the acts of `./holderIO.js`, a folder found fresh at a
 *   path or made there (`./holderFolder.js`), a feed's refused folder
 *   (`./holderShare.js`) and an upload (`./holderUpload.js`), bound to one client.
 *
 * Typical usage:
 * ```ts
 * const acts: HolderClient = new HolderClient(client, async () => chrisConnection.client_get());
 * if (await acts.current_is()) await acts.folder_deleteById(7);
 * ```
 *
 * Dependencies: `./holderIO.js`, `./holderFolder.js`, `./holderUpload.js`
 * and cumin's error stack, where a refusal's reason is left.
 *
 * @module
 */

import { folder_openById, folder_openFresh, folder_post, type FolderOpening, type FolderPosted, type FreshFolder } from "./holderFolder.js";
import {
  file_deleteById,
  file_locate,
  file_moveById,
  folder_deleteById,
  folder_isEmptyById,
  folder_moveById,
  folder_pathById,
  holder_isGone,
  link_deleteById,
  type ActGuard,
  type DeleteAnswer,
} from "./holderIO.js";
import type { StoreHolder } from "./holderRequest.js";
import { feedFolder_refusal, type FeedShareRefusal } from "./holderShare.js";
import { file_uploadReceipted, type UploadReceipt } from "./holderUpload.js";
import type { Client } from "../chrisapi/adapter.js";
import { errorStack } from "../error/errorStack.js";
import { Err, type Result } from "../utils/result.js";

/**
 * The acts on proved holders, bound to one client: the one the proof was
 * made with. Every act and every question after it goes to that client,
 * and every request that changes anything is asked only while
 * {@link HolderClient.current_is} says it is still the session's, asked
 * immediately before that request.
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
   * The guard every change on this client is asked under.
   *
   * @param href - The address the item's row carried.
   * @returns The guard.
   */
  private guard_make(href: string | null): ActGuard {
    return { href, current_is: async (): Promise<boolean> => this.current_is() };
  }

  /**
   * {@link folder_deleteById}, on this client.
   *
   * @param id - The folder's id.
   * @param href - The address its row carried.
   * @returns As {@link folder_deleteById}.
   *
   * @example
   * ```ts
   * const asked: Result<DeleteAnswer> = await acts.folder_deleteById(7, null);
   * ```
   */
  async folder_deleteById(id: number, href: string | null = null): Promise<Result<DeleteAnswer>> {
    return folder_deleteById(this.client, id, this.guard_make(href));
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
   * {@link folder_isEmptyById}, on this client.
   *
   * @param id - The folder's id.
   * @returns As {@link folder_isEmptyById}.
   *
   * @example
   * ```ts
   * const empty: Result<boolean> = await acts.folder_isEmptyById(7);
   * ```
   */
  async folder_isEmptyById(id: number): Promise<Result<boolean>> {
    return folder_isEmptyById(this.client, id);
  }

  /**
   * {@link folder_moveById}, on this client.
   *
   * @param id - The folder's id.
   * @param provedPath - The path it was proved at.
   * @param destPath - Its new path.
   * @param href - The address its row carried.
   * @returns As {@link folder_moveById}.
   *
   * @example
   * ```ts
   * const moved: Result<boolean> = await acts.folder_moveById(7, '/home/ada/old', '/home/ada/new', null);
   * ```
   */
  async folder_moveById(id: number, provedPath: string, destPath: string, href: string | null = null): Promise<Result<boolean>> {
    return folder_moveById(this.client, id, { from: provedPath, to: destPath }, this.guard_make(href));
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
   * const asked: Result<DeleteAnswer> = await acts.link_deleteById(5, null);
   * ```
   */
  async link_deleteById(id: number, href: string | null): Promise<Result<DeleteAnswer>> {
    return link_deleteById(this.client, id, this.guard_make(href));
  }

  /**
   * {@link file_deleteById}, on this client.
   *
   * @param id - The file's id.
   * @param href - The address its row carried.
   * @returns As {@link file_deleteById}.
   *
   * @example
   * ```ts
   * const asked: Result<DeleteAnswer> = await acts.file_deleteById(41, null);
   * ```
   */
  async file_deleteById(id: number, href: string | null = null): Promise<Result<DeleteAnswer>> {
    return file_deleteById(this.client, id, this.guard_make(href));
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
   * @param href - The address its row carried.
   * @returns As {@link file_moveById}.
   *
   * @example
   * ```ts
   * const moved: Result<boolean> = await acts.file_moveById(41, '/home/ada/b.txt');
   * ```
   */
  async file_moveById(id: number, destPath: string, recheck?: () => Promise<boolean>, href: string | null = null): Promise<Result<boolean>> {
    return file_moveById(this.client, id, destPath, recheck, this.guard_make(href));
  }

  /**
   * {@link holder_isGone}, on this client.
   *
   * @param holder - The thing deleted.
   * @param signal - Ends the question early, when given.
   * @returns As {@link holder_isGone}.
   *
   * @example
   * ```ts
   * const gone: Result<boolean> = await acts.holder_isGone({ kind: 'file', id: 41, href: null });
   * ```
   */
  async holder_isGone(holder: StoreHolder, signal?: AbortSignal): Promise<Result<boolean>> {
    return holder_isGone(this.client, holder, signal);
  }

  /**
   * {@link folder_openFresh}, on this client: the folder at a path found
   * now, never through the session's memo of lookups.
   *
   * @param folderPath - The folder's path.
   * @returns As {@link folder_openFresh}.
   *
   * @example
   * ```ts
   * const opened: FolderOpening = await acts.folder_openFresh('/home/ada');
   * ```
   */
  async folder_openFresh(folderPath: string): Promise<FolderOpening> {
    return folder_openFresh(this.client, folderPath);
  }

  /**
   * {@link feedFolder_refusal}, on this client: whether a path that would
   * not list is under a feed CUBE shows this identity and whose folder it
   * refuses.
   *
   * @param target - The path that would not list.
   * @returns As {@link feedFolder_refusal}.
   *
   * @example
   * ```ts
   * const refused: FeedShareRefusal | null = await acts.feedFolder_refusal('/home/ada/feeds/feed_7/pl-dircopy_9/data');
   * ```
   */
  async feedFolder_refusal(target: string): Promise<FeedShareRefusal | null> {
    return feedFolder_refusal(this.client, target);
  }

  /**
   * {@link folder_openById}, on this client: a folder a whole listing named,
   * its listings read by that id, never found again by a path.
   *
   * @param id - The folder's id.
   * @returns As {@link folder_openById}.
   *
   * @example
   * ```ts
   * const folder: FreshFolder = acts.folder_openById(70);
   * ```
   */
  folder_openById(id: number): FreshFolder {
    return folder_openById(this.client, id);
  }

  /**
   * {@link folder_post}, on this client, asked only while it is still the
   * session's: at the start, and again after the folder list is read,
   * immediately before the post.
   *
   * @param folderPath - The folder's path.
   * @returns As {@link folder_post}; Err, nothing asked, when the connection changed.
   *
   * @example
   * ```ts
   * const made: Result<FolderPosted> = await acts.folder_create('/home/ada/new');
   * ```
   */
  async folder_create(folderPath: string): Promise<Result<FolderPosted>> {
    if (!await this.current_is()) {
      errorStack.stack_push("error", `Did not make the folder ${folderPath}: the connection to CUBE changed after the place was proved; nothing was asked`);
      return Err<FolderPosted>();
    }
    return folder_post(this.client, folderPath, async (): Promise<boolean> => this.current_is());
  }

  /**
   * {@link file_uploadReceipted}, on this client, asked only while it is
   * still the session's: at the start, and again immediately before the post.
   *
   * @param content - The content.
   * @param uploadDir - The folder to upload into.
   * @param filename - The name asked for.
   * @param sent - Told once the post has left, when given: an upload that
   *   failed before then (the connection changed, none could be made) changed nothing.
   * @returns As {@link file_uploadReceipted}; Err, nothing asked, when the connection changed.
   *
   * @example
   * ```ts
   * const receipt: Result<UploadReceipt> = await acts.file_uploadReceipted(new Blob(['x']), '/home/ada', 'x.txt');
   * ```
   */
  async file_uploadReceipted(content: Blob, uploadDir: string, filename: string, sent?: () => void): Promise<Result<UploadReceipt>> {
    if (!await this.current_is()) {
      errorStack.stack_push("error", `Did not upload ${filename} to ${uploadDir}: the connection to CUBE changed after the place was proved; nothing was asked`);
      return Err<UploadReceipt>();
    }
    return file_uploadReceipted(this.client, content, uploadDir, filename, async (): Promise<boolean> => this.current_is(), sent);
  }
}
