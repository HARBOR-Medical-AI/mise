/**
 * @file Removing what holds a CUBE path: on proof of what it is, by its id or its address, and confirmed gone.
 *
 * What is removed is decided once, on a whole proof of the path
 * (`pathHolders_answer`): one holder, of the kind the removal allows. That
 * holder is then acted on as the proof named it, a folder and a file by id,
 * a link by its address, and never found again by listing its parent or by
 * looking its id up in the last page of a collection.
 *
 * CUBE accepts a delete before it has done it (a folder's DELETE answers
 * 202). A removal is called done only when the thing removed answers that it
 * is gone, asked of that thing alone, once per interval until a deadline: a
 * folder by id answering none, a link or a file answering 404. Something
 * new at the same name is another thing, and does not count either way. Any
 * other end is its own outcome, accepted and not confirmed: not removed, not
 * failed before anything was asked, and never retried (one DELETE).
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
 * Dependencies: the proofs of `./proof.js`, cumin's `chrisIO` (a delete by
 * id or by address, and whether a holder is gone), and cumin's error stack,
 * whose newest reason a refusal takes. Paths are absolute CUBE paths.
 *
 * @module
 */

import { chrisIO, errorStack, type Result, type StackMessage } from '@fnndsc/cumin';
import type { VfsErrno } from '@fnndsc/fond';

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
 * Asks CUBE to delete one holder, as its proof named it.
 *
 * @param holder - The holder.
 * @param target - Its path, for the words.
 * @returns Null when the delete was accepted; the refusal otherwise.
 */
async function delete_ask(holder: PathHolderRecord, target: string): Promise<RemovalOutcome | null> {
  if (holder.kind === 'dir') {
    const asked: Result<boolean> = await chrisIO.folder_deleteById(holder.id);
    if (!asked.ok) return stackRefusal_take('EIO', holder);
    return asked.value ? null : { kind: 'refused', errno: 'ENOENT', holder, reason: `${target} was proved a folder (id ${String(holder.id)}), and CUBE no longer has it` };
  }
  if (holder.kind === 'link') {
    if (holder.href === null) return { kind: 'refused', errno: 'EIO', holder, reason: `the link at ${target} carries no address to remove it by` };
    const asked: Result<boolean> = await chrisIO.link_deleteByHref(holder.href);
    return asked.ok ? null : stackRefusal_take('EIO', holder);
  }
  const asked: Result<boolean> = await chrisIO.file_deleteById(holder.id);
  return asked.ok ? null : stackRefusal_take('EIO', holder);
}

/**
 * Removes one proved holder and waits, a bounded time, to see it gone.
 *
 * One delete is asked for, whatever comes after. Then the holder itself is
 * asked whether it is gone, at once and once per interval until the
 * deadline. CUBE's acceptance of the delete is not taken for its completion.
 *
 * @param holder - The holder, as its proof named it.
 * @param target - Its path, for the words.
 * @param wait - The deadline and the interval.
 * @returns `removed` when it answered gone, `unconfirmed` when it did not by
 *   the deadline, `refused` when the delete was not accepted.
 *
 * @example
 * ```ts
 * const outcome: RemovalOutcome = await holder_remove({ kind: 'dir', id: 7, href: null }, '/home/ada/old');
 * ```
 */
export async function holder_remove(holder: PathHolderRecord, target: string, wait: RemovalWait = REMOVAL_WAIT): Promise<RemovalOutcome> {
  if (holder.id === 0) return { kind: 'refused', errno: 'EPERM', holder, reason: 'the root is not removed' };
  const refused: RemovalOutcome | null = await delete_ask(holder, target);
  if (refused !== null) return refused;
  const deadline: number = Date.now() + wait.timeoutMs;
  let lastSaid: string = 'it gave no answer that says';
  for (;;) {
    const gone: Result<boolean> = await chrisIO.holder_isGone(holder);
    if (gone.ok && gone.value) return { kind: 'removed', holder };
    if (gone.ok) lastSaid = 'it still answers';
    if (Date.now() >= deadline) {
      const seconds: number = Math.round(wait.timeoutMs / 1000);
      return { kind: 'unconfirmed', holder, reason: `CUBE accepted the removal of ${target}, and it was not seen gone within ${String(seconds)}s (${lastSaid}): not counted as removed` };
    }
    await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, wait.pollMs); });
  }
}

/**
 * Whether a proved holder is one the scope may take, and what the scope
 * says when it is not.
 *
 * @param holder - The holder.
 * @param scope - The removal's scope.
 * @param target - Its path.
 * @returns Null when it may go; the refusal otherwise.
 */
async function scope_check(holder: PathHolderRecord, scope: RemovalScope, target: string): Promise<RemovalOutcome | null> {
  const folder: boolean = holder.kind === 'dir';
  if (scope === 'entry' && folder) return { kind: 'refused', errno: 'EISDIR', holder };
  if ((scope === 'tree' || scope === 'emptyFolder') && !folder) return { kind: 'refused', errno: 'ENOTDIR', holder };
  if (scope !== 'emptyFolder') return null;
  const empty: Result<boolean> = await folderEmptiness_prove(target);
  if (!empty.ok) return stackRefusal_take('EIO', holder);
  return empty.value ? null : { kind: 'refused', errno: 'ENOTEMPTY', holder };
}

/**
 * Removes what holds a path, on proof of what it is, within a scope.
 *
 * A path whose proof failed is `EIO` (`ENOTDIR` when a file stands where a
 * folder is needed on the way); one held by more than one thing is `EPERM`,
 * since CUBE's delete of either damages the other's record and every
 * listing of the parent fails after (CUBE #732); one proved empty is
 * `absent`. One CUBE has no request for: a folder emptied only if empty, so
 * a child that arrives between the proof and the delete goes with it.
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
  const answer: PathAnswer = await pathHolders_answer(target);
  if (answer.kind === 'error') return stackRefusal_take(answer.notDirectory ? 'ENOTDIR' : 'EIO', null);
  if (answer.kind === 'absent') return { kind: 'absent' };
  if (answer.kind === 'ambiguous') {
    return { kind: 'refused', errno: 'EPERM', holder: null, reason: `${holders_describe(answer.holders)} share ${target}, and removing either would damage the other in CUBE` };
  }
  const refused: RemovalOutcome | null = await scope_check(answer.holder, scope, target);
  return refused ?? holder_remove(answer.holder, target, wait);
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
