/**
 * @file Copying inside CUBE, create-only: nothing a copy writes lands on a name something already holds.
 *
 * CUBE has no copy; a copy downloads each file and stores it again. Its
 * source is proved first, fresh on the copy's one client (one folder at the
 * path), and read whole by id: that folder's folders, files and links each
 * read in full at its own collections, every row placed directly inside
 * the folder it was listed in, each folder below then read by the id its
 * row gave, never found again by a path or through the session's memo of
 * lookups. A listing refused, one cut short, or a row that cannot be
 * placed fails the copy before anything is written; each file's bytes are
 * then read by the id that walk gave it, on the same client. Each source
 * folder's names are settled as it is read, before anything is written: a
 * holder listed twice is one, and a name distinct holders share (two
 * files, a folder and a file) is refused and said, and nothing is copied
 * for it, nor below it.
 *
 * Every destination folder is proved whole once, fresh on the copy's one
 * client (`folderHolders_prove`), and each child the copy would write into
 * it is refused when that proof names something at its name: it is said,
 * and nothing is uploaded, moved or deleted for it (a folder refused takes
 * what the source holds below it along). A child free by the proof is
 * written create-only (`file_createProved`, `HolderClient.folder_create`):
 * one that arrives between the proof and the write is not written over. A
 * link in the source is said and not copied. A folder whose making CUBE did
 * not answer, though one is there after, may not be the copy's: it is
 * taken as held, and what the source holds below it is skipped and said.
 *
 * Key components:
 * - SourceEntry: one entry of a source read whole: where it is below the source, what it is, its id.
 * - SourceFolder: a folder of a source, by its id, its path and its name below the source.
 * - SourceTwin, SourceTree: a name distinct holders share in a source, and a source read whole.
 * - sourceTree_walk: read a proved source folder whole, recursively, by id.
 * - files_copyRecursively: copy a folder into a destination path, create-only.
 * - files_copy: copy one file to a path nothing holds.
 * - path_copy: the native mount's `cp`, on proof of the source and the destination.
 *
 * Typical usage:
 * ```ts
 * const copied: boolean = await files_copyRecursively('/home/ada/study', '/home/ada/study-copy');
 * ```
 *
 * Dependencies: the proofs of `./proof.js` (and its placing of a listing
 * read by id), the create-only write of `./replace.js`, and cumin's
 * `chrisIO` (a file's bytes by id, on the bound client; the session's
 * client, bound as a `HolderClient`). Paths are absolute CUBE paths.
 *
 * @module
 */

import * as path from 'path';

import { chrisIO, errorStack, runtimeOutput_data, runtimeOutput_err, type FolderPosted, type FreshFolder, type HolderClient, type Result } from '@fnndsc/cumin';
import { vfs_fail, vfs_failFromStack, vfs_ok, type CpOptions, type VfsOutcome } from '@fnndsc/fond';

import type { PathHolder } from './index.js';
import { folderHolders_prove, freshListingRows_place, holders_describe, pathHolders_answer, type FolderHolders, type PathAnswer, type PathHolderRecord, type PlacedRow } from './proof.js';
import { file_createProved, file_store, type StoreDone } from './replace.js';

/**
 * One entry of a source read whole.
 *
 * @example
 * ```ts
 * const entry: SourceEntry = { relative: 'anat/t1.nii', kind: 'file', id: 41 };
 * ```
 */
export interface SourceEntry {
  /** Its name below the source folder: plain parts joined by `/`. */
  readonly relative: string;
  /** What it is. */
  readonly kind: PathHolder;
  /** Its id in CUBE, as the walk's row gave it. */
  readonly id: number;
}

/**
 * One folder of a source: its id (from its proof, or the row that named
 * it), its path, and its name below the source.
 *
 * @example
 * ```ts
 * const folder: SourceFolder = { id: 70, path: '/home/ada/study/anat', relative: 'anat' };
 * ```
 */
export interface SourceFolder {
  /** Its id in CUBE: every listing of it is read by this id. */
  readonly id: number;
  /** Its absolute path, which every row listed in it must be directly inside. */
  readonly path: string;
  /** Its name below the source: plain parts joined by `/`; '' for the source itself. */
  readonly relative: string;
}

/**
 * A name distinct holders share in a source folder: nothing is copied for it.
 *
 * @example
 * ```ts
 * const twin: SourceTwin = { relative: 'f.txt', holders: [{ kind: 'file', id: 41, href: null }, { kind: 'file', id: 42, href: null }] };
 * ```
 */
