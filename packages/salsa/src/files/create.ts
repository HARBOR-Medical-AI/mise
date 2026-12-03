/**
 * @file Making what is not there yet, on proof that nothing holds its name.
 *
 * A folder is made, and a file is stored, only once a whole proof of the
 * path says nothing holds it (`pathHolders_answer`, made fresh on the one
 * client the act is bound to). A proof that could not be made is never
 * read as a free name. A file already there is replaced, kept, or refused,
 * as the caller asked (`file_store` of `./replace.js`), and a folder or
 * several holders at the name refuse the write.
 *
 * CUBE makes a folder's missing parents with it, in one request; before it
 * is asked, every folder on the way is proved, up to the root: each missing
 * one absent, and every one that is there exactly one folder, the parent
 * already there included. A folder already there is taken as one (by
 * `files_mkdir`, as a placed write's parent, as `mkdir`'s parent) only on
 * the same proof of the way above it. A file met on the way is `ENOTDIR`; a folder and
 * a file (or two of either) sharing a name on the way is `EPERM`, and
 * nothing is made. A path already held is `EEXIST`, carrying what the proof
 * found there (`vfs_failHeld`). A post whose answer said nothing, with a
 * folder found there after, is a folder there whose maker is not known:
 * the act succeeds and says so (a warning), never claiming it made it.
 *
 * Key components:
 * - files_mkdir: make a folder (and its parents) unless something else holds it.
 * - files_create: store content at a path nothing holds (create-only).
 * - files_touch: make a file, or leave one already there as it is; with content, write it.
 * - file_place: store content with its parent proved (made, when asked), a file there replaced, kept or refused.
 * - path_mkdir / path_mkdirTree: the native mount's `mkdir` and `mkdir -p`.
 *
 * Typical usage:
 * ```ts
 * const made: boolean = await files_mkdir('/home/ada/new/deeper');
 * const placed: VfsOutcome<PlaceReceipt> = await file_place('/home/ada/out/q.csv', new Blob([csv]), { existing: 'refuse', parent: 'make' });
 * ```
 *
 * Dependencies: the proofs of `./proof.js` and `./move.js`, the proved
 * write of `./replace.js`, and cumin's `chrisIO` (the session's client,
 * bound as a `HolderClient`: a folder made, an upload). Paths are absolute
 * CUBE paths; one written without its leading slash is read from the root.
 *
 * @module
 */

import * as path from 'path';

import { chrisIO, errorStack, type FolderPosted, type HolderClient, type Result, type StackMessage } from '@fnndsc/cumin';
import { vfs_fail, vfs_failFromStack, vfs_failHeld, vfs_ok, vfs_okPresent, vfsOutcome_convertFromResult, vfsOutcome_convertToResult, type VfsErrno, type VfsOutcome } from '@fnndsc/fond';

import { parentFolder_prove } from './move.js';
import { holders_describe, pathHolders_answer, pathProof_convertToHolderProof, type AmbiguousProof, type HeldProof, type PathAnswer, type ProofFailure } from './proof.js';
import { file_store, file_write, type FileAtPath, type StoreDone } from './replace.js';

/**
 * What a placed write came to: what became of the file, and the folder made
 * for it, when one was.
 *
 * @example
 * ```ts
 * const receipt: PlaceReceipt = { done: 'created', created: '/home/ada/out' };
 * ```
 */
export interface PlaceReceipt {
  /** What became of the file. */
  readonly done: StoreDone;
  /** The parent folder made for it; null when it was there already. */
  readonly created: string | null;
}

/**
 * How {@link file_place} treats what is at the path and above it.
 *
 * @example
 * ```ts
 * const options: PlaceOptions = { existing: 'replace', parent: 'require' };
 * ```
 */
export interface PlaceOptions {
  /** What becomes of a file already at the path. */
  readonly existing: FileAtPath;
  /** `require` a parent folder that is there (`ENOENT` otherwise), or `make` it when nothing holds it. */
  readonly parent: 'require' | 'make';
}

/**
 * The session's client, bound for one act.
 *
 * @param target - The path, for the words.
 * @returns The binding, or null (the reason stacked).
 */
async function actClient_bind(target: string): Promise<HolderClient | null> {
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (bound.ok) return bound.value;
  errorStack.stack_push('error', `Could not make ${target}: there is no connection to CUBE. Nothing was made.`);
  return null;
}

/**
 * The failure a proof met, as an outcome.
 *
 * @param answer - The failed proof.
 * @returns `ENOTDIR` for a file on the way, `EIO` otherwise, with the stacked reason.
 */
function proofFailure_outcome(answer: ProofFailure): VfsOutcome<never> {
  return vfs_failFromStack(answer.notDirectory ? 'ENOTDIR' : 'EIO');
}

