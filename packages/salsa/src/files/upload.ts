/**
 * @file An upload of many files into CUBE, each stored on proof of what holds its name.
 *
 * CUBE's upload does not refuse a held name: posted onto one, the bytes
 * land under another name beside it, or the old content stays. So nothing
 * here posts onto a name it has not proved. An upload is bound to one
 * client, the session's when it began. Every folder it lands in is proved
 * whole once, fresh on that client (a folder not there yet is proved
 * absent, and every name in it is free); each file is then stored by the
 * proof of its folder:
 *
 * - a free name is written create-only (`file_createProved`): one that
 *   arrives between the proof and the write is not written over, and no
 *   twin is left beside it;
 * - a name one file holds, inside a folder the operator agreed to merge
 *   into ("Merge/overwrite?", or a forced upload), is replaced through the
 *   proved swap (`file_replace`), the old content kept until the new is at
 *   its name;
 * - any other held name (a file outside such a folder, a folder, a link,
 *   several holders) refuses that file, says so, and writes nothing.
 *
 * Before anything is sent, each folder the upload lands at is settled:
 * proved free, or held by a folder the operator agrees to merge into. A
 * place that cannot be checked, one a file or a link holds, a "no", and a
 * question that cannot be asked each stop the upload unsent.
 *
 * Key components:
 * - UploadConfirm: how a merge into a folder already there is asked.
 * - UploadPlan: the upload's client, the folders merged into, and each destination folder's proof.
 * - uploadPlan_make: bind the client and settle every folder the upload lands at.
 *
 * Typical usage:
 * ```ts
 * const plan: UploadPlan = await uploadPlan_make(['/home/ada/study'], confirm);
 * await plan.file_store('/home/ada/study/a.txt', new Blob(['a']));
 * ```
 *
 * Dependencies: the proofs of `./proof.js`, the proved writes of
 * `./replace.js`, and cumin's `chrisIO` (the session's client, bound as a
 * `HolderClient`) and error stack. Paths are absolute CUBE paths.
 *
 * @module
 */

import * as path from 'path';

import { chrisIO, errorStack, type HolderClient, type Result, type StackMessage } from '@fnndsc/cumin';

import { folderHolders_prove, holders_describe, pathHolders_answer, type FolderHolders, type PathAnswer, type PathHolderRecord } from './proof.js';
import { file_createProved, file_replace } from './replace.js';

/**
 * How a merge into a folder already there is asked: returns on a yes,
 * throws on a no or when the question cannot be asked.
 *
 * @example
 * ```ts
 * const confirm: UploadConfirm = async (message: string): Promise<void> => { if (!await ask(message)) throw new Error('declined'); };
 * ```
 */
export type UploadConfirm = (message: string) => Promise<void>;

/** A destination folder proved: every name it holds (a name not in it is free). */
interface FolderNames {
  /** Each name held, with its holders. */
  readonly names: FolderHolders;
}

/** A destination folder that could not be proved. */
interface FolderUnproved {
  /** Why, in the words a refused file says. */
  readonly refusal: string;
}

/** A destination folder proved, or why it could not be. */
type FolderProved = FolderNames | FolderUnproved;

/**
 * What the error stack was left since a mark, taken off it, as one line.
 *
 * @param since - The stack's mark.
 * @param fallback - What is said when nothing was left.
 * @returns The messages, joined.
 */
function reasons_take(since: number, fallback: string): string {
  const reasons: string = errorStack.checkpoint_drain(since)
    .map((note: StackMessage): string => note.message.replace(/^\[[^\]]*\]\s*\|\s*/, '').trim())
    .filter((line: string): boolean => line.length > 0)
    .join('; ');
  return reasons.length > 0 ? reasons : fallback;
}

/**
 * The holders of a held name, in words.
 *
 * @param holders - Its holders.
 * @returns `a file`, `a folder and a file`, and the like.
 */
