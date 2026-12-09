/**
 * @file Native ChRIS VFS Provider.
 *
 * Implements filesystem operations mapping directly to CUBE storage.
 *
 * @module
 */

import path from "path";

import { Result, Ok, Err, errorStack, chrisIO, type FolderOpening, type FreshFolder, type HolderClient, feedShareRefusal_say, type FeedShareRefusal } from "@fnndsc/cumin";
import {
  vfs_ok,
  vfs_fail,
  vfs_failFromStack,
  vfs_unconfirmed,
  type HolderProof,
  type RenameOptions,
  type VfsOutcome,
  type VfsErrno,
  type WriteOptions,
} from '@fnndsc/fond';

import { path_copy } from "../../files/copy.js";
import { file_place, path_mkdir, path_mkdirTree, type PlaceReceipt } from "../../files/create.js";
import {
  files_listOutcome,
  fileContent_get,
  fileContent_getBinary,
  path_isProjection,
  type ListingOutcome,
} from "../../files/index.js";
import { path_move } from "../../files/move.js";
import { pathHolders_answer, pathProof_convertToHolderProof, type PathAnswer, type PathHolderRecord } from "../../files/proof.js";
import { path_remove, REMOVAL_WAIT, type RemovalOutcome, type RemovalScope, type RemovalWait } from "../../files/removal.js";
import { VFSProvider, VFSItem, CpOptions } from "../provider.js";
import { vfsItems_sort } from "../sort.js";

/**
 * A removal's outcome as the filesystem says it: an accepted removal not
 * seen done is `EINPROGRESS`, never success.
 *
 * @param removed - What the removal came to.
 * @returns The outcome.
 */
function removal_convertToOutcome(removed: RemovalOutcome): VfsOutcome {
  if (removed.kind === 'removed') return vfs_ok(true);
  if (removed.kind === 'absent') return vfs_fail('ENOENT');
  if (removed.kind === 'unconfirmed') return vfs_unconfirmed(removed.reason);
  return removed.reason === undefined ? vfs_fail(removed.errno) : vfs_fail(removed.errno, removed.reason);
}

/**
 * Shape of raw file browser items returned by the ChRIS API.
 */
interface ChrisFileOrDirRaw {
  id?: number | string;
  path?: string;
  fname?: string;
  fsize?: number;
  owner_username?: string;
  creation_date?: string;
}

/**
 * One CUBE files/dirs/links row as a listing item: its name (the last path
 * segment, a link's `.chrislink` dropped) and, for a link, where it points.
 *
 * @param raw - The row.
 * @param type - What kind of row it is.
 * @returns The item.
 */
export function chrisRow_convertToItem(raw: ChrisFileOrDirRaw, type: "dir" | "file" | "link" | "vfs"): VFSItem {
  let name: string = raw.fname || raw.path || "";
  if (name.includes("/")) {
    name = name.split("/").pop() || name;
  }
  if (type === "link" && name.endsWith(".chrislink")) {
    name = name.slice(0, -10);
  }
  const targetPath: string | undefined = raw.path
    ? raw.path.startsWith("/")
      ? raw.path
      : "/" + raw.path
    : undefined;
  return {
    name,
    type,
    size: raw.fsize || 0,
    owner: raw.owner_username || "unknown",
    date: raw.creation_date || "",
    target: targetPath,
  };
}

/**
 * Native ChRIS filesystem provider operating on absolute CUBE folders.
 */
export class NativeVfsProvider implements VFSProvider {
  /** Prefix matches everything. */
  prefix = "";

  /** A copy or a move into a folder proves it one folder and refuses anything else (`path_copy`, `path_move`). */
  readonly intoFolderOffered: boolean = true;

  /** How long a removal waits to see what it removed gone, and how often it asks. */
  private readonly removalWait: RemovalWait;

  /**
   * @param removalWait - The wait a removal makes for CUBE to finish what it accepted.
   */
  constructor(removalWait: RemovalWait = REMOVAL_WAIT) {
    this.removalWait = removalWait;
  }

