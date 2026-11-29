/**
 * @file The writer's Linux backend: folders held as descriptors, every name opened, made and renamed relative to
 * the folder it is in (through `/proc/self/fd/<fd>/<name>`), so a folder swapped for a link while a file is
 * written never takes a byte outside the operator's root, and a held folder moved out of it is never published
 * into: a move can carry the unfinished temporary file along with it while the stream runs, and the check before
 * the commit then refuses the write and removes that file through the held folder.
 *
 * How it holds:
 * - The root is opened `O_PATH|O_DIRECTORY|O_NOFOLLOW` and must have the identity its token recorded; each part
 *   below it is opened the same way relative to the folder before it, so no link is ever followed.
 * - A held descriptor pins a folder, not its place: before the commit and at confirmation the held folder's
 *   kernel path must still be its expected place under the root's real spelling.
 * - The temporary file is pinned by an `O_PATH` reopen of its own write descriptor (no name, so no race and no
 *   FIFO), held until the publication is proved, so its inode cannot be freed and reused meanwhile.
 *
 * Chosen once per process ({@link heldFolders_available}): `/proc` must be procfs and must name a held `/` as
 * `/`; elsewhere the pathname writer is used.
 *
 * Residuals: an ancestor moved between the location check and the rename; inode reuse across NFS clients.
 *
 * Key components:
 * - heldFolders_available: whether this process holds folders (probed once).
 * - heldFolder_make, heldFile_write: the folder maker and the writer, used by placedPath.
 *
 * Typical usage:
 * ```ts
 * if (heldFolders_available()) await heldFile_write(root, parts, 0o600, shared);
 * ```
 *
 * Dependencies: Node's fs; the shared checks of placedPath, handed in.
 *
 * @module
 */

import { closeSync, constants as fsConstants, fstatSync, lstatSync, mkdirSync, openSync, readlinkSync, renameSync, statfsSync, statSync, unlinkSync, type BigIntStats } from 'node:fs';
import { open as fileOpen, type FileHandle } from 'node:fs/promises';
import * as path from 'node:path';

/** Linux's O_PATH (Node does not export it): a descriptor that names, needing only search permission. */
const O_PATH: number = 0o10000000;

/** procfs's magic number (statfs f_type). */
const PROC_SUPER_MAGIC: number = 0x9fa0;

/** What a held folder is opened with. */
const HOLD_FLAGS: number = O_PATH | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW;

/**
 * The root a token chains to.
 *
 * @example
 * ```ts
 * const root: HeldRoot = { real: '/home/me/out', dev: 2049n, ino: 1234n };
 * ```
 */
export interface HeldRoot {
  /** Its real path. */
  readonly real: string;
  /** Its device. */
  readonly dev: bigint;
  /** Its inode. */
  readonly ino: bigint;
}

/**
 * The checks of the pathname writer that the held writer shares, handed in by placedPath.
 *
 * @example
 * ```ts
 * const shared: HeldShared = { root_prove, standing_judge, stream_write, unconfirmed_make, temporary: '.mise-part-00', cancel_read };
 * ```
 */
export interface HeldShared {
  /** Proves the root is the folder it was (real spelling and identity). */
  root_prove: () => void;
  /** Judges what stands at a name, through a path that reaches it, saying it by its shown place. */
  standing_judge: (target: string, shown: string) => void;
  /** Writes a stream through a handle, honouring the cancel and the byte counter. */
  stream_write: (handle: FileHandle) => Promise<number>;
  /** Makes the error for a publication that could not be confirmed. */
  unconfirmed_make: (message: string) => Error;
  /** The temporary file's name. */
  temporary: string;
  /** Whether the write was cancelled. */
  cancel_read: () => boolean;
}

/** Whether this process holds folders as descriptors: probed once. */
let available: boolean | null = null;

/**
 * Whether folders can be held here: Linux, with `/proc` a real procfs that names a held `/` as `/`.
 *
 * @returns True when the held writer is used.
 *
 * @example
 * ```ts
 * if (heldFolders_available()) placedFile_write(placed, stream, { mode: 0o600 });
 * ```
 */
export function heldFolders_available(): boolean {
  if (available !== null) return available;
  available = false;
  if (process.platform !== 'linux') return available;
  let fd: number | null = null;
  try {
    fd = openSync('/', HOLD_FLAGS);
    available = heldProbe_judge(statfsSync('/proc/self/fd').type, readlinkSync(fdPath_say(fd)), fstatSync(fd, { bigint: true }), statSync(fdPath_say(fd), { bigint: true }));
  } catch {
    available = false;
  } finally {
    if (fd !== null) fd_release(fd);
  }
  return available;
}

