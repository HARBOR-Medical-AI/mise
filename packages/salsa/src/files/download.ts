/**
 * @file Downloading ChRIS files to this machine: planning where each lands, and writing it there.
 *
 * Every local place comes from fond: the destination the operator named is placed as theirs
 * (`operatorFolder_place` / `operatorFile_place`), and every name that came from CUBE (a source's own name, a row
 * inside a folder downloaded, a parent's name for two sources that share one) is placed under it with
 * `placed_child`. Rows are held to the folder they were listed in (./listing) before anything is walked or
 * fetched. Bytes are written only by fond's writer, owner-only (0600). A name that cannot be placed is refused,
 * counted failed with its reason, and the rest of the batch goes on.
 *
 * The behaviour is chili's (which now calls this): an existing local file is not replaced without `force` or the
 * operator's yes; a folder source keeps its own name below the destination unless it ends with `/` (its contents
 * merge into the destination); several sources go into one folder, two that share a name each under their
 * parent's name; a file that fails is tried once more and the rest continue.
 *
 * Key components:
 * - download_one: one source to a destination (a file, or a folder kept or merged).
 * - download_many: several sources into one folder.
 * - DownloadOptions, DownloadSummary, DownloadProgressEvent: the contract callers render.
 *
 * Typical usage:
 * ```ts
 * const summary: DownloadSummary = await download_one('/home/me/study', './study', { confirm, onNotice });
 * ```
 *
 * Dependencies: fond (places, writer), cumin (transfer pool), ./listing, ./index (streams), ./fileLookup.
 *
 * @module
 */

import { Readable } from 'node:stream';

import { TRANSFER_JOBS_DEFAULT, errorStack, transferPool_run, type StackMessage, type TransferPoolResult, type TransferSettled } from '@fnndsc/cumin';
import { localPath_kind, publication_isUnconfirmed, operatorFile_place, operatorFolder_place, placedFile_write, placedFolder_make, placed_child, placed_parent, type LocalKind, type PlacedPath, type Placing } from '@fnndsc/fond';

import { fileIds_memoRun } from './fileLookup.js';
import { fileContent_getBinaryStream, files_path_isDirectory } from './index.js';
import { files_listRecursiveChecked, type CheckedListing, type ListedRow, type RefusedRow } from './listing.js';

/**
 * Download summary statistics.
 *
 * @example
 * ```ts
 * if (summary.failedCount > 0) exitCode_set(1);
 * ```
 */
export interface DownloadSummary {
  /** When it started (ms since the epoch). */
  startTime: number;
  /** When it ended. */
  endTime: number;
  /** Files it set out to download (refused ones included). */
  totalFiles: number;
  /** Files written. */
  transferredCount: number;
  /** Files that failed or were refused a place. */
  failedCount: number;
  /** Bytes written. */
  transferSize: number;
  /** Seconds it took. */
  duration: number;
  /** Bytes per second. */
  speed: number;
  /** The ChRIS paths that failed (after their retry, or refused a place), in the order they ended. */
  failedPaths: string[];
  /** Files a cancel left undownloaded. */
  cancelledCount: number;
}

/**
 * Download progress fact emitted to callers that want to render progress.
 *
 * @example
 * ```ts
 * onProgress: (event: DownloadProgressEvent) => sink.progress_write(event)
 * ```
 */
export interface DownloadProgressEvent {
  /** Always a download. */
  operation: 'download';
  /** Always a transfer. */
  kind: 'transfer';
  /** Where it is. */
  phase: 'scanning' | 'transferring' | 'complete' | 'failed';
  /** What to show. */
  label?: string;
  /** How far: files or bytes. */
  current?: number;
  /** Of how many. */
  total?: number;
  /** As a percentage. */
  percent?: number;
  /** What `current` counts. */
  unit?: 'files' | 'bytes';
  /** Running, done, or failed. */
  status?: 'running' | 'done' | 'error';
}

/** Asks the operator's yes; throws to decline. */
export type DownloadConfirm = (message: string) => Promise<void>;

/** Shows a live notice on a channel. */
export type DownloadNotice = (message: string, channel: 'status' | 'err') => void;

/** Shows a progress fact. */
export type DownloadProgress = (event: DownloadProgressEvent) => void;

