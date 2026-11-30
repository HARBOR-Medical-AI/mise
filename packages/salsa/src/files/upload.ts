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
 *   into ("Merge/overwrite?"), or anywhere in a forced upload, is replaced
 *   through the proved swap (`file_replace`), the old content kept until
 *   the new is at its name;
 * - any other held name (a file outside such a folder, a folder, a link,
 *   several holders) refuses that file, says so, and writes nothing.
 *
 * A file that failed is tried again only when nothing was asked of CUBE
 * that could change anything (no upload whose POST left, move, delete or
 * folder made): a failure after such a request, a returned one or a
 * thrown one alike, may have left the store half changed (a replacement
 * at its name, the original set aside), so it is final
 * (`TransferFinalError`), and its words, which name where each copy is,
 * are the ones said. An upload that failed before its POST left changed
 * nothing, and is tried again.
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
 * - uploadPlanCreateOnly_make: a plan that asks nothing and replaces nothing (`path upload`).
 * - files_uploadPath: a local file or folder uploaded create-only (`chefs upload`).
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

import { chrisIO, errorStack, TransferFinalError, type HolderClient, type Result, type StackMessage, type UploadReceipt } from '@fnndsc/cumin';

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
 * The requests of a bound client that may change something in CUBE, each
 * counted as asked once it is called. An upload is not among them: it is
 * counted once its POST left ({@link uploadWatched_make}).
 */
const CHANGING_ACTS: ReadonlySet<string | symbol> = new Set([
  'file_moveById', 'file_deleteById', 'folder_create', 'folder_deleteById', 'folder_moveById', 'link_deleteById',
]);

/**
 * A bound client's upload, watched: it counts as sent once cumin says its
 * POST left, or once CUBE took it, or when it threw (what it did is then
 * not known). An upload that failed before its POST left (no connection,
 * the connection changed, nothing could be reached) is not sent.
 *
 * @param acts - The upload's client.
 * @param sentNote - Notes that the upload was sent.
 * @returns The upload, as the client's own is called.
 */
function uploadWatched_make(acts: HolderClient, sentNote: () => void): HolderClient['file_uploadReceipted'] {
  return async (content: Blob, uploadDir: string, filename: string): Promise<Result<UploadReceipt>> => {
    let receipt: Result<UploadReceipt>;
    try {
      receipt = await acts.file_uploadReceipted(content, uploadDir, filename, sentNote);
    } catch (error: unknown) {
      sentNote();
      throw error;
    }
    if (receipt.ok) sentNote();
    return receipt;
  };
}

/** A client watched for requests that may change something. */
interface WatchedActs {
  /** The same client, every request passed through. */
  readonly acts: HolderClient;
  /**
   * Whether any request that may change something was asked through it.
   *
   * @returns True once one was.
   */
  changed_ask(): boolean;
}

/**
 * The upload's client, watched: every request that may change something is
 * noted before it is asked (an upload, once its POST left), so a failure
 * can say whether anything could have changed.
 *
 * @param acts - The upload's client.
 * @returns The watched client, and the question.
 */
