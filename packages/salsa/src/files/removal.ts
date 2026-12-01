/**
 * @file Removing what holds a CUBE path: on proof of what it is, by its id, and confirmed gone.
 *
 * What is removed is decided once, on a whole proof of the path
 * (`pathHolders_answer`): one holder, of the kind the removal allows. That
 * holder is then acted on as the proof named it, by its id (a link at
 * CUBE's own address for that id), and never found again by listing its parent or by
 * looking its id up in the last page of a collection.
 *
 * CUBE accepts a delete before it has done it (a folder's DELETE answers
 * 202). A removal is called done only when the thing removed answers that it
 * is gone, asked of that thing alone, once per interval until a deadline: a
 * folder by id answering none, a link or a file answering 404. Something
 * new at the same name is another thing, and does not count either way. Any
 * other end is its own outcome, accepted and not confirmed: not removed, not
 * failed before anything was asked, and never retried (one DELETE). A
 * DELETE that got no reply was asked and is not known, and is followed the
 * same way: seen gone, or not confirmed; never a refusal. The
 * deadline holds during a question too: no question is begun after it, an
 * answer that comes after it is not taken however it came, and one still
 * out at the deadline is not waited for (its read is aborted).
 *
 * The proof, the delete and every question after it go to one client, the
 * session's when the proof began, and the proof finds each parent fresh on
 * it (never through the memo of folder lookups); a connection that changed before the
 * delete refuses it. A folder removed only if empty is asked by its id,
 * before and after its emptiness is read, whether it is still the folder at
 * the path, and its emptiness is read of its own collections, by that id:
 * never of whatever a path names now.
 *
 * Key components:
 * - RemovalOutcome: removed, absent (proved), unconfirmed, or refused with an errno (RemovalDone, RemovalAbsent, RemovalUnconfirmed, RemovalRefused).
 * - path_remove: prove a path, then remove its holder within a scope.
 * - holder_remove: remove one proved holder and confirm it gone.
 * - folderByPath_delete: the public folder removal by path, on the same rule.
 *
 * Typical usage:
 * ```ts
 * const removed: RemovalOutcome = await path_remove('/home/ada/scratch', 'tree');
 * if (removed.kind === 'unconfirmed') say(removed.reason);
 * ```
 *
 * Dependencies: the proofs of `./proof.js`, cumin's `chrisIO` (the session's
 * client, bound as a `HolderClient`: a delete by id, a folder's place and
 * emptiness by id, and whether a holder is gone), cumin's error stack,
 * whose newest reason a refusal takes, and the path mapper, which forgets
 * what passed through a removed entry. Paths are absolute CUBE paths.
 *
 * @module
 */

import { chrisIO, errorStack, type DeleteAnswer, type HolderClient, type Result, type StackMessage } from '@fnndsc/cumin';
import type { VfsErrno } from '@fnndsc/fond';

import { pathMapper_get } from './pathMapper.js';
import { folderEmptiness_prove, holders_describe, pathHolders_answer, type PathAnswer, type PathHolderRecord } from './proof.js';

/**
 * How long a removal waits to see what it removed gone, and how often it asks.
 *
 * @example
 * ```ts
 * const wait: RemovalWait = { timeoutMs: 15_000, pollMs: 400 };
 * ```
 */
export interface RemovalWait {
  /** The deadline, from the moment CUBE accepted the delete. */
  readonly timeoutMs: number;
  /** The interval between asks. */
  readonly pollMs: number;
}

/** The wait a removal makes unless told otherwise. */
export const REMOVAL_WAIT: RemovalWait = { timeoutMs: 15_000, pollMs: 400 };

/**
 * What a removal came to.
 *
 * @example
 * ```ts
 * const outcome: RemovalOutcome = { kind: 'refused', errno: 'EISDIR', holder: null };
 * ```
 */
export type RemovalOutcome = RemovalDone | RemovalAbsent | RemovalUnconfirmed | RemovalRefused;

/**
 * The holder was removed, and answered that it is gone.
 *
 * @example
 * ```ts
 * const done: RemovalDone = { kind: 'removed', holder: { kind: 'file', id: 41, href: null } };
 * ```
 */
export interface RemovalDone {
  /** The outcome's kind. */
  readonly kind: 'removed';
  /** What was removed. */
  readonly holder: PathHolderRecord;
}

/**
 * Nothing holds the path, proved: nothing was asked.
 *
 * @example
 * ```ts
 * const none: RemovalAbsent = { kind: 'absent' };
 * ```
 */
export interface RemovalAbsent {
  /** The outcome's kind. */
  readonly kind: 'absent';
}