export interface SourceTwin {
  /** Its name below the source folder. */
  readonly relative: string;
  /** Every distinct holder of the name. */
  readonly holders: readonly PathHolderRecord[];
}

/**
 * A source read whole: every entry to copy, each folder before what it
 * holds, and every name distinct holders share.
 *
 * @example
 * ```ts
 * const tree: SourceTree = { entries: [{ relative: 'a.txt', kind: 'file', id: 41 }], twins: [] };
 * ```
 */
export interface SourceTree {
  /** The entries, each its name's one holder. */
  readonly entries: SourceEntry[];
  /** The names refused: distinct holders share each. */
  readonly twins: SourceTwin[];
}

/** A folder's three listings, in the order a walk reads them. */
const SOURCE_LISTS: ReadonlyArray<'dirs' | 'files' | 'links'> = ['files', 'links', 'dirs'];

/**
 * Every name a source folder's three listings hold, with its distinct
 * holders: a holder listed twice (the same kind, id and address) is one.
 *
 * @param opened - The folder, opened by its id.
 * @param folderPath - Its path.
 * @returns Each name's holders, in the order the listings named them; null when a listing proved nothing (stacked).
 */
async function sourceNames_settle(opened: FreshFolder, folderPath: string): Promise<Map<string, PathHolderRecord[]> | null> {
  const names: Map<string, PathHolderRecord[]> = new Map();
  for (const asset of SOURCE_LISTS) {
    const placed: Result<readonly PlacedRow[]> = await freshListingRows_place(opened, asset, folderPath);
    if (!placed.ok) return null;
    for (const row of placed.value) {
      const holders: PathHolderRecord[] = names.get(row.name) ?? [];
      const same: boolean = holders.some((one: PathHolderRecord): boolean => one.kind === row.holder.kind && one.id === row.holder.id && one.href === row.holder.href);
      if (!same) holders.push(row.holder);
      names.set(row.name, holders);
    }
  }
  return names;
}

/**
 * One folder of a source, read whole by its id on the copy's client, its
 * names settled, into the tree, its folders walked in turn by the ids their
 * rows gave (each before what it holds).
 *
 * @param acts - The copy's client.
 * @param folder - The folder.
 * @param tree - Where the entries and the twins go.
 * @returns True when it and everything below it were read whole; false otherwise (stacked).
 */
async function sourceFolder_walk(acts: HolderClient, folder: SourceFolder, tree: SourceTree): Promise<boolean> {
  const names: Map<string, PathHolderRecord[]> | null = await sourceNames_settle(acts.folder_openById(folder.id), folder.path);
  if (names === null) return false;
  const inner: SourceFolder[] = [];
  for (const [name, holders] of names) {
    const named: string = folder.relative === '' ? name : `${folder.relative}/${name}`;
    const sole: PathHolderRecord | undefined = holders.length === 1 ? holders[0] : undefined;
    if (sole === undefined) {
      tree.twins.push({ relative: named, holders });
      continue;
    }
    tree.entries.push({ relative: named, kind: sole.kind, id: sole.id });
    if (sole.kind === 'dir') inner.push({ id: sole.id, path: path.posix.join(folder.path, name), relative: named });
  }
  for (const below of inner) {
    if (!await sourceFolder_walk(acts, below, tree)) return false;
  }
  return true;
}

/**
 * Reads a proved source folder whole, recursively, by id on the copy's
 * client: its folders, files and links, each listing in full and every row
 * placed, each folder before what it holds, and each folder's names
 * settled (a name distinct holders share is a twin, not an entry).
 *
 * @param acts - The client the source was proved on.
 * @param root - The source folder, by the id its proof gave, and its absolute path.
 * @returns Every entry below it, and every twin; Err when any listing was
 *   refused, cut short, or could not be placed (the reason stacked).
 *
 * @example
 * ```ts
 * const walked: Result<SourceTree> = await sourceTree_walk(acts, { id: 7, path: '/home/ada/study' });
 * ```
 */
export async function sourceTree_walk(acts: HolderClient, root: Omit<SourceFolder, 'relative'>): Promise<Result<SourceTree>> {
  const tree: SourceTree = { entries: [], twins: [] };
  return await sourceFolder_walk(acts, { ...root, relative: '' }, tree) ? { ok: true, value: tree } : { ok: false };
}

