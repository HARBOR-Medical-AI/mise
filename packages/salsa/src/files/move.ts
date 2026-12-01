/**
 * @file Moving what holds a CUBE path: the proved holder, by its id, to a name chosen here alone.
 *
 * A move is decided on proofs, each made once: what holds the source, what
 * holds the destination, and what holds the place the entry will take (the
 * destination itself, or a name inside it when it is a folder). The final
 * name is chosen in this module and nowhere else: into a destination that
 * is a folder, or one written with a trailing slash, the entry keeps its
 * name. Then the proved holder moves by its id, at CUBE's own address for
 * it, a file through `file_moveById`, whose older field is tried only
 * after the place is shown free again. A file is moved only from the path
 * it was proved at: one moved or replaced since is not this move's to take.
 *
 * A folder is moved only from the path it was proved at, too, and never
 * into itself or below itself (`EINVAL`). A link is not moved: it is
 * removed and made again. The proofs and the move go to one client, the
 * session's when the source was proved; a connection that changed before
 * the move refuses it, and every request that changes anything is asked
 * only while the bound client is still the session's, asked immediately
 * before it.
 *
 * CUBE has no move that refuses a held destination, so the proof and the
 * move are two requests and something can arrive between them
 * (docs/CUBE-gaps.adoc). Every proof here is made on the bound client,
 * each parent found fresh on it, never through the memo of folder lookups.
 *
 * Key components:
 * - holder_move: move a proved holder, naming it as asked.
 * - path_move: prove a source, then move it (the native mount's rename).
 * - files_move: the public two-path move, with mv's naming.
 * - parentFolder_prove: whether a place's parent is a folder, proved on a bound client.
 *
 * Typical usage:
 * ```ts
 * const moved: boolean = await files_move('/home/ada/a.txt', '/home/ada/archive/');
 * ```
 *
 * Dependencies: the proofs of `./proof.js`, cumin's `chrisIO` (the session's
 * client, bound as a `HolderClient`: a folder's and a file's move by id, a
 * file's place by id), fond's outcome, and the path mapper, which forgets
 * what passed through a moved entry.
 *
 * @module
 */

import * as path from 'path';

import { chrisIO, errorStack, type HolderClient, type Result } from '@fnndsc/cumin';
import { vfs_fail, vfs_failFromStack, vfs_ok, vfsRefusal_text, type RenameOptions, type VfsOutcome } from '@fnndsc/fond';

import { pathMapper_get } from './pathMapper.js';
import { holders_describe, pathHolders_answer, pathHolders_prove, type PathAnswer, type PathHolderRecord, type PathProof, type ProofFailure } from './proof.js';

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
 * The refusal of a destination something already holds.
 *
 * @param place - The place.
 * @param held - What holds it.
 * @returns `EEXIST`, naming what is there.
 */
function destinationHeld_refuse(place: string, held: PathProof): VfsOutcome<never> {
  const what: string = held.kind === 'held' ? `a ${held.holder.kind === 'dir' ? 'folder' : held.holder.kind}` : held.kind === 'ambiguous' ? holders_describe(held.holders) : 'nothing';
  return vfs_fail('EEXIST', `Destination exists: ${place} — mise cannot overwrite ${what}; remove it first`);
}

/**
 * Whether a place's parent is a folder that is there, proved fresh on the
 * client an act is bound to.
 *
 * @param acts - The client the act is bound to.
 * @param place - The place.
 * @returns Done, or why not (`ENOENT`, `ENOTDIR`, `EPERM`, `EIO`).
 *
 * @example
 * ```ts
 * const parent: VfsOutcome = await parentFolder_prove(acts, '/home/ada/new.txt');
 * ```
 */
export async function parentFolder_prove(acts: HolderClient, place: string): Promise<VfsOutcome> {
  const parent: PathAnswer = await pathHolders_answer(path.posix.dirname(place), acts);
  if (parent.kind === 'error') return proofFailure_outcome(parent);
  if (parent.kind === 'absent') return vfs_fail('ENOENT');
  if (parent.kind === 'ambiguous') return vfs_fail('EPERM', `${holders_describe(parent.holders)} share ${path.posix.dirname(place)}, and nothing is moved into it`);
  return parent.holder.kind === 'dir' ? vfs_ok(true) : vfs_fail('ENOTDIR');
}

/**
 * The name a move gives its entry, on proof that the name is free and its
 * folder is there: the one place the final name is chosen.
 *
 * @param acts - The client the source was proved with: every proof here is made fresh on it.
 * @param src - The source's path.
 * @param dest - The destination as asked.
 * @param naming - mv's naming, and whether a trailing slash was written.
 * @returns The final path, or why the move may not be made.
 */