/**
 * CUBE accepted the delete, and the holder was not seen gone by the deadline.
 *
 * @example
 * ```ts
 * const queued: RemovalUnconfirmed = { kind: 'unconfirmed', holder: { kind: 'dir', id: 7, href: null }, reason: 'not seen gone within 15s' };
 * ```
 */
export interface RemovalUnconfirmed {
  /** The outcome's kind. */
  readonly kind: 'unconfirmed';
  /** What the delete was asked of. */
  readonly holder: PathHolderRecord;
  /** What was accepted, and what was not seen. */
  readonly reason: string;
}

/**
 * Nothing was removed, and why: the errno a disk would give, and the
 * store's words when there are any.
 *
 * @example
 * ```ts
 * const refused: RemovalRefused = { kind: 'refused', errno: 'EISDIR', holder: null };
 * ```
 */
export interface RemovalRefused {
  /** The outcome's kind. */
  readonly kind: 'refused';
  /** Why, as an errno. */
  readonly errno: VfsErrno;
  /** What was to be removed, when it was known. */
  readonly holder: PathHolderRecord | null;
  /** The store's words, when it gave any. */
  readonly reason?: string;
}

/**
 * How {@link folderByPath_delete} waits.
 *
 * @example
 * ```ts
 * const options: FolderDeleteOptions = { timeoutMs: 5_000 };
 * ```
 */
export interface FolderDeleteOptions {
  /** How long to wait to see the folder gone (default 10s). */
  readonly timeoutMs?: number;
}

/**
 * What a removal may take: `entry` a file or a link (a folder is `EISDIR`),
 * `tree` a folder with all it holds (anything else is `ENOTDIR`),
 * `emptyFolder` a folder proved empty, `any` whichever of them holds the path.
 */
export type RemovalScope = 'entry' | 'tree' | 'emptyFolder' | 'any';

/**
 * A refusal, its reason the newest message on the error stack (taken off it).
 *
 * @param errno - Why.
 * @param holder - What was to be removed, when it was known.
 * @returns The outcome.
 */
function stackRefusal_take(errno: VfsErrno, holder: PathHolderRecord | null): RemovalOutcome {
  const top: StackMessage | undefined = errorStack.stack_pop();
  const reason: string | undefined = top?.message.replace(/^\[[^\]]*\]\s*\|\s*/, '');
  return reason === undefined ? { kind: 'refused', errno, holder } : { kind: 'refused', errno, holder, reason };
}

/**
 * The refusal of an act whose client is no longer the session's.
 *
 * @param holder - What was to be acted on, when it was known.
 * @param target - Its path, for the words.
 * @returns `EIO`, nothing having been asked.
 */
function connectionChanged_refuse(holder: PathHolderRecord | null, target: string): RemovalOutcome {
  return { kind: 'refused', errno: 'EIO', holder, reason: `the connection to CUBE changed after ${target} was proved: nothing was removed` };
}

/**
 * Asks CUBE to delete one holder, as its proof named it, on the client the
 * proof was made with.
 *
 * @param acts - The client the proof was made with.
 * @param holder - The holder.
 * @param target - Its path, for the words.
 * @returns What CUBE said of the delete (`accepted`, or `unanswered`: asked,
 *   no reply), to be followed until the holder is seen gone; the refusal
 *   when CUBE refused it, or has no such folder, or nothing was asked.
 */
async function delete_ask(acts: HolderClient, holder: PathHolderRecord, target: string): Promise<DeleteAnswer | RemovalOutcome> {
  if (!await acts.current_is()) return connectionChanged_refuse(holder, target);
  const asked: Result<DeleteAnswer> = holder.kind === 'dir'
    ? await acts.folder_deleteById(holder.id, holder.href)
    : holder.kind === 'link' ? await acts.link_deleteById(holder.id, holder.href) : await acts.file_deleteById(holder.id, holder.href);
  if (!asked.ok) return stackRefusal_take('EIO', holder);
  if (asked.value === 'absent') return { kind: 'refused', errno: 'ENOENT', holder, reason: `${target} was proved a folder (id ${String(holder.id)}), and CUBE no longer has it` };
  return asked.value;
}

/**
 * A question, answered within a time: what it answered, or null when the
 * time ran out first. The question is begun here, after its time is set,
 * and ended (its read aborted) when the time runs out.
 *
 * @param ask - Begins the question, given the signal that ends it.
 * @param ms - The time left.
 * @returns The answer, or null.
 */