  /**
   * Lists native ChRIS folder contents (dirs, files, links).
   *
   * A sub-listing that could not be read is never an empty one: beside
   * rows that were read it is named on the error stack, and with no rows
   * the listing fails with it. An empty folder is one whose three listings
   * were each read, whole first pages with nothing in them. When no
   * listing could be made at all, the path is settled fresh
   * ({@link folderUnlisted_settle}): a folder found there is listed by its
   * id, one not read whole or any proof that failed is an error, and "No such file or directory"
   * only when its parent proves nothing there. A folder of mounts has no
   * folder of CUBE's behind it: the store holds nothing there.
   *
   * @param pathStr - Absolute directory path.
   * @param options - Sorting parameters.
   * @returns The rows, or Err with the reason stacked.
   */
  async list(
    pathStr: string,
    options?: { sort?: "name" | "size" | "date" | "owner"; reverse?: boolean }
  ): Promise<Result<VFSItem[]>> {
    const resolvedPath: string = pathStr || "/";
    if (path_isProjection(resolvedPath)) return Ok([]);
    try {
      const fetchOpts = { limit: 1000, offset: 0 };
      const outcomes: ListingOutcome[] = await Promise.all(LISTED_KINDS.map(([asset]: ListedKind) => files_listOutcome(fetchOpts, asset, resolvedPath)));
      return listedOutcomes_answer(resolvedPath, outcomes, options) ?? await folderUnlisted_settle(resolvedPath, options);
    } catch (error: unknown) {
      const msg: string = error instanceof Error ? error.message : String(error);
      errorStack.stack_push("error", `Native VFS list failed: ${msg}`);
      return Err();
    }
  }

  /**
   * Copies within CUBE, create-only (`path_copy`): the source read whole,
   * the destination proved, and nothing written onto a name already held.
   *
   * @param src - The source's absolute path.
   * @param dest - The destination's absolute path.
   * @param options - Whether a folder may be copied.
   * @returns Done, or why not.
   */
  async cp(src: string, dest: string, options: CpOptions): Promise<VfsOutcome> {
    return path_copy(src, dest, options);
  }

  /**
   * What a path is in its parent folder: a folder, a file or a link, and its
   * id, found the way CUBE can be asked (its parent's three listings).
   *
   * @param target - The absolute path.
   * @returns The entry, null when the parent does not hold it, or Err when
   *   the parent could not be read (its reason stacked).
   */
  private async entry_find(target: string): Promise<Result<{ type: 'dir' | 'file' | 'link'; id: number } | null>> {
    const all: Result<Array<{ type: 'dir' | 'file' | 'link'; id: number }>> = await this.entries_find(target);
    if (!all.ok) return Err();
    return Ok(all.value[0] ?? null);
  }

  /**
   * Everything holding a path in its parent folder. CUBE lets a folder and a
   * file share one path, so there can be more than one; a disk never has.
   *
   * @param target - The absolute path.
   * @returns Each holder (folders first), or Err when the parent could not
   *   be read (its reason stacked).
   */
  private async entries_find(target: string): Promise<Result<Array<{ type: 'dir' | 'file' | 'link'; id: number }>>> {
    const clean: string = target.length > 1 && target.endsWith('/') ? target.slice(0, -1) : target;
    if (clean === '/') return Ok([{ type: 'dir', id: 0 }]);
    const parent: string = path.posix.dirname(clean);
    const name: string = path.posix.basename(clean);
    const fetchOpts = { limit: 1000, offset: 0 };
    const kinds: Array<['dirs' | 'files' | 'links', 'dir' | 'file' | 'link']> = [['dirs', 'dir'], ['files', 'file'], ['links', 'link']];
    const found: Array<{ type: 'dir' | 'file' | 'link'; id: number }> = [];
    for (const [asset, type] of kinds) {
      const mark: number = errorStack.checkpoint_mark();
      const outcome: ListingOutcome = await files_listOutcome(fetchOpts, asset, parent);
      if (outcome.kind === 'refused') {
        const msg: string = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
        errorStack.stack_push('error', `Cannot read ${parent}: ${msg}`);
        return Err();
      }
      // A parent that is not there holds nothing: an answer, not a failure to leave on the stack.
      if (outcome.kind === 'missing') errorStack.checkpoint_drain(mark);
      if (outcome.kind !== 'listing') continue;
      const row: ChrisFileOrDirRaw | undefined = ((outcome.data.tableData ?? []) as ChrisFileOrDirRaw[])
        .find((r: ChrisFileOrDirRaw): boolean => chrisRow_convertToItem(r, type).name === name && r.id !== undefined);
      if (row !== undefined) found.push({ type, id: Number(row.id) });
    }
    return Ok(found);
  }

