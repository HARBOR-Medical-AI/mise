/**
 * @file Places on this machine for what arrives from elsewhere, and the one writer that puts bytes there.
 *
 * A download names its files by what CUBE (or a session) says. Every such name is placed under a folder the
 * operator chose, and only fond can say a path was placed: a `PlacedPath` is a frozen token whose facts live in a
 * map only this module holds, so a cast, an `any`, a copied or changed object is refused by every writer here.
 *
 * Two origins, and only two:
 * - `operatorFolder_place` / `operatorFile_place`: the destination the operator typed (or authorized), kept as
 *   they said it. Its root is recorded by identity (device and inode) and by its real spelling.
 * - `placed_child`: a name that arrived, placed under a token already made, so every place chains to the
 *   operator's root.
 *
 * The writer never opens the final name for writing. It writes a fresh owner-only temporary file beside it,
 * proves after opening that the temporary file is where it should be (inside the operator's root, the same file
 * the handle holds), streams, syncs, sets the final mode through the handle, and renames over the name. The
 * rename is the commit point: before it the prior file is untouched; after it a failed check is reported, never
 * repaired by path.
 *
 * Guarantee: an existing file outside the operator's root is never opened for writing. On Linux with a real
 * procfs (heldWriter.ts) every create, rename and cleanup is made relative to folders held as descriptors, so a
 * folder swapped for a link never takes a byte outside, and a held folder moved out of the root is refused
 * before the commit and reported as unconfirmed after it; the temporary file's inode is pinned until its
 * publication is proved. Elsewhere (macOS, a hardened /proc) the pathname writer here is used: every create,
 * rename and cleanup stays inside the root while no other local process changes folders inside it during the
 * write, and a process that does can leave a temporary file or an empty folder outside, which is said.
 *
 * Key components:
 * - PlacedPath, operatorFolder_place, operatorFile_place, placed_child: the places.
 * - placedFolder_make, placedFile_write: the only makers.
 * - placedCapabilities_set: what the platform offers (a test's seam).
 *
 * Typical usage:
 * ```ts
 * const root: Placing = operatorFolder_place('./out', true);
 * const file: Placing = root.ok ? placed_child(root.placed, 'anat/t1.nii') : root;
 * if (file.ok) await placedFile_write(file.placed, stream, { mode: 0o600 });
 * ```
 *
 * Dependencies: Node's fs, path, crypto, child_process (macOS ACL reading).
 *
 * @module
 */

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { accessSync, constants as fsConstants, lstatSync, mkdirSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, type BigIntStats, type Stats } from 'node:fs';
import { open as fileOpen, type FileHandle } from 'node:fs/promises';
import * as path from 'node:path';
import { Readable } from 'node:stream';

import { heldFile_write, heldFolder_make, heldFolders_available } from './heldWriter.js';
import { namePart_judge } from './hostPlace.js';
import { UnconfirmedPublication } from './publication.js';

/**
 * A place fond made: a frozen token; what it means is held by fond alone.
 *
 * @example
 * ```ts
 * const placed: PlacedPath = placing.placed; // only ever from fond
 * ```
 */
export interface PlacedPath {
  /** Where it is, for showing and for counting collisions (the writers read fond's own record, never this). */
  readonly place: string;
}

/**
 * A place made.
 *
 * @example
 * ```ts
 * if (placing.ok) use(placing.placed);
 * ```
 */
export interface PlacedOk {
  /** It was placed. */
  readonly ok: true;
  /** The token. */
  readonly placed: PlacedPath;
}

/**
 * A place refused.
 *
 * @example
 * ```ts
 * if (!placing.ok) report(placing.reason);
 * ```
 */
export interface PlacedRefusal {
  /** It was not placed. */
  readonly ok: false;
  /** Why. */
  readonly reason: string;
}

/** Where a place was refused, or the place. */
export type Placing = PlacedOk | PlacedRefusal;

