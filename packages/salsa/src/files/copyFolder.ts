/**
 * @file The folder a copy goes into: proved one folder, or made when nothing holds it, on the copy's own client.
 *
 * A copy into a folder writes nothing until that folder is proved one
 * folder, fresh, on the client the copy is bound to: nothing there, a file
 * or a link, a name several holders share, or a proof that failed is no
 * folder to copy into, and is refused with its errno and why. A folder that
 * must be there to be copied into is proved again once what the copy writes
 * has been read, before anything is written: one gone meanwhile would be
 * made again by the write.
 *
 * Key components:
 * - copyClient_bind: the session's client, bound for a copy.
 * - folderNotMade_say: why a folder a copy asked for is not taken as the copy's.
 * - copyFolder_proveOn, copyFolder_prove: prove a folder to copy into one folder.
 * - copyFolder_settle: prove it, or make it when nothing holds it.
 *
 * Typical usage:
 * ```ts
 * const proved: VfsOutcome = await copyFolder_prove('/home/ada/results');
 * ```
 *
 * Dependencies: the proofs of `./proof.js`, and cumin's `chrisIO` (the
 * session's client, bound as a `HolderClient`). Paths are absolute CUBE paths.
 *
 * @module
 */

import * as path from 'path';

import { chrisIO, errorStack, type FolderPosted, type HolderClient, type Result } from '@fnndsc/cumin';
import { errno_words, vfs_fail, vfs_failFromStack, vfs_ok, type CpOptions, type VfsOutcome } from '@fnndsc/fond';

import { holders_describe, pathHolders_answer, type PathAnswer } from './proof.js';

/**
 * The session's client, bound for a copy.
 *
 * @param target - The destination, for the words.
 * @returns The binding, or null (the reason stacked).
 *
 * @example
 * ```ts
 * const acts: HolderClient | null = await copyClient_bind('/home/ada/results');
 * ```
 */
export async function copyClient_bind(target: string): Promise<HolderClient | null> {
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (bound.ok) return bound.value;
  errorStack.stack_push('error', `Could not copy to ${target}: there is no connection to CUBE. Nothing was copied.`);
  return null;
}

/**
 * Why a folder the copy asked for is not taken as the copy's.
 *
 * @param posted - What the post came to: a folder there already, or one there whose maker is not known.
 * @returns The words, after a colon.
 *
 * @example
 * ```ts
 * const words: string = folderNotMade_say('existed'); // ': a folder arrived there first'
 * ```
 */
export function folderNotMade_say(posted: FolderPosted): string {
  return posted === 'present'
    ? ': CUBE did not answer the request to make it, and a folder there now may not be the copy\'s; it is taken as held, and nothing is copied into it'
    : ': a folder arrived there first';
}

/**
 * Whether a proof found one folder to copy into.
 *
 * @param dest - The folder's absolute path, for the words.
 * @param there - Its proof.
 * @returns Done for one folder; else `ENOENT`, `ENOTDIR`, `EPERM` or the proof's failure, and why.
 */
function copyFolder_judge(dest: string, there: PathAnswer): VfsOutcome {
  if (there.kind === 'error') return vfs_failFromStack(there.notDirectory ? 'ENOTDIR' : 'EIO');
  if (there.kind === 'held' && there.holder.kind === 'dir') return vfs_ok(true);
  if (there.kind === 'absent') return vfs_fail('ENOENT', `${dest} is not a folder to copy into (nothing is there)`);
  if (there.kind === 'ambiguous') return vfs_fail('EPERM', `${dest} is not a folder to copy into (${holders_describe(there.holders)} share it)`);
  return vfs_fail('ENOTDIR', `${dest} is not a folder to copy into (a ${there.holder.kind} is there)`);
}

/**
 * Proves the folder a copy goes into one folder, fresh on the copy's client.
 *
 * @param acts - The copy's client.
 * @param dest - The folder's absolute path.
 * @returns Done on that proof; else why not, in words: nothing there, a
 *   file or a link, several holders, or a proof that failed.
 *
 * @example
 * ```ts
 * const still: VfsOutcome = await copyFolder_proveOn(acts, '/home/ada/results');
 * ```
 */
export async function copyFolder_proveOn(acts: HolderClient, dest: string): Promise<VfsOutcome> {
  return copyFolder_judge(dest, await pathHolders_answer(dest, acts));
}

/**
 * Proves the folder a copy goes into one folder, fresh on the session's
 * client bound for the copy.
 *
 * @param dest - The folder's absolute path.
 * @returns Done on that proof; else why not, in words: nothing there, a
 *   file or a link, several holders, or a proof that failed.
 *
 * @example
 * ```ts
 * const proved: VfsOutcome = await copyFolder_prove('/home/ada/results');
 * ```
 */
export async function copyFolder_prove(dest: string): Promise<VfsOutcome> {
  const acts: HolderClient | null = await copyClient_bind(dest);
  if (acts === null) return vfs_failFromStack('EIO');
  return copyFolder_proveOn(acts, dest);
}

/** How the folder a copy goes into came to be there: `held` already, or `made` for this copy. */
export type FolderSettled = 'held' | 'made';

/**
 * Settles the folder a copy goes into, made when nothing holds it: one
 * folder there is taken as it is; nothing there, directly in a folder
 * proved one, is made create-only once the check of the path written allows
 * it; anything else refuses, and nothing is made.
 *
 * @param dest - The folder's absolute path.
 * @param options - The check asked of the folder before it is made.
 * @returns Whether one folder was there already or was made for the copy;
 *   else why not: a file, several holders, no folder above it, a proof
 *   that failed, a check's refusal, or a folder that turned up before it
 *   was made (`EEXIST`).
 *
 * @example
 * ```ts
 * const settled: VfsOutcome<FolderSettled> = await copyFolder_settle('/home/ada/results');
 * const made: boolean = settled.ok && settled.value === 'made';
 * ```
 */
export async function copyFolder_settle(dest: string, options: Pick<CpOptions, 'finalPath_check'> = {}): Promise<VfsOutcome<FolderSettled>> {
  const acts: HolderClient | null = await copyClient_bind(dest);
  if (acts === null) return vfs_failFromStack('EIO');
  const there: PathAnswer = await pathHolders_answer(dest, acts);
  if (there.kind !== 'absent') {
    const judged: VfsOutcome = copyFolder_judge(dest, there);
    return judged.ok ? vfs_ok('held') : judged;
  }
  const parent: string = path.posix.dirname(dest);
  const above: VfsOutcome = await copyFolder_proveOn(acts, parent);
  if (!above.ok) return vfs_fail(above.errno, `${dest} could not be made: ${above.reason ?? errno_words(above.errno)}`);
  const allowed: VfsOutcome = options.finalPath_check?.(dest) ?? vfs_ok(true);
  if (!allowed.ok) return allowed;
  const made: Result<FolderPosted> = await acts.folder_create(dest);
  if (!made.ok) return vfs_failFromStack('EIO');
  return made.value === 'made' ? vfs_ok('made') : vfs_fail('EEXIST', `${dest} was proved free${folderNotMade_say(made.value)}`);
}