/**
 * Says a folder post that came to a folder there whose maker is not known:
 * CUBE's answer said nothing, so this act may have made it or found it.
 *
 * @param target - The folder.
 * @param posted - What the post came to.
 */
function folderPosted_say(target: string, posted: FolderPosted): void {
  if (posted !== 'present') return;
  errorStack.stack_push('warning', `${target} is there now, but CUBE did not answer the request to make it: whether this made it or found it there is not known`);
}

/**
 * Asks CUBE to make a folder proved free, on the act's client.
 *
 * @param acts - The client the act is bound to.
 * @param target - The folder.
 * @returns Done: made, or there with its maker unknown (`present`, and
 *   said); or why not (`EEXIST` CUBE said it was there already, `EIO`).
 */
async function folderProved_post(acts: HolderClient, target: string): Promise<VfsOutcome> {
  const made: VfsOutcome<FolderPosted> = vfsOutcome_convertFromResult(await acts.folder_create(target), 'EIO');
  if (!made.ok) return made;
  if (made.value === 'existed') return vfs_fail('EEXIST');
  folderPosted_say(target, made.value);
  return made.value === 'present' ? vfs_okPresent(true) : vfs_ok(true);
}

/**
 * Makes one folder, its parent a folder that is there (`mkdir`): on proof
 * that nothing holds the path, and that its parent is a folder.
 *
 * @param target - The folder's absolute path.
 * @returns Done (`present` when CUBE did not answer and the folder is
 *   there, its maker unknown), or why not (`EEXIST` anything there,
 *   `ENOENT` no parent, `ENOTDIR` a file on the way, `EPERM`, `EIO`).
 *
 * @example
 * ```ts
 * const made: VfsOutcome = await path_mkdir('/home/ada/new');
 * ```
 */
export async function path_mkdir(target: string): Promise<VfsOutcome> {
  const acts: HolderClient | null = await actClient_bind(target);
  if (acts === null) return vfs_failFromStack('EIO');
  const there: PathAnswer = await pathHolders_answer(target, acts);
  if (there.kind === 'error') return proofFailure_outcome(there);
  if (there.kind !== 'absent') return vfs_fail('EEXIST');
  const parent: VfsOutcome = await parentFolder_prove(acts, target);
  if (!parent.ok) return parent;
  const way: VfsOutcome = await treeWay_prove(acts, target);
  if (!way.ok) return way;
  return folderProved_post(acts, target);
}

/**
 * Every folder on the way to a folder a tree is made at, proved on the
 * act's client, from its parent up to the root: each missing one absent,
 * and each one there exactly one folder (the first found, the parent
 * included, does not end the walk: twins further up refuse it too).
 *
 * @param acts - The client the act is bound to.
 * @param target - The folder to be made.
 * @returns Done, or why not (`ENOTDIR` a file or a link on the way, `EPERM`
 *   several holders sharing a name on the way, `EIO` a proof not made, or
 *   one that finds nothing above a folder it found).
 */
async function treeWay_prove(acts: HolderClient, target: string): Promise<VfsOutcome> {
  let found: boolean = false;
  for (let at: string = path.posix.dirname(target); at !== '/'; at = path.posix.dirname(at)) {
    const above: PathAnswer = await pathHolders_answer(at, acts);
    if (above.kind === 'error') return proofFailure_outcome(above);
    if (above.kind === 'absent') {
      if (found) return vfs_fail('EIO', `Cannot check the way to ${target}: nothing holds ${at}, above a folder found there`);
      continue;
    }
    if (above.kind === 'ambiguous') return vfs_fail('EPERM', `${holders_describe(above.holders)} share ${at}, and no folder is made under it`);
    if (above.holder.kind !== 'dir') return vfs_fail('ENOTDIR', `Not a directory: a ${above.holder.kind} holds ${at}, where a folder is needed`);
    found = true;
  }
  return vfs_ok(true);
}

/**
 * Makes a folder and its missing parents (`mkdir -p`), in CUBE's one
 * request: on proof that nothing holds the path, and that every folder on
 * the way is one folder or proved absent ({@link treeWay_prove}). A path
 * already held is said only once the way to it is proved too, since `-p`
 * takes a folder there as done.
 *
 * @param target - The folder's absolute path.
 * @returns Done (`present` when CUBE did not answer and the folder is
 *   there, its maker unknown), or why not (`EEXIST` anything there,
 *   carrying what holds it, null when CUBE said a folder arrived; `ENOTDIR`
 *   a file on the way, `EPERM` twins on the way, `EIO`).
 *
 * @example
 * ```ts
 * const made: VfsOutcome = await path_mkdirTree('/home/ada/new/deeper/still');
 * ```
 */