/** A copy under way: its client, where it writes, what each destination folder holds, and its tally. */
interface CopyRun {
  /** The client every proof and write goes to. */
  readonly acts: HolderClient;
  /** The destination folder the source becomes. */
  readonly dest: string;
  /** What each destination folder held when it was proved, and what the copy has written there since. */
  readonly held: Map<string, Set<string> | null>;
  /** Source entries below a folder that was not copied: skipped with it. */
  readonly skipped: string[];
  /** Entries written. */
  copied: number;
  /** Entries refused or failed. */
  failed: number;
}

/**
 * The names a destination folder holds, proved whole once per folder.
 *
 * @param run - The copy.
 * @param folder - The destination folder.
 * @returns The names held (what the copy writes there is added); null when the folder could not be proved (said).
 */
async function destinationNames_get(run: CopyRun, folder: string): Promise<Set<string> | null> {
  if (run.held.has(folder)) return run.held.get(folder) ?? null;
  const proved: Result<FolderHolders> = await folderHolders_prove(run.acts, folder);
  const names: Set<string> | null = proved.ok ? new Set(proved.value.keys()) : null;
  if (names === null) runtimeOutput_err(`  Warning: ${folder} could not be read whole: nothing is copied into it (${errorStack.stack_pop()?.message ?? 'no reason given'})\n`);
  run.held.set(folder, names);
  return names;
}

/**
 * Why a folder the copy asked for is not taken as the copy's.
 *
 * @param posted - What the post came to: a folder there already, or one there whose maker is not known.
 * @returns The words, after a colon.
 */
function folderNotMade_say(posted: FolderPosted): string {
  return posted === 'present'
    ? ': CUBE did not answer the request to make it, and a folder there now may not be the copy\'s; it is taken as held, and nothing is copied into it'
    : ': a folder arrived there first';
}

/**
 * Writes one source entry into its place, create-only.
 *
 * @param run - The copy.
 * @param entry - The entry.
 * @param target - Its place in the destination, proved free.
 * @returns True when written; false otherwise (said).
 */
async function entry_write(run: CopyRun, entry: SourceEntry, target: string): Promise<boolean> {
  if (entry.kind === 'dir') {
    runtimeOutput_data(`  Creating directory: ${target}\n`);
    const made: Result<FolderPosted> = await run.acts.folder_create(target);
    if (made.ok && made.value === 'made') return true;
    runtimeOutput_err(`  Warning: Failed to create directory ${target}${made.ok ? folderNotMade_say(made.value) : ''}\n`);
    return false;
  }
  runtimeOutput_data(`  Copying file: ${path.posix.basename(entry.relative)}\n`);
  const bytes: Buffer | null = await chrisIO.file_download(entry.id, run.acts.client);
  const written: boolean = bytes !== null && await file_createProved(run.acts, target, new Blob([new Uint8Array(bytes)]));
  if (!written) runtimeOutput_err(`  Warning: Failed to copy file ${entry.relative} to ${target}: ${bytes === null ? `its content (ID ${String(entry.id)}) could not be read` : errorStack.stack_pop()?.message ?? 'no reason given'}\n`);
  return written;
}

/**
 * Copies one source entry, unless its place is held or its folder was not
 * copied.
 *
 * @param run - The copy.
 * @param entry - The entry.
 */
async function entry_copy(run: CopyRun, entry: SourceEntry): Promise<void> {
  if (run.skipped.some((above: string): boolean => entry.relative.startsWith(`${above}/`))) return;
  const target: string = path.posix.join(run.dest, entry.relative);
  const names: Set<string> | null = await destinationNames_get(run, path.posix.dirname(target));
  const name: string = path.posix.basename(target);
  let done: boolean = false;
  if (entry.kind === 'link') runtimeOutput_err(`  Warning: ${entry.relative} is a link, and a link is not copied\n`);
  else if (names?.has(name) === true) runtimeOutput_err(`  Warning: ${target} is already held: nothing is copied onto it${entry.kind === 'dir' ? ', nor into it' : ''}\n`);
  else if (names !== null) done = await entry_write(run, entry, target);
  if (done) {
    names?.add(name);
    run.copied++;
    return;
  }
  run.failed++;
  if (entry.kind === 'dir') run.skipped.push(entry.relative);
}

/**
 * The destination folder a copy becomes, on proof: made when nothing holds
 * it, taken as it is when a folder does.
 *
 * @param acts - The copy's client.
 * @param dest - The destination folder.
 * @returns True when a folder is there to copy into; false otherwise (stacked).
 */