/**
 * Options for a download.
 *
 * @example
 * ```ts
 * const options: DownloadOptions = { force: false, confirm, onNotice, jobs: 8, signal };
 * ```
 */
export interface DownloadOptions {
  /** Replace what stands without asking. */
  force?: boolean;
  /** Confirms replacement or merge at the local destination; throws to decline. Absent: a needed yes refuses. */
  confirm?: DownloadConfirm;
  /** Reports a live notice on the caller's chosen channel. Absent: notices go to the error stack. */
  onNotice?: DownloadNotice;
  /** Reports progress facts. */
  onProgress?: DownloadProgress;
  /** How many files move at once; the transfer pool's default when absent. */
  jobs?: number;
  /** The line's abort signal: a cancel starts no more files and stops those in flight. */
  signal?: AbortSignal;
}

/** One file to fetch, and its place here. */
interface PlannedFile {
  /** Its store path. */
  remote: string;
  /** Its place. */
  placed: PlacedPath;
}

/**
 * A CUBE path refused a place here, and why.
 *
 * @example
 * ```ts
 * const refused: RefusedRemote = { remote: '/home/me/x/../y', reason: 'not a name directly inside' };
 * ```
 */
export interface RefusedRemote {
  /** The store path. */
  remote: string;
  /** Why. */
  reason: string;
}

/** What a batch needs here: folders to make, files to fetch, names refused. */
interface BatchPlan {
  /** Folders to make, each with the store path it stands for. */
  folders: PlannedFolder[];
  /** Files to fetch. */
  files: PlannedFile[];
  /** Names refused. */
  refused: RefusedRemote[];
  /** Every local place this batch writes, each once, as a file or a folder (a file's folders are folders). */
  taken: Map<string, 'file' | 'folder'>;
}

/** A folder to make, and the store path it stands for. */
interface PlannedFolder {
  /** Its store path. */
  remote: string;
  /** Its place. */
  placed: PlacedPath;
}

/**
 * Takes a local place for one file of a batch, once: a second file to the same place is refused (two sources
 * that would land at one name never silently become one file).
 *
 * @param plan - The plan.
 * @param remote - The store path.
 * @param placed - Its place.
 * @param kind - A file, or a folder.
 * @returns True when taken; false when refused (said in the plan).
 */
function place_take(plan: BatchPlan, remote: string, placed: PlacedPath, kind: 'file' | 'folder' = 'file'): boolean {
  const clash: string | null = placeClash_find(plan.taken, placed.place, kind);
  if (clash !== null) {
    plan.refused.push({ remote, reason: `another part of this download already ${clash}` });
    return false;
  }
  plan.taken.set(placed.place, kind);
  // A file or folder's folders are folders: a file at one of them later is a clash.
  for (let at: string = placed.place.slice(0, placed.place.lastIndexOf('/')); at.length > 0 && !plan.taken.has(at); at = at.slice(0, at.lastIndexOf('/'))) plan.taken.set(at, 'folder');
  return true;
}

/**
 * Whether a place clashes with what a batch already takes, first come first kept: a file where anything is, or
 * where something is below it; a folder where a file is, or below a file.
 *
 * @param taken - The places taken.
 * @param place - The place.
 * @param kind - What would be there.
 * @returns What it clashes with, said, or null.
 */
function placeClash_find(taken: ReadonlyMap<string, 'file' | 'folder'>, place: string, kind: 'file' | 'folder'): string | null {
  const there: 'file' | 'folder' | undefined = taken.get(place);
  if (kind === 'file' && there !== undefined) return there === 'file' ? `goes to ${JSON.stringify(place)}` : `puts something below ${JSON.stringify(place)}`;
  if (kind === 'folder' && there === 'file') return `writes a file at ${JSON.stringify(place)}`;
  // Something below a place marks it a folder (place_take records every folder on the way), so a file there is
  // seen by the lookup above.
  for (let at: string = place.slice(0, place.lastIndexOf('/')); at.length > 0; at = at.slice(0, at.lastIndexOf('/'))) {
    if (taken.get(at) === 'file') return `writes a file at ${JSON.stringify(at)}`;
  }
  return null;
}

/**
 * A fresh plan.
 *
 * @returns It.
 */
function plan_make(): BatchPlan {
  return { folders: [], files: [], refused: [], taken: new Map() };
}