/**
 * Judges the probe: `/proc/self/fd` is procfs, and a held `/` reads back as `/` with the same identity through it.
 *
 * @param type - The filesystem type of `/proc/self/fd`.
 * @param link - What the held `/` reads as through it.
 * @param held - The held `/` itself.
 * @param through - The held `/` as reached through `/proc/self/fd/<fd>`.
 * @returns True when folders can be held.
 *
 * @example
 * ```ts
 * heldProbe_judge(0x9fa0, '/', held, through); // true when the identities match
 * ```
 */
export function heldProbe_judge(type: number | bigint, link: string, held: BigIntStats, through: BigIntStats): boolean {
  return Number(type) === PROC_SUPER_MAGIC && link === '/' && held.dev === through.dev && held.ino === through.ino;
}

/**
 * The path that reaches a held folder, or a name inside it.
 *
 * @param fd - The held descriptor.
 * @param name - A name inside it.
 * @returns `/proc/self/fd/<fd>[/<name>]`.
 */
function fdPath_say(fd: number, name?: string): string {
  return name === undefined ? `/proc/self/fd/${String(fd)}` : `/proc/self/fd/${String(fd)}/${name}`;
}

/**
 * Releases one of this module's own read-only descriptors (an `O_PATH` folder or pin): never retried, and a close
 * error never changes an outcome, since such a descriptor carries no deferred write.
 *
 * @param fd - The descriptor.
 */
function fd_release(fd: number): void {
  try {
    closeSync(fd);
  } catch {
    // Released either way: the number is never closed twice.
  }
}

/**
 * Proves a held folder is still at its place: its kernel path is the expected one.
 *
 * @param fd - The held folder.
 * @param expected - Its place under the root's real spelling.
 * @throws {Error} When it has moved (or was removed).
 */
function location_prove(fd: number, expected: string): void {
  const now: string = readlinkSync(fdPath_say(fd));
  if (now !== expected) throw new Error(`${JSON.stringify(expected)} is no longer where it was (it is now ${JSON.stringify(now)})`);
}

/**
 * Opens the root held, and proves it is the folder its token recorded.
 *
 * @param root - The root.
 * @returns Its held descriptor (the caller releases it).
 * @throws {Error} When it is not the folder it was.
 */
function root_open(root: HeldRoot): number {
  const fd: number = openSync(root.real, HOLD_FLAGS);
  try {
    const stood: BigIntStats = fstatSync(fd, { bigint: true });
    if (stood.dev !== root.dev || stood.ino !== root.ino) throw new Error(`refused: the destination ${JSON.stringify(root.real)} is no longer the folder it was; nothing was written`);
    return fd;
  } catch (error: unknown) {
    fd_release(fd);
    throw error;
  }
}

/**
 * Holds the folder at a token's parts: the root by identity, each part below opened relative to the one before,
 * never through a link.
 *
 * @param root - The root.
 * @param parts - The parts below it.
 * @returns The held descriptor of the last part (the caller releases it).
 * @throws {Error} When a part is not a folder of its own, cannot be held, or the root is not the folder it was.
 */
function folder_hold(root: HeldRoot, parts: readonly string[]): number {
  let fd: number = root_open(root);
  try {
    let place: string = root.real;
    for (const part of parts) {
      place = path.join(place, part);
      // The child is owned before the parent is let go: one descriptor is held at every step, closed once.
      const parent: number = fd;
      fd = part_open(parent, part, place);
      fd_release(parent);
    }
    return fd;
  } catch (error: unknown) {
    fd_release(fd);
    throw error;
  }
}

/**
 * Makes one part owner-only inside its held parent, the parent's place checked first (EEXIST is fine).
 *
 * @param parent - The held parent.
 * @param part - The part's name.
 * @param place - Its place under the root's real spelling.
 * @returns True when it was made here; false when it stood already.
 * @throws {Error} When the parent has moved, or the part cannot be made.
 */
function part_make(parent: number, part: string, place: string): boolean {
  try {
    location_prove(parent, path.dirname(place));
  } catch (error: unknown) {
    throw new Error(`refused: ${error instanceof Error ? error.message : String(error)}; nothing was made`);
  }
  try {
    mkdirSync(fdPath_say(parent, part), { mode: 0o700 });
    return true;
  } catch (error: unknown) {
    const code: string = (error as NodeJS.ErrnoException).code ?? 'EIO';
    if (code !== 'EEXIST') throw new Error(`refused: making ${JSON.stringify(place)} could not be confirmed (${code})`);
    return false;
  }
}

