/**
 * @file The one writer of a program's own records: a file replaced whole or
 * not at all, durably, with the mode its owner asks for.
 *
 * Every record a session keeps for itself (a job's record, a kept VM's
 * state, a door token, a cache checkpoint, a berth's state) is written the
 * same way:
 *
 * 1. a fresh temporary beside the name, `.<12 hex>.tmp`: short and
 *    independent of the record's name, so no name that fits on its own
 *    is refused for its temporary's length;
 * 2. opened `O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW` with the mode: a name
 *    already standing (a collision, a planted link) is refused, never
 *    written through or removed;
 * 3. every byte written, and, for an exact mode, `fchmod` on the
 *    descriptor, so the mode does not depend on the umask;
 * 4. `fsync` of the file, then `rename` over the name;
 * 5. `fsync` of the folder, so the new name itself is on disk.
 *
 * A failure before the rename removes the temporary (only one this writer
 * made itself) and throws; the record stands as it was. A failure of the
 * folder's sync after the rename is not an error (the new record is in
 * place) but the commit is unconfirmed: the result says so, and a caller
 * that would retire an older copy (a legacy file, a previous log) keeps it.
 *
 * It refuses nothing about the record's name itself (no link, mode or owner
 * check of what stands there: the rename replaces it). A writer into folders
 * that are not the program's own (an operator's) is `ownFile_write` or
 * `placedFile_write`, which add those checks.
 *
 * Key components:
 * - recordFile_write: the writer, synchronous.
 * - recordFile_writeAsync: the same, on promises.
 * - RecordWrite: whether the commit is confirmed on disk.
 *
 * Typical usage:
 * ```ts
 * const written: RecordWrite = recordFile_write(path.join(folder, `${id}.json`), `${JSON.stringify(record)}\n`);
 * if (written.durable) fs.rmSync(previousLog, { force: true });
 * ```
 *
 * Dependencies: node:fs, node:crypto, node:path.
 */
import { randomBytes } from 'node:crypto';
// The module object itself, read at each call: a test's spy on `fs.renameSync` or `fs.promises.rename` sees this writer.
import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import * as path from 'node:path';

/**
 * A record written: whether its folder's sync confirmed the commit.
 *
 * @example
 * ```ts
 * const written: RecordWrite = { durable: true };
 * ```
 */
export interface RecordWrite {
  /** True when the folder was synced after the rename: the new name is on disk. */
  readonly durable: boolean;
}

/**
 * How a record is written.
 *
 * @example
 * ```ts
 * const how: RecordWriteOptions = { mode: 0o600, exact: true };
 * ```
 */
export interface RecordWriteOptions {
  /** The record's mode (0o600 by default). */
  readonly mode?: number;
  /** True to set the mode exactly (`fchmod`), whatever the umask; false leaves it to the umask (a shared state file). */
  readonly exact?: boolean;
  /** The write call (a test's seam). */
  readonly bytes_write?: (handle: number, bytes: Uint8Array, offset: number, length: number) => number;
  /** The folder sync (a test's seam). */
  readonly folder_sync?: (folder: string) => void;
}

/** The flags a temporary is opened with: made new, never through a link. */
const TEMP_FLAGS: number = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;

/**
 * A fresh temporary's path beside a record: short and independent of the record's own name.
 *
 * @param file - The record.
 * @returns The temporary's path.
 */
function temporary_name(file: string): string {
  // The folder as the record's own path spells it, never normalised: `a/link/../r` renames into `a/link/..`
  // (the link's parent), and `path.join` would have put its temporary in `a`, another folder.
  const folder: string = path.dirname(file);
  const joint: string = folder.endsWith(path.sep) ? '' : path.sep;
  return `${folder}${joint}.${randomBytes(6).toString('hex')}.tmp`;
}

/**
 * Syncs a folder, so a rename in it is on disk.
 *
 * @param folder - The folder.
 */