/** A CUBE file opened for reading. */
interface RemoteBytes {
  /** Its bytes. */
  stream: NodeJS.ReadableStream;
  /** Its size, when CUBE gave one. */
  size?: number;
}

/**
 * A fresh summary.
 *
 * @returns It.
 */
function summary_make(): DownloadSummary {
  return { startTime: Date.now(), endTime: 0, totalFiles: 0, transferredCount: 0, failedCount: 0, transferSize: 0, duration: 0, speed: 0, failedPaths: [], cancelledCount: 0 };
}

/**
 * Closes a summary's timing.
 *
 * @param summary - The summary.
 * @returns It.
 */
function summary_close(summary: DownloadSummary): DownloadSummary {
  summary.endTime = Date.now();
  summary.duration = (summary.endTime - summary.startTime) / 1000;
  summary.speed = summary.duration > 0 ? summary.transferSize / summary.duration : 0;
  return summary;
}

/**
 * Says a notice where the caller asked, or on the error stack.
 *
 * @param options - The options.
 * @param message - The notice.
 * @param channel - Its channel.
 */
function notice_say(options: DownloadOptions, message: string, channel: 'status' | 'err'): void {
  if (options.onNotice) options.onNotice(message, channel);
  else errorStack.stack_push(channel === 'err' ? 'error' : 'warning', message);
}

/**
 * Asks the caller's yes, or refuses where there is no one to ask.
 *
 * @param options - The options.
 * @param message - The question.
 * @throws {Error} When declined, or when there is no one to ask.
 */
async function confirmation_ask(options: DownloadOptions, message: string): Promise<void> {
  if (!options.confirm) throw new Error(`${message.replace(/\s*\(y\/N\)\s*$/, '')}: no one to confirm; use -f`);
  await options.confirm(message);
}

/**
 * Opens one CUBE file as a stream, or throws with the kernel's own reason.
 *
 * @param remotePath - The resolved ChRIS path.
 * @returns The stream and its size when CUBE gave one.
 * @throws {Error} Naming why the file could not be opened.
 */
async function remoteStream_open(remotePath: string): Promise<RemoteBytes> {
  const since: number = errorStack.checkpoint_mark();
  const result = await fileContent_getBinaryStream(remotePath);
  const notes: StackMessage[] = errorStack.checkpoint_drain(since);
  if (!result.ok) {
    const reasons: string = notes
      .map((note: StackMessage): string => note.message.replace(/^\[[^\]]*\]\s*\|\s*/, '').trim())
      .filter((line: string): boolean => line.length > 0)
      .join('; ');
    throw new Error(reasons.length > 0 ? reasons : `could not open ${remotePath}`);
  }
  const given: unknown = result.value.stream;
  // A projection or a pipeline answers with the bytes whole: written as one chunk.
  const stream: NodeJS.ReadableStream = given instanceof Uint8Array ? Readable.from([given]) : given as NodeJS.ReadableStream;
  return { stream, ...(result.value.size !== undefined ? { size: result.value.size } : {}) };
}

/**
 * Writes one planned file: its folder made, its bytes from CUBE through fond's writer.
 *
 * @param file - The file and its place.
 * @param signal - The pool's signal.
 * @returns The bytes written (CUBE's size when it gave one).
 */
async function plannedFile_fetch(file: PlannedFile, signal: AbortSignal): Promise<FetchOutcome> {
  const { stream, size } = await remoteStream_open(file.remote);
  const folder: PlacedPath | null = placed_parent(file.placed);
  if (folder !== null) placedFolder_make(folder);
  try {
    const written: number = await placedFile_write(file.placed, stream, { mode: 0o600, signal });
    return { bytes: size ?? written };
  } catch (error: unknown) {
    // Published, but not confirmed: never tried again (a second write would publish twice); said to the caller.
    if (publication_isUnconfirmed(error)) return { unconfirmed: error instanceof Error ? error.message : String(error) };
    throw error;
  }
}

/** A file fetched and written. */
interface FetchBytes {
  /** Its bytes. */
  bytes: number;
}

/** A file published but not confirmed. */
interface FetchUnconfirmed {
  /** Why. */
  unconfirmed: string;
}

