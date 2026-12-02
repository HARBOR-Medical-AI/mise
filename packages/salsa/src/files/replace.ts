/**
 * @file Replacing a file's content without losing the old content on the way.
 *
 * CUBE's upload does not replace: uploaded over a held path, the bytes land
 * under another name, or the old content stays. So a rewrite used to remove
 * the old file and then create the new one, two requests, and a failure of
 * the second left nothing at the name. Here the old content stays
 * recoverable until the new content is verified at the name:
 *
 * 1. The new content is uploaded beside the old, under a staging name.
 * 2. The old file is moved aside, not deleted.
 * 3. The new file is moved onto the name.
 * 4. The old file is deleted.
 *
 * Every step acts on a file by its id, never on "whatever is at this path",
 * and only after CUBE has said the id is at the path it is taken to be at.
 * A move's reply can be lost though the move happened, so after an error
 * the store is asked where the file is before anything is undone; a move
 * or a look that throws is read the same way, never as a failure that
 * skips the words naming where each copy is. And one
 * rule covers every branch: nothing is moved or deleted unless both its id
 * and its place are known. When either is uncertain, the copies stay and
 * the error names their paths.
 *
 * A write is bound to one client, the session's when it began: every
 * proof, the upload, each move, each lookup and each cleanup go to it, and
 * before each request that changes anything it is asked to be still the
 * session's. A connection that changed stops the write where it is: what
 * was not yet done is not asked, nothing is undone on the new connection,
 * and the error names where each copy is.
 *
 * Key components:
 * - file_write: write content to a path on proof of what holds it.
 * - fileWrite_bind: the client a write is bound to when what it saves is read.
 * - file_store: the same on a bound client, a file already there replaced, kept or refused.
 * - file_createProved: store content at a path proved free, create-only.
 * - file_replace: put new content at a path that holds a file.
 *
 * Typical usage:
 * ```ts
 * const written: boolean = await file_write('/home/ada/notes.txt', new Blob(['new']));
 * ```
 *
 * Dependencies: cumin's `chrisIO` (the session's client, bound as a
 * `HolderClient`: an upload that answers what was stored, a move and a
 * delete by id, a lookup of a file's place by id, the parent of a proof
 * found fresh) and the strict lookup of `./proof.js`. CUBE has no move that refuses a held destination,
 * so the check and the move are two requests and a file can arrive between
 * them (docs/CUBE-gaps.adoc). Paths are absolute CUBE paths.
 *
 * @module
 */

import { randomBytes } from 'crypto';
import * as path from 'path';

import { chrisIO, Err, errorStack, type DeleteAnswer, type HolderClient, type Result, type UploadReceipt } from '@fnndsc/cumin';
import { vfs_fail, vfs_ok, type VfsErrno, type VfsOutcome } from '@fnndsc/fond';

import { holders_describe, pathHolders_answer, pathHolders_prove, type PathAnswer, type PathHolderRecord, type PathProof } from './proof.js';

/** Random bytes in a staging name: enough that two saves of one file do not meet. */
const STAGING_BYTES: number = 4;

/** What became of a file that was to be moved. */
type Place =
  /** Seen at the path it was to go to: the move happened. */
  | 'destination'
  /** A move was asked for, and the file is seen where it was: it did not happen. */
  | 'origin'
  /** No move was asked for: the destination is held, or could not be proved free. The file was seen where it was just before. */
  | 'blocked'
  /** No move was asked for: the connection to CUBE changed since the write began. The file was seen where it was just before. */
  | 'stopped'
  /** Not where it was expected before the move, or neither place after it, or CUBE would not say. */
  | 'unknown';

/**
 * Whether a path is proved to hold nothing, on the write's client. A proof
 * that throws proves nothing (its reason stacked), never a failure that
 * skips the words naming where each copy is.
 *
 * @param acts - The client the write is bound to.
 * @param target - The absolute CUBE path.
 * @returns True only on proof of absence; false when something holds it or
 *   the proof failed (its reason is then on the error stack).
 */