/** The operator's root, held by identity and by real spelling. */
interface RootRecord {
  /** Its real path when the token was made. */
  readonly real: string;
  /** Its device. */
  readonly dev: bigint;
  /** Its inode. */
  readonly ino: bigint;
}

/** What a token means. */
interface PlaceRecord {
  /** The operator's root it chains to. */
  readonly root: RootRecord;
  /** The parts from the root to the place (empty for the root itself). */
  readonly parts: readonly string[];
}

/**
 * What the platform offers the writer.
 *
 * @example
 * ```ts
 * const restore = placedCapabilities_set({ noFollow: false });
 * ```
 */
export interface PlacedCapabilities {
  /** Whether opening can refuse a link at the final name (O_NOFOLLOW). */
  noFollow: boolean;
  /** The platform, for name rules and ACLs. */
  platform: NodeJS.Platform;
  /** Reads whether a folder holds an inheritable allow ACL entry (macOS); null where there are none to read. */
  inheritableAllow_read: (folder: string) => boolean;
  /** Whether folders are held as descriptors (Linux, a real procfs): the writer then works relative to them. */
  held: boolean;
}

/** The records of every token fond has made. */
const RECORDS: WeakMap<PlacedPath, PlaceRecord> = new WeakMap();

/** Names a temporary file of the writer starts with; refused when they arrive from elsewhere. */
export const PART_PREFIX: string = '.mise-part-';

/** The capabilities in use. */
let capabilities: PlacedCapabilities = {
  noFollow: typeof fsConstants.O_NOFOLLOW === 'number',
  platform: process.platform,
  inheritableAllow_read: (folder: string): boolean => process.platform === 'darwin' && macAcl_inheritableAllow(folder),
  held: heldFolders_available(),
};

/**
 * Replaces what the platform is taken to offer (a test's seam), returning the restore.
 *
 * @param given - The capabilities to use.
 * @returns The call that restores the previous ones.
 *
 * @example
 * ```ts
 * const restore = placedCapabilities_set({ noFollow: false });
 * ```
 */
export function placedCapabilities_set(given: Partial<PlacedCapabilities>): () => void {
  const previous: PlacedCapabilities = capabilities;
  capabilities = { ...capabilities, ...given };
  return (): void => { capabilities = previous; };
}

/**
 * Whether a macOS folder holds an inheritable allow entry (one a new file there would get), read from `ls -lde`.
 *
 * @param folder - The folder.
 * @returns True when it does (or when it could not be read: then owner-only cannot be established).
 */
function macAcl_inheritableAllow(folder: string): boolean {
  const listing: SpawnSyncReturns<string> = spawnSync('/bin/ls', ['-lde', folder], { encoding: 'utf8' });
  if (listing.status !== 0) return true;
  return aclListing_inheritableAllow(listing.stdout);
}

/**
 * Whether macOS's `ls -lde` listing of a folder shows an inheritable allow entry: an ACE line (`N: who allow
 * rights`) whose rights include file_inherit or directory_inherit.
 *
 * @param listing - What `ls -lde` printed.
 * @returns True when one is there.
 *
 * @example
 * ```ts
 * aclListing_inheritableAllow(' 0: user:bob allow read,file_inherit'); // true
 * ```
 */
export function aclListing_inheritableAllow(listing: string): boolean {
  return listing.split('\n').some((line: string): boolean => /^\s*\d+:/.test(line) && /\ballow\b/.test(line) && /\b(file_inherit|directory_inherit)\b/.test(line));
}

/**
 * Mints a token for a record.
 *
 * @param record - What it means.
 * @returns The token.
 */
function token_mint(record: PlaceRecord): PlacedPath {
  const token: PlacedPath = Object.freeze({ place: path.join(record.root.real, ...record.parts) });
  RECORDS.set(token, record);
  return token;
}

/**
 * The record of a token fond made, or the refusal of anything else.
 *
 * @param token - What was given.
 * @returns Its record.
 * @throws {Error} When fond did not make it.
 */