/** What fetching one file came to: its bytes, or a publication that could not be confirmed. */
type FetchOutcome = FetchBytes | FetchUnconfirmed;

/**
 * Counts the refused names of a plan into the summary, each said once.
 *
 * @param plan - The plan.
 * @param options - The options.
 * @param summary - The summary.
 */
function refusals_count(plan: BatchPlan, options: DownloadOptions, summary: DownloadSummary): void {
  for (const refused of plan.refused) {
    summary.failedCount++;
    summary.failedPaths.push(refused.remote);
    notice_say(options, `Refused ${refused.remote}: ${refused.reason}`, 'err');
  }
}

/**
 * Fetches planned files through the transfer pool, several at once, counting each into the summary and the
 * progress as it ends.
 *
 * @param files - The files.
 * @param options - The options.
 * @param summary - The summary.
 * @param label - The progress label.
 */
async function files_fetch(files: readonly PlannedFile[], options: DownloadOptions, summary: DownloadSummary, label: string): Promise<void> {
  let settledCount: number = 0;
  const file_settle = (settled: TransferSettled<PlannedFile, FetchOutcome>): void => {
      settledCount++;
      if (settled.ok && 'bytes' in settled.value) {
        summary.transferredCount++;
        summary.transferSize += settled.value.bytes;
      } else {
        // Failed after its retry, or published but not confirmed (never retried).
        summary.failedCount++;
        summary.failedPaths.push(settled.item.remote);
        const reason: string = settled.ok ? ('unconfirmed' in settled.value ? settled.value.unconfirmed : '') : settled.reason;
        notice_say(options, `Error downloading ${settled.item.remote}: ${reason}`, 'err');
      }
      options.onProgress?.({ operation: 'download', kind: 'transfer', phase: 'transferring', label, current: settledCount, total: files.length, percent: files.length === 0 ? 100 : (settledCount / files.length) * 100, unit: 'files', status: 'running' });
  };
  // One listing per folder for the whole transfer: each file's id comes from its folder's listing, made once.
  const result: TransferPoolResult<PlannedFile, FetchOutcome> = await fileIds_memoRun(() => transferPool_run(files, plannedFile_fetch, {
    jobs: options.jobs ?? TRANSFER_JOBS_DEFAULT,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    onSettled: file_settle,
  }));
  summary.cancelledCount = result.cancelled.length;
}

/**
 * A store path's last name (a source's own name), or null when it has none that is a plain name.
 *
 * @param remote - The store path.
 * @returns Its name.
 */
function remoteName_read(remote: string): string | null {
  const name: string | undefined = remote.replace(/\/+$/, '').split('/').pop();
  // The structure only; what it may be here is judged where it is placed (fond, for this machine).
  return name === undefined || name === '' || name === '.' || name === '..' || name.includes('\0') ? null : name;
}

/**
 * Places a folder source's rows under its local folder: files to fetch, folders to make, refusals.
 *
 * @param remote - The source folder.
 * @param folder - Its local place.
 * @param plan - Where the plan goes.
 */
async function folderRows_plan(remote: string, folder: PlacedPath, plan: BatchPlan): Promise<void> {
  const listed: CheckedListing = await files_listRecursiveChecked(remote);
  for (const refused of listed.refused) plan.refused.push({ remote: refused.path, reason: refused.reason });
  for (const row of listed.rows) {
    const placing: Placing = placed_child(folder, row.relative);
    if (!placing.ok) {
      plan.refused.push({ remote: row.path, reason: placing.reason });
      continue;
    }
    if (row.type === 'dir') {
      if (place_take(plan, row.path, placing.placed, 'folder')) plan.folders.push({ remote: row.path, placed: placing.placed });
    } else if (place_take(plan, row.path, placing.placed)) plan.files.push({ remote: row.path, placed: placing.placed });
  }
}

/**
 * Downloads one ChRIS file or folder to the local destination.
 *
 * @param remote - The resolved ChRIS path (a trailing `/` on a folder merges its contents into the destination).
 * @param destination - The local destination as the operator typed it.
 * @param options - Download options.
 * @returns The summary.
 * @throws {Error} When the destination cannot be used, the operator declines, or a single file fails.
 *
 * @example
 * ```ts
 * await download_one('/home/me/study', './study', { confirm, onNotice });
 * ```
 */
