/**
 * @file The writer's Linux backend: folders held as descriptors, every name opened, made and renamed relative to
 * the folder it is in (through `/proc/self/fd/<fd>/<name>`), so a folder swapped for a link, or moved, while a
 * file is written never takes a byte outside the operator's root.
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

import { closeSync, constants as fsConstants, fstatSync, lstatSync, mkdirSync, openSync, readlinkSync, renameSync, statfsSync, unlinkSync, type BigIntStats } from 'node:fs';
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
  /** Judges what stands at a name, through a path that reaches it. */
  standing_judge: (target: string) => void;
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
    available = statfsSync('/proc/self/fd').type === PROC_SUPER_MAGIC && readlinkSync(fdPath_say(fd)) === '/';
  } catch {
    available = false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
  return available;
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
 * Holds the folder at a token's parts: the root by identity, each part below opened relative to the one before,
 * never through a link; with `make`, a missing part is made owner-only first.
 *
 * @param root - The root.
 * @param parts - The parts below it.
 * @param make - Whether missing parts are made.
 * @returns The held descriptor of the last part (the caller closes it).
 * @throws {Error} When a part is not a folder of its own, cannot be held, or the root is not the folder it was.
 */
function folder_hold(root: HeldRoot, parts: readonly string[], make: boolean): number {
  let fd: number = openSync(root.real, HOLD_FLAGS);
  try {
    const stood: BigIntStats = fstatSync(fd, { bigint: true });
    if (stood.dev !== root.dev || stood.ino !== root.ino) throw new Error(`refused: the destination ${JSON.stringify(root.real)} is no longer the folder it was; nothing was written`);
    let place: string = root.real;
    for (const part of parts) {
      place = path.join(place, part);
      if (make) part_make(fd, part, place);
      const next: number = part_open(fd, part, place);
      closeSync(fd);
      fd = next;
    }
    return fd;
  } catch (error: unknown) {
    closeSync(fd);
    throw error;
  }
}

/**
 * Makes one part owner-only inside its held parent, the parent's place checked first (EEXIST is fine).
 *
 * @param parent - The held parent.
 * @param part - The part's name.
 * @param place - Its place under the root's real spelling.
 * @throws {Error} When the parent has moved, or the part cannot be made.
 */
function part_make(parent: number, part: string, place: string): void {
  location_prove(parent, path.dirname(place));
  try {
    mkdirSync(fdPath_say(parent, part), { mode: 0o700 });
  } catch (error: unknown) {
    const code: string = (error as NodeJS.ErrnoException).code ?? 'EIO';
    if (code !== 'EEXIST') throw new Error(`refused: ${JSON.stringify(place)} could not be made (${code}); nothing was written`);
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
  const fd: number = folder_hold(root, parts, true);
  try {
    location_prove(fd, path.join(root.real, ...parts));
  } catch (error: unknown) {
    throw new Error(`refused: ${error instanceof Error ? error.message : String(error)}; the folder was not confirmed`);
  } finally {
    closeSync(fd);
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
  /** Proves the root, and that the held folder is still at its place. */
  readonly place_check: () => void;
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
  const dir: number = folder_hold(root, parts.slice(0, -1), false);
  try {
    const at: HeldAt = {
      dir,
      shown: path.join(folderAt, name),
      target: fdPath_say(dir, name),
      temporary: fdPath_say(dir, shared.temporary),
      place_check: (): void => {
        shared.root_prove();
        location_prove(dir, folderAt);
      },
    };
    at.place_check();
    shared.standing_judge(at.target);
    return await temporary_publish(at, mode, shared);
  } finally {
    closeSync(dir);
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
    temporary_commit(at, state.pin.pinned, shared);
    state.published = true;
    publication_confirm(at, state.pin.pinned, shared);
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
    if (state.pin !== null) closeSync(state.pin.fd);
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
  const pinned: BigIntStats = fstatSync(fd, { bigint: true });
  if (pinned.dev !== held.dev || pinned.ino !== held.ino || !pinned.isFile()) {
    closeSync(fd);
    throw new Error('refused: the file being written could not be pinned; nothing was published');
  }
  return { fd, pinned };
}

/**
 * The last checks and the commit: not cancelled, the temporary name still holds the pinned file, what stands at
 * the name may be replaced, the folder is still at its place; then the rename within the held folder.
 *
 * @param at - Where.
 * @param pinned - The pinned file.
 * @param shared - The shared checks.
 * @throws {Error} When a check fails (nothing published).
 */
function temporary_commit(at: HeldAt, pinned: BigIntStats, shared: HeldShared): void {
  if (shared.cancel_read()) throw new Error('cancelled: the write was stopped before it was published');
  const standing: BigIntStats = lstatSync(at.temporary, { bigint: true });
  if (standing.dev !== pinned.dev || standing.ino !== pinned.ino) throw new Error('refused: the file being written is not where it was made; nothing was published');
  shared.standing_judge(at.target);
  at.place_check();
  renameSync(at.temporary, at.target);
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
    at.place_check();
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