/**
 * Holds one part inside its held parent, never through a link.
 *
 * @param parent - The held parent.
 * @param part - The part's name.
 * @param place - Its place, for the words.
 * @returns The part's held descriptor.
 * @throws {Error} When it is missing, or not a folder of its own.
 */
function part_open(parent: number, part: string, place: string): number {
  try {
    return openSync(fdPath_say(parent, part), HOLD_FLAGS);
  } catch (error: unknown) {
    const code: string = (error as NodeJS.ErrnoException).code ?? 'EIO';
    throw new Error(code === 'ENOENT' ? `refused: ${JSON.stringify(place)} could not be looked at (ENOENT); nothing was written` : `refused: ${JSON.stringify(place)} is not a folder of its own inside the destination (${code}); nothing was written`);
  }
}

/**
 * Makes a placed folder through held folders, and proves it stands at its place.
 *
 * @param root - The root.
 * @param parts - The folder's parts.
 * @param shared - The shared checks.
 * @throws {Error} When a part cannot be made or held, or the folder is not at its place.
 *
 * @example
 * ```ts
 * heldFolder_make(root, ['anat', 'run1'], { root_prove });
 * ```
 */
export function heldFolder_make(root: HeldRoot, parts: readonly string[], shared: Pick<HeldShared, 'root_prove'>): void {
  shared.root_prove();
  // The folders this making made, by place: never removed again (their ownership cannot be proved by a name), and
  // said when the making fails, so nothing is left unsaid.
  const made: string[] = [];
  let fd: number = root_open(root);
  try {
    let place: string = root.real;
    for (const part of parts) {
      place = path.join(place, part);
      if (part_make(fd, part, place)) made.push(place);
      // One folder held at a time: the child is owned before the parent is let go.
      const parent: number = fd;
      fd = part_open(parent, part, place);
      fd_release(parent);
    }
    try {
      location_prove(fd, place);
    } catch (error: unknown) {
      throw new Error(`refused: ${error instanceof Error ? error.message : String(error)}; the folder was not confirmed`);
    }
  } catch (error: unknown) {
    const said: string = error instanceof Error ? error.message : String(error);
    // When folders were made, the refusal does not also say nothing was.
    const message: string = made.length === 0 ? said : said.replace(/; nothing was (made|written)$/, '');
    throw new Error(made.length === 0 ? message : `${message}; the folder(s) it made were left as they are: ${made.map((one: string) => JSON.stringify(one)).join(', ')} (named where they were made; a folder moved meanwhile took them with it)`);
  } finally {
    fd_release(fd);
  }
}

/** Where a held write happens: its held folder, and the names through it. */
interface HeldAt {
  /** The held folder. */
  readonly dir: number;
  /** The name's place under the root's real spelling, for the words. */
  readonly shown: string;
  /** The name, through the held folder. */
  readonly target: string;
  /** The temporary file, through the held folder. */
  readonly temporary: string;
  /** Proves the root, and that the held folder is still at its place (a refusal before the commit). */
  readonly place_check: () => void;
  /** Proves the root alone. */
  readonly root_check: () => void;
  /** The held folder's expected place. */
  readonly folderAt: string;
}

/** Where one held write has got to. */
interface HeldState {
  /** Whether the writer is still open. */
  open: boolean;
  /** The pin, once made. */
  pin: HeldPin | null;
  /** Whether the rename (the commit) has happened. */
  published: boolean;
  /** The writer's file, once looked at. */
  held: BigIntStats | null;
}

/** The temporary file pinned: its identity as opened, and the pin's. */
interface HeldPin {
  /** The pin descriptor. */
  readonly fd: number;
  /** What it pins. */
  readonly pinned: BigIntStats;
}

/**
 * Writes a placed file through its held folder: a temporary file made there, pinned, written, closed, checked
 * where it stands, and renamed over the name within the same folder (the commit point), then proved.
 *
 * @param root - The root.
 * @param parts - The file's parts (its folder's, then its name).
 * @param mode - The final mode, already checked.
 * @param shared - The shared checks and the stream.
 * @returns The bytes written.
 * @throws {Error} When the write is refused or fails before the commit; an `UnconfirmedPublication` after it.
 *
 * @example
 * ```ts
 * const written: number = await heldFile_write(root, ['anat', 't1.nii'], 0o600, shared);
 * ```
 */
