/**
 * @file What a filesystem operation answers: done, or why not.
 *
 * A mount says why an operation failed the way a kernel does, with an
 * `errno`; the words an operator reads are written here, once, for every
 * mount and every backend. A mount that knows something no `errno` says
 * (CUBE cannot overwrite a file; a tag still worn by a feed) gives its own
 * reason, and that is what is read instead.
 *
 * @module
 */
import { Result, Ok, Err } from '../result.js';
import { errorStack, type StackMessage } from '../errorStack.js';
import type { HolderProof } from './provider.js';

/** Why a filesystem operation failed. */
export type VfsErrno =
  | 'ENOENT'      // no such file or directory
  | 'EEXIST'      // already there
  | 'EISDIR'      // a folder, where a file was wanted
  | 'ENOTDIR'     // a file, where a folder was wanted
  | 'ENOTEMPTY'   // a folder that still holds something
  | 'EROFS'       // the mount does not offer the operation
  | 'EXDEV'       // a move from one mount to another
  | 'EACCES'      // not allowed to this user
  | 'EPERM'       // not allowed to anyone, by what the item is
  | 'EINVAL'      // an operation that makes no sense on these operands (a folder moved into itself)
  | 'EINPROGRESS' // the store accepted the request and has not been seen to finish it
  | 'EIO';        // the store failed

/**
 * An operation's answer: its value, or why it failed and, perhaps, the
 * mount's own reason. An `EEXIST` may say what the mount proved holds the
 * path (`held`): a proof, or null when something is there that the mount
 * could not name; absent when the mount does not say. A success may say
 * that what it was to make is there with its maker not known (`present`).
 */
export type VfsOutcome<T = true> =
  | {
    /** Done. */
    ok: true;
    /** What the operation gives back. */
    value: T;
    /** What was to be made is there, but the store did not answer the request to make it: whether this made it or found it is not known. */
    present?: true;
  }
  | {
    /** Not done. */
    ok: false;
    /** Why, as a kernel says it. */
    errno: VfsErrno;
    /** The mount's own words, when it knows more than the errno says. */
    reason?: string;
    /** For an `EEXIST`, what the mount proved holds the path; null when it could not name it; absent when it does not say. */
    held?: HolderProof | null;
  };

/**
 * A success.
 *
 * @param value - What the operation gives back.
 * @returns The outcome.
 */
export function vfs_ok<T>(value: T): VfsOutcome<T> {
  return { ok: true, value };
}

/**
 * A success whose maker is not known: what was to be made is there, but the
 * store did not answer the request to make it, so it may have been made by
 * this request or found there. Never reported as made.
 *
 * @param value - What the operation gives back.
 * @returns The outcome, `present` set.
 *
 * @example
 * ```ts
 * return vfs_okPresent(true);
 * ```
 */
export function vfs_okPresent<T>(value: T): VfsOutcome<T> {
  return { ok: true, value, present: true };
}

/**
 * A failure.
 *
 * @param errno - Why.
 * @param reason - The mount's own words, when it knows more than the errno says.
 * @returns The outcome.
 */
export function vfs_fail<T = never>(errno: VfsErrno, reason?: string): VfsOutcome<T> {
  return reason === undefined ? { ok: false, errno } : { ok: false, errno, reason };
}

/**
 * An `EEXIST`, carrying what the mount proved holds the path.
 *
 * @param held - The proof; null when something is there that the mount could not name.
 * @returns The outcome.
 *
 * @example
 * ```ts
 * const twins: VfsOutcome = vfs_failHeld({ kind: 'ambiguous', holders: ['dir', 'file'] });
 * ```
 */
export function vfs_failHeld<T = never>(held: HolderProof | null): VfsOutcome<T> {
  return { ok: false, errno: 'EEXIST', held };
}

/**
 * An operation the store accepted and was not seen to finish: a removal CUBE
 * queued, whose thing still answered (or no answer came) by the deadline.
 * It is a failure to every caller that counts what was done, since it was
 * not seen done, and it is not "nothing happened" either: what a cache holds
 * of the place is stale all the same.
 *
 * @param reason - What was accepted, and what was not seen.
 * @returns The outcome, errno `EINPROGRESS`.
 *
 * @example
 * ```ts
 * return vfs_unconfirmed('CUBE accepted the removal of /home/ada/x and did not confirm it within 15s');
 * ```
 */
export function vfs_unconfirmed<T = never>(reason: string): VfsOutcome<T> {
  return vfs_fail('EINPROGRESS', reason);
}

/**
 * Whether an outcome is an accepted operation not seen to finish ({@link vfs_unconfirmed}).
 *
 * @param outcome - The outcome.
 * @returns True for `EINPROGRESS`.
 *
 * @example
 * ```ts
 * if (vfsOutcome_isUnconfirmed(removed)) listings_forget(target);
 * ```
 */
export function vfsOutcome_isUnconfirmed<T>(outcome: VfsOutcome<T>): boolean {
  return !outcome.ok && outcome.errno === 'EINPROGRESS';
}

