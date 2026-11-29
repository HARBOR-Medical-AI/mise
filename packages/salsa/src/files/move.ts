/**
 * @file Moving what holds a CUBE path: the proved holder, by its id, to a name chosen here alone.
 *
 * A move is decided on proofs, each made once: what holds the source, what
 * holds the destination, and what holds the place the entry will take (the
 * destination itself, or a name inside it when it is a folder). The final
 * name is chosen in this module and nowhere else: into a destination that
 * is a folder, or one written with a trailing slash, the entry keeps its
 * name. Then the proved holder moves by its id, a folder through its getter
 * by id, a file through `file_moveById`, whose older field is tried only
 * after the place is shown free again. A file is moved only from the path
 * it was proved at: one moved or replaced since is not this move's to take.
 *
 * CUBE has no move that refuses a held destination, so the proof and the
 * move are two requests and something can arrive between them
 * (docs/CUBE-gaps.adoc).
 *
 * Key components:
 * - holder_move: move a proved holder, naming it as asked.
 * - files_move: the public two-path move, which proves its source itself.
 *
 * Typical usage:
 * ```ts
 * const moved: boolean = await files_move('/home/ada/a.txt', '/home/ada/archive/');
 * ```
 *
 * Dependencies: the proofs of `./proof.js`, cumin's `chrisIO` (a folder's
 * and a file's move by id, a file's place by id), and fond's outcome.
 *
 * @module
 */

import * as path from 'path';

import { chrisIO, errorStack, type Result } from '@fnndsc/cumin';
import { vfs_fail, vfs_failFromStack, vfs_ok, vfsRefusal_text, type RenameOptions, type VfsOutcome } from '@fnndsc/fond';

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
 * Whether a place's parent is a folder that is there.
 *
 * @param place - The place.
 * @returns Done, or why not (`ENOENT`, `ENOTDIR`, `EPERM`, `EIO`).
 */
async function parentFolder_prove(place: string): Promise<VfsOutcome> {
  const parent: PathAnswer = await pathHolders_answer(path.posix.dirname(place));
  if (parent.kind === 'error') return proofFailure_outcome(parent);
  if (parent.kind === 'absent') return vfs_fail('ENOENT');
  if (parent.kind === 'ambiguous') return vfs_fail('EPERM', `${holders_describe(parent.holders)} share ${path.posix.dirname(place)}, and nothing is moved into it`);
  return parent.holder.kind === 'dir' ? vfs_ok(true) : vfs_fail('ENOTDIR');
}

/**
 * The name a move gives its entry, on proof that the name is free and its
 * folder is there: the one place the final name is chosen.
 *
 * @param src - The source's path.
 * @param dest - The destination as asked.
 * @param naming - mv's naming, and whether a trailing slash was written.
 * @returns The final path, or why the move may not be made.
 */
async function destination_settle(src: string, dest: string, naming: RenameOptions): Promise<VfsOutcome<string>> {
  const there: PathAnswer = await pathHolders_answer(dest);
  if (there.kind === 'error') return proofFailure_outcome(there);
  const folder: boolean = there.kind === 'held' && there.holder.kind === 'dir';
  if (naming.intoFolder === true && !folder) return vfs_fail(there.kind === 'absent' ? 'ENOENT' : 'ENOTDIR');
  if (folder && (naming.intoFolder === true || naming.mvNaming === true)) {
    // Its folder is `dest`, proved a folder just now.
    const inside: string = path.posix.join(dest, path.posix.basename(src));
    const taken: PathAnswer = await pathHolders_answer(inside);
    if (taken.kind === 'error') return proofFailure_outcome(taken);
    return taken.kind === 'absent' ? vfs_ok(inside) : destinationHeld_refuse(inside, taken);
  }
  if (there.kind !== 'absent') return destinationHeld_refuse(dest, there);
  const parent: VfsOutcome = await parentFolder_prove(dest);
  return parent.ok ? vfs_ok(dest) : parent;
}