function heldBy_say(holders: readonly PathHolderRecord[]): string {
  const sole: PathHolderRecord | undefined = holders.length === 1 ? holders[0] : undefined;
  return sole === undefined ? holders_describe(holders) : `a ${sole.kind === 'dir' ? 'folder' : sole.kind}`;
}

/**
 * Proves a destination folder, fresh on the upload's client: not there (every
 * name free), or one folder read whole; anything else proves nothing.
 *
 * @param acts - The upload's client.
 * @param folder - The folder.
 * @returns Its names, or why it could not be proved.
 */
async function destinationFolder_prove(acts: HolderClient, folder: string): Promise<FolderProved> {
  const since: number = errorStack.checkpoint_mark();
  const there: PathAnswer = await pathHolders_answer(folder, acts);
  if (there.kind === 'absent') {
    errorStack.checkpoint_drain(since);
    return { names: new Map() };
  }
  if (there.kind === 'held' && there.holder.kind === 'dir') {
    const held: Result<FolderHolders> = await folderHolders_prove(acts, folder);
    if (held.ok) {
      errorStack.checkpoint_drain(since);
      return { names: held.value };
    }
  } else if (there.kind !== 'error') {
    errorStack.stack_push('error', `${heldBy_say(there.kind === 'held' ? [there.holder] : there.holders)} holds ${folder}, where a folder is needed`);
  }
  return { refusal: `Not uploaded: ${reasons_take(since, `${folder} could not be proved`)}` };
}

/**
 * An upload under way: its one client, the folders the operator agreed to
 * merge into, and each destination folder's proof, made once.
 *
 * @example
 * ```ts
 * const plan: UploadPlan = await uploadPlan_make([], null);
 * await plan.file_store('/home/ada/a.txt', new Blob(['a']));
 * ```
 */
export class UploadPlan {
  /** The client every proof and write goes to. */
  readonly acts: HolderClient;

  /** The folders a merge was agreed for: a file one holds below them is replaced. */
  readonly merged: readonly string[];

  /** Each destination folder's proof, asked once. */
  private readonly folders: Map<string, Promise<FolderProved>> = new Map();

  /**
   * @param acts - The upload's client.
   * @param merged - The folders a merge was agreed for.
   */
  constructor(acts: HolderClient, merged: readonly string[]) {
    this.acts = acts;
    this.merged = merged;
  }

  /**
   * A destination folder's proof, asked once; a folder that could not be
   * proved is asked again by the next file (a retry).
   *
   * @param folder - The folder.
   * @returns Its proof.
   */
  private async folder_get(folder: string): Promise<FolderProved> {
    const asked: Promise<FolderProved> = this.folders.get(folder) ?? destinationFolder_prove(this.acts, folder);
    this.folders.set(folder, asked);
    const proved: FolderProved = await asked;
    if ('refusal' in proved) this.folders.delete(folder);
    return proved;
  }

  /**
   * Whether a file lands below a folder a merge was agreed for.
   *
   * @param target - The file's path.
   * @returns True when it does.
   */
  private merged_holds(target: string): boolean {
    return this.merged.some((folder: string): boolean => target.startsWith(folder.endsWith('/') ? folder : `${folder}/`));
  }

  /**
   * Stores one file on the proof of its folder (see the module's rules).
   *
   * @param target - The file's path.
   * @param content - Its content.
   * @returns True when the path holds the content; false otherwise (stacked).
   */
  private async file_settle(target: string, content: Blob): Promise<boolean> {
    const proved: FolderProved = await this.folder_get(path.posix.dirname(target));
    if ('refusal' in proved) {
      errorStack.stack_push('error', proved.refusal);
      return false;
    }
    const held: readonly PathHolderRecord[] = proved.names.get(path.posix.basename(target)) ?? [];
    if (held.length === 0) return file_createProved(this.acts, target, content);
    const sole: PathHolderRecord | undefined = held.length === 1 ? held[0] : undefined;
    if (sole?.kind === 'file' && this.merged_holds(target)) return file_replace(target, content, sole.id, this.acts);
    errorStack.stack_push('error', `Not uploaded: ${heldBy_say(held)} already ${held.length === 1 ? 'holds' : 'hold'} ${target}; nothing was written onto it`);
    return false;
  }