function record_read(token: PlacedPath): PlaceRecord {
  // (A primitive or a lookalike is simply not in the map.)
  const record: PlaceRecord | undefined = RECORDS.get(token);
  if (record === undefined) throw new Error('refused: not a place fond made; nothing was written');
  return record;
}

/**
 * The code of a filesystem error.
 *
 * @param error - The error.
 * @returns Its code, or EIO.
 */
function code_read(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? 'EIO';
}

/**
 * A folder that stands, by real path and identity, or why not.
 *
 * @param folder - The folder.
 * @returns Its root record, or the reason.
 */
function folder_hold(folder: string): RootRecord | string {
  try {
    const real: string = realpathSync.native(folder);
    const stood: BigIntStats = statSync(real, { bigint: true });
    if (!stood.isDirectory()) return `${JSON.stringify(folder)} is not a folder`;
    return { real, dev: stood.dev, ino: stood.ino };
  } catch (error: unknown) {
    return `${JSON.stringify(folder)} could not be looked at (${code_read(error)})`;
  }
}

/**
 * Proves the operator's root is still the folder it was: the same identity at the same real spelling.
 *
 * @param root - The root.
 * @throws {Error} When it is not.
 */
function root_prove(root: RootRecord): void {
  let real: string;
  let stood: BigIntStats;
  try {
    real = realpathSync.native(root.real);
    stood = statSync(root.real, { bigint: true });
  } catch (error: unknown) {
    throw new Error(`refused: the destination ${JSON.stringify(root.real)} could not be looked at (${code_read(error)}); nothing was written`);
  }
  if (real !== root.real || stood.dev !== root.dev || stood.ino !== root.ino) throw new Error(`refused: the destination ${JSON.stringify(root.real)} is no longer the folder it was; nothing was written`);
}

/**
 * Proves a folder under the root is a real folder at exactly its place (no link on the way).
 *
 * @param root - The root.
 * @param folder - The folder's expected real path.
 * @throws {Error} When it is not.
 */
function folder_prove(root: RootRecord, folder: string): void {
  root_prove(root);
  let real: string;
  let stood: Stats;
  try {
    stood = lstatSync(folder);
    real = realpathSync.native(folder);
  } catch (error: unknown) {
    throw new Error(`refused: ${JSON.stringify(folder)} could not be looked at (${code_read(error)}); nothing was written`);
  }
  if (!stood.isDirectory() || stood.isSymbolicLink() || real !== folder) throw new Error(`refused: ${JSON.stringify(folder)} is not a folder of its own inside the destination; nothing was written`);
}

/** The nearest standing folder on a path's way, and the operator's parts below it still to be made. */
interface AnchoredRoot {
  /** The folder, held. */
  root: RootRecord;
  /** The parts below it that do not yet stand. */
  missing: string[];
}

/**
 * The nearest folder that stands on the way to a path, and the operator's own parts below it that do not yet
 * (made later, each proved, by the writer's folder maker): nothing is created here.
 *
 * @param target - The path the operator named, absolute.
 * @returns The held folder and the missing parts, or the reason.
 */