export async function path_mkdirTree(target: string): Promise<VfsOutcome> {
  const acts: HolderClient | null = await actClient_bind(target);
  if (acts === null) return vfs_failFromStack('EIO');
  const there: PathAnswer = await pathHolders_answer(target, acts);
  if (there.kind === 'error') return proofFailure_outcome(there);
  const way: VfsOutcome = await treeWay_prove(acts, target);
  if (!way.ok) return way;
  if (there.kind !== 'absent') return vfs_failHeld(pathProof_convertToHolderProof(there));
  const made: VfsOutcome = await folderProved_post(acts, target);
  return !made.ok && made.errno === 'EEXIST' ? vfs_failHeld(null) : made;
}

/**
 * Makes a folder at a path, and its missing parents, unless something other
 * than a folder holds it: a folder already there is a success, as CUBE
 * calls it; a file or a link there, several holders, a file above it, a
 * name on the way that several things share, or a path that could not be
 * proved is not, and nothing is made.
 *
 * @param folderPath - The folder's CUBE path.
 * @returns True when a folder is at the path; false otherwise, with the
 *   reason on the error stack.
 *
 * @example
 * ```ts
 * const made: boolean = await files_mkdir('/home/ada/new');
 * ```
 */
export async function files_mkdir(folderPath: string): Promise<boolean> {
  const target: string = path.posix.resolve('/', folderPath);
  const acts: HolderClient | null = await actClient_bind(target);
  if (acts === null) return false;
  const there: PathAnswer = await pathHolders_answer(target, acts);
  if (there.kind === 'error') {
    if (there.notDirectory) errorStack.stack_push('error', `Not a directory: a file holds a folder above ${target}`);
    return false;
  }
  const folder: boolean = there.kind === 'held' && there.holder.kind === 'dir';
  if (!folder && there.kind !== 'absent') {
    pathHeld_say(there, target);
    return false;
  }
  // A folder already there is one only on a way proved whole, as a folder made would be.
  const way: VfsOutcome = await treeWay_prove(acts, target);
  if (!way.ok) {
    if (way.reason !== undefined) errorStack.stack_push('error', way.reason);
    return false;
  }
  if (folder) return true;
  const made: Result<FolderPosted> = await acts.folder_create(target);
  if (made.ok) folderPosted_say(target, made.value);
  return made.ok;
}

/**
 * Says what already holds a path a folder was asked at: one holder, or
 * several (twins).
 *
 * @param there - The path's proof: held by something, or by several.
 * @param target - The path.
 */
function pathHeld_say(there: HeldProof | AmbiguousProof, target: string): void {
  const what: string = there.kind === 'held' ? `a ${there.holder.kind}` : holders_describe(there.holders);
  errorStack.stack_push('error', `File exists: ${what} already ${there.kind === 'held' ? 'holds' : 'hold'} ${target}`);
}

/**
 * Content as the Blob an upload takes.
 *
 * @param content - Text, bytes, or a Blob already.
 * @returns The same content as a Blob.
 */
function content_convertToBlob(content: string | Buffer | Blob): Blob {
  if (typeof content === 'string') return new Blob([content]);
  if (Buffer.isBuffer(content)) return new Blob([new Uint8Array(content)]);
  return content;
}

/**
 * Stores content at a path nothing holds, create-only: a file already
 * there, a folder, several holders, or a path that could not be proved
 * free, and nothing is written.
 *
 * @param content - The content (text, bytes, or a Blob).
 * @param pathStr - The file's CUBE path.
 * @returns True when the path holds the content; false otherwise, with the
 *   reason on the error stack.
 *
 * @example
 * ```ts
 * const created: boolean = await files_create('hello', '/home/ada/hello.txt');
 * ```
 */
export async function files_create(content: string | Buffer | Blob, pathStr: string): Promise<boolean> {
  const target: string = path.posix.resolve('/', pathStr);
  const acts: HolderClient | null = await actClient_bind(target);
  if (acts === null) return false;
  return (await file_store(acts, target, content_convertToBlob(content), 'refuse')).ok;
}

/**
 * Makes a file (`touch`): a file already at the path is left as it is,
 * and a missing one is made empty. With content, the file is written whole
 * ({@link file_write}): made, or its content replaced. A folder, a link or
 * several holders at the path, or a path that could not be proved, and
 * nothing is written. A projection's file (a feed's note under /proc) is
 * written through the projection that owns it, and takes text.
 *
 * @param written - The CUBE path; one written without its leading slash is
 *   read from the root.
 * @param content - The content to write, when there is any.
 * @returns True when done; false otherwise, with the reason on the error stack.
 *
 * @example
 * ```ts
 * const touched: boolean = await files_touch('/home/ada/notes.txt');
 * ```
 */