async function destination_settle(acts: HolderClient, src: string, dest: string, naming: RenameOptions): Promise<VfsOutcome<string>> {
  const there: PathAnswer = await pathHolders_answer(dest, acts);
  if (there.kind === 'error') return proofFailure_outcome(there);
  const folder: boolean = there.kind === 'held' && there.holder.kind === 'dir';
  if (naming.intoFolder === true && !folder) return vfs_fail(there.kind === 'absent' ? 'ENOENT' : 'ENOTDIR');
  if (folder && (naming.intoFolder === true || naming.mvNaming === true)) {
    // Its folder is `dest`, proved a folder just now.
    const inside: string = path.posix.join(dest, path.posix.basename(src));
    const taken: PathAnswer = await pathHolders_answer(inside, acts);
    if (taken.kind === 'error') return proofFailure_outcome(taken);
    return taken.kind === 'absent' ? vfs_ok(inside) : destinationHeld_refuse(inside, taken);
  }
  if (there.kind !== 'absent') return destinationHeld_refuse(dest, there);
  const parent: VfsOutcome = await parentFolder_prove(acts, dest);
  return parent.ok ? vfs_ok(dest) : parent;
}

/**
 * Whether CUBE says a file is at a path, asked by the file's id.
 *
 * @param acts - The client the source was proved with.
 * @param fileId - The file.
 * @param expected - The path it was proved at.
 * @returns True only when CUBE answered and named that path.
 */
async function file_isAt(acts: HolderClient, fileId: number, expected: string): Promise<boolean> {
  const where: Result<string | null> = await acts.file_locate(fileId);
  return where.ok && where.value === expected;
}

/** The refusal of a move whose client is no longer the session's. */
const CONNECTION_CHANGED: string = 'the connection to CUBE changed after the source was proved: nothing was moved';

/**
 * Moves a proved file to a settled final path, by its id, only from the
 * path it was proved at.
 *
 * @param acts - The client the source was proved with.
 * @param holder - The file.
 * @param src - The path it was proved at.
 * @param final - Where it goes.
 * @returns Done, or why not.
 */
async function file_moveTo(acts: HolderClient, holder: PathHolderRecord, src: string, final: string): Promise<VfsOutcome> {
  if (!await file_isAt(acts, holder.id, src)) {
    return vfs_fail('EIO', `the file proved at ${src} (id ${String(holder.id)}) is no longer seen there: nothing was moved, and what is at ${src} now is left alone`);
  }
  // Before an older CUBE's second spelling is tried: the file still where it
  // was proved, and the place still free. The place is proved on the
  // session's connection, so the proof counts only when the bound client is
  // the session's both before it is begun and after it is answered; the move
  // asks once more immediately before its second request.
  const place_recheck: () => Promise<boolean> = async (): Promise<boolean> => {
    if (!await file_isAt(acts, holder.id, src) || !await acts.current_is()) return false;
    const free: Result<PathProof> = await pathHolders_prove(final, acts);
    if (!await acts.current_is()) return false;
    return free.ok && free.value.kind === 'absent';
  };
  if (!await acts.current_is()) return vfs_fail('EIO', CONNECTION_CHANGED);
  const moved: Result<boolean> = await acts.file_moveById(holder.id, final, place_recheck, holder.href);
  return moved.ok ? vfs_ok(true) : vfs_failFromStack('EIO');
}

/**
 * Moves the proved holder to a settled final path, by its id.
 *
 * @param acts - The client the source was proved with.
 * @param holder - The holder.
 * @param src - The path it was proved at.
 * @param final - Where it goes.
 * @returns Done, or why not.
 */
async function holder_moveTo(acts: HolderClient, holder: PathHolderRecord, src: string, final: string): Promise<VfsOutcome> {
  if (holder.kind === 'link') return vfs_fail('EPERM', `${src} is a link, and a link cannot be moved; remove it and make it again: nothing was moved`);
  if (holder.kind !== 'dir') return file_moveTo(acts, holder, src, final);
  if (holder.id === 0) return vfs_fail('EPERM', 'the root is not moved');
  if (!await acts.current_is()) return vfs_fail('EIO', CONNECTION_CHANGED);
  const moved: Result<boolean> = await acts.folder_moveById(holder.id, src, final, holder.href);
  if (!moved.ok) return vfs_failFromStack('EIO');
  return moved.value ? vfs_ok(true) : vfs_fail('ENOENT', `${src} was proved a folder (id ${String(holder.id)}), and CUBE no longer has it: nothing was moved`);
}