  /**
   * Why an operation on a path failed, once it has: ENOENT when the path
   * is not there, the given errno for what is, EIO when its parent could
   * not be read. The store's own words, when it gave any, are the reason
   * for ENOENT and EIO; for anything else the errno's own words stand.
   *
   * @param target - The path.
   * @param whenThere - The errno when the path is there (`EISDIR` for a read of a folder).
   * @returns The failure.
   */
  private async failure_classify(target: string, whenThere: (type: 'dir' | 'file' | 'link') => VfsErrno): Promise<VfsOutcome<never>> {
    const said: VfsOutcome<never> = vfs_failFromStack('EIO');
    const entry: Result<{ type: 'dir' | 'file' | 'link'; id: number } | null> = await this.entry_find(target);
    const errno: VfsErrno = !entry.ok ? 'EIO' : entry.value === null ? 'ENOENT' : whenThere(entry.value.type);
    if (!entry.ok) errorStack.stack_pop();
    // CUBE's words describe a file it could not find; for a path that is
    // there (a folder read as a file) they would be untrue, so the errno speaks.
    const storeSpeaks: boolean = errno === 'ENOENT' || errno === 'EIO';
    return storeSpeaks && !said.ok && said.reason !== undefined ? vfs_fail(errno, said.reason) : vfs_fail(errno);
  }

  /** @inheritdoc */
  async read(target: string): Promise<VfsOutcome<string>> {
    // Read first: a file that is there costs no more than it always has.
    const content: Result<string> = await fileContent_get(target);
    if (content.ok) return vfs_ok(content.value);
    return this.failure_classify(target, (type) => (type === 'dir' ? 'EISDIR' : 'EIO'));
  }

  /**
   * Proves that nothing in CUBE holds a path: its parent was listed whole,
   * found fresh on the session's client as an act on the proof would find
   * it, and no folder, file or link there has the name (`pathHolders_answer`).
   * A listing that was refused, failed or came back short proves nothing.
   *
   * @param target - An absolute CUBE path.
   * @returns True only on that proof.
   */
  async absence_prove(target: string): Promise<boolean> {
    const mark: number = errorStack.checkpoint_mark();
    const answer: PathAnswer | null = await freshAnswer_prove(target);
    errorStack.checkpoint_drain(mark);
    return answer?.kind === 'absent';
  }

  /**
   * Proves what holds a path in CUBE (`pathHolders_answer`), fresh on the
   * session's client as the act it decides will prove it, never through the
   * memo of folder lookups: one holder and its kind, several, or nothing; a
   * look that could not be made whole is `EIO`, and a file on the way
   * `ENOTDIR`.
   *
   * @param target - An absolute CUBE path.
   * @returns The proof, or why none could be made.
   */
  async holder_prove(target: string): Promise<VfsOutcome<HolderProof>> {
    const answer: PathAnswer | null = await freshAnswer_prove(target);
    if (answer === null) return vfs_failFromStack('EIO');
    if (answer.kind === 'error') return vfs_failFromStack(answer.notDirectory ? 'ENOTDIR' : 'EIO');
    return vfs_ok(pathProof_convertToHolderProof(answer));
  }