export async function heldFile_write(root: HeldRoot, parts: readonly string[], mode: number, shared: HeldShared): Promise<number> {
  const name: string = parts[parts.length - 1] ?? '';
  const folderAt: string = path.join(root.real, ...parts.slice(0, -1));
  shared.root_prove();
  const dir: number = folder_hold(root, parts.slice(0, -1));
  try {
    const at: HeldAt = {
      dir,
      shown: path.join(folderAt, name),
      target: fdPath_say(dir, name),
      temporary: fdPath_say(dir, shared.temporary),
      root_check: (): void => { shared.root_prove(); },
      folderAt,
      place_check: (): void => {
        shared.root_prove();
        try {
          location_prove(dir, folderAt);
        } catch (error: unknown) {
          throw new Error(`refused: ${error instanceof Error ? error.message : String(error)}; nothing was published`);
        }
      },
    };
    at.place_check();
    shared.standing_judge(at.target, at.shown);
    return await temporary_publish(at, mode, shared);
  } finally {
    fd_release(dir);
  }
}

/**
 * Makes, pins, writes and publishes the temporary file; before the commit a failure removes it (when its name
 * still holds this write's inode), after it a failed proof is an unconfirmed publication.
 *
 * @param at - Where.
 * @param mode - The final mode.
 * @param shared - The shared checks and the stream.
 * @returns The bytes written.
 * @throws {Error} When refused or failed.
 */
async function temporary_publish(at: HeldAt, mode: number, shared: HeldShared): Promise<number> {
  const handle: FileHandle = await fileOpen(at.temporary, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK, 0o600);
  const state: HeldState = { open: true, pin: null, published: false, held: null };
  try {
    state.held = await handle.stat({ bigint: true });
    state.pin = temporary_pin(handle, state.held);
    const written: number = await shared.stream_write(handle);
    await handle.sync();
    await handle.chmod(mode);
    state.open = false;
    await handle.close();
    const committed: string = temporary_commit(at, state.pin.pinned, shared);
    // From here the file may be published: never removed, never written again.
    state.published = true;
    if (committed !== 'renamed') throw shared.unconfirmed_make(`publication unconfirmed: ${committed}; it was left as it is, and so was the unfinished file ${JSON.stringify(path.join(path.dirname(at.shown), shared.temporary))} if it is still there`);
    publication_confirm(at, state.pin.pinned, shared);
    temporary_unlinkIfLeft(at, state.pin.pinned);
    return written;
  } catch (error: unknown) {
    if (state.published) throw error;
    // Removed while the writer or the pin still holds its inode, so the name is matched to this write's file.
    const left: string | null = state.held === null ? 'its unfinished file could not be looked at, so it was left' : temporary_remove(at.temporary, state.held);
    if (state.open) await handle.close().catch((): void => {
      // The write failed already; a failed close of its temporary adds nothing to say.
    });
    if (left === null) throw error;
    throw new Error(`${error instanceof Error ? error.message : String(error)}; and ${left}`);
  } finally {
    // The outcome stands as it is: a confirmed or unconfirmed publication is never turned into a retryable error.
    if (state.pin !== null) fd_release(state.pin.fd);
  }
}

/**
 * Pins the temporary file by reopening its own write descriptor `O_PATH`: the same inode, no name, no read
 * permission needed.
 *
 * @param handle - The writer.
 * @param held - What the writer holds.
 * @returns The pin.
 * @throws {Error} When the pin is not the writer's file.
 */
function temporary_pin(handle: FileHandle, held: BigIntStats): HeldPin {
  const fd: number = openSync(fdPath_say(handle.fd), O_PATH);
  try {
    const pinned: BigIntStats = fstatSync(fd, { bigint: true });
    if (pinned.dev !== held.dev || pinned.ino !== held.ino || !pinned.isFile()) throw new Error('refused: the file being written could not be pinned; nothing was published');
    return { fd, pinned };
  } catch (error: unknown) {
    fd_release(fd);
    throw error;
  }
}

/**
 * The last checks and the commit: not cancelled, the temporary name still holds the pinned file, what stands at
 * the name may be replaced, the folder is still at its place; then the rename within the held folder.
 *
 * @param at - Where.
 * @param pinned - The pinned file.
 * @param shared - The shared checks.
 * @returns `renamed`, or the words for a rename whose outcome cannot be told.
 * @throws {Error} When a check fails, or the rename was not done (nothing published).
 */