async function path_proveIsFree(acts: HolderClient, target: string): Promise<boolean> {
  try {
    const proof: Result<PathProof> = await pathHolders_prove(target, acts);
    return proof.ok && proof.value.kind === 'absent';
  } catch (error: unknown) {
    errorStack.stack_push('error', `Whether ${target} is free could not be asked: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/**
 * Whether CUBE says a file is at a path, asked by the file's id.
 *
 * @param acts - The client the write is bound to.
 * @param fileId - The file.
 * @param expected - The path it is taken to be at.
 * @returns True only when CUBE answered and named that path.
 */
async function file_isAt(acts: HolderClient, fileId: number, expected: string): Promise<boolean> {
  const where: Result<string | null> = await filePlace_ask(acts, fileId);
  return where.ok && where.value === expected;
}

/**
 * Where CUBE says a file is, asked by its id. A lookup that throws is an
 * answer not had (its reason stacked), never a failure that skips the words
 * naming where each copy is.
 *
 * @param acts - The client the write is bound to.
 * @param fileId - The file.
 * @returns Its path, null when CUBE has no such file; Err when CUBE did not say.
 */
async function filePlace_ask(acts: HolderClient, fileId: number): Promise<Result<string | null>> {
  try {
    return await acts.file_locate(fileId);
  } catch (error: unknown) {
    errorStack.stack_push('error', `Where file ID ${String(fileId)} is could not be asked: ${error instanceof Error ? error.message : String(error)}`);
    return Err<string | null>();
  }
}

/** What a write says when its connection to CUBE changed under it. */
const CONNECTION_CHANGED: string = 'the connection to CUBE changed after the write began';

/**
 * Moves a file by id onto a path proved free, and says what became of it.
 *
 * Before anything is asked of CUBE the file is located: an id is only
 * moved from the path it is taken to be at, since another writer may have
 * moved it since. Then the destination is proved absent; held, or not
 * provable, no move is asked for. A move that errors is not taken for a
 * move that did not happen: the file is located again, and so is one that
 * reported success, since "moved" is only true once the file is seen at the
 * path.
 *
 * @param acts - The client the write is bound to.
 * @param fileId - The file to move.
 * @param origin - Where it is taken to be now.
 * @param destination - Where it is to go.
 * @returns What became of it; see {@link Place}.
 */
async function file_moveProved(acts: HolderClient, fileId: number, origin: string, destination: string): Promise<Place> {
  if (!await file_isAt(acts, fileId, origin)) return 'unknown';
  if (!await path_proveIsFree(acts, destination)) {
    errorStack.stack_push('error', `${destination} is held, or could not be checked: nothing was moved onto it`);
    return 'blocked';
  }
  if (!await acts.current_is()) return 'stopped';
  // cumin may ask again before a second request (an older CUBE's field).
  // What that second look found is kept: a stop there is this move's
  // answer, and is not to be read afterwards as "asked for, did not happen".
  let stopped: Place | null = null;
  const recheck = async (): Promise<boolean> => {
    if (!await file_isAt(acts, fileId, origin)) stopped = 'unknown';
    else if (!await path_proveIsFree(acts, destination)) stopped = 'blocked';
    return stopped === null;
  };
  try {
    await acts.file_moveById(fileId, destination, recheck);
  } catch (error: unknown) {
    // A move that threw may still have happened: where the file is decides.
    errorStack.stack_push('error', `The move of ${origin} to ${destination} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (stopped !== null) {
    errorStack.stack_push('error', `${destination} could not be shown free a second time, or the file was no longer at ${origin}: the move was not asked for again`);
    return stopped;
  }
  const where: Result<string | null> = await filePlace_ask(acts, fileId);
  if (!where.ok) return 'unknown';
  if (where.value === destination) return 'destination';
  if (where.value === origin) return 'origin';
  return 'unknown';
}

/**
 * Removes a staged or set-aside file, once CUBE says it is where it was put.
 *
 * An id is only deleted at the path it is taken to be at. A file that
 * another writer has moved since is theirs now, and one CUBE will not
 * locate is not known to be ours to remove. Nothing is removed once the
 * connection to CUBE has changed. A removal that throws is one not
 * confirmed: what came before it stands, and the warning names the path.
 *
 * @param acts - The client the write is bound to.
 * @param fileId - The file.
 * @param where - The path it was put at.
 * @param what - What it is, in the warning's words.
 * @returns Nothing: a file that is not removed leaves a warning naming the
 *   path, and whatever error came before it stays on the stack.
 */
async function leftover_remove(acts: HolderClient, fileId: number, where: string, what: string): Promise<void> {
  if (!await file_isAt(acts, fileId, where)) {
    errorStack.stack_push('warning', `${what} was not removed: it could not be seen at ${where}, where it was put`);
    return;
  }
  if (!await acts.current_is()) {
    errorStack.stack_push('warning', `${what} was left at ${where}: ${CONNECTION_CHANGED}`);
    return;
  }
  let removed: Result<DeleteAnswer>;
  try {
    removed = await acts.file_deleteById(fileId);
  } catch (error: unknown) {
    errorStack.stack_push('warning', `${what} may be left at ${where}: its removal was not confirmed (${error instanceof Error ? error.message : String(error)})`);
    return;
  }
  if (!removed.ok) errorStack.stack_push('warning', `${what} was left at ${where}`);
  else if (removed.value !== 'accepted') errorStack.stack_push('warning', `${what} may be left at ${where}: CUBE gave no reply to its removal`);
}

/**
 * Stores content at a path proved to hold nothing, and makes sure it is
 * there.
 *
 * CUBE may store an upload under another name than the one asked for. Then
 * the file is moved onto the name by its id, through the same proved move
 * as any other, and the write is a success only when the file is seen
 * there.
 *
 * @param acts - The client the write is bound to.
 * @param target - The absolute CUBE path, proved absent by the caller.
 * @param content - The content.
 * @returns True when the path holds the content; false otherwise, with the
 *   reason on the error stack.
 *
 * @example
 * ```ts
 * const created: boolean = await file_createProved(acts, '/home/ada/copy/scan.dcm', new Blob([bytes]));
 * ```
 */
export async function file_createProved(acts: HolderClient, target: string, content: Blob): Promise<boolean> {
  return await fileCreate_attempt(acts, target, content) === 'created';
}

/** What storing content at a free path came to: there, not there, or not known to be there. */
type CreateDone = 'created' | 'failed' | 'unconfirmed';

/**
 * Stores content at a path proved to hold nothing, and says what it came
 * to: `unconfirmed` when the content landed and its move onto the name was
 * not seen to finish, which is neither a write nor its absence.
 *
 * @param acts - The client the write is bound to.
 * @param target - The absolute CUBE path, proved absent by the caller.
 * @param content - The content.
 * @returns What it came to; the reason on the error stack when not `created`.
 */
async function fileCreate_attempt(acts: HolderClient, target: string, content: Blob): Promise<CreateDone> {
  if (!await acts.current_is()) {
    errorStack.stack_push('error', `Could not write ${target}: ${CONNECTION_CHANGED}. Nothing was written.`);
    return 'failed';
  }
  const receipt: Result<UploadReceipt> = await acts.file_uploadReceipted(content, path.posix.dirname(target), path.posix.basename(target));
  if (!receipt.ok) {
    errorStack.stack_push('error', `Could not write ${target}: the content could not be stored.`);
    return 'failed';
  }
  const landed: string = receipt.value.path;
  if (landed === target) return 'created';
  const place: Place = await file_moveProved(acts, receipt.value.id, landed, target);
  if (place === 'destination') return 'created';
  if (place === 'stopped') {
    errorStack.stack_push('error', `Could not write ${target}: ${CONNECTION_CHANGED}. The content is at ${landed}. Nothing was removed.`);
    return 'failed';
  }
  if (place === 'unknown') {
    errorStack.stack_push('error', `Could not write ${target}: the content landed at ${landed}, and it is not known whether it was then moved. Look at ${landed} and ${target}. Nothing was removed.`);
    return 'unconfirmed';
  }
  errorStack.stack_push('error', `Could not write ${target}: the content landed at ${landed} and could not be moved onto the name.`);
  await leftover_remove(acts, receipt.value.id, landed, 'The content');
  return 'failed';
}

/**
 * A create's end as a store's outcome: an unconfirmed move is `EINPROGRESS`,
 * the store having accepted what it has not been seen to finish.
 *
 * @param done - What the create came to.
 * @returns The outcome.
 */
function createDone_convertToOutcome(done: CreateDone): VfsOutcome<StoreDone> {
  if (done === 'created') return vfs_ok('created');
  return vfs_fail(done === 'unconfirmed' ? 'EINPROGRESS' : 'EIO');
}

/**
 * What a write does with a file already at its path: `replace` its content
 * ({@link file_replace}), `keep` it as it is and write nothing (`touch`),
 * or `refuse` the write (a copy, an export not forced).
 */
export type FileAtPath = 'replace' | 'keep' | 'refuse';

/** What a stored write came to: the content `created` at a free path, `replaced` over a file, or a file `kept` as it was. */
export type StoreDone = 'created' | 'replaced' | 'kept';

/**
 * A write's refusal, said on the error stack in the write's words.
 *
 * @param errno - Why, as an errno.
 * @param words - What is said.
 * @returns The outcome.
 */
function store_refuse(errno: VfsErrno, words: string): VfsOutcome<never> {
  errorStack.stack_push('error', words);
  return vfs_fail(errno);
}

/**
 * Writes content to a path on proof of what holds it, on the client the
 * write is bound to.
 *
 * Nothing there: the content is stored and seen at the path. One file
 * there: replaced, kept, or refused, as asked. Anything else (a folder, a
 * link, more than one holder, or a lookup that could not be completed) and
 * nothing is written: a listing that failed or was cut short is not taken
 * for an empty one.
 *
 * @param acts - The client the write is bound to.
 * @param target - The absolute CUBE path, from the root.
 * @param content - The content.
 * @param existing - What becomes of a file already there.
 * @param folderRequired - True when the folder the path is in must already
 *   be there (a copy into a folder): one proved absent refuses the write,
 *   where otherwise storing would make it.
 * @returns What was done; or why not (`EEXIST` a file refused, `EISDIR` a
 *   folder, `EPERM` several holders or a link, `ENOTDIR` a file on the
 *   way, `ENOENT` a required folder gone, `EIO` otherwise), its words on
 *   the error stack.
 *
 * @example
 * ```ts
 * const stored: VfsOutcome<StoreDone> = await file_store(acts, '/home/ada/notes.txt', new Blob(['draft']), 'refuse');
 * ```
 */
export async function file_store(acts: HolderClient, target: string, content: Blob, existing: FileAtPath, folderRequired: boolean = false): Promise<VfsOutcome<StoreDone>> {
  const answer: PathAnswer = await pathHolders_answer(target, acts);
  if (answer.kind === 'error') return store_refuse(answer.notDirectory ? 'ENOTDIR' : 'EIO', `Could not write ${target}: what holds that path could not be learned. Nothing was written.`);
  if (answer.kind === 'absent' && folderRequired && answer.folderAbsent === true) return store_refuse('ENOENT', `Could not write ${target}: ${path.posix.dirname(target)}, the folder it goes into, is gone. Nothing was written.`);
  if (answer.kind === 'absent') return createDone_convertToOutcome(await fileCreate_attempt(acts, target, content));
  if (answer.kind === 'ambiguous') return store_refuse('EPERM', `Could not write ${target}: ${holders_describe(answer.holders)} hold that path. Nothing was written.`);
  const sole: PathHolderRecord = answer.holder;
  if (sole.kind !== 'file') return store_refuse(sole.kind === 'dir' ? 'EISDIR' : 'EPERM', `Could not write ${target}: a ${sole.kind} holds that path. Nothing was written.`);
  if (existing === 'keep') return vfs_ok('kept');
  if (existing === 'refuse') return store_refuse('EEXIST', `Could not write ${target}: a file already holds that path. Nothing was written.`);
  return await file_replace(target, content, sole.id, acts) ? vfs_ok('replaced') : vfs_fail('EIO');
}

/**
 * The client a write goes to: the one it was bound to when what it writes
 * was read, while that is still the session's; none when that bind failed;
 * the session's now when no binding was given.
 *
 * @param target - The path, for the words.
 * @param bound - The client bound when the content was read; null when that bind failed; undefined when none was asked for.
 * @returns The client, or null (the reason stacked; nothing was asked).
 */
async function writeClient_take(target: string, bound: HolderClient | null | undefined): Promise<HolderClient | null> {
  if (bound === null) {
    errorStack.stack_push('error', `Could not write ${target}: there was no connection to CUBE when the file was read. Nothing was written.`);
    return null;
  }
  if (bound === undefined) {
    const made: Result<HolderClient> = await chrisIO.holderClient_bind();
    if (made.ok) return made.value;
    errorStack.stack_push('error', `Could not write ${target}: there is no connection to CUBE. Nothing was written.`);
    return null;
  }
  if (await bound.current_is()) return bound;
  errorStack.stack_push('error', `Could not write ${target}: ${CONNECTION_CHANGED_READ}. Nothing was written.`);
  return null;
}

/**
 * The session's client, bound when what a write will save is read (an
 * edit's read), for {@link file_write} to be given: the save then goes to
 * that client, or, once the connection has changed, nowhere.
 *
 * @returns The binding; null when there is no connection now (a write
 *   given null is refused, and says so, when it is asked: it is never
 *   bound later, to whatever connection there is then).
 *
 * @example
 * ```ts
 * const bound: HolderClient | null = await fileWrite_bind();
 * const saved: boolean = await file_write('/home/ada/notes.txt', new Blob(['edited']), bound);
 * ```
 */
export async function fileWrite_bind(): Promise<HolderClient | null> {
  const mark: number = errorStack.checkpoint_mark();
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (bound.ok) return bound.value;
  errorStack.checkpoint_drain(mark);
  return null;
}

/** What a write says when the connection changed between reading what it writes and writing it. */
const CONNECTION_CHANGED_READ: string = 'the connection to CUBE changed after the file was read';

/**
 * Writes content to a path, whatever holds it now, on proof of what does.
 *
 * Nothing there: the content is stored and seen at the path. One file
 * there: its content is replaced by {@link file_replace}. Anything else (a
 * folder, a link, more than one holder, or a lookup that could not be
 * completed) and nothing is written: a listing that failed or was cut short
 * is not taken for an empty one. The proof and every step after it go to
 * one client: the one bound when the content was read, when the caller
 * bound one (a connection changed since refuses the write, unasked; a bind
 * that failed then, given as null, refuses it too), else the session's,
 * bound here.
 *
 * @param written - The CUBE path; one written without its leading slash
 *   is read from the root.
 * @param content - The content.
 * @param bound - The client bound when what is written was read (an
 *   edit's read); null when that bind failed; omitted when none was asked for.
 * @returns True when the path holds the content; false otherwise, with the
 *   reason on the error stack.
 *
 * @example
 * ```ts
 * const written: boolean = await file_write('/home/ada/notes.txt', new Blob(['draft']));
 * ```
 */
export async function file_write(written: string, content: Blob, bound?: HolderClient | null): Promise<boolean> {
  // One name for the proof, the upload and the comparison with what CUBE
  // says it stored: CUBE answers with the path from the root.
  const target: string = path.posix.resolve('/', written);
  const acts: HolderClient | null = await writeClient_take(target, bound);
  if (acts === null) return false;
  return (await file_store(acts, target, content, 'replace')).ok;
}

/**
 * Puts new content at a path that holds a file, keeping the old content
 * recoverable until the new is verified in place.
 *
 * @param rewritten - The CUBE path of the file to rewrite; one written
 *   without its leading slash is read from the root.
 * @param content - The new content.
 * @param oldId - The id of the file now at the path.
 * @param bound - The client the write is bound to; the session's, bound
 *   here, when not given.
 * @returns True when the path holds the new content. False otherwise, with
 *   the reason on the error stack; the old content is then still at the
 *   path, or, where that could not be restored or made sure of, at a path
 *   the error names.
 *
 * @example
 * ```ts
 * const replaced: boolean = await file_replace('/home/ada/notes.txt', new Blob(['second draft']), 41);
 * ```
 */
export async function file_replace(rewritten: string, content: Blob, oldId: number, bound?: HolderClient): Promise<boolean> {
  const target: string = path.posix.resolve('/', rewritten);
  const acts: HolderClient | null = bound ?? await replaceClient_bind(target);
  if (acts === null) return false;
  const dir: string = path.posix.dirname(target);
  const name: string = path.posix.basename(target);
  const mark: string = randomBytes(STAGING_BYTES).toString('hex');
  const staged: string = path.posix.join(dir, `.${name}.mise-new-${mark}`);
  const aside: string = path.posix.join(dir, `.${name}.mise-old-${mark}`);

  // 1. The new content, beside the old. Nothing has changed if this fails.
  const newId: number | null = await newContent_stage(acts, target, content, staged);
  if (newId === null) return false;

  // 2. The old file, aside. Not deleted: it is the way back.
  const oldPlace: Place = await file_moveProved(acts, oldId, target, aside);
  if (oldPlace === 'stopped') {
    errorStack.stack_push('error', `Could not rewrite ${target}: ${CONNECTION_CHANGED}. The file there is as it was; the new content is at ${staged}. Nothing was removed.`);
    return false;
  }
  if (oldPlace === 'origin' || oldPlace === 'blocked') {
    errorStack.stack_push('error', `Could not rewrite ${target}: the file there could not be set aside. It is as it was.`);
    await leftover_remove(acts, newId, staged, 'The new content');
    return false;
  }
  if (oldPlace === 'unknown') {
    errorStack.stack_push('error', `Could not rewrite ${target}: the file there is not where it was seen, or it is not known whether it was set aside. Look at ${target} and ${aside} for the old content; the new content is at ${staged}. Nothing was removed.`);
    return false;
  }

  // 3. The new file, onto the name.
  const newPlace: Place = await file_moveProved(acts, newId, staged, target);
  if (newPlace === 'unknown') {
    errorStack.stack_push('error', `Could not rewrite ${target}: it is not known whether the new content reached it. The old content is at ${aside}; look at ${target} and ${staged} for the new. Nothing was removed.`);
    return false;
  }
  if (newPlace === 'blocked' || newPlace === 'stopped') {
    // Something holds the name now, or CUBE would not say. Whatever it is,
    // it is not ours to move onto, in either direction: both copies stay.
    const why: string = newPlace === 'stopped' ? CONNECTION_CHANGED : 'the name was held or could not be checked';
    errorStack.stack_push('error', `Could not rewrite ${target}: once the file there was set aside, ${why}. The old content is at ${aside} and the new at ${staged}. Nothing was removed.`);
    return false;
  }
  if (newPlace === 'origin') {
    // A move was asked for and did not happen. The way back: the old file
    // returns to its name, by the same proved move.
    const restored: Place = await file_moveProved(acts, oldId, aside, target);
    if (restored !== 'destination') {
      errorStack.stack_push('error', `Could not rewrite ${target}, and the old content could not be put back: look for it at ${aside}, or at ${target} if the move back happened unseen. The new content is at ${staged}. Nothing was removed.`);
      return false;
    }
    errorStack.stack_push('error', `Could not rewrite ${target}: the new content could not be moved onto it. The file is as it was.`);
    await leftover_remove(acts, newId, staged, 'The new content');
    return false;
  }

  // 4. The new content is seen at the name, under its own id: the old goes.
  await leftover_remove(acts, oldId, aside, `${target} was rewritten; the old content`);
  return true;
}

/**
 * Stores a rewrite's new content beside the old, under its staging name.
 *
 * @param acts - The client the write is bound to.
 * @param target - The path rewritten, for the words.
 * @param content - The new content.
 * @param staged - The staging name.
 * @returns The staged file's id; null when nothing was staged (the reason
 *   stacked; the file at the target is as it was).
 */
async function newContent_stage(acts: HolderClient, target: string, content: Blob, staged: string): Promise<number | null> {
  if (!await acts.current_is()) {
    errorStack.stack_push('error', `Could not rewrite ${target}: ${CONNECTION_CHANGED}. The file is as it was.`);
    return null;
  }
  const receipt: Result<UploadReceipt> = await acts.file_uploadReceipted(content, path.posix.dirname(staged), path.posix.basename(staged));
  if (!receipt.ok) {
    errorStack.stack_push('error', `Could not rewrite ${target}: the new content could not be stored. The file is as it was.`);
    return null;
  }
  if (receipt.value.path === staged) return receipt.value.id;
  // It landed under another name: the staging name was taken. What is at
  // the staging name is somebody else's and is left alone.
  errorStack.stack_push('error', `Could not rewrite ${target}: the new content landed at ${receipt.value.path}, not at ${staged}. The file is as it was.`);
  await leftover_remove(acts, receipt.value.id, receipt.value.path, 'The new content');
  return null;
}

/**
 * The session's client, bound for a rewrite asked without one.
 *
 * @param target - The path, for the words.
 * @returns The binding, or null when there is no connection (the reason stacked).
 */
async function replaceClient_bind(target: string): Promise<HolderClient | null> {
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (bound.ok) return bound.value;
  errorStack.stack_push('error', `Could not rewrite ${target}: there is no connection to CUBE. The file is as it was.`);
  return null;
}