  /** @inheritdoc */
  async readBinary(target: string): Promise<VfsOutcome<Buffer>> {
    const bytes: Result<Buffer> = await fileContent_getBinary(target);
    if (bytes.ok) return vfs_ok(bytes.value);
    return this.failure_classify(target, (type) => (type === 'dir' ? 'EISDIR' : 'EIO'));
  }

  /**
   * Writes a file whole (`file_place`): its parent proved a folder, then
   * what holds the path proved on the same client; a file there replaced,
   * or kept as it is when asked (`touch`); a folder, a link or several
   * holders refused, and nothing written.
   *
   * @param target - The file's absolute path.
   * @param content - The content.
   * @param options - What becomes of a file already there.
   * @returns Done, or why not (`ENOENT` no parent, `ENOTDIR`, `EISDIR`, `EPERM`, `EIO`).
   */
  async write(target: string, content: string | Buffer, options: WriteOptions = {}): Promise<VfsOutcome> {
    const placed: VfsOutcome<PlaceReceipt> = await file_place(target, content, { existing: options.existing ?? 'replace', parent: 'require' });
    return placed.ok ? vfs_ok(true) : placed;
  }

  /**
   * Makes one folder on proof that nothing holds the path and its parent is
   * a folder (`path_mkdir`); CUBE would answer a folder already there with
   * success, and a disk says `EEXIST`.
   *
   * @param target - The folder's absolute path.
   * @returns Done, or why not.
   */
  async mkdir(target: string): Promise<VfsOutcome> {
    return path_mkdir(target);
  }

  /**
   * Makes a folder and its missing parents in CUBE's one request, on proof
   * that nothing holds the path and no file stands on the way
   * (`path_mkdirTree`).
   *
   * @param target - The folder's absolute path.
   * @returns Done, or why not.
   */
  async mkdirTree(target: string): Promise<VfsOutcome> {
    return path_mkdirTree(target);
  }

  /**
   * Removes what a path holds, within a scope, on proof, by the holder's id
   * or address, and waits to see it gone (`path_remove`).
   *
   * @param target - The path.
   * @param scope - What the removal may take.
   * @returns Done, or why not; `EINPROGRESS` when CUBE accepted the removal
   *   and it was not seen done.
   */
  private async removal_run(target: string, scope: RemovalScope): Promise<VfsOutcome> {
    return removal_convertToOutcome(await path_remove(target, scope, this.removalWait));
  }

  /**
   * Removes a folder that is proved to be a folder, alone at its path, and
   * empty.
   *
   * CUBE's delete of a folder takes everything in it, so an answer that only
   * looks like "empty" is not enough: the proofs come from `files/proof`,
   * where a listing refused, one that could not be made, or one cut short is
   * a failure and nothing is deleted.
   *
   * One gap stays open: CUBE has no request that deletes a folder only if it
   * is empty, so a child that arrives between the proof and the delete goes
   * with the folder (docs/CUBE-gaps.adoc).
   *
   * @param target - The folder's path.
   * @returns Done, or why not: `ENOENT`, `ENOTDIR`, `ENOTEMPTY`, `EPERM`
   *   when more than one thing holds the path, `EIO` when a proof failed,
   *   `EINPROGRESS` when the removal was accepted and not seen done.
   */
  async rmdir(target: string): Promise<VfsOutcome> {
    return this.removal_run(target, 'emptyFolder');
  }

  /**
   * Moves what holds a path (`path_move`, the one layer that names a
   * move: the source and the destination proved, the final name chosen,
   * the move by id, all on one client).
   *
   * @param src - The path now.
   * @param dest - The destination.
   * @param options - mv's naming, when asked for.
   * @returns Done, or why not.
   */
  async rename(src: string, dest: string, options: RenameOptions = {}): Promise<VfsOutcome> {
    return path_move(src, dest, options);
  }

  /** @inheritdoc */
  async rm(target: string): Promise<VfsOutcome> {
    return this.removal_run(target, 'entry');
  }