  /**
   * Stores one file of the upload, on the proof of its folder.
   *
   * @param target - The file's absolute CUBE path.
   * @param content - Its content.
   * @returns Nothing, once the path holds the content.
   * @throws {Error} When it does not, with every reason the store left, so
   *   the transfer pool tries it again and then names it.
   *
   * @example
   * ```ts
   * await plan.file_store('/home/ada/study/a.txt', new Blob(['a']));
   * ```
   */
  async file_store(target: string, content: Blob): Promise<void> {
    const since: number = errorStack.checkpoint_mark();
    if (!await this.file_settle(target, content)) throw new Error(reasons_take(since, 'CUBE did not take it'));
  }
}

/**
 * Settles one folder an upload lands at: free (proved absent), or a folder
 * the operator agrees to merge into (asked, unless the upload is forced).
 *
 * @param acts - The upload's client.
 * @param target - The folder's path.
 * @param confirm - How a merge is asked; null when the upload is forced.
 * @returns True when a merge into a folder there was agreed; false when nothing is there.
 * @throws {Error} When the place could not be checked, a file or a link
 *   holds it, or the operator declined (nothing has been sent).
 */
async function uploadTarget_settle(acts: HolderClient, target: string, confirm: UploadConfirm | null): Promise<boolean> {
  const since: number = errorStack.checkpoint_mark();
  const proof: PathAnswer = await pathHolders_answer(target, acts);
  if (proof.kind === 'error') {
    const reasons: string = reasons_take(since, '');
    throw new Error(`Cannot tell whether '${target}' is already in ChRIS${reasons.length > 0 ? ` (${reasons})` : ''}. Nothing was uploaded.`);
  }
  if (proof.kind === 'absent') return false;
  const holders: readonly PathHolderRecord[] = proof.kind === 'held' ? [proof.holder] : proof.holders;
  const other: PathHolderRecord | undefined = holders.find((holder: PathHolderRecord): boolean => holder.kind !== 'dir');
  if (other !== undefined) {
    throw new Error(`A ${other.kind} already holds '${target}' in ChRIS, and a folder cannot be uploaded onto it. Nothing was uploaded.`);
  }
  if (confirm !== null) await confirm(`Target '${target}' already exists in ChRIS. Merge/overwrite? (y/N)`);
  return true;
}

/**
 * Begins an upload: the session's client bound, and every folder it lands
 * at settled before anything is sent, so a "no" at the second of two
 * folders leaves the first unsent.
 *
 * @param targets - The CUBE path each folder source lands at.
 * @param confirm - How a merge into a folder already there is asked; null
 *   when the upload is forced (a merge is then taken as agreed).
 * @returns The plan every file is stored through.
 * @throws {Error} When there is no connection, or a target cannot be
 *   settled (nothing has been sent).
 *
 * @example
 * ```ts
 * const plan: UploadPlan = await uploadPlan_make(['/home/ada/study'], async (message) => confirmOrThrow(message));
 * ```
 */
export async function uploadPlan_make(targets: readonly string[], confirm: UploadConfirm | null): Promise<UploadPlan> {
  const since: number = errorStack.checkpoint_mark();
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (!bound.ok) throw new Error(`There is no connection to CUBE (${reasons_take(since, 'no client')}). Nothing was uploaded.`);
  const merged: string[] = [];
  for (const target of targets) {
    if (await uploadTarget_settle(bound.value, target, confirm)) merged.push(target);
  }
  return new UploadPlan(bound.value, merged);
}
