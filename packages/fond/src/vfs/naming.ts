/**
 * @file Where a copy puts what it names, and what a copy that fell short says.
 *
 * A copy into a folder takes a name there, and that name may come from a
 * caller the mount does not trust: it must be one component (not empty, no
 * `/`, no NUL, not `.` or `..`), and the path it makes must sit directly
 * inside the folder chosen. A copy of a folder writes many entries, and a
 * refusal of some of them says which came first, why, and how many.
 *
 * Key components:
 * - entryName_check: one untrusted name, as one component, or `EINVAL`.
 * - childPath_join: a folder and a name, as the one path directly inside it.
 * - CopyRefusal, CopyShortfall, copyShortfall_say: a copy's tally of what it did not write, in words.
 *
 * Typical usage:
 * ```ts
 * const final: VfsOutcome<string> = childPath_join('/home/ada/backup', 'docs');
 * ```
 *
 * Dependencies: the outcome of `./outcome.js`.
 *
 * @module
 */

import * as path from 'path';

import { vfs_fail, vfs_ok, type VfsOutcome } from './outcome.js';

/**
 * Checks that a name a copy will take is one component.
 *
 * @param name - The name, as a caller gave it.
 * @returns The name, or `EINVAL` saying why it is not one component.
 *
 * @example
 * ```ts
 * entryName_check('..'); // { ok: false, errno: 'EINVAL', reason: ... }
 * ```
 */
export function entryName_check(name: string): VfsOutcome<string> {
  const why: string | null = name === '' ? 'is empty'
    : name === '.' || name === '..' ? `is ${name}`
      : name.includes('/') ? 'holds a slash'
        : name.includes('\0') ? 'holds a NUL' : null;
  return why === null ? vfs_ok(name) : vfs_fail('EINVAL', `the name ${JSON.stringify(name)} ${why}, and is not one name: nothing was copied`);
}

/**
 * The path a name takes directly inside a folder.
 *
 * @param folder - The folder's absolute path.
 * @param name - The name, checked as one component ({@link entryName_check}).
 * @returns The path, or `EINVAL` when the name is not one component or the
 *   path would not sit directly inside the folder.
 *
 * @example
 * ```ts
 * childPath_join('/home/ada/backup', 'docs'); // { ok: true, value: '/home/ada/backup/docs' }
 * ```
 */
export function childPath_join(folder: string, name: string): VfsOutcome<string> {
  const named: VfsOutcome<string> = entryName_check(name);
  if (!named.ok) return named;
  const joined: string = path.posix.join(folder, name);
  if (path.posix.dirname(joined) !== path.posix.resolve('/', folder) || path.posix.basename(joined) !== name) {
    return vfs_fail('EINVAL', `${JSON.stringify(name)} would not land directly inside ${folder}: nothing was copied`);
  }
  return vfs_ok(joined);
}

/**
 * The first entry a copy did not write: its name below the source, and why.
 *
 * @example
 * ```ts
 * const first: CopyRefusal = { relative: 'sub', cause: 'already held' };
 * ```
 */
export interface CopyRefusal {
  /** Its name below the source: plain parts joined by `/`. */
  readonly relative: string;
  /** Why it was not written, in words. */
  readonly cause: string;
}

/**
 * What a copy of a folder did not write: how many entries the source held,
 * how many were refused or failed, how many below a refused folder were
 * never tried, and the first refused, with why.
 *
 * @example
 * ```ts
 * const tally: CopyShortfall = { total: 3, failed: 1, untried: 1, first: { relative: 'sub', cause: 'already held' } };
 * ```
 */
export interface CopyShortfall {
  /** Entries the source held. */
  readonly total: number;
  /** Entries refused or failed. */
  readonly failed: number;
  /** Entries below a refused folder, never tried. */
  readonly untried: number;
  /** The first entry refused, by its name below the source, and why. */
  readonly first: CopyRefusal | null;
}

/**
 * A copy's shortfall, in the words its refusal carries.
 *
 * @param dest - The folder the copy became.
 * @param tally - What it did not write.
 * @returns The sentence.
 *
 * @example
 * ```ts
 * copyShortfall_say('/home/ada/backup', tally); // 'copy to /home/ada/backup: 1 of 3 entries not copied, the first sub (already held); ...'
 * ```
 */
export function copyShortfall_say(dest: string, tally: CopyShortfall): string {
  const first: string = tally.first === null ? '' : `, the first ${tally.first.relative} (${tally.first.cause})`;
  const untried: string = tally.untried === 0 ? '' : `; ${String(tally.untried)} ${tally.untried === 1 ? 'entry' : 'entries'} below a refused folder not tried`;
  return `copy to ${dest}: ${String(tally.failed)} of ${String(tally.total)} entries not copied${first}${untried}; nothing was written over`;
}