/**
 * Whether CUBE says a file is at a path, asked by the file's id.
 *
 * @param fileId - The file.
 * @param expected - The path it was proved at.
 * @returns True only when CUBE answered and named that path.
 */
async function file_isAt(fileId: number, expected: string): Promise<boolean> {
  const where: Result<string | null> = await chrisIO.file_locate(fileId);
  return where.ok && where.value === expected;
}

/**
 * Moves the proved holder to a settled final path, by its id.
 *
 * @param holder - The holder.
 * @param src - The path it was proved at.
 * @param final - Where it goes.
 * @returns Done, or why not.
 */
async function holder_moveTo(holder: PathHolderRecord, src: string, final: string): Promise<VfsOutcome> {
  if (holder.kind === 'link') return vfs_fail('EPERM', `${src} is a link, and a link is not moved here: nothing was moved`);
  if (holder.kind === 'dir') {
    if (holder.id === 0) return vfs_fail('EPERM', 'the root is not moved');
    const moved: Result<boolean> = await chrisIO.folder_moveById(holder.id, final);
    if (!moved.ok) return vfs_failFromStack('EIO');
    return moved.value ? vfs_ok(true) : vfs_fail('ENOENT', `${src} was proved a folder (id ${String(holder.id)}), and CUBE no longer has it: nothing was moved`);
  }
  if (!await file_isAt(holder.id, src)) {
    return vfs_fail('EIO', `the file proved at ${src} (id ${String(holder.id)}) is no longer seen there: nothing was moved, and what is at ${src} now is left alone`);
  }
  // Before an older CUBE's second spelling is tried: the file still where it
  // was proved, and the place still free.
  const place_recheck: () => Promise<boolean> = async (): Promise<boolean> => {
    if (!await file_isAt(holder.id, src)) return false;
    const free: Result<PathProof> = await pathHolders_prove(final);
    return free.ok && free.value.kind === 'absent';
  };
  const moved: Result<boolean> = await chrisIO.file_moveById(holder.id, final, place_recheck);
  return moved.ok ? vfs_ok(true) : vfs_failFromStack('EIO');
}

/**
 * Moves a proved holder, naming it as asked: the destination is proved, the
 * final name chosen (into a folder the entry keeps its name, under mv's
 * naming or a trailing slash), that place proved free and its folder there,
 * and the holder moved by its id.
 *
 * @param holder - What holds the source, as its proof named it.
 * @param src - The absolute path it was proved at.
 * @param dest - The absolute destination.
 * @param naming - mv's naming, and whether the destination was written with a trailing slash.
 * @returns Done, or why not (`EEXIST`, `ENOENT`, `ENOTDIR`, `EPERM`, `EIO`).
 *
 * @example
 * ```ts
 * const moved: VfsOutcome = await holder_move({ kind: 'file', id: 41, href: null }, '/home/ada/a.txt', '/home/ada/docs', { mvNaming: true });
 * ```
 */
export async function holder_move(holder: PathHolderRecord, src: string, dest: string, naming: RenameOptions = {}): Promise<VfsOutcome> {
  const final: VfsOutcome<string> = await destination_settle(src, dest, naming);
  if (!final.ok) return final;
  return holder_moveTo(holder, src, final.value);
}

/**
 * Moves a file or a folder, by its path, with mv's naming: into an existing
 * folder, or a destination written with a trailing slash, it keeps its name.
 * The source is proved here; the move is {@link holder_move}'s.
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
  const proof: PathAnswer = await pathHolders_answer(src);
  let moved: VfsOutcome;
  if (proof.kind === 'error') moved = proofFailure_outcome(proof);
  else if (proof.kind === 'absent') moved = vfs_fail('ENOENT', `Source not found: ${src}`);
  else if (proof.kind === 'ambiguous') moved = vfs_fail('EPERM', `${holders_describe(proof.holders)} share ${src}, and neither is moved`);
  else moved = await holder_move(proof.holder, src, dest, { mvNaming: true, intoFolder });
  if (moved.ok) return true;
  errorStack.stack_push('error', vfsRefusal_text('rename', moved, src, dest));
  return false;
}