function folder_sync(folder: string): void {
  const handle: number = fs.openSync(folder, fs.constants.O_RDONLY);
  try {
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
}

/**
 * Syncs a folder on promises, so a rename in it is on disk without holding the event loop.
 *
 * @param folder - The folder.
 */
async function folderAsync_sync(folder: string): Promise<void> {
  const handle: FileHandle = await fs.promises.open(folder, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Whether a folder's sync on promises confirmed a commit: a failure leaves the commit in place, unconfirmed.
 *
 * @param folder - The folder.
 * @param sync - The sync.
 * @returns True when it synced.
 */
async function commitAsync_confirm(folder: string, sync: (folder: string) => void | Promise<void>): Promise<boolean> {
  try {
    await sync(folder);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a folder's sync confirmed a commit: a failure leaves the commit in place, unconfirmed.
 *
 * @param folder - The folder.
 * @param sync - The sync.
 * @returns True when it synced.
 */
function commit_confirm(folder: string, sync: (folder: string) => void): boolean {
  try {
    sync(folder);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes every byte of a buffer.
 *
 * @param handle - The open file.
 * @param bytes - The bytes.
 * @param write - The write call.
 * @throws {Error} When a write makes no progress.
 */
function bytes_write(handle: number, bytes: Uint8Array, write: (handle: number, bytes: Uint8Array, offset: number, length: number) => number): void {
  let done: number = 0;
  while (done < bytes.length) {
    const wrote: number = write(handle, bytes, done, bytes.length - done);
    if (wrote <= 0) throw new Error(`a write made no progress at byte ${String(done)} of ${String(bytes.length)}`);
    done += wrote;
  }
}

/**
 * Replaces a record whole or not at all, durably (see the module's steps).
 *
 * @param file - The record's path.
 * @param text - What it holds.
 * @param options - Its mode, and the test seams.
 * @returns Whether the commit is confirmed on disk.
 * @throws {Error} When the temporary cannot be made (a name standing there included), written, synced or renamed;
 *   the record stands as it was, and a temporary this writer made is gone.
 *
 * @example
 * ```ts
 * recordFile_write('/home/me/.local/state/stratus/vms/web/state.json', `${JSON.stringify(record, null, 2)}\n`);
 * ```
 */
export function recordFile_write(file: string, text: string, options: RecordWriteOptions = {}): RecordWrite {
  const mode: number = options.mode ?? 0o600;
  const temporary: string = temporary_name(file);
  const handle: number = fs.openSync(temporary, TEMP_FLAGS, mode);
  // From here the temporary is this writer's own: it is removed on any failure, and only it.
  let placed: boolean = false;
  try {
    try {
      bytes_write(handle, Buffer.from(text, 'utf8'), options.bytes_write ?? fs.writeSync);
      if (options.exact !== false) fs.fchmodSync(handle, mode);
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temporary, file);
    placed = true;
  } finally {
    if (!placed) fs.rmSync(temporary, { force: true });
  }
  return { durable: commit_confirm(path.dirname(file), options.folder_sync ?? folder_sync) };
}

/**
 * Replaces a record whole or not at all, durably, on promises: the same steps as {@link recordFile_write}.
 *
 * @param file - The record's path.
 * @param text - What it holds.
 * @param options - Its mode, and the folder-sync seam (the write seam is the synchronous writer's).
 * @returns Whether the commit is confirmed on disk.
 * @throws {Error} When the temporary cannot be made, written, synced or renamed; the record stands as it was.
 *
 * @example
 * ```ts
 * await recordFile_writeAsync(checkpoint, `${JSON.stringify(file)}\n`);
 * ```
 */
export async function recordFile_writeAsync(file: string, text: string, options: RecordWriteOptions = {}): Promise<RecordWrite> {
  const mode: number = options.mode ?? 0o600;
  const temporary: string = temporary_name(file);
  const handle: FileHandle = await fs.promises.open(temporary, TEMP_FLAGS, mode);
  let placed: boolean = false;
  try {
    try {
      await handle.writeFile(text, 'utf8');
      if (options.exact !== false) await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(temporary, file);
    placed = true;
  } finally {
    if (!placed) await fs.promises.rm(temporary, { force: true });
  }
  return { durable: await commitAsync_confirm(path.dirname(file), options.folder_sync ?? folderAsync_sync) };
}