async function destinationRoot_settle(acts: HolderClient, dest: string): Promise<boolean> {
  const there: PathAnswer = await pathHolders_answer(dest, acts);
  if (there.kind === 'error') return false;
  if (there.kind === 'held' && there.holder.kind === 'dir') return true;
  if (there.kind !== 'absent') {
    errorStack.stack_push('error', `Destination exists: ${dest} is held by ${there.kind === 'held' ? `a ${there.holder.kind}` : holders_describe(there.holders)}; nothing was copied`);
    return false;
  }
  const made: Result<FolderPosted> = await acts.folder_create(dest);
  if (made.ok && made.value === 'present') errorStack.stack_push('error', `copy: ${dest}${folderNotMade_say('present')}`);
  return made.ok && made.value !== 'present';
}

/**
 * Copies a proved folder into a destination folder, create-only, on a bound client.
 *
 * @param acts - The client every proof and write goes to.
 * @param src - The source folder, by the id its proof gave, and its path.
 * @param dest - The folder it becomes.
 * @returns True when every entry was copied; false otherwise (said).
 */
async function tree_copy(acts: HolderClient, src: Omit<SourceFolder, 'relative'>, dest: string): Promise<boolean> {
  const walked: Result<SourceTree> = await sourceTree_walk(acts, src);
  if (!walked.ok) {
    errorStack.stack_push('error', `copy: ${src.path} could not be read whole: nothing was copied`);
    return false;
  }
  if (!await destinationRoot_settle(acts, dest)) return false;
  const run: CopyRun = { acts, dest, held: new Map(), skipped: [], copied: 0, failed: 0 };
  for (const twin of walked.value.twins) {
    runtimeOutput_err(`  Warning: ${holders_describe(twin.holders)} share ${path.posix.join(src.path, twin.relative)}: nothing is copied for that name\n`);
    run.failed++;
  }
  for (const entry of walked.value.entries) await entry_copy(run, entry);
  runtimeOutput_data(`Copied ${String(run.copied)} items, ${String(run.failed)} failed\n`);
  return run.failed === 0;
}

/**
 * The session's client, bound for a copy.
 *
 * @param target - The destination, for the words.
 * @returns The binding, or null (the reason stacked).
 */
async function copyClient_bind(target: string): Promise<HolderClient | null> {
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (bound.ok) return bound.value;
  errorStack.stack_push('error', `Could not copy to ${target}: there is no connection to CUBE. Nothing was copied.`);
  return null;
}

/**
 * Recursively copies a folder to a destination path within ChRIS,
 * create-only: the source proved one folder, fresh, and read whole by id
 * first, each destination folder proved whole once, and each child whose
 * name is held there refused and said.
 *
 * @param srcPath - The source folder's path.
 * @param destPath - The folder it becomes (made when nothing holds it; a folder there is copied into).
 * @returns True when every entry was copied; false otherwise (said).
 *
 * @example
 * ```ts
 * const copied: boolean = await files_copyRecursively('/home/ada/study', '/home/ada/study-copy');
 * ```
 */
export async function files_copyRecursively(srcPath: string, destPath: string): Promise<boolean> {
  const src: string = path.posix.resolve('/', srcPath);
  const acts: HolderClient | null = await copyClient_bind(destPath);
  if (acts === null) return false;
  const source: VfsOutcome<PathHolderRecord> = copySource_settle(await pathHolders_answer(src, acts), src, true);
  if (source.ok && source.value.kind === 'dir') return tree_copy(acts, { id: source.value.id, path: src }, path.posix.resolve('/', destPath));
  errorStack.stack_push('error', source.ok ? `Source is not a folder: ${src}` : source.reason ?? `Source could not be proved one folder: ${src}`);
  return false;
}

/**
 * Copies one proved file to a path, create-only.
 *
 * @param acts - The copy's client.
 * @param source - The file, as its proof named it.
 * @param dest - Its new path.
 * @returns What was stored, or why not (`EEXIST` a file there; `EISDIR`, `EPERM`, `EIO`).
 */
async function fileHolder_copy(acts: HolderClient, source: PathHolderRecord, dest: string): Promise<VfsOutcome<StoreDone>> {
  const bytes: Buffer | null = await chrisIO.file_download(source.id, acts.client);
  if (bytes === null) return vfs_fail('EIO', `the source file (ID ${String(source.id)}) could not be read`);
  return file_store(acts, dest, new Blob([new Uint8Array(bytes)]), 'refuse');
}

