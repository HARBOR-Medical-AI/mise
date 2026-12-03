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
 * - files_copyTree, files_copyRecursively: copy a folder into a destination path, create-only.
 * - files_copy: copy one file to a path nothing holds.
 * - path_copy: the native mount's `cp`, on proof of the source and the destination.
 *
 * Typical usage:
 * ```ts
 * const copied: boolean = await files_copyRecursively('/home/ada/study', '/home/ada/study-copy');
 * ```
 *
 * Dependencies: the proofs of `./proof.js` (and its placing of a listing
 * read by id), the folder a copy goes into of `./copyFolder.js` (proved
 * again before a file's bytes are stored), the create-only write of
 * `./replace.js`, and cumin's
 * `chrisIO` (a file's bytes by id, on the bound client; the session's
 * client, bound as a `HolderClient`). Paths are absolute CUBE paths.
 *
 * @module
 */

import * as path from 'path';

import { chrisIO, errorStack, runtimeOutput_data, runtimeOutput_err, type FolderPosted, type FreshFolder, type HolderClient, type Result } from '@fnndsc/cumin';
import { childPath_join, copyShortfall_say, entryName_check, errno_words, vfs_fail, vfs_failFromStack, vfs_ok, type CopyRefusal, type CpOptions, type VfsErrno, type VfsOutcome } from '@fnndsc/fond';

import { copyClient_bind, copyFolder_proveOn, folderNotMade_say } from './copyFolder.js';
import type { PathHolder } from './index.js';
import { destination_isWithin } from './move.js';
import { folderHolders_prove, freshListingRows_place, holders_describe, pathHolders_answer, type AbsentProof, type FolderHolders, type HeldProof, type PathAnswer, type PathHolderRecord, type PathProof, type PlacedRow } from './proof.js';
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

/**
 * The folder a copy becomes: its path, what its first proof found there
 * (nothing, or a folder to merge into), and the check asked of every path
 * the copy writes.
 *
 * @example
 * ```ts
 * const root: CopyRoot = { path: '/home/ada/backup/study', proof: { kind: 'absent' } };
 * ```
 */
export interface CopyRoot {
  /** Its absolute path. */
  readonly path: string;
  /** What its first proof found there, carried through the walk of the source. */
  readonly proof: PathProof;
  /**
   * Asked of every path the copy is about to write.
   *
   * @param final - The path.
   * @returns Done when it may be written, or why not.
   */
  finalPath_check?(final: string): VfsOutcome;
}

/**
 * Why one entry was not written: the errno a kernel would give, and the words.
 *
 * @example
 * ```ts
 * const refused: EntryRefused = { errno: 'EEXIST', cause: 'already held' };
 * ```
 */
interface EntryRefused {
  /** Why, as an errno. */
  readonly errno: VfsErrno;
  /** Why, in words. */
  readonly cause: string;
}

/** A copy under way: its client, where it writes, what each destination folder holds, and its tally. */
interface CopyRun {
  /** The client every proof and write goes to. */
  readonly acts: HolderClient;
  /** The folder the source becomes, and the check of each path written. */
  readonly root: CopyRoot;
  /** What each destination folder held when it was proved, and what the copy has written there since. */
  readonly held: Map<string, Set<string> | null>;
  /** Source entries below a folder that was not copied: skipped with it. */
  readonly skipped: string[];
  /** Entries written. */
  copied: number;
  /** Entries refused or failed. */
  failed: number;
  /** Entries below a refused folder, never tried. */
  untried: number;
  /** The first entry refused, why, and its errno: the copy's own. */
  first: (CopyRefusal & EntryRefused) | null;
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
 * Writes one source entry into its place, create-only.
 *
 * @param run - The copy.
 * @param entry - The entry.
 * @param target - Its place in the destination, proved free.
 * @returns Null when written; else why not (said).
 */
async function entry_write(run: CopyRun, entry: SourceEntry, target: string): Promise<EntryRefused | null> {
  if (entry.kind === 'dir') {
    runtimeOutput_data(`  Creating directory: ${target}\n`);
    const made: Result<FolderPosted> = await run.acts.folder_create(target);
    if (made.ok && made.value === 'made') return null;
    const why: string = made.ok ? folderNotMade_say(made.value).slice(2) : 'CUBE refused to make it';
    runtimeOutput_err(`  Warning: Failed to create directory ${target}: ${why}\n`);
    return { errno: made.ok ? 'EEXIST' : 'EIO', cause: why };
  }
  runtimeOutput_data(`  Copying file: ${path.posix.basename(entry.relative)}\n`);
  const bytes: Buffer | null = await chrisIO.file_download(entry.id, run.acts.client);
  const written: boolean = bytes !== null && await file_createProved(run.acts, target, new Blob([new Uint8Array(bytes)]));
  if (written) return null;
  const why: string = bytes === null ? `its content (ID ${String(entry.id)}) could not be read` : errorStack.stack_pop()?.message ?? 'no reason given';
  runtimeOutput_err(`  Warning: Failed to copy file ${entry.relative} to ${target}: ${why}\n`);
  return { errno: 'EIO', cause: why };
}

/**
 * Places one source entry, unless the copy's check refuses its path, its
 * folder could not be read whole, or its name is held there.
 *
 * @param run - The copy.
 * @param entry - The entry.
 * @param target - Its place in the destination.
 * @returns Null when written; else why not (said).
 */
async function entry_place(run: CopyRun, entry: SourceEntry, target: string): Promise<EntryRefused | null> {
  if (entry.kind === 'link') {
    runtimeOutput_err(`  Warning: ${entry.relative} is a link, and a link is not copied\n`);
    return { errno: 'EPERM', cause: 'a link, and a link is not copied' };
  }
  const allowed: VfsOutcome = run.root.finalPath_check?.(target) ?? vfs_ok(true);
  if (!allowed.ok) {
    const why: string = allowed.reason ?? errno_words(allowed.errno);
    runtimeOutput_err(`  Warning: ${target} is not copied: ${why}\n`);
    return { errno: allowed.errno, cause: why };
  }
  const names: Set<string> | null = await destinationNames_get(run, path.posix.dirname(target));
  if (names === null) return { errno: 'EIO', cause: 'its folder could not be read whole' };
  const name: string = path.posix.basename(target);
  if (names.has(name)) {
    runtimeOutput_err(`  Warning: ${target} is already held: nothing is copied onto it${entry.kind === 'dir' ? ', nor into it' : ''}\n`);
    return { errno: 'EEXIST', cause: 'already held' };
  }
  const refused: EntryRefused | null = await entry_write(run, entry, target);
  if (refused === null) names.add(name);
  return refused;
}

/**
 * Copies one source entry, unless it lies below a folder that was not copied.
 *
 * @param run - The copy.
 * @param entry - The entry.
 */
async function entry_copy(run: CopyRun, entry: SourceEntry): Promise<void> {
  if (run.skipped.some((above: string): boolean => entry.relative.startsWith(`${above}/`))) {
    run.untried++;
    return;
  }
  const refused: EntryRefused | null = await entry_place(run, entry, path.posix.join(run.root.path, entry.relative));
  if (refused === null) {
    run.copied++;
    return;
  }
  run.failed++;
  run.first ??= { relative: entry.relative, ...refused };
  if (entry.kind === 'dir') run.skipped.push(entry.relative);
}

/**
 * What a proof found, in words.
 *
 * @param proof - The proof.
 * @returns `nothing`, `a file`, or the holders that share the path.
 */
function proofHolders_say(proof: PathProof): string {
  if (proof.kind === 'absent') return 'nothing';
  return proof.kind === 'held' ? `a ${proof.holder.kind}` : holders_describe(proof.holders);
}

/**
 * Whether a path still holds what its first proof found: still nothing, or
 * the same one holder.
 *
 * @param first - The first proof.
 * @param now - The proof made again.
 * @returns True when they agree.
 */
function proof_holds(first: PathProof, now: PathProof): boolean {
  if (first.kind === 'absent' || now.kind !== 'held') return first.kind === now.kind;
  return first.kind === 'held' && first.holder.kind === now.holder.kind && first.holder.id === now.holder.id;
}

/**
 * Proves again, once the source is read and before anything is written, the
 * folder the copy's root goes into and what holds the root's name, each by a
 * whole proof through its own parent. A folder gone there meanwhile would be
 * made again by the first folder the copy makes; a name taken, or shared
 * with a folder to merge into, is no longer what the first proof found.
 *
 * @param acts - The copy's client.
 * @param root - The folder the copy becomes, and its first proof.
 * @returns True when both stand as first proved; false otherwise (stacked).
 */
async function destinationRoot_reprove(acts: HolderClient, root: CopyRoot): Promise<boolean> {
  const parent: string = path.posix.dirname(root.path);
  const above: PathAnswer = await pathHolders_answer(parent, acts);
  if (above.kind === 'error') return false;
  if (above.kind !== 'held' || above.holder.kind !== 'dir') {
    errorStack.stack_push('error', `copy: ${parent} is no folder to copy into once the source was read (${proofHolders_say(above)} there): nothing was copied`);
    return false;
  }
  const now: PathAnswer = await pathHolders_answer(root.path, acts);
  if (now.kind === 'error') return false;
  if (proof_holds(root.proof, now)) return true;
  errorStack.stack_push('error', root.proof.kind === 'absent'
    ? `copy: ${root.path} was proved free, and ${proofHolders_say(now)} turned up there while the source was read: nothing was copied`
    : `copy: ${root.path} was a folder to copy into, and could not be proved one once the source was read (${proofHolders_say(now)} there): nothing was copied`);
  return false;
}

/**
 * The destination folder a copy becomes, on its first proof: taken as it
 * is when a folder was there (a merge), made when nothing was. That proof
 * holds across the walk of the source, proved again through the folder it
 * goes into before anything is written: a folder that turns up at a root
 * proved free (CUBE answers that one was there, or that one is there and
 * who made it is not known) refuses the copy, and nothing is written.
 *
 * @param acts - The copy's client.
 * @param root - The folder it becomes, and its first proof.
 * @returns True when a folder is there to copy into; false otherwise (stacked).
 */
async function destinationRoot_settle(acts: HolderClient, root: CopyRoot): Promise<boolean> {
  const there: PathProof = root.proof;
  const merge: boolean = there.kind === 'held' && there.holder.kind === 'dir';
  if (!merge && there.kind !== 'absent') {
    errorStack.stack_push('error', `Destination exists: ${root.path} is held by ${proofHolders_say(there)}; nothing was copied`);
    return false;
  }
  if (!await destinationRoot_reprove(acts, root)) return false;
  if (merge) return true;
  const made: Result<FolderPosted> = await acts.folder_create(root.path);
  if (!made.ok) return false;
  if (made.value === 'made') return true;
  errorStack.stack_push('error', made.value === 'present'
    ? `copy: ${root.path}${folderNotMade_say('present')}`
    : `copy: ${root.path} was proved free, and a folder turned up there before the copy made it: nothing was copied`);
  return false;
}

/**
 * Copies a proved folder into a destination folder, create-only, on a
 * bound client: the source read whole first, then the destination's root
 * settled on its first proof (a folder there for a merge proved again),
 * then each entry. A shortfall is said whole:
 * the first entry refused and why, how many, and how many were not tried.
 *
 * @param acts - The client every proof and write goes to.
 * @param src - The source folder, by the id its proof gave, and its path.
 * @param root - The folder it becomes, its first proof, and the check of each path written.
 * @returns Null when every entry was copied; else the errno of the first
 *   entry refused (`EIO` when nothing could be begun), the shortfall stacked.
 */
async function tree_copy(acts: HolderClient, src: Omit<SourceFolder, 'relative'>, root: CopyRoot): Promise<VfsErrno | null> {
  const walked: Result<SourceTree> = await sourceTree_walk(acts, src);
  if (!walked.ok) {
    errorStack.stack_push('error', `copy: ${src.path} could not be read whole: nothing was copied`);
    return 'EIO';
  }
  if (!await destinationRoot_settle(acts, root)) return 'EIO';
  const run: CopyRun = { acts, root, held: new Map(), skipped: [], copied: 0, failed: 0, untried: 0, first: null };
  // A folder proved there for a merge is proved again once the source is read: one gone meanwhile takes nothing, an empty source included.
  if (root.proof.kind === 'held' && await destinationNames_get(run, root.path) === null) {
    errorStack.stack_push('error', `copy: ${root.path} was a folder to copy into, and could not be proved one once the source was read: nothing was copied`);
    return 'EIO';
  }
  for (const twin of walked.value.twins) {
    runtimeOutput_err(`  Warning: ${holders_describe(twin.holders)} share ${path.posix.join(src.path, twin.relative)}: nothing is copied for that name\n`);
    run.failed++;
    run.first ??= { relative: twin.relative, cause: `${holders_describe(twin.holders)} share it`, errno: 'EPERM' };
  }
  for (const entry of walked.value.entries) await entry_copy(run, entry);
  runtimeOutput_data(`Copied ${String(run.copied)} items, ${String(run.failed)} failed\n`);
  if (run.failed === 0) return null;
  const total: number = walked.value.entries.length + walked.value.twins.length;
  errorStack.stack_push('error', copyShortfall_say(root.path, { total, failed: run.failed, untried: run.untried, first: run.first === null ? null : { relative: run.first.relative, cause: run.first.cause } }));
  return run.first?.errno ?? 'EIO';
}

/**
 * Recursively copies a folder to a destination path within ChRIS,
 * create-only: the source proved one folder, fresh, and the destination's
 * root proved before the source is read whole by id; each destination
 * folder proved whole once, and each child whose name is held there
 * refused and said.
 *
 * @param srcPath - The source folder's path.
 * @param destPath - The folder it becomes (made when nothing holds it; a folder there is copied into).
 * @param options - The check asked of every path the copy writes, its root first.
 * @returns Done when every entry was copied; else the errno and why (a
 *   check's own refusal, `EXDEV` or `EINVAL`, as it gave it).
 *
 * @example
 * ```ts
 * const copied: VfsOutcome = await files_copyTree('/home/ada/study', '/home/ada/study-copy');
 * ```
 */
export async function files_copyTree(srcPath: string, destPath: string, options: Pick<CpOptions, 'finalPath_check'> = {}): Promise<VfsOutcome> {
  const src: string = path.posix.resolve('/', srcPath);
  const dest: string = path.posix.resolve('/', destPath);
  const self: VfsOutcome | null = copyIntoSelf_refuse(src, dest, 'dir');
  if (self !== null) return self;
  const acts: HolderClient | null = await copyClient_bind(destPath);
  if (acts === null) return vfs_failFromStack('EIO');
  const source: VfsOutcome<PathHolderRecord> = copySource_settle(await pathHolders_answer(src, acts), src, true);
  if (!source.ok) return source.reason === undefined ? vfs_fail(source.errno, `Source could not be proved one folder: ${src}`) : source;
  if (source.value.kind !== 'dir') return vfs_fail('ENOTDIR', `Source is not a folder: ${src}`);
  const there: PathAnswer = await pathHolders_answer(dest, acts);
  if (there.kind === 'error') return vfs_failFromStack(there.notDirectory ? 'ENOTDIR' : 'EIO');
  const allowed: VfsOutcome = options.finalPath_check?.(dest) ?? vfs_ok(true);
  if (!allowed.ok) return allowed.reason === undefined ? vfs_fail(allowed.errno, `copy: ${dest}: ${errno_words(allowed.errno)}`) : allowed;
  const refused: VfsErrno | null = await tree_copy(acts, { id: source.value.id, path: src }, { path: dest, proof: there, ...rootCheck_bind(options) });
  return refused === null ? vfs_ok(true) : vfs_failFromStack(refused);
}

/**
 * {@link files_copyTree}, answered true or false, the reason on the error stack.
 *
 * @param srcPath - The source folder's path.
 * @param destPath - The folder it becomes.
 * @param options - The check asked of every path the copy writes, its root first.
 * @returns True when every entry was copied; false otherwise (said).
 *
 * @example
 * ```ts
 * const copied: boolean = await files_copyRecursively('/home/ada/study', '/home/ada/study-copy');
 * ```
 */
export async function files_copyRecursively(srcPath: string, destPath: string, options: Pick<CpOptions, 'finalPath_check'> = {}): Promise<boolean> {
  const copied: VfsOutcome = await files_copyTree(srcPath, destPath, options);
  if (!copied.ok) errorStack.stack_push('error', copied.reason ?? errno_words(copied.errno));
  return copied.ok;
}

/**
 * The refusal of a copy whose final path is its source, or, for a folder,
 * lies inside it: compared on the paths the copy was given, before anything
 * is read or written.
 *
 * @param src - The source's absolute path.
 * @param final - The copy's own path.
 * @param kind - What the source is.
 * @returns `EINVAL` with the words, or null when the copy may go there.
 */
function copyIntoSelf_refuse(src: string, final: string, kind: PathHolder): VfsOutcome | null {
  if (final !== src && (kind !== 'dir' || !destination_isWithin(src, final))) return null;
  return vfs_fail('EINVAL', `cannot copy ${src} to ${final}: a destination inside what is copied`);
}

/**
 * The check a copy's root carries, when one was given.
 *
 * @param options - The copy's options.
 * @returns The check as a root's, or nothing.
 */
function rootCheck_bind(options: Pick<CpOptions, 'finalPath_check'>): Pick<CopyRoot, 'finalPath_check'> {
  const given: CpOptions['finalPath_check'] = options.finalPath_check;
  if (given === undefined) return {};
  return {
    finalPath_check(final: string): VfsOutcome {
      return given(final);
    },
  };
}

/**
 * Copies one proved file to a path, create-only. The folder the copy was
 * chosen to go into, when it was, is proved one folder again once the bytes
 * are read and before they are stored: one gone meanwhile would be made
 * again by the store.
 *
 * @param acts - The copy's client.
 * @param source - The file, as its proof named it.
 * @param dest - Its new path.
 * @param into - The folder the copy was chosen to go into, proved one; null when `dest` was the copy's own path as asked.
 * @returns What was stored, or why not (`EEXIST` a file there; `ENOENT`,
 *   `ENOTDIR`, `EPERM` for the folder it goes into no longer one; `EISDIR`, `EIO`).
 */
async function fileHolder_copy(acts: HolderClient, source: PathHolderRecord, dest: string, into: string | null = null): Promise<VfsOutcome<StoreDone>> {
  const bytes: Buffer | null = await chrisIO.file_download(source.id, acts.client);
  if (bytes === null) return vfs_fail('EIO', `the source file (ID ${String(source.id)}) could not be read`);
  const still: VfsOutcome = into === null ? vfs_ok(true) : await copyFolder_proveOn(acts, into);
  if (!still.ok) return vfs_fail(still.errno, `copy: ${still.reason ?? `${into ?? dest} is not a folder to copy into`} once the source was read: nothing was copied`);
  // A copy into a folder never makes it: one gone by the time the store
  // proves its own path refuses, where a free path would make it again.
  return file_store(acts, dest, new Blob([new Uint8Array(bytes)]), 'refuse', into !== null);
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

/** Where a copy goes: its final path, what the first proof of that path found there, and the folder it was chosen to go into. */
interface CopyTarget {
  /** The copy's own path. */
  readonly final: string;
  /** What holds it now. */
  readonly proof: PathProof;
  /** The destination proved one folder, the copy going in under a name; null when the destination is the copy's own path. */
  readonly into: string | null;
}

/**
 * The one place a copy's final path is chosen: into a destination proved
 * one folder, under the name asked (one component, directly inside it) or
 * the source's own; otherwise the destination is the copy's own path. A
 * destination that must be a folder and is not is refused: `ENOENT` for
 * nothing there, `ENOTDIR` for a file or a link, `EPERM` for several.
 *
 * @param acts - The copy's client.
 * @param src - The source's path.
 * @param dest - The destination as asked.
 * @param options - Whether a folder is required there, and the name.
 * @returns The final path and its proof, or why the copy may not be made.
 */
async function copyTarget_settle(acts: HolderClient, src: string, dest: string, options: CpOptions): Promise<VfsOutcome<CopyTarget>> {
  const there: PathAnswer = await pathHolders_answer(dest, acts);
  if (there.kind === 'error') return vfs_failFromStack(there.notDirectory ? 'ENOTDIR' : 'EIO');
  if (there.kind === 'held' && there.holder.kind === 'dir') return folderTarget_settle(acts, src, dest, options);
  if (there.kind === 'ambiguous') return vfs_fail('EPERM', `${holders_describe(there.holders)} share ${dest}: nothing was copied`);
  if (options.intoFolder !== true) return vfs_ok({ final: dest, proof: there, into: null });
  return folderMissing_refuse(there, dest);
}

/**
 * A copy's final path inside a destination proved one folder: under the
 * name asked, or the source's own, directly inside it, and proved there.
 *
 * @param acts - The copy's client.
 * @param src - The source's path.
 * @param dest - The destination folder.
 * @param options - The name the copy takes in a folder.
 * @returns The final path and its proof, or why the copy may not be made.
 */
async function folderTarget_settle(acts: HolderClient, src: string, dest: string, options: CpOptions): Promise<VfsOutcome<CopyTarget>> {
  const final: VfsOutcome<string> = childPath_join(dest, options.name ?? path.posix.basename(src));
  if (!final.ok) return final;
  const inside: PathAnswer = await pathHolders_answer(final.value, acts);
  if (inside.kind === 'error') return vfs_failFromStack(inside.notDirectory ? 'ENOTDIR' : 'EIO');
  return vfs_ok({ final: final.value, proof: inside, into: dest });
}

/**
 * The refusal of a copy into a destination that must be one folder and is
 * not: `ENOENT` for nothing there, `ENOTDIR` for what is there instead.
 *
 * @param there - The destination's proof: nothing, or one holder that is no folder.
 * @param dest - The destination.
 * @returns The refusal.
 */
function folderMissing_refuse(there: AbsentProof | HeldProof, dest: string): VfsOutcome<never> {
  return there.kind === 'absent'
    ? vfs_fail('ENOENT', `${dest}: no folder is there to copy into; nothing was copied`)
    : vfs_fail('ENOTDIR', `${dest} is a ${there.holder.kind === 'dir' ? 'folder' : there.holder.kind}, not a folder to copy into; nothing was copied`);
}

/**
 * Copies what holds a path (the native mount's `cp`): the source and the
 * destination proved on one client, the final path chosen once
 * ({@link copyTarget_settle}), never inside what is copied (`EINVAL`), and
 * asked of the dispatcher's check before anything is written. A file is
 * stored create-only (a file there is `EEXIST`); a folder is copied with
 * {@link files_copyRecursively}'s rules, its root's first proof carried
 * through the walk of the source.
 *
 * @param src - The source's absolute path.
 * @param dest - The destination's absolute path.
 * @param options - Whether a folder may be copied, whether the destination
 *   must be one folder, the name the copy takes in a folder, and the check
 *   of each path written.
 * @returns Done, or why not.
 *
 * @example
 * ```ts
 * const copied: VfsOutcome = await path_copy('/home/ada/a.txt', '/home/ada/docs', { recursive: false });
 * ```
 */
export async function path_copy(src: string, dest: string, options: CpOptions): Promise<VfsOutcome> {
  const named: VfsOutcome<string> = entryName_check(options.name ?? path.posix.basename(src));
  if (options.name !== undefined && !named.ok) return named;
  const acts: HolderClient | null = await copyClient_bind(dest);
  if (acts === null) return vfs_failFromStack('EIO');
  const source: VfsOutcome<PathHolderRecord> = copySource_settle(await pathHolders_answer(src, acts), src, options.recursive === true);
  if (!source.ok) return source;
  const target: VfsOutcome<CopyTarget> = await copyTarget_settle(acts, src, dest, options);
  if (!target.ok) return target;
  const { final, proof, into }: CopyTarget = target.value;
  const allowed: VfsOutcome = copyIntoSelf_refuse(src, final, source.value.kind) ?? options.finalPath_check?.(final) ?? vfs_ok(true);
  if (!allowed.ok) return allowed;
  if (source.value.kind === 'dir') {
    const refused: VfsErrno | null = await tree_copy(acts, { id: source.value.id, path: src }, { path: final, proof, ...rootCheck_bind(options) });
    return refused === null ? vfs_ok(true) : vfs_failFromStack(refused);
  }
  return fileCopy_settle(await fileHolder_copy(acts, source.value, final, into), final);
}

/**
 * What one file's create-only copy came to, as `cp` says it: a file at the
 * final path is `EEXIST` in words of its own (the store's reason dropped),
 * any other failure its own reason or the stack's.
 *
 * @param copied - The store's outcome.
 * @param final - The copy's final path.
 * @returns Done, or why not.
 */
function fileCopy_settle(copied: VfsOutcome<StoreDone>, final: string): VfsOutcome {
  if (copied.ok) return vfs_ok(true);
  if (copied.errno === 'EEXIST') {
    errorStack.stack_pop();
    return vfs_fail('EEXIST', `Destination exists: ${final} — mise cannot overwrite a file; remove it first`);
  }
  return copied.reason !== undefined ? copied : vfs_failFromStack(copied.errno);
}