function temporary_commit(at: HeldAt, pinned: BigIntStats, shared: HeldShared): string {
  if (shared.cancel_read()) throw new Error('cancelled: the write was stopped before it was published');
  const standing: BigIntStats = lstatSync(at.temporary, { bigint: true });
  if (standing.dev !== pinned.dev || standing.ino !== pinned.ino) throw new Error('refused: the file being written is not where it was made; nothing was published');
  shared.standing_judge(at.target, at.shown);
  at.place_check();
  try {
    renameSync(at.temporary, at.target);
    return 'renamed';
  } catch (error: unknown) {
    return renameError_settle(at, pinned, error);
  }
}

/** Rename errors that say the rename was not done: anything else (EIO, ESTALE, a timeout) leaves it unknown. */
const RENAME_REFUSED: ReadonlySet<string> = new Set(['EXDEV', 'EACCES', 'EPERM', 'EROFS', 'EISDIR', 'ENOTDIR', 'ENOTEMPTY', 'EBUSY', 'EINVAL', 'ENAMETOOLONG', 'ELOOP', 'ENOSPC', 'EDQUOT', 'EMLINK']);

/**
 * Settles a rename that reported an error, by the pin (a server may rename and still report an error, as NFS
 * does): the name proved to hold the pinned file was published; an error that says the rename was not done
 * published nothing; anything else is not known, and is reported as unconfirmed, never retried, however the
 * temporary name looks (a lookup after such an error may be a stale one).
 *
 * @param at - Where.
 * @param pinned - The pinned file.
 * @param error - What the rename reported.
 * @returns `renamed`, or the unconfirmed outcome's words.
 * @throws {Error} A refusal when the rename was not done.
 */
function renameError_settle(at: HeldAt, pinned: BigIntStats, error: unknown): string {
  const code: string = (error as NodeJS.ErrnoException).code ?? 'EIO';
  let looked: string;
  try {
    const now: BigIntStats = lstatSync(at.target, { bigint: true });
    if (now.dev === pinned.dev && now.ino === pinned.ino) return 'renamed';
    looked = 'it holds another file';
  } catch (lookError: unknown) {
    looked = `it could not be looked at (${(lookError as NodeJS.ErrnoException).code ?? 'EIO'})`;
  }
  if (RENAME_REFUSED.has(code)) throw new Error(`refused: ${JSON.stringify(at.shown)} could not be published (${code}); nothing was published`);
  return `the rename reported ${code}, and ${JSON.stringify(at.shown)} could not be confirmed: ${looked}`;
}

/**
 * Removes the temporary name if it still holds the published file after the rename (a hard link made to the name
 * first turns the rename into a no-op): the pin is still open, so the match is certain.
 *
 * @param at - Where.
 * @param pinned - The published file.
 */
function temporary_unlinkIfLeft(at: HeldAt, pinned: BigIntStats): void {
  try {
    const now: BigIntStats = lstatSync(at.temporary, { bigint: true });
    if (now.dev === pinned.dev && now.ino === pinned.ino) unlinkSync(at.temporary);
  } catch {
    // Gone, as it should be after a rename; or not ours, and so left.
  }
}

/**
 * Proves a publication: the folder still at its place, the name holding the pinned file.
 *
 * @param at - Where.
 * @param pinned - The pinned file.
 * @param shared - The shared checks.
 * @throws {Error} An unconfirmed publication when it cannot be proved.
 */
function publication_confirm(at: HeldAt, pinned: BigIntStats, shared: HeldShared): void {
  try {
    at.root_check();
    location_prove(at.dir, at.folderAt);
    const now: BigIntStats = lstatSync(at.target, { bigint: true });
    if (now.dev !== pinned.dev || now.ino !== pinned.ino) throw new Error('the name holds another file');
  } catch (error: unknown) {
    throw shared.unconfirmed_make(`publication unconfirmed: ${JSON.stringify(at.shown)}: ${error instanceof Error ? error.message : String(error)}; it was left as it is`);
  }
}

/**
 * Removes the temporary file through its held folder, only when its name still holds this write's file (its inode
 * held open meanwhile, by the writer or the pin, so it cannot have been reused).
 *
 * @param temporary - Its path through the held folder.
 * @param held - The file's identity as the writer opened it.
 * @returns Null when removed (or already gone); else what was left, said.
 */
function temporary_remove(temporary: string, held: BigIntStats): string | null {
  try {
    const now: BigIntStats = lstatSync(temporary, { bigint: true });
    if (now.dev !== held.dev || now.ino !== held.ino) return 'its unfinished file could not be confirmed as this write\'s, so it was left';
    unlinkSync(temporary);
    return null;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return `its unfinished file could not be removed with certainty (${error instanceof Error ? error.message : String(error)})`;
  }
}