  /** @inheritdoc */
  async rmTree(target: string): Promise<VfsOutcome> {
    // CUBE removes a folder with everything in it in one request.
    return this.removal_run(target, 'tree');
  }
}

/**
 * What holds a path, proved fresh on the session's client bound for it.
 *
 * @param target - An absolute CUBE path.
 * @returns The answer; null when there is no connection (the reason stacked).
 */
async function freshAnswer_prove(target: string): Promise<PathAnswer | null> {
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  return bound.ok ? pathHolders_answer(target, bound.value) : null;
}

/** A folder's three listings, each with the kind of row it holds and its word. */
type ListedKind = readonly ['dirs' | 'files' | 'links', 'dir' | 'file' | 'link', string];

/** The three listings a native folder is read by, in the order its rows are shown. */
const LISTED_KINDS: readonly ListedKind[] = [['dirs', 'dir', 'directories'], ['files', 'file', 'files'], ['links', 'link', 'links']];

/**
 * Every row the three listings gave, as listing items, each name once: a
 * folder's listing is name-unique, and CUBE's links search can return a row
 * more than once (observed on /PUBLIC).
 *
 * @param outcomes - The three listings, in {@link LISTED_KINDS}' order.
 * @returns The items.
 */
function listedRows_collect(outcomes: readonly ListingOutcome[]): VFSItem[] {
  const seen: Set<string> = new Set();
  const items: VFSItem[] = [];
  outcomes.forEach((outcome: ListingOutcome, index: number): void => {
    if (outcome.kind !== 'listing') return;
    const kind: 'dir' | 'file' | 'link' = LISTED_KINDS[index]?.[1] ?? 'file';
    for (const row of outcome.data.tableData) {
      const item: VFSItem = chrisRow_convertToItem(row, kind);
      if (seen.has(item.name)) continue;
      seen.add(item.name);
      items.push(item);
    }
  });
  return items;
}

/**
 * The listings that could not be read, named with why: refused, or cut
 * short; and, beside rows the others gave, one that could not be made.
 *
 * @param outcomes - The three listings, in {@link LISTED_KINDS}' order.
 * @param rowsRead - Whether another listing gave rows.
 * @returns Each unread listing, as `files (reason)`.
 */
function listingsUnread_name(outcomes: readonly ListingOutcome[], rowsRead: boolean): string[] {
  const unread: string[] = [];
  outcomes.forEach((outcome: ListingOutcome, index: number): void => {
    const word: string = LISTED_KINDS[index]?.[2] ?? 'entries';
    if (outcome.kind === 'refused') unread.push(`${word} (${outcome.error.message})`);
    else if (outcome.kind === 'listing' && outcome.data.incomplete !== undefined) unread.push(`${word} (${outcome.data.incomplete.reason})`);
    else if (outcome.kind === 'missing' && rowsRead) unread.push(`${word} (no listing could be made)`);
  });
  return unread;
}

/** How a listing is sorted. */
interface ListingSort {
  /** The field the rows are sorted by. */
  sort?: "name" | "size" | "date" | "owner";
  /** Whether the order is reversed. */
  reverse?: boolean;
}

/**
 * A folder's answer from its three listings: every row read, with what could
 * not be read said beside them; Err when nothing was read and something
 * failed; empty only when all three were read whole.
 *
 * @param target - The folder's path, for the words.
 * @param outcomes - The three listings, in {@link LISTED_KINDS}' order.
 * @param options - Sorting parameters.
 * @returns The answer; null when a listing could not be made and none failed (only a proof settles it).
 */