export async function files_touch(written: string, content?: string | Buffer | Blob): Promise<boolean> {
  // One name, from the root, for every question asked of the path: whether
  // a projection owns it, what holds it, and where the bytes go.
  const target: string = path.posix.resolve('/', written);
  const { vfsDispatcher } = await import('../vfs/dispatcher.js');
  if (vfsDispatcher.path_isVirtual(target)) {
    if (typeof content !== 'string') {
      errorStack.stack_push('error', `touch: ${target}: a projected file takes text (--withContents)`);
      return false;
    }
    return vfsOutcome_convertToResult(await vfsDispatcher.write(target, content), 'write', target).ok;
  }
  if (content !== undefined) return file_write(target, content_convertToBlob(content));
  const acts: HolderClient | null = await actClient_bind(target);
  if (acts === null) return false;
  return (await file_store(acts, target, new Blob(['']), 'keep')).ok;
}

/**
 * A write's failure, its reason the newest error it left (taken off the
 * stack), every other message it left kept there.
 *
 * @param mark - The stack's mark from before the write.
 * @param errno - Why, as an errno.
 * @returns The outcome.
 */
function writeFailure_take(mark: number, errno: VfsErrno): VfsOutcome<never> {
  const left: StackMessage[] = errorStack.checkpoint_drain(mark);
  const newest: number = left.map((message: StackMessage): string => message.type).lastIndexOf('error');
  errorStack.stack_restore(left.filter((_message: StackMessage, index: number): boolean => index !== newest));
  const reason: StackMessage | undefined = newest < 0 ? undefined : left[newest];
  return reason === undefined ? vfs_fail(errno) : vfs_fail(errno, reason.message.replace(/^\[[^\]]*\]\s*\|\s*/, ''));
}

/**
 * Whether a file's parent is a folder, proved; made when asked and nothing
 * holds it, every folder on the way proved first ({@link treeWay_prove}).
 *
 * @param acts - The client the write is bound to.
 * @param target - The file's path.
 * @param parent - `require` a folder there, or `make` one.
 * @returns The folder made (null when it was there); or why not.
 */
async function placeParent_settle(acts: HolderClient, target: string, parent: 'require' | 'make'): Promise<VfsOutcome<string | null>> {
  const folder: string = path.posix.dirname(target);
  const above: PathAnswer = await pathHolders_answer(folder, acts);
  if (above.kind === 'error') return proofFailure_outcome(above);
  if (above.kind === 'ambiguous') return vfs_fail('EPERM', `${holders_describe(above.holders)} share ${folder}, and nothing is written into it`);
  if (above.kind === 'held' && above.holder.kind !== 'dir') return vfs_fail('ENOTDIR');
  if (above.kind === 'absent' && parent === 'require') return vfs_fail('ENOENT');
  // A parent already there is written into only on a way proved whole, as one made would be.
  const way: VfsOutcome = await treeWay_prove(acts, folder);
  if (!way.ok) return way;
  if (above.kind === 'held') return vfs_ok(null);
  const made: VfsOutcome<FolderPosted> = vfsOutcome_convertFromResult(await acts.folder_create(folder), 'EIO');
  if (!made.ok) return made;
  folderPosted_say(folder, made.value);
  return vfs_ok(made.value === 'made' ? folder : null);
}

/**
 * Stores content at a path, its parent proved a folder first (or made, when
 * asked and nothing holds it), and a file already at the path replaced,
 * kept or refused, as asked. Every proof and act goes to one client, the
 * session's when the write began.
 *
 * @param written - The CUBE path; one written without its leading slash is read from the root.
 * @param content - The content.
 * @param options - What becomes of a file there, and of a missing parent.
 * @returns What was done and the folder made, or why not (`ENOENT` no
 *   parent, `ENOTDIR`, `EEXIST` a file refused, `EISDIR`, `EPERM`, `EIO`),
 *   the write's own reason when it gave one.
 *
 * @example
 * ```ts
 * const placed: VfsOutcome<PlaceReceipt> = await file_place('/home/ada/out/q.csv', new Blob([csv]), { existing: 'refuse', parent: 'make' });
 * ```
 */
export async function file_place(written: string, content: string | Buffer | Blob, options: PlaceOptions): Promise<VfsOutcome<PlaceReceipt>> {
  const target: string = path.posix.resolve('/', written);
  const acts: HolderClient | null = await actClient_bind(target);
  if (acts === null) return vfs_failFromStack('EIO');
  const parent: VfsOutcome<string | null> = await placeParent_settle(acts, target, options.parent);
  if (!parent.ok) return parent;
  const mark: number = errorStack.checkpoint_mark();
  const stored: VfsOutcome<StoreDone> = await file_store(acts, target, content_convertToBlob(content), options.existing);
  if (!stored.ok) return writeFailure_take(mark, stored.errno);
  return vfs_ok({ done: stored.value, created: parent.value });
}