export async function download_one(remote: string, destination: string, options: DownloadOptions = {}): Promise<DownloadSummary> {
  const standing: LocalKind = localPath_kind(destination);
  if (standing === 'file' && options.force !== true) throw new Error(`Local path already exists: ${destination}. Use -f flag to overwrite.`);
  if (!(await files_path_isDirectory(remote))) return remoteFile_download(remote, destination, standing, options);
  return remoteFolder_download(remote, destination, options);
}

/**
 * Downloads one ChRIS file: into the destination folder by its own name, or as the file the destination names.
 *
 * @param remote - The file.
 * @param destination - The destination.
 * @param standing - What stands at the destination.
 * @param options - Download options.
 * @returns The summary.
 * @throws {Error} When the place is refused, the operator declines, or the file fails.
 */
async function remoteFile_download(remote: string, destination: string, standing: LocalKind, options: DownloadOptions): Promise<DownloadSummary> {
  const summary: DownloadSummary = summary_make();
  summary.totalFiles = 1;
  try {
    const name: string | null = remoteName_read(remote);
    if (name === null) throw new Error(`refused: ${JSON.stringify(remote)} has no plain name to be written by`);
    const placing: Placing = standing === 'folder' ? placed_child(placed_take(operatorFolder_place(destination, false)), name) : operatorFile_place(destination);
    const placed: PlacedPath = placed_take(placing);
    const existing: LocalKind = localPath_kind(placed.place);
    if (existing !== null && options.force !== true) {
      await confirmation_ask(options, existing === 'folder' ? `Target directory exists. Download into existing folder: ${placed.place}? (y/N)` : `Local file exists at ${placed.place}. Overwrite? (y/N)`);
    }
    let transferred: number = 0;
    const label: string = `Downloading ${placed.place.split('/').pop() ?? name}`;
    const { stream, size } = await remoteStream_open(remote);
    const folder: PlacedPath | null = placed_parent(placed);
    if (folder !== null) placedFolder_make(folder);
    const written: number = await placedFile_write(placed, stream, {
      mode: 0o600,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      bytes_add: (count: number): void => {
        transferred += count;
        options.onProgress?.({ operation: 'download', kind: 'transfer', phase: 'transferring', label, current: transferred, total: size, percent: typeof size === 'number' && size > 0 ? (Math.min(transferred, size) / size) * 100 : undefined, unit: 'bytes', status: 'running' });
      },
    });
    summary.transferredCount = 1;
    summary.transferSize = written;
    options.onProgress?.({ operation: 'download', kind: 'transfer', phase: 'complete', label: 'Download complete', current: written, total: size, percent: typeof size === 'number' && size > 0 ? 100 : undefined, unit: 'bytes', status: 'done' });
    return summary_close(summary);
  } catch (error: unknown) {
    summary.failedCount = 1;
    options.onProgress?.({ operation: 'download', kind: 'transfer', phase: 'failed', label: `Download failed: ${error instanceof Error ? error.message : String(error)}`, status: 'error' });
    throw error;
  }
}

/**
 * The token of a placing that must succeed, or its refusal thrown.
 *
 * @param placing - The placing.
 * @returns The token.
 * @throws {Error} With the refusal.
 */
function placed_take(placing: Placing): PlacedPath {
  if (!placing.ok) throw new Error(placing.reason);
  return placing.placed;
}

/**
 * Downloads one ChRIS folder: under its own name below the destination, or merged into it (a trailing `/`).
 *
 * @param remote - The folder.
 * @param destination - The destination.
 * @param options - Download options.
 * @returns The summary.
 * @throws {Error} When the destination is refused or the operator declines.
 */