/**
 * Whether a destination is the source itself or lies inside it.
 *
 * @param src - The source's path.
 * @param dest - The destination.
 * @returns True when a move or a copy there would put the source into itself.
 *
 * @example
 * ```ts
 * destination_isWithin('/home/ada/a', '/home/ada/a/b'); // true
 * ```
 */
export function destination_isWithin(src: string, dest: string): boolean {
  return dest === src || dest.startsWith(src === '/' ? '/' : `${src}/`);
}

/**
 * Moves a proved holder, naming it as asked: the destination is proved, the
 * final name chosen (into a folder the entry keeps its name, under mv's
 * naming or a trailing slash), that place proved free and its folder there,
 * the caller's check asked of that place (another mount's is `EXDEV`), and
 * the holder moved by its id. A destination that is the source, or lies
 * inside it, is `EINVAL`.
 *
 * @param acts - The client the source was proved with.
 * @param holder - What holds the source, as its proof named it.
 * @param src - The absolute path it was proved at.
 * @param dest - The absolute destination.
 * @param naming - mv's naming, and whether the destination was written with a trailing slash.
 * @returns Done, or why not (`EEXIST`, `EINVAL`, `ENOENT`, `ENOTDIR`, `EPERM`, `EIO`).
 *
 * @example
 * ```ts
 * const moved: VfsOutcome = await holder_move(acts, { kind: 'file', id: 41, href: null }, '/home/ada/a.txt', '/home/ada/docs', { mvNaming: true });
 * ```
 */
export async function holder_move(acts: HolderClient, holder: PathHolderRecord, src: string, dest: string, naming: RenameOptions = {}): Promise<VfsOutcome> {
  if (destination_isWithin(src, dest)) return vfs_fail('EINVAL', `cannot move ${src} to ${dest}: a destination inside what is moved`);
  const final: VfsOutcome<string> = await destination_settle(acts, src, dest, naming);
  if (!final.ok) return final;
  const allowed: VfsOutcome = naming.finalPath_check?.(final.value) ?? vfs_ok(true);
  if (!allowed.ok) return allowed;
  const moved: VfsOutcome = await holder_moveTo(acts, holder, src, final.value);
  // Asked, and perhaps done: no mapping through the old path may lead on.
  pathMapper_get().entry_forget(src);
  return moved;
}

/**
 * Moves what holds a path: the source proved here, on the client every act
 * after goes to, and the rest ({@link holder_move}).
 *
 * @param src - The absolute source path.
 * @param dest - The absolute destination.
 * @param naming - mv's naming, and whether the destination was written with a trailing slash.
 * @returns Done, or why not.
 *
 * @example
 * ```ts
 * const moved: VfsOutcome = await path_move('/home/ada/a.txt', '/home/ada/docs', { mvNaming: true });
 * ```
 */
export async function path_move(src: string, dest: string, naming: RenameOptions = {}): Promise<VfsOutcome> {
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (!bound.ok) return vfs_failFromStack('EIO');
  const proof: PathAnswer = await pathHolders_answer(src, bound.value);
  if (proof.kind === 'error') return proofFailure_outcome(proof);
  if (!await bound.value.current_is()) return vfs_fail('EIO', CONNECTION_CHANGED);
  if (proof.kind === 'absent') return vfs_fail('ENOENT', `Source not found: ${src}`);
  if (proof.kind === 'ambiguous') return vfs_fail('EPERM', `${holders_describe(proof.holders)} share ${src}, and neither is moved`);
  return holder_move(bound.value, proof.holder, src, dest, naming);
}

/**
 * Moves a file or a folder, by its path, with mv's naming: into an existing
 * folder, or a destination written with a trailing slash, it keeps its name.
 * The move is {@link path_move}'s.
 *
 * @param srcPath - The source path.
 * @param destPath - The destination path; a trailing slash means "into this folder".
 * @returns True when CUBE moved it; false otherwise, with the reason on the error stack.
 *
 * @example
 * ```ts
 * const moved: boolean = await files_move('/home/ada/a.txt', '/home/ada/archive/');
 * ```
 */
export async function files_move(srcPath: string, destPath: string): Promise<boolean> {
  const src: string = path.posix.resolve('/', srcPath);
  const dest: string = path.posix.resolve('/', destPath);
  const intoFolder: boolean = destPath.endsWith('/') && dest !== '/';
  const moved: VfsOutcome = await path_move(src, dest, { mvNaming: true, intoFolder });
  if (moved.ok) return true;
  errorStack.stack_push('error', vfsRefusal_text('rename', moved, src, dest));
  return false;
}