function operatorAnchor_hold(target: string): AnchoredRoot | string {
  const missing: string[] = [];
  let existing: string = target;
  for (;;) {
    try {
      lstatSync(existing);
      break;
    } catch (error: unknown) {
      if (code_read(error) !== 'ENOENT') return `${JSON.stringify(existing)} could not be looked at (${code_read(error)})`;
      const parent: string = path.dirname(existing);
      if (parent === existing) return `nothing of ${JSON.stringify(target)} exists`;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
  for (const part of missing) {
    const judged: string | null = namePart_judge(part, capabilities.platform);
    if (judged !== null) return `${JSON.stringify(part)} ${judged}`;
  }
  const root: RootRecord | string = folder_hold(existing);
  return typeof root === 'string' ? root : { root, missing };
}

/**
 * Places the folder the operator named as a download's destination. Its nearest standing folder is held by
 * identity and real spelling as the root every name under it chains to; when `create` allows, the operator's
 * missing folders are part of the place, made later (each proved) by `placedFolder_make` or the writer. Nothing is
 * created here.
 *
 * @param operand - The destination as the operator typed it.
 * @param create - Whether a missing folder (and missing parents) may be part of the place.
 * @returns The folder's token, or why not.
 *
 * @example
 * ```ts
 * const placing: Placing = operatorFolder_place('./out', true);
 * ```
 */
export function operatorFolder_place(operand: string, create: boolean): Placing {
  const target: string = path.resolve(operand);
  if (!create) {
    const held: RootRecord | string = folder_hold(target);
    if (typeof held === 'string') return { ok: false, reason: `refused: ${held}; nothing was written` };
    return { ok: true, placed: token_mint({ root: held, parts: [] }) };
  }
  const anchored: AnchoredRoot | string = operatorAnchor_hold(target);
  if (typeof anchored === 'string') return { ok: false, reason: `refused: ${anchored}; nothing was written` };
  if (anchored.missing.length === 0 && !statSync(anchored.root.real).isDirectory()) return { ok: false, reason: `refused: ${JSON.stringify(target)} is not a folder; nothing was written` };
  return { ok: true, placed: token_mint({ root: anchored.root, parts: anchored.missing }) };
}

/**
 * Places the file the operator named exactly (`download x ./notes.txt`): its folder (made when missing) is the
 * root, and the file keeps the operator's own name.
 *
 * @param operand - The file as the operator typed it.
 * @returns The file's token, or why not.
 *
 * @example
 * ```ts
 * const placing: Placing = operatorFile_place('./notes.txt');
 * ```
 */
export function operatorFile_place(operand: string): Placing {
  const target: string = path.resolve(operand);
  const name: string = path.basename(target);
  const judged: string | null = namePart_judge(name, capabilities.platform);
  if (judged !== null) return { ok: false, reason: `refused: the destination ${JSON.stringify(name)} ${judged}; nothing was written` };
  const folder: Placing = operatorFolder_place(path.dirname(target), true);
  if (!folder.ok) return folder;
  const record: PlaceRecord = record_read(folder.placed);
  return { ok: true, placed: token_mint({ root: record.root, parts: [...record.parts, name] }) };
}

/**
 * Places a name that arrived (a CUBE row's name inside the folder downloaded, a delivery's filename) under a place
 * fond made: each part a plain name for this platform, never a writer's temporary name, never leaving the root
 * by a link that stands on its way.
 *
 * @param parent - Where it goes.
 * @param name - The name as it arrived, `/`-separated.
 * @returns Its token, or why not.
 *
 * @example
 * ```ts
 * const child: Placing = placed_child(folder, 'anat/t1.nii');
 * ```
 */
export function placed_child(parent: PlacedPath, name: string): Placing {
  const record: PlaceRecord = record_read(parent);
  const shown: string = JSON.stringify(name);
  if (name.length === 0) return { ok: false, reason: 'refused: an empty name' };
  if (path.posix.isAbsolute(name)) return { ok: false, reason: `refused: ${shown} is an absolute path, not a name` };
  // Parts are split at `/` only: a `\\` inside a ChRIS name is part of that name on POSIX, never a folder, and refused
  // on Windows, where it would be one.
  const parts: string[] = name.split('/');
  const judged: string | null = arrivedParts_judge(shown, parts);
  if (judged !== null) return { ok: false, reason: judged };
  const all: string[] = [...record.parts, ...parts];
  const stood: string | null = arrivedWay_judge(shown, record.root.real, all);
  if (stood !== null) return { ok: false, reason: stood };
  return { ok: true, placed: token_mint({ root: record.root, parts: all }) };
}

/**
 * Why the parts of a name that arrived are not each a plain name for this platform (on Windows a `\\` is a folder
 * there, so refused), or one fond keeps for a writer's temporary file; the first part refused says it.
 *
 * @param shown - The name as it is quoted to the operator.
 * @param parts - Its `/`-separated parts, in order.
 * @returns Null when every part is plain, else the refusal.
 */
function arrivedParts_judge(shown: string, parts: readonly string[]): string | null {
  for (const part of parts) {
    if (capabilities.platform === 'win32' && part.includes('\\')) return `refused: ${shown} has a \\, which this machine reads as a folder`;
    const judged: string | null = namePart_judge(part, capabilities.platform);
    if (judged !== null) return `refused: ${shown} ${judged}`;
    if (part.startsWith(PART_PREFIX)) return `refused: ${shown}: a name this machine keeps for its own unfinished files`;
  }
  return null;
}

/**
 * Why what stands of a placed name's way is not folders of their own: each part before the last that is there must
 * be a folder and not a link (the last may be anything); the first part not there ends the look, and a part that
 * could not be looked at refuses.
 *
 * @param shown - The name as it is quoted to the operator.
 * @param real - The real path of the root the parts are under.
 * @param all - Every part from the root, in order.
 * @returns Null when the way may be taken, else the refusal.
 */
function arrivedWay_judge(shown: string, real: string, all: readonly string[]): string | null {
  let current: string = real;
  for (const [at, part] of all.entries()) {
    current = path.join(current, part);
    let stood: Stats;
    try {
      stood = lstatSync(current);
    } catch (error: unknown) {
      if (code_read(error) === 'ENOENT') break;
      return `refused: ${shown} passes through a place that could not be looked at (${code_read(error)})`;
    }
    const last: boolean = at === all.length - 1;
    if (!last && (stood.isSymbolicLink() || !stood.isDirectory())) return `refused: ${shown} passes through ${JSON.stringify(current)}, which is not a folder of its own`;
  }
  return null;
}

/**
 * The folder a placed file or folder is in, as a place (null for the operator's root itself).
 *
 * @param placed - The place.
 * @returns Its folder's token, or null.
 *
 * @example
 * ```ts
 * const folder: PlacedPath | null = placed_parent(file);
 * ```
 */
export function placed_parent(placed: PlacedPath): PlacedPath | null {
  const record: PlaceRecord = record_read(placed);
  if (record.parts.length === 0) return null;
  return token_mint({ root: record.root, parts: record.parts.slice(0, -1) });
}

/**
 * Makes a placed folder: each missing part from the root down, owner-only, each proved after it is made (a folder
 * of its own at exactly its place, the root unchanged); a part made and then not proved is removed again.
 *
 * @param placed - The folder's token.
 * @throws {Error} When a part cannot be made or proved.
 *
 * @example
 * ```ts
 * placedFolder_make(child.placed);
 * ```
 */
export function placedFolder_make(placed: PlacedPath): void {
  const record: PlaceRecord = record_read(placed);
  if (capabilities.held) {
    heldFolder_make(record.root, record.parts, { root_prove: (): void => { root_prove(record.root); } });
    return;
  }
  root_prove(record.root);
  let current: string = record.root.real;
  for (const part of record.parts) {
    current = path.join(current, part);
    let made: Stats | null = null;
    try {
      mkdirSync(current, { mode: 0o700 });
      made = lstatSync(current);
    } catch (error: unknown) {
      if (code_read(error) !== 'EEXIST') throw new Error(`refused: ${JSON.stringify(current)} could not be made (${code_read(error)}); nothing was written`);
    }
    try {
      folder_prove(record.root, current);
    } catch (error: unknown) {
      if (made !== null) madeFolder_remove(current, made);
      throw error;
    }
  }
}

/**
 * Removes a folder this writer made, only when the name still holds that folder.
 *
 * @param folder - Its place.
 * @param made - What was made there.
 */
function madeFolder_remove(folder: string, made: Stats): void {
  try {
    const now: Stats = lstatSync(folder);
    if (now.dev === made.dev && now.ino === made.ino) rmdirSync(folder);
  } catch {
    // Gone, or not ours: left as it is.
  }
}

/**
 * How a file is written.
 *
 * @example
 * ```ts
 * const how: PlacedWrite = { mode: 0o600, signal };
 * ```
 */
export interface PlacedWrite {
  /** Its final mode: 0o600, or 0o400 for a read-only file. Owner-only either way. */
  mode: 0o600 | 0o400;
  /** Stops the write before it is published. */
  signal?: AbortSignal;
  /** Told each chunk's size as it is written. */
  bytes_add?: (count: number) => void;
}

/**
 * Writes a placed file from a stream: a fresh owner-only temporary file beside it, proved, filled, synced, given
 * its final mode through the handle, then renamed over the name (the commit point). Refused before any byte where
 * the platform cannot refuse a link at the name, where a macOS folder would give the file inherited access, or
 * where an existing file at the name may not be written by this account; a folder or a special file at the name is
 * refused. Before the rename a failure or cancel leaves the prior file and no temporary file of this attempt;
 * after it a failed check is reported as publication unconfirmed.
 *
 * @param placed - The file's token.
 * @param given - The bytes: a stream, or the bytes whole.
 * @param how - The final mode, the signal, the byte counter.
 * @returns The bytes written.
 * @throws {Error} When refused, or when the write failed.
 *
 * @example
 * ```ts
 * await placedFile_write(child.placed, stream, { mode: 0o600, signal });
 * ```
 */
export async function placedFile_write(placed: PlacedPath, given: NodeJS.ReadableStream | Uint8Array, how: PlacedWrite): Promise<number> {
  // Bytes whole (a projection, a pipeline) are written as one chunk.
  const source: NodeJS.ReadableStream = given instanceof Uint8Array ? Readable.from([given]) : given;
  const record: PlaceRecord = record_read(placed);
  const mode: number = write_admit(record, how);
  const folder: string = path.join(record.root.real, ...record.parts.slice(0, -1));
  const target: string = path.join(folder, record.parts[record.parts.length - 1] ?? '');
  folder_prove(record.root, folder);
  if (capabilities.inheritableAllow_read(folder)) throw new Error(`refused: ${JSON.stringify(folder)} gives files made in it access for others (an inherited ACL entry), so this file could not be kept to its owner; nothing was written`);
  if (capabilities.held) return heldBackend_write(record, source, how, mode);
  standing_judge(target);
  const temporary: string = path.join(folder, `${PART_PREFIX}${randomBytes(8).toString('hex')}`);
  const handle: FileHandle = await fileOpen(temporary, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK, 0o600);
  let held: Stats | null = null;
  let published: boolean = false;
  let open: boolean = true;
  const handle_close = async (): Promise<void> => {
    if (!open) return;
    open = false;
    await handle.close();
  };
  try {
    held = await handle.stat();
    temporary_prove(record.root, folder, temporary, held);
    const written: number = await stream_writeThrough(source, handle, how);
    await handle.sync();
    await handle.chmod(mode);
    // Closed before the commit: nothing of the write itself can fail once it is published.
    await handle_close();
    // The last moment before the commit: a cancel since, or a changed place, publishes nothing.
    if (how.signal?.aborted === true) throw new Error('cancelled: the write was stopped before it was published');
    temporary_prove(record.root, folder, temporary, held);
    standing_judge(target);
    renameSync(temporary, target);
    published = true;
    publication_prove(record.root, folder, target, held);
    return written;
  } catch (error: unknown) {
    if (published) throw error;
    await handle_close().catch((): void => {
      // The write failed already; a failed close of its temporary adds nothing to say.
    });
    const cleanup: string | null = held === null ? 'the file being written could not be looked at' : madeFile_remove(record.root, folder, temporary, held);
    if (cleanup === null) throw error;
    throw new Error(`${error instanceof Error ? error.message : String(error)}; and ${cleanup}`);
  }
}

/**
 * What every write must be before anything is opened: one of the two owner-only modes (whatever a caller
 * passes), a platform that can refuse a link at the name, a file (not the root folder), and a name that is not
 * one the writer keeps for its unfinished files.
 *
 * @param record - The place.
 * @param how - The write.
 * @returns The mode, checked once and used from here on.
 * @throws {Error} When any is not so (nothing written).
 */
function write_admit(record: PlaceRecord, how: PlacedWrite): number {
  const mode: number = how.mode;
  if (mode !== 0o600 && mode !== 0o400) throw new Error('refused: a downloaded file is written 0600 or 0400 only; nothing was written');
  if (!capabilities.noFollow) throw new Error('refused: this platform cannot refuse a link where a file is written; nothing was written');
  if (record.parts.length === 0) throw new Error('refused: a folder is not a file to write; nothing was written');
  // Whatever the origin (an operator's own filename too): such a name could be the writer's own temporary file.
  if ((record.parts[record.parts.length - 1] ?? '').startsWith(PART_PREFIX)) throw new Error(`refused: ${JSON.stringify(record.parts[record.parts.length - 1])} is a name this machine keeps for its own unfinished files; nothing was written`);
  return mode;
}

/**
 * Writes through held folders (heldWriter.ts), with this module's checks handed in.
 *
 * @param record - The place.
 * @param source - The bytes.
 * @param how - The signal and the byte counter.
 * @param mode - The final mode, already checked.
 * @returns The bytes written.
 */
function heldBackend_write(record: PlaceRecord, source: NodeJS.ReadableStream, how: PlacedWrite, mode: number): Promise<number> {
  return heldFile_write(record.root, record.parts, mode, {
    root_prove: (): void => { root_prove(record.root); },
    standing_judge: (target: string, shown: string): void => { standing_judge(target, shown); },
    stream_write: (handle: FileHandle): Promise<number> => stream_writeThrough(source, handle, how),
    unconfirmed_make: (message: string): Error => new UnconfirmedPublication(message),
    temporary: `${PART_PREFIX}${randomBytes(8).toString('hex')}`,
    cancel_read: (): boolean => how.signal?.aborted === true,
  });
}

/**
 * Proves a publication after the rename: the root unchanged, the folder its own, and the name holding the file just
 * written. Anything else is reported as unconfirmed; the name is left as it is (nothing removed by path).
 *
 * @param root - The root.
 * @param folder - The file's folder.
 * @param target - Its name.
 * @param held - What was written.
 * @throws {Error} When the publication cannot be confirmed.
 */
function publication_prove(root: RootRecord, folder: string, target: string, held: Stats): void {
  try {
    folder_prove(root, folder);
    const now: Stats = lstatSync(target);
    if (now.dev !== held.dev || now.ino !== held.ino) throw new Error('the name holds another file');
  } catch (error: unknown) {
    // A distinct outcome: the write was published, so a caller must not write it again.
    throw new UnconfirmedPublication(`publication unconfirmed: ${JSON.stringify(target)}: ${error instanceof Error ? error.message : String(error)}; it was left as it is`);
  }
}

/**
 * Writes a stream's bytes through a held handle, all of each chunk; a cancel ends the source, and with it the write.
 *
 * @param source - The bytes.
 * @param handle - The open temporary file.
 * @param how - The signal and the byte counter.
 * @returns The bytes written.
 * @throws {Error} When cancelled, or when the source or the write fails.
 */
async function stream_writeThrough(source: NodeJS.ReadableStream, handle: FileHandle, how: PlacedWrite): Promise<number> {
  const stream_cancel = (): void => {
    const destroyer: unknown = Reflect.get(source, 'destroy');
    if (typeof destroyer === 'function') Reflect.apply(destroyer, source, [new Error('cancelled: the write was stopped before it was published')]);
  };
  if (how.signal?.aborted === true) stream_cancel();
  how.signal?.addEventListener('abort', stream_cancel, { once: true });
  let written: number = 0;
  try {
    for await (const chunk of source as AsyncIterable<Buffer | string>) {
      const bytes: Buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      for (let offset: number = 0; offset < bytes.length;) {
        const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
        offset += bytesWritten;
      }
      written += bytes.length;
      how.bytes_add?.(bytes.length);
    }
  } finally {
    how.signal?.removeEventListener('abort', stream_cancel);
  }
  if (how.signal?.aborted === true) throw new Error('cancelled: the write was stopped before it was published');
  return written;
}

/**
 * Proves the temporary file is the one the handle holds, at its place inside the root.
 *
 * @param root - The root.
 * @param folder - Its folder's expected real path.
 * @param temporary - Its place.
 * @param held - What the handle holds.
 * @throws {Error} When it is not.
 */
function temporary_prove(root: RootRecord, folder: string, temporary: string, held: Stats): void {
  folder_prove(root, folder);
  let stood: Stats;
  try {
    stood = lstatSync(temporary);
  } catch (error: unknown) {
    throw new Error(`refused: the file being written could not be looked at (${code_read(error)}); nothing was published`);
  }
  if (stood.dev !== held.dev || stood.ino !== held.ino || !stood.isFile()) throw new Error('refused: the file being written is not where it was made; nothing was published');
}

/**
 * What may be replaced at a name: nothing, a link (replaced, never followed), or a regular file this account may
 * write. A folder or a special file is refused.
 *
 * @param target - The name's place (a path that reaches it).
 * @param shown - The place as the operator would know it, for the words.
 * @throws {Error} When what stands there may not be replaced.
 */
function standing_judge(target: string, shown: string = target): void {
  let stood: Stats;
  try {
    stood = lstatSync(target);
  } catch (error: unknown) {
    if (code_read(error) === 'ENOENT') return;
    throw new Error(`refused: ${JSON.stringify(shown)} could not be looked at (${code_read(error)}); nothing was written`);
  }
  if (stood.isSymbolicLink()) return;
  if (!stood.isFile()) throw new Error(`refused: ${JSON.stringify(shown)} is not a plain file; nothing was written`);
  try {
    accessSync(target, fsConstants.W_OK);
  } catch {
    throw new Error(`refused: ${JSON.stringify(shown)} may not be written by this account; nothing was written`);
  }
}

/**
 * Removes a temporary file this writer made, only while its folder is still inside the root and its name still
 * holds that file; otherwise it is left, and the caller says so.
 *
 * @param root - The root.
 * @param folder - Its folder.
 * @param temporary - Its place.
 * @param held - What was made.
 * @returns Null when removed (or already gone); else why it could not be.
 */
function madeFile_remove(root: RootRecord, folder: string, temporary: string, held: Stats): string | null {
  try {
    folder_prove(root, folder);
    const now: Stats = lstatSync(temporary);
    if (now.dev !== held.dev || now.ino !== held.ino) return `its unfinished file ${JSON.stringify(temporary)} could not be confirmed as this write's, so it was left`;
    unlinkSync(temporary);
    return null;
  } catch (error: unknown) {
    if (code_read(error) === 'ENOENT') return null;
    return `its unfinished file ${JSON.stringify(temporary)} could not be removed with certainty (${error instanceof Error ? error.message : String(error)})`;
  }
}

/** What stands at a local path, as a download's planning asks it: a file, a folder, something else, or nothing. */
export type LocalKind = 'file' | 'folder' | 'other' | null;

/**
 * What stands at a local path (following a link, as a destination the operator named is followed), for a
 * download's planning: nothing is opened or changed.
 *
 * @param local - The path.
 * @returns Its kind, or null when nothing stands there.
 *
 * @example
 * ```ts
 * if (localPath_kind('./out') === 'file') refuse();
 * ```
 */
export function localPath_kind(local: string): LocalKind {
  try {
    const stood: Stats = statSync(local);
    return stood.isFile() ? 'file' : stood.isDirectory() ? 'folder' : 'other';
  } catch {
    return null;
  }
}

/**
 * Whether a token is one fond made (for callers that hold one from elsewhere).
 *
 * @param token - What was given.
 * @returns True when fond made it.
 *
 * @example
 * ```ts
 * if (!placed_isOwn(token)) refuse();
 * ```
 */
export function placed_isOwn(token: unknown): token is PlacedPath {
  return typeof token === 'object' && token !== null && RECORDS.has(token as PlacedPath);
}