async function remoteFolder_download(remote: string, destination: string, options: DownloadOptions): Promise<DownloadSummary> {
  const summary: DownloadSummary = summary_make();
  notice_say(options, 'Scanning files to download...', 'status');
  options.onProgress?.({ operation: 'download', kind: 'transfer', phase: 'scanning', label: 'Scanning files to download', status: 'running' });
  const merge: boolean = remote.endsWith('/');
  const name: string | null = merge ? '' : remoteName_read(remote);
  if (name === null) throw new Error(`refused: ${JSON.stringify(remote)} has no plain name to be written by`);
  const shown: string = merge ? destination : `${destination.replace(/\/+$/, '')}/${name}`;
  const target: LocalKind = localPath_kind(shown);
  if (target !== null && options.force !== true) {
    await confirmation_ask(options, target === 'folder' ? `Target directory exists (will merge contents): ${shown}. Continue? (y/N)` : `Local file exists at ${shown}. Overwrite? (y/N)`);
  }
  // The operator's folder is made, then held by its own identity before any name from CUBE is placed under it.
  placedFolder_make(placed_take(operatorFolder_place(destination, true)));
  const root: PlacedPath = placed_take(operatorFolder_place(destination, false));
  const folder: PlacedPath = merge ? root : placed_take(placed_child(root, name));
  placedFolder_make(folder);
  const plan: BatchPlan = plan_make();
  await folderRows_plan(remote, folder, plan);
  return batch_run(plan, options, summary, 'Downloading files');
}

/**
 * Makes a plan's folders, counts its refusals, fetches its files, and closes the summary.
 *
 * @param plan - The plan.
 * @param options - Download options.
 * @param summary - The summary.
 * @param label - The progress label.
 * @returns The summary.
 */
async function batch_run(plan: BatchPlan, options: DownloadOptions, summary: DownloadSummary, label: string): Promise<DownloadSummary> {
  summary.totalFiles = plan.files.length + plan.refused.length;
  for (const folder of plan.folders) {
    try {
      placedFolder_make(folder.placed);
    } catch (error: unknown) {
      // A folder that could not be made is a failure, said and counted, like a file.
      summary.failedCount++;
      summary.failedPaths.push(folder.remote);
      notice_say(options, `Error downloading ${folder.remote}: ${error instanceof Error ? error.message : String(error)}`, 'err');
    }
  }
  refusals_count(plan, options, summary);
  options.onProgress?.({ operation: 'download', kind: 'transfer', phase: 'transferring', label, current: 0, total: plan.files.length, percent: plan.files.length === 0 ? 100 : 0, unit: 'files', status: 'running' });
  await files_fetch(plan.files, options, summary, label);
  summary_close(summary);
  const clean: boolean = summary.failedCount === 0 && summary.cancelledCount === 0;
  options.onProgress?.({ operation: 'download', kind: 'transfer', phase: clean ? 'complete' : 'failed', label: 'Download complete', current: summary.transferredCount, total: summary.totalFiles, percent: summary.totalFiles === 0 ? 100 : (summary.transferredCount / summary.totalFiles) * 100, unit: 'files', status: clean ? 'done' : 'error' });
  return summary;
}

/**
 * Downloads several exact ChRIS paths into one local folder: a folder keeps its own name below it, a file goes
 * in by its own name, and two that share a name each go under their parent's name (said).
 *
 * @param sources - The resolved ChRIS paths.
 * @param destination - The local folder.
 * @param options - Download options.
 * @returns The summary.
 * @throws {Error} When no sources are given, the destination is not a folder, or the operator declines.
 *
 * @example
 * ```ts
 * await download_many(['/home/me/a.nii', '/home/me/b.nii'], './out', { confirm, onNotice });
 * ```
 */
export async function download_many(sources: readonly string[], destination: string, options: DownloadOptions = {}): Promise<DownloadSummary> {
  if (sources.length === 0) throw new Error('No CFS paths were provided for download');
  const summary: DownloadSummary = summary_make();
  options.onProgress?.({ operation: 'download', kind: 'transfer', phase: 'scanning', label: 'Scanning CFS files to download', status: 'running' });
  const standing: LocalKind = localPath_kind(destination);
  if (standing !== null && standing !== 'folder') throw new Error(`Wildcard download requires a local directory target: ${destination}`);
  placedFolder_make(placed_take(operatorFolder_place(destination, true)));
  const root: PlacedPath = placed_take(operatorFolder_place(destination, false));
  const plan: BatchPlan = plan_make();
  const names: Map<string, string> = sharedNames_place(sources, options);
  for (const source of sources) await source_plan(source, names.get(source) ?? null, root, plan);
  if (options.force !== true) {
    const conflicts: number = plan.files.filter((file: PlannedFile): boolean => localPath_kind(file.placed.place) !== null).length;
    if (conflicts > 0) await confirmation_ask(options, `${String(conflicts)} local file(s) already exist below ${destination}. Overwrite? (y/N)`);
  }
  return batch_run(plan, options, summary, 'Downloading matching files');
}