/** The operations whose refusals are worded here. */
export type VfsOperation = 'read' | 'readBinary' | 'write' | 'mkdir' | 'rmdir' | 'rename' | 'rm' | 'cp';

/** The errno's own words, as `strerror` gives them. */
const ERRNO_WORDS: Readonly<Record<VfsErrno, string>> = {
  ENOENT: 'No such file or directory',
  EEXIST: 'File exists',
  EISDIR: 'Is a directory',
  ENOTDIR: 'Not a directory',
  ENOTEMPTY: 'Directory not empty',
  EROFS: 'Read-only file system',
  EXDEV: 'Invalid cross-device link',
  EACCES: 'Permission denied',
  EPERM: 'Operation not permitted',
  EINVAL: 'Invalid argument',
  EINPROGRESS: 'Operation now in progress',
  EIO: 'Input/output error',
};

/**
 * The errno in words.
 *
 * @param errno - The errno.
 * @returns Its words.
 */
export function errno_words(errno: VfsErrno): string {
  return ERRNO_WORDS[errno];
}

/**
 * What an operator reads when a read or write of a file failed: that the
 * mount offers no such access (EROFS), else the path and the errno's words.
 *
 * @param access - The access as a sentence starts it (`File read`).
 * @param errno - Why it failed.
 * @param path - The path it was asked of.
 * @param words - The errno in words.
 * @returns The sentence.
 */
function fileAccessRefusal_text(access: string, errno: VfsErrno, path: string, words: string): string {
  return errno === 'EROFS' ? `${access} not supported for path: ${path}` : `${path}: ${words}`;
}

/**
 * What an operator reads when an operation failed: the mount's own reason
 * when it gave one, else the operation's sentence for the errno.
 *
 * @param operation - The operation.
 * @param outcome - Its failure.
 * @param path - The path it was asked of.
 * @param dest - The destination, for a rename or a copy.
 * @returns The sentence.
 */
export function vfsRefusal_text(
  operation: VfsOperation,
  outcome: { errno: VfsErrno; reason?: string },
  path: string,
  dest?: string,
): string {
  if (outcome.reason !== undefined) return outcome.reason;
  const words: string = errno_words(outcome.errno);
  switch (operation) {
    case 'read':
      return fileAccessRefusal_text('File read', outcome.errno, path, words);
    case 'readBinary':
      return fileAccessRefusal_text('Binary file read', outcome.errno, path, words);
    case 'write':
      return fileAccessRefusal_text('File write', outcome.errno, path, words);
    case 'mkdir':
      return `mkdir: cannot create directory '${path}': ${words}`;
    case 'rmdir':
      return `rmdir: failed to remove '${path}': ${words}`;
    case 'rename':
      return outcome.errno === 'EXDEV'
        ? `mv: cannot move '${path}' to '${dest ?? ''}': ${words}`
        : `mv: cannot move '${path}': ${words}`;
    case 'rm':
      return `rm: cannot remove '${path}': ${words}`;
    case 'cp':
      return `cp: cannot copy '${path}' to '${dest ?? ''}': ${words}`;
  }
}

/**
 * A failure carrying the newest message on the error stack as its reason,
 * that message taken off the stack (its function stamp removed). For a
 * mount whose failures are pushed deeper down: the words reach the caller
 * as the reason, and the caller says them.
 *
 * @param errno - Why, as an errno.
 * @returns The failure.
 */
export function vfs_failFromStack<T = never>(errno: VfsErrno): VfsOutcome<T> {
  const top: StackMessage | undefined = errorStack.stack_pop();
  if (top === undefined) return vfs_fail(errno);
  return vfs_fail(errno, top.message.replace(/^\[[^\]]*\]\s*\|\s*/, ''));
}

/**
 * An outcome from a Result whose failure left its reason on the error stack.
 *
 * @param result - The Result.
 * @param errno - The errno a failure carries.
 * @returns The outcome.
 */
export function vfsOutcome_convertFromResult<T>(result: Result<T>, errno: VfsErrno): VfsOutcome<T> {
  return result.ok ? vfs_ok(result.value) : vfs_failFromStack(errno);
}

/**
 * An outcome from a boolean whose false left its reason on the error stack.
 *
 * @param done - Whether the operation was done.
 * @param errno - The errno a failure carries.
 * @returns The outcome.
 */
export function vfsOutcome_convertFromBoolean(done: boolean, errno: VfsErrno): VfsOutcome {
  return done ? vfs_ok(true) : vfs_failFromStack(errno);
}

/**
 * Says a failure on the error stack, in the words the operator reads, and
 * gives back a Result: for a caller whose own callers read the stack.
 *
 * @param outcome - The outcome.
 * @param operation - The operation, for the words.
 * @param path - The path it was asked of.
 * @param dest - The destination, for a rename or a copy.
 * @returns The value as a Result, or Err with the words on the stack.
 */
export function vfsOutcome_convertToResult<T>(outcome: VfsOutcome<T>, operation: VfsOperation, path: string, dest?: string): Result<T> {
  if (outcome.ok) return Ok(outcome.value);
  errorStack.stack_push('error', vfsRefusal_text(operation, outcome, path, dest));
  return Err();
}
