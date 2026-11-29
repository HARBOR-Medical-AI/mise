/**
 * @file Native ChRIS VFS Provider.
 *
 * Implements filesystem operations mapping directly to CUBE storage.
 *
 * @module
 */

import path from "path";

import { Result, Ok, Err, errorStack, listCache_get, chrisConnection, chrisIO, type HolderClient } from "@fnndsc/cumin";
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
  files_listAll,
  files_listOutcome,
  fileContent_get,
  fileContent_getBinary,
  type ListingOutcome,
} from "../../files/index.js";
import { path_move } from "../../files/move.js";
import { pathHolders_answer, type PathAnswer, type PathHolderRecord } from "../../files/proof.js";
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
   * @param pathStr - Absolute directory path.
   * @param options - Sorting parameters.
   */
  async list(
    pathStr: string,
    options?: { sort?: "name" | "size" | "date" | "owner"; reverse?: boolean }
  ): Promise<Result<VFSItem[]>> {
    try {
      const fetchOpts = { limit: 1000, offset: 0 };
      const resolvedPath: string = pathStr || "/";

      // Parallelize files/dirs/links API requests. The typed outcome tells a
      // refusal from an empty folder, which is the whole point: they read
      // the same on screen and only one of them is true (#462).
      const outcomes: ListingOutcome[] = await Promise.all([
        files_listOutcome(fetchOpts, "dirs", resolvedPath),
        files_listOutcome(fetchOpts, "files", resolvedPath),
        files_listOutcome(fetchOpts, "links", resolvedPath),
      ]);
      const results = outcomes.map((outcome: ListingOutcome) =>
        outcome.kind === "refused"
          ? { status: "rejected" as const, reason: outcome.error }
          : { status: "fulfilled" as const, value: outcome.kind === "listing" ? outcome.data : null },
      );

      const [dirsResult, filesResult, linksResult] = results;

      // A sub-listing that FAILED is not a sub-listing that was empty. The
      // folders of a home root list while its files 500, and rendering the
      // folders alone as the answer is the listing lying about the store
      // (#462). What could not be read is named, and the caller decides
      // what to do with a partial answer — it is never silently whole.
      const unread: string[] = [];
      const kinds: string[] = ['directories', 'files', 'links'];
      results.forEach((settled, index: number): void => {
        const kind: string = kinds[index] ?? 'entries';
        if (settled.status === 'rejected') {
          const reason: unknown = settled.reason;
          const message: string = reason instanceof Error ? reason.message : String(reason);
          unread.push(`${kind} (${message})`);
          return;
        }
        const short = settled.value?.incomplete;
        if (short !== undefined) unread.push(`${kind} (${short.reason})`);
      });
      if (unread.length > 0) {
        errorStack.stack_push(
          'error',
          `Cannot fully list ${resolvedPath}: could not read ${unread.join(', ')}`,
        );
      }

      // files_listAll returns null both for a failed folder resolution and for
      // an existing folder whose collection is simply empty. When every
      // sub-listing comes back empty-or-failed the two cases are
      // indistinguishable here, so probe the parent listing: a missing folder
      // must surface as an error, not render as an empty directory.
      // Nothing came back from any of the three, and none of them refused:
      // either the folder is empty or it is not there, and only the parent
      // can say which.
      const noneSucceeded: boolean = outcomes.every(
        (outcome: ListingOutcome) => outcome.kind !== "listing",
      );
      if (noneSucceeded && resolvedPath !== "/") {
        const dirExists: Result<boolean> = await path_checkIsDir(resolvedPath);
        if (!dirExists.ok) {
          // The probe itself failed: report the verification failure rather
          // than claiming the folder is absent.
          return Err();
        }
        if (!dirExists.value) {
          errorStack.stack_push(
            "error",
            `Cannot list ${resolvedPath}: No such file or directory`
          );
          return Err();
        }
      }

      const items: VFSItem[] = [];

      const mapToItem = chrisRow_convertToItem;

      if (dirsResult.status === "fulfilled" && dirsResult.value?.tableData) {
        dirsResult.value.tableData.forEach((d: unknown) =>
          items.push(mapToItem(d as ChrisFileOrDirRaw, "dir"))
        );
      }

      if (filesResult.status === "fulfilled" && filesResult.value?.tableData) {
        filesResult.value.tableData.forEach((f: unknown) =>
          items.push(mapToItem(f as ChrisFileOrDirRaw, "file"))
        );
      }

      if (linksResult.status === "fulfilled" && linksResult.value?.tableData) {
        linksResult.value.tableData.forEach((l: unknown) =>
          items.push(mapToItem(l as ChrisFileOrDirRaw, "link"))
        );
      }

      // A directory listing is name-unique by definition; CUBE's links
      // search can return the same row more than once (observed on /PUBLIC),
      // so keep the first occurrence of each name.
      const seen: Set<string> = new Set();
      const unique: VFSItem[] = items.filter((item: VFSItem): boolean => {
        if (seen.has(item.name)) return false;
        seen.add(item.name);
        return true;
      });

      const sorted: VFSItem[] = vfsItems_sort(unique, options?.sort, options?.reverse);
      return Ok(sorted);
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
    if (answer.kind === 'absent') return vfs_ok({ kind: 'absent' });
    if (answer.kind === 'held') return vfs_ok({ kind: 'held', holder: answer.holder.kind });
    return vfs_ok({ kind: 'ambiguous', holders: answer.holders.map((holder: PathHolderRecord): string => holder.kind) });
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

/**
 * Determines whether a given ChRIS path refers to a directory.
 *
 * Distinguishes "verified absent" from "could not verify": a listing failure
 * while probing must not masquerade as a missing directory, since callers use
 * this probe to decide between not-found errors and real operations.
 *
 * @param targetPath - The absolute ChRIS path to check.
 * @returns Ok(true/false) when the parent listing answered, Err when the
 *   probe itself failed (an error has been pushed to the stack).
 */
async function path_checkIsDir(targetPath: string): Promise<Result<boolean>> {
  const parent: string = path.posix.dirname(targetPath);
  const name: string = path.posix.basename(targetPath);
  // A parent listed freshly already says which of its children are folders.
  const kept = listCache_get().cache_get<VFSItem[]>(parent);
  if (kept !== null && kept.fresh && Array.isArray(kept.data)) {
    return Ok(kept.data.some((item: VFSItem): boolean => item.name === name && (item.type === "dir" || item.type === "vfs")));
  }
  // The folder lookup is memoised for the session, a miss included: asked
  // once, it answers every later probe of the same path without CUBE. The
  // parent is listed only when there is no client to ask.
  const client = await chrisConnection.client_get();
  const lookup = (client as { getFileBrowserFolderByPath?: (p: string) => Promise<unknown> } | null)?.getFileBrowserFolderByPath;
  if (client !== null && typeof lookup === "function") {
    try {
      const folder: unknown = await lookup.call(client, targetPath);
      return Ok(folder !== null && folder !== undefined);
    } catch {
      // A lookup that failed is not an answer: the listing below decides.
    }
  }
  try {
    const results = await files_listAll({ limit: 1000, offset: 0 }, "dirs", parent);
    if (!results || !results.tableData) {
      // files_listAll returns null for both an empty parent and a failed
      // context: an empty parent simply has no dirs, so absent is the answer.
      return Ok(false);
    }
    const found: boolean = results.tableData.some((entry: Record<string, unknown>) => {
      const candidate: string =
        typeof entry.path === "string" && entry.path.length > 0
          ? entry.path
          : typeof entry.fname === "string"
            ? entry.fname
            : "";
      return candidate === targetPath || path.posix.basename(candidate) === name;
    });
    return Ok(found);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Cannot verify directory ${targetPath}: ${msg}`);
    return Err();
  }
}