/**
 * Each source's local name: its own, or parent/own when two sources share one (said once).
 *
 * @param sources - The sources.
 * @param options - Download options, for the notice.
 * @returns The local name for each (null when it has no plain name).
 */
function sharedNames_place(sources: readonly string[], options: DownloadOptions): Map<string, string> {
  const own: Array<string | null> = sources.map(remoteName_read);
  const shared: Set<string> = new Set(own.filter((name: string | null, at: number): name is string => name !== null && own.indexOf(name) !== at));
  const names: Map<string, string> = new Map();
  sources.forEach((source: string, at: number): void => {
    const name: string | null = own[at] ?? null;
    if (name === null) return;
    if (!shared.has(name)) {
      names.set(source, name);
      return;
    }
    // A shared name goes under its parent's; a source whose parent has no plain name has no place (refused).
    const parent: string | null = remoteName_read(source.replace(/\/+$/, '').split('/').slice(0, -1).join('/'));
    if (parent !== null) names.set(source, `${parent}/${name}`);
  });
  if (shared.size > 0) {
    const told: string = sources.filter((source: string): boolean => shared.has(remoteName_read(source) ?? '')).map((source: string): string => names.get(source) ?? source).join(', ');
    notice_say(options, `${[...shared].map((name: string): string => `'${name}'`).join(', ')} named more than once: each lands under its parent's name (${told})`, 'status');
  }
  return names;
}

/**
 * Classifies one batch source as a folder or file, recording any parent-listing refusal in `plan.refused`.
 *
 * @param source - The source path.
 * @param plan - Where any refusal is recorded.
 * @returns `true` for a folder, `false` for a file, or `null` when classification failed.
 */
async function source_isFolder(source: string, plan: BatchPlan): Promise<boolean | null> {
  try {
    return await files_path_isDirectory(source);
  } catch (error: unknown) {
    plan.refused.push({ remote: source, reason: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/**
 * Plans one source of several: a folder's rows below its local name, or the file at its local name.
 *
 * @param source - The source.
 * @param name - Its local name, or null when it has no plain name.
 * @param root - The destination's place.
 * @param plan - Where the plan goes.
 */
async function source_plan(source: string, name: string | null, root: PlacedPath, plan: BatchPlan): Promise<void> {
  if (name === null) {
    plan.refused.push({ remote: source, reason: 'it has no plain name to be written by (nor a parent whose name it could go under)' });
    return;
  }
  const placing: Placing = placed_child(root, name);
  if (!placing.ok) {
    plan.refused.push({ remote: source, reason: placing.reason });
    return;
  }
  const isFolder: boolean | null = await source_isFolder(source, plan);
  if (isFolder === null) return;
  if (!isFolder) {
    if (place_take(plan, source, placing.placed)) plan.files.push({ remote: source, placed: placing.placed });
    return;
  }
  if (!place_take(plan, source, placing.placed, 'folder')) return;
  plan.folders.push({ remote: source, placed: placing.placed });
  await folderRows_plan(source, placing.placed, plan);
}

/**
 * The rows of a folder a surface on another machine is handed (it places them itself): each with its name inside
 * the folder, held to the listing rule; refusals returned.
 *
 * @param remote - The folder.
 * @returns The rows and the refusals.
 *
 * @example
 * ```ts
 * const { rows, refused } = await deliveryRows_list('/home/me/study');
 * ```
 */
export async function deliveryRows_list(remote: string): Promise<DeliveryRows> {
  const listed: CheckedListing = await files_listRecursiveChecked(remote);
  return { rows: listed.rows.filter((row: ListedRow): boolean => row.type === 'file'), refused: listed.refused.map((one: RefusedRow): RefusedRemote => ({ remote: one.path, reason: one.reason })) };
}

/**
 * The files of a folder handed to a surface, and the rows refused.
 *
 * @example
 * ```ts
 * const listed: DeliveryRows = await deliveryRows_list('/home/me/study');
 * ```
 */
export interface DeliveryRows {
  /** The files, each with its name inside the folder. */
  rows: ListedRow[];
  /** The rows refused. */
  refused: RefusedRemote[];
}