function actsWatched_make(acts: HolderClient): WatchedActs {
  let sent: boolean = false;
  const upload_watched: HolderClient['file_uploadReceipted'] = uploadWatched_make(acts, (): void => { sent = true; });
  const handler: ProxyHandler<HolderClient> = {};
  // A Proxy calls its handler's trap by the name `get`.
  handler.get = (target: HolderClient, name: string | symbol): unknown => {
    if (name === 'file_uploadReceipted') return upload_watched;
    const value: unknown = Reflect.get(target, name, target);
    if (typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      if (CHANGING_ACTS.has(name)) sent = true;
      return Reflect.apply(value, target, args);
    };
  };
  const watched: HolderClient = new Proxy(acts, handler);
  return {
    acts: watched,
    changed_ask(): boolean {
      return sent;
    },
  };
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
 * merge into, whether it is forced, and each destination folder's proof,
 * made once.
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

  /** Whether the upload is forced: a file one file holds is replaced wherever it lands. */
  readonly forced: boolean;

  /** Each destination folder's proof, asked once. */
  private readonly folders: Map<string, Promise<FolderProved>> = new Map();

  /**
   * @param acts - The upload's client.
   * @param merged - The folders a merge was agreed for.
   * @param forced - Whether the upload is forced.
   */
  constructor(acts: HolderClient, merged: readonly string[], forced: boolean) {
    this.acts = acts;
    this.merged = merged;
    this.forced = forced;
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
   * Whether a file one file holds is to be replaced: the upload is forced,
   * or the file lands below a folder a merge was agreed for.
   *
   * @param target - The file's path.
   * @returns True when it is.
   */
  private replace_isAgreed(target: string): boolean {
    return this.forced || this.merged.some((folder: string): boolean => target.startsWith(folder.endsWith('/') ? folder : `${folder}/`));
  }

  /**
   * Stores one file on the proof of its folder (see the module's rules).
   *
   * @param acts - The client the writes go to: the upload's, perhaps watched.
   * @param target - The file's path.
   * @param content - Its content.
   * @returns True when the path holds the content; false otherwise (stacked).
   */
  private async file_settle(acts: HolderClient, target: string, content: Blob): Promise<boolean> {
    const proved: FolderProved = await this.folder_get(path.posix.dirname(target));
    if ('refusal' in proved) {
      errorStack.stack_push('error', proved.refusal);
      return false;
    }
    const held: readonly PathHolderRecord[] = proved.names.get(path.posix.basename(target)) ?? [];
    if (held.length === 0) return file_createProved(acts, target, content);
    const sole: PathHolderRecord | undefined = held.length === 1 ? held[0] : undefined;
    if (sole?.kind === 'file' && this.replace_isAgreed(target)) return file_replace(target, content, sole.id, acts);
    errorStack.stack_push('error', `Not uploaded: ${heldBy_say(held)} already ${held.length === 1 ? 'holds' : 'hold'} ${target}; nothing was written onto it`);
    return false;
  }

  /**
   * Stores one file of the upload, on the proof of its folder. A store that
   * threw is a store that did not: its words join the reasons it left.
   *
   * @param target - The file's CUBE path; one written without its leading
   *   slash is read from the root.
   * @param content - Its content.
   * @returns Nothing, once the path holds the content.
   * @throws {Error} When it does not and nothing that could change CUBE was
   *   asked, with every reason the store left: the transfer pool tries it again.
   * @throws {TransferFinalError} When it does not after such a request: the
   *   pool does not try it again, and the reasons name where each copy is.
   *
   * @example
   * ```ts
   * await plan.file_store('/home/ada/study/a.txt', new Blob(['a']));
   * ```
   */
  async file_store(target: string, content: Blob): Promise<void> {
    const since: number = errorStack.checkpoint_mark();
    const watched: WatchedActs = actsWatched_make(this.acts);
    try {
      if (await this.file_settle(watched.acts, path.posix.resolve('/', target), content)) return;
    } catch (error: unknown) {
      errorStack.stack_push('error', error instanceof Error ? error.message : String(error));
    }
    const reasons: string = reasons_take(since, 'CUBE did not take it');
    throw watched.changed_ask() ? new TransferFinalError(reasons) : new Error(reasons);
  }

  /**
   * Stores one file of the upload, on the proof of its folder, for a caller
   * that does not retry: its reasons are left on the error stack.
   *
   * @param target - The file's absolute CUBE path.
   * @param content - Its content.
   * @returns True when the path holds the content; false otherwise (stacked).
   *
   * @example
   * ```ts
   * const stored: boolean = await plan.file_tryStore('/home/ada/a.txt', new Blob(['a']));
   * ```
   */
  async file_tryStore(target: string, content: Blob): Promise<boolean> {
    return this.file_settle(this.acts, path.posix.resolve('/', target), content);
  }
}

/**
 * Settles one folder an upload lands at: free (proved absent), or the one
 * folder there, which the operator agrees to merge into (asked, unless the
 * upload is forced). Its holders are told apart as every proof tells them:
 * a row listed twice is one holder.
 *
 * @param acts - The upload's client.
 * @param target - The folder's path.
 * @param confirm - How a merge is asked; null when the upload is forced.
 * @returns True when a merge into a folder there was agreed; false when nothing is there.
 * @throws {Error} When the place could not be checked, a file or a link
 *   holds it, several things share it (two folders, a folder and a file), or the
 *   operator declined (nothing has been sent).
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
  if (proof.kind === 'ambiguous') {
    throw new Error(`Cannot upload into '${target}': ${holders_describe(proof.holders)} share it in ChRIS, and no one of them is the folder to merge into. Nothing was uploaded.`);
  }
  if (confirm !== null) await confirm(`Target '${target}' already exists in ChRIS. Merge/overwrite? (y/N)`);
  return true;
}

/**
 * Begins an upload: the session's client bound, and every folder it lands
 * at settled before anything is sent, so a "no" at the second of two
 * folders leaves the first unsent.
 *
 * @param targets - The CUBE path each folder source lands at; each is read
 *   from the root, as every file stored through the plan is, so the folder
 *   asked about is the one merged into (`/dest/./study` is `/dest/study`).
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
  const acts: HolderClient = await uploadClient_bind();
  const merged: string[] = [];
  for (const written of targets) {
    const target: string = path.posix.resolve('/', written);
    if (await uploadTarget_settle(acts, target, confirm)) merged.push(target);
  }
  return new UploadPlan(acts, merged, confirm === null);
}

/**
 * The session's client, bound for an upload.
 *
 * @returns The binding.
 * @throws {Error} When there is no connection (nothing has been sent).
 */
async function uploadClient_bind(): Promise<HolderClient> {
  const since: number = errorStack.checkpoint_mark();
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (!bound.ok) throw new Error(`There is no connection to CUBE (${reasons_take(since, 'no client')}). Nothing was uploaded.`);
  return bound.value;
}

/**
 * Begins an upload that asks nothing and replaces nothing: every file is
 * stored create-only, and a held name refuses that file (a word with no
 * question and no `--force`, such as `path upload`).
 *
 * @returns The plan every file is stored through.
 * @throws {Error} When there is no connection (nothing has been sent).
 *
 * @example
 * ```ts
 * const plan: UploadPlan = await uploadPlanCreateOnly_make();
 * await plan.file_store('/home/ada/a.txt', new Blob(['a']));
 * ```
 */
export async function uploadPlanCreateOnly_make(): Promise<UploadPlan> {
  return new UploadPlan(await uploadClient_bind(), [], false);
}

/**
 * Uploads a local file or folder to ChRIS, create-only (`chefs upload`): a
 * folder lands under the destination by its own name, as `cp -r` puts it,
 * and a file at the destination path itself. Each file is stored through a
 * plan that asks nothing and replaces nothing, so a held name refuses that
 * file and says so. The local path is read as written, as the shell would
 * read it; a folder lands under the last name of its path resolved
 * (`study/old/..` as `study`, never above the destination), and one written with `.` last
 * (`.`, `study/.`) puts its contents in the destination itself.
 *
 * @param localPath - The local filesystem path; a relative one is read from the working directory.
 * @param remotePath - The ChRIS destination path.
 * @returns True when every file was stored; false otherwise, with the reasons on the error stack.
 *
 * @example
 * ```ts
 * const uploaded: boolean = await files_uploadPath('/tmp/study', '/home/ada');
 * ```
 */
export async function files_uploadPath(localPath: string, remotePath: string): Promise<boolean> {
  let plan: UploadPlan;
  try {
    plan = await uploadPlanCreateOnly_make();
  } catch (error: unknown) {
    errorStack.stack_push('error', error instanceof Error ? error.message : String(error));
    return false;
  }
  return chrisIO.uploadLocalPath(localPath, remotePath, (content: Blob, target: string): Promise<boolean> => plan.file_tryStore(target, content), localFolderName_find(localPath));
}

/**
 * The name a local folder lands under in an upload: none (its contents in
 * the destination itself) when `.` is its last part, else the last name of
 * its path resolved as written (`study/old/..` is `study`). Only the name is
 * resolved; the folder is read by its path as written.
 *
 * @param localPath - The local path, as written.
 * @returns The folder's name, or null for its contents.
 */
function localFolderName_find(localPath: string): string | null {
  return path.basename(localPath) === '.' ? null : path.basename(path.resolve(localPath));
}