/**
 * Copies a single file from one ChRIS path to another nothing holds.
 *
 * @param srcPath - The source file's path.
 * @param destPath - The destination path, including the file's name.
 * @returns True when the destination holds the copy; false otherwise, with
 *   the reason on the error stack.
 *
 * @example
 * ```ts
 * const copied: boolean = await files_copy('/home/ada/a.txt', '/home/ada/b.txt');
 * ```
 */
export async function files_copy(srcPath: string, destPath: string): Promise<boolean> {
  const src: string = path.posix.resolve('/', srcPath);
  const dest: string = path.posix.resolve('/', destPath);
  const acts: HolderClient | null = await copyClient_bind(dest);
  if (acts === null) return false;
  const proof: PathAnswer = await pathHolders_answer(src, acts);
  if (proof.kind !== 'held' || proof.holder.kind !== 'file') {
    if (proof.kind !== 'error') errorStack.stack_push('error', `Source not found as one file: ${src}`);
    return false;
  }
  const copied: VfsOutcome<StoreDone> = await fileHolder_copy(acts, proof.holder, dest);
  if (!copied.ok && copied.reason !== undefined) errorStack.stack_push('error', copied.reason);
  return copied.ok;
}

/**
 * The source of a copy, proved: one file, or (recursively) one folder.
 *
 * @param proof - What holds the source.
 * @param src - Its path.
 * @param recursive - Whether a folder may be copied.
 * @returns The holder, or why it is not copied.
 */
function copySource_settle(proof: PathAnswer, src: string, recursive: boolean): VfsOutcome<PathHolderRecord> {
  if (proof.kind === 'error') return vfs_failFromStack(proof.notDirectory ? 'ENOTDIR' : 'EIO');
  if (proof.kind === 'absent') return vfs_fail('ENOENT', `Source not found: ${src}`);
  if (proof.kind === 'ambiguous') return vfs_fail('EPERM', `${holders_describe(proof.holders)} share ${src}, and neither is copied`);
  if (proof.holder.kind === 'link') return vfs_fail('EPERM', `${src} is a link, and a link is not copied`);
  if (proof.holder.kind === 'dir' && !recursive) return vfs_fail('EISDIR', `Source is a directory. Re-run with --recursive to copy: ${src}`);
  return vfs_ok(proof.holder);
}

/**
 * Copies what holds a path (the native mount's `cp`): the source and the
 * destination proved on one client; into a folder the destination holds,
 * or one written with a trailing slash, the copy keeps its name. A file is
 * stored create-only (a file there is `EEXIST`); a folder is copied with
 * {@link files_copyRecursively}'s rules.
 *
 * @param src - The source's absolute path.
 * @param dest - The destination's absolute path.
 * @param options - Whether a folder may be copied.
 * @returns Done, or why not.
 *
 * @example
 * ```ts
 * const copied: VfsOutcome = await path_copy('/home/ada/a.txt', '/home/ada/docs', { recursive: false });
 * ```
 */
export async function path_copy(src: string, dest: string, options: CpOptions): Promise<VfsOutcome> {
  const acts: HolderClient | null = await copyClient_bind(dest);
  if (acts === null) return vfs_failFromStack('EIO');
  const source: VfsOutcome<PathHolderRecord> = copySource_settle(await pathHolders_answer(src, acts), src, options.recursive === true);
  if (!source.ok) return source;
  const there: PathAnswer = await pathHolders_answer(dest, acts);
  if (there.kind === 'error') return vfs_failFromStack(there.notDirectory ? 'ENOTDIR' : 'EIO');
  const intoFolder: boolean = (there.kind === 'held' && there.holder.kind === 'dir') || dest.endsWith('/');
  const final: string = intoFolder ? path.posix.join(dest, path.posix.basename(src)) : dest;
  if (source.value.kind === 'dir') return await tree_copy(acts, { id: source.value.id, path: src }, final) ? vfs_ok(true) : vfs_failFromStack('EIO');
  const copied: VfsOutcome<StoreDone> = await fileHolder_copy(acts, source.value, final);
  if (copied.ok) return vfs_ok(true);
  if (copied.errno === 'EEXIST') {
    errorStack.stack_pop();
    return vfs_fail('EEXIST', `Destination exists: ${final} — mise cannot overwrite a file; remove it first`);
  }
  return copied.reason !== undefined ? copied : vfs_failFromStack(copied.errno);
}