function listedOutcomes_answer(target: string, outcomes: readonly ListingOutcome[], options?: ListingSort): Result<VFSItem[]> | null {
  const items: VFSItem[] = listedRows_collect(outcomes);
  const unread: string[] = listingsUnread_name(outcomes, items.length > 0);
  if (items.length > 0) {
    if (unread.length > 0) errorStack.stack_push('error', `Cannot fully list ${target}: could not read ${unread.join(', ')}`);
    return Ok(vfsItems_sort(items, options?.sort, options?.reverse));
  }
  if (unread.length > 0) {
    errorStack.stack_push('error', `Cannot list ${target}: could not read ${unread.join(', ')}`);
    return Err();
  }
  return outcomes.every((outcome: ListingOutcome): boolean => outcome.kind !== 'missing') ? Ok([]) : null;
}

/**
 * Lists a folder opened fresh, by its id: each of its three listings read
 * whole and asked, whatever another answered. One refused, or cut short by
 * the server's own count, is said beside the rows the others gave; rows are
 * never shown as the whole folder when they are not.
 *
 * @param target - The folder's path, for the words.
 * @param folder - The folder, opened fresh.
 * @param options - Sorting parameters.
 * @returns The rows (what was not read stacked); Err when none were read and a listing failed.
 */
async function folderOpened_list(target: string, folder: FreshFolder, options?: ListingSort): Promise<Result<VFSItem[]>> {
  const outcomes: ListingOutcome[] = [];
  for (const [asset] of LISTED_KINDS) {
    try {
      outcomes.push({ kind: "listing", data: await folder.listing_readWhole(asset) });
    } catch (error: unknown) {
      outcomes.push({ kind: "refused", error: error instanceof Error ? error : new Error(String(error)) });
    }
  }
  return listedOutcomes_answer(`${target} (the folder is there)`, outcomes, options) ?? Ok([]);
}

/**
 * Settles a path no listing could be made for, fresh on the session's
 * client: the folder is opened first (a folder there is listed by its id,
 * whatever the memo of lookups said), and only when none is found is its
 * parent asked, through the whole proof of the path (CUBE's search can hide
 * a shared folder its parent's listing shows). Only an absence proved there
 * is "No such file or directory". Never through a cached listing or the
 * memo of lookups.
 *
 * @param target - The path.
 * @param options - Sorting parameters, for a folder found.
 * @returns The rows of a folder found; else Err, the reason stacked.
 */
async function folderUnlisted_settle(target: string, options?: ListingSort): Promise<Result<VFSItem[]>> {
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (!bound.ok) {
    errorStack.stack_push('error', `Cannot list ${target}: there is no connection to CUBE`);
    return Err();
  }
  const opened: FolderOpening = await bound.value.folder_openFresh(target);
  if (opened.kind === 'found') return folderOpened_list(target, opened.folder, options);
  if (opened.kind === 'refused') {
    errorStack.stack_push('error', `Cannot list ${target}: ${opened.reason}`);
    return Err();
  }
  const answer: PathAnswer = await pathHolders_answer(target, bound.value);
  if (answer.kind === 'error') return Err();
  const folder: boolean = (answer.kind === 'held' && answer.holder.kind === 'dir') || (answer.kind === 'ambiguous' && answer.holders.some((holder: PathHolderRecord): boolean => holder.kind === 'dir'));
  const why: string = answer.kind === 'absent' ? await absence_explain(target, bound.value)
    : folder ? 'its parent lists a folder there, and CUBE would not open it' : 'Not a directory';
  errorStack.stack_push('error', `Cannot list ${target}: ${why}`);
  return Err();
}

/**
 * Why a path CUBE shows nothing at is empty-handed: under a feed CUBE shows
 * this identity but whose folder it refuses (a share that granted the feed
 * and not its files), it is a refusal, said as one; anything else is
 * absent. CUBE's folder search hides a refused folder, so only the feed's
 * own folder address tells the two apart, and it is asked only here.
 *
 * @param target - The path that would not list.
 * @param client - The session's client, the one the listing was asked on.
 * @returns The words.
 */
async function absence_explain(target: string, client: HolderClient): Promise<string> {
  const refused: FeedShareRefusal | null = await client.feedFolder_refusal(target);
  return refused === null ? 'No such file or directory' : feedShareRefusal_say(refused);
}