async function answer_within(ask: (signal: AbortSignal) => Promise<Result<boolean>>, ms: number): Promise<Result<boolean> | null> {
  const ending: AbortController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late: Promise<null> = new Promise<null>((resolve: (value: null) => void): void => {
    timer = setTimeout((): void => { ending.abort(); resolve(null); }, ms);
  });
  try {
    return await Promise.race([ask(ending.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Waits a while.
 *
 * @param ms - How long.
 * @returns Once it has passed.
 */
async function interval_wait(ms: number): Promise<void> {
  await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, ms); });
}

/**
 * Removes one proved holder and waits, a bounded time, to see it gone.
 *
 * One delete is asked for, whatever comes after, on the client the proof
 * was made with, and only while that is still the session's. Then the
 * holder itself is asked whether it is gone, at once and once per interval
 * until the deadline, which holds during a question: none is begun after
 * it, an answer that came after it is not taken, and one still unanswered
 * at the deadline is not waited for. CUBE's acceptance of the delete is not
 * taken for its completion, and a delete that got no reply is followed
 * the same way.
 *
 * @param acts - The client the proof was made with.
 * @param holder - The holder, as its proof named it.
 * @param target - Its path, for the words.
 * @param wait - The deadline and the interval.
 * @returns `removed` when it answered gone, `unconfirmed` when it did not by
 *   the deadline (after a delete accepted, or asked with no reply),
 *   `refused` when CUBE refused the delete or the connection changed.
 *
 * @example
 * ```ts
 * const outcome: RemovalOutcome = await holder_remove(acts, { kind: 'dir', id: 7, href: null }, '/home/ada/old');
 * ```
 */
export async function holder_remove(acts: HolderClient, holder: PathHolderRecord, target: string, wait: RemovalWait = REMOVAL_WAIT): Promise<RemovalOutcome> {
  if (holder.id === 0) return { kind: 'refused', errno: 'EPERM', holder, reason: 'the root is not removed' };
  const asked: DeleteAnswer | RemovalOutcome = await delete_ask(acts, holder, target);
  if (typeof asked !== 'string') return asked;
  // Asked, and perhaps done: no mapping through it may lead on to what a link pointed at.
  pathMapper_get().entry_forget(target);
  const deadline: number = Date.now() + wait.timeoutMs;
  let lastSaid: string = 'it gave no answer that says';
  // No question is begun once the deadline has passed, and an answer counts only when it came before it.
  while (Date.now() < deadline) {
    const gone: Result<boolean> | null = await answer_within((signal: AbortSignal) => acts.holder_isGone(holder, signal), deadline - Date.now());
    if (gone === null || Date.now() > deadline) {
      lastSaid = 'it had not answered by then';
      break;
    }
    if (gone.ok && gone.value) return { kind: 'removed', holder };
    if (gone.ok) lastSaid = 'it still answers';
    const left: number = deadline - Date.now();
    if (left <= 0) break;
    await interval_wait(Math.min(wait.pollMs, left));
  }
  const seconds: number = Math.round(wait.timeoutMs / 1000);
  const said: string = asked === 'unanswered' ? `CUBE gave no reply to the removal of ${target}` : `CUBE accepted the removal of ${target}`;
  return { kind: 'unconfirmed', holder, reason: `${said}, and it was not seen gone within ${String(seconds)}s (${lastSaid}): not counted as removed` };
}

/**
 * Whether the folder a proof named is still the one at its path, asked of
 * it by its id.
 *
 * @param acts - The client the proof was made with.
 * @param holder - The folder, as its proof named it.
 * @param target - The path it was proved at.
 * @returns Null when it is; the refusal otherwise.
 */
async function folderStill_check(acts: HolderClient, holder: PathHolderRecord, target: string): Promise<RemovalOutcome | null> {
  const at: Result<string | null> = await acts.folder_pathById(holder.id);
  if (!at.ok) return stackRefusal_take('EIO', holder);
  if (at.value === target) return null;
  if (at.value === null) return { kind: 'refused', errno: 'ENOENT', holder, reason: `${target} was proved a folder (id ${String(holder.id)}), and CUBE no longer has it` };
  return { kind: 'refused', errno: 'EIO', holder, reason: `${target} was proved a folder (id ${String(holder.id)}), and CUBE now has that folder at ${at.value}: nothing was removed` };
}

/**
 * Proves a proved folder empty, bound to its id: the folder at the path is
 * asked by id to be the proved one before and after its own collections
 * are read, by that id.
 *
 * @param acts - The client the proof was made with.
 * @param holder - The folder.
 * @param target - Its path.
 * @returns Null when it is empty and still the proved folder; the refusal otherwise.
 */
async function folderEmpty_check(acts: HolderClient, holder: PathHolderRecord, target: string): Promise<RemovalOutcome | null> {
  const before: RemovalOutcome | null = await folderStill_check(acts, holder, target);
  if (before !== null) return before;
  const empty: Result<boolean> = await folderEmptiness_prove(acts, holder);
  if (!empty.ok) return stackRefusal_take('EIO', holder);
  if (!empty.value) return { kind: 'refused', errno: 'ENOTEMPTY', holder };
  return folderStill_check(acts, holder, target);
}

/**
 * Whether a proved holder is one the scope may take, and what the scope
 * says when it is not.
 *
 * @param acts - The client the proof was made with.
 * @param holder - The holder.
 * @param scope - The removal's scope.
 * @param target - Its path.
 * @returns Null when it may go; the refusal otherwise.
 */
async function scope_check(acts: HolderClient, holder: PathHolderRecord, scope: RemovalScope, target: string): Promise<RemovalOutcome | null> {
  const folder: boolean = holder.kind === 'dir';
  if (scope === 'entry' && folder) return { kind: 'refused', errno: 'EISDIR', holder };
  if ((scope === 'tree' || scope === 'emptyFolder') && !folder) return { kind: 'refused', errno: 'ENOTDIR', holder };
  if (scope !== 'emptyFolder') return null;
  return holder.id === 0 ? { kind: 'refused', errno: 'EPERM', holder, reason: 'the root is not removed' } : folderEmpty_check(acts, holder, target);
}

/**
 * Removes what holds a path, on proof of what it is, within a scope.
 *
 * A path whose proof failed is `EIO` (`ENOTDIR` when a file stands where a
 * folder is needed on the way); one held by more than one thing is `EPERM`,
 * since CUBE's delete of either damages the other's record and every
 * listing of the parent fails after (CUBE #732); one proved empty is
 * `absent`. A connection that changed while the proof was made is `EIO`,
 * and nothing is removed. One CUBE has no request for: a folder emptied
 * only if empty, so a child that arrives between the proof and the delete
 * goes with it.
 *
 * @param target - The absolute CUBE path.
 * @param scope - What the removal may take ({@link RemovalScope}).
 * @param wait - How long to wait to see it gone.
 * @returns What the removal came to.
 *
 * @example
 * ```ts
 * const outcome: RemovalOutcome = await path_remove('/home/ada/notes.txt', 'entry');
 * ```
 */
export async function path_remove(target: string, scope: RemovalScope, wait: RemovalWait = REMOVAL_WAIT): Promise<RemovalOutcome> {
  // The client the proof is made with is the one every act goes to.
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (!bound.ok) return stackRefusal_take('EIO', null);
  const acts: HolderClient = bound.value;
  const answer: PathAnswer = await pathHolders_answer(target, acts);
  if (answer.kind === 'error') return stackRefusal_take(answer.notDirectory ? 'ENOTDIR' : 'EIO', null);
  if (!await acts.current_is()) return connectionChanged_refuse(null, target);
  if (answer.kind === 'absent') return { kind: 'absent' };
  if (answer.kind === 'ambiguous') {
    return { kind: 'refused', errno: 'EPERM', holder: null, reason: `${holders_describe(answer.holders)} share ${target}, and removing either would damage the other in CUBE` };
  }
  const refused: RemovalOutcome | null = await scope_check(acts, answer.holder, scope, target);
  return refused ?? holder_remove(acts, answer.holder, target, wait);
}

/**
 * Deletes a folder (and its contents) addressed by CUBE path, on the same
 * rule as every removal: proved a folder, deleted by its id, and done only
 * once it answers that it is gone.
 *
 * @param target - The folder's CUBE path (e.g. `/home/alice/scratch`).
 * @param options - How long to wait to see it gone.
 * @returns True when the folder was seen gone, or was proved never there;
 *   false otherwise, with the reason on the error stack (an accepted
 *   removal not seen done is false, and says so).
 *
 * @example
 * ```ts
 * const removed: boolean = await folderByPath_delete('/home/alice/scratch');
 * ```
 */
export async function folderByPath_delete(target: string, options: FolderDeleteOptions = {}): Promise<boolean> {
  const outcome: RemovalOutcome = await path_remove(target, 'tree', { timeoutMs: options.timeoutMs ?? 10_000, pollMs: 500 });
  if (outcome.kind === 'removed' || outcome.kind === 'absent') return true;
  const reason: string = outcome.kind === 'unconfirmed' ? outcome.reason : outcome.reason ?? `Cannot remove ${target}: ${outcome.errno}`;
  errorStack.stack_push('error', reason);
  return false;
}
