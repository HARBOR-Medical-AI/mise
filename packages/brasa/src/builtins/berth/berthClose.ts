/**
 * @file `berth close`: the berth's one outgoing folder returned to ChRIS as
 * one node, with no plugin of its own.
 *
 * The close writes `berth.json` into the outgoing folder, uploads the folder
 * to the person's CUBE files at `/home/<user>/berth/<uuid>/`, and makes the
 * node from it with the registered ds plugin `pl-dsdircopy`, whose `dir` is
 * that folder. Where the node goes follows from the anchors: every anchor
 * under one node of the person's feeds makes it a child of that node; no
 * anchor under their feeds makes a new feed, its root `pl-dircopy` over
 * every anchored path with the work its child, or with no anchor at all the
 * root `pl-dircopy` over the work itself. Anchors of two nodes, or of a node
 * and of none, are refused with the two choices, `--infeed <anchor>` and
 * `--newfeed`.
 *
 * Before the upload it asks when the person's processes still run in the
 * berth (`--force` answers), and says what changed in ChRIS under an anchor
 * with no node since it was anchored. A close that cannot make the node
 * keeps the upload and says so; nothing in the berth is removed. A close
 * that made its node sets the state's `lastClosedAt`, and records as closed
 * every file whose bytes did not change across the upload and that CUBE
 * lists at its size, with its record as written (berthClosed.ts).
 *
 * The outgoing folder is walked and read here, for the close and for
 * `berth clear` (berth.ts): by the bytes its names hold, a regular file read
 * whole for its SHA-256 only after `stat` says it is one.
 *
 * Key components:
 * - close_run: the subcommand.
 * - outgoing_walk, fileDigest_read: the outgoing folder walked, and one regular file hashed.
 * - CloseRequest: what it was asked.
 * - WORK_PLUGIN, WORK_TITLE: the plugin the work's node runs, and the node's title unless one is given.
 *
 * Typical usage:
 * ```ts
 * await close_run(places, { infeed: null, newfeed: false, name: null, title: 'seg run', force: false });
 * ```
 *
 * Dependencies: the berth's places and state (berthState.ts); ChRIS through
 * berthCube.ts; the berth's processes from `/proc` (berthProcesses.ts); the
 * session's sink and question.
 *
 * @module
 */
import { createHash, randomUUID, type Hash } from 'node:crypto';
import { createReadStream, fstatSync, lstatSync, readdirSync, statSync, type Dirent, type ReadStream } from 'node:fs';
import { hostname } from 'node:os';
import { posix } from 'node:path';

import chalk from 'chalk';
import { size_format } from '@fnndsc/fond';
import { envelope_ok, type CommandEnvelope } from '@fnndsc/menu';

import { exitCode_set } from '../../core/handlerRun.js';
import { repl_confirm } from '../../core/question.js';
import { sink_dataLine } from '../../core/sink.js';
import { closedFiles_decide, closedReceipt_make, errnoCode_get, name_text, pathBytes_show, type FileDigest, type OutgoingEntry, type OutgoingWalk, type WorkHashed } from './berthClosed.js';
import {
  berthHome_get, feedName_set, feedRoot_create, folderContents_upload, pluginChild_run, remoteEntry_read, remoteTree_list,
  type AttachOutcome, type RemoteEntry, type RemoteFile, type UploadOutcome,
} from './berthCube.js';
import { processesOwn_list, type BerthProcess } from './berthProcesses.js';
import {
  anchorChanges_any, anchorChanges_compare, BERTH_RECORD_FILE, berthRecord_write, berthSource_read,
  type AnchorChanges, type BerthAttachment, type BerthPlacement, type BerthRecord, type PlacementChild, type RecordAnchor,
} from './berthRecord.js';
import { berthState_read, berthState_update, type AnchoredFile, type BerthAnchor, type BerthPlaces, type BerthState, type ClosedFile } from './berthState.js';
import { anchorNode_show, BerthRefusal, count_say, columns_render } from './berthWords.js';

/** The registered ds plugin the work's node runs: it copies its `dir` and does nothing else. */
export const WORK_PLUGIN: string = 'pl-dsdircopy';

/** The work node's title unless one is given. */
export const WORK_TITLE: string = 'berth work';

/** The environment variable naming the berth's image. */
const BERTH_IMAGE_ENV: string = 'MISE_BERTH_IMAGE';

/** The folder under the person's home the work is uploaded into, one folder per close. */
const BERTH_FILES_FOLDER: string = 'berth';

/**
 * What `berth close` was asked: its options, as the declaration's parse
 * gave them (berth.ts).
 *
 * @example
 * ```ts
 * const request: CloseRequest = { infeed: null, newfeed: true, name: 'seg run', title: WORK_TITLE, force: false };
 * ```
 */
export interface CloseRequest {
  /** The anchor whose node the work is a child of (`--infeed`); null when not given. */
  readonly infeed: string | null;
  /** A new feed whatever the anchors (`--newfeed`). */
  readonly newfeed: boolean;
  /** The new feed's name (`--name`); null when not given. */
  readonly name: string | null;
  /** The work node's title. */
  readonly title: string;
  /** Answer the running-process question yes (`--force`). */
  readonly force: boolean;
}

/** The separator between the parts of a path, as bytes. */
const SEPARATOR: Buffer = Buffer.from('/');

/** A walk being filled: the entries met, and the folders walked into. */
interface WalkFill {
  /** The entries met. */
  readonly entries: OutgoingEntry[];
  /** The folders walked into. */
  readonly folders: Buffer[];
}

/**
 * One entry as walked, by what `stat`, links followed, says it is: a
 * regular file; a FIFO, a socket or a device; a folder the walk could not
 * look inside; or anything else.
 *
 * @param path - Its path.
 * @param name - Its name, or null when its name is not text.
 * @param folder - Whether the entry itself is a folder (one the walk did not walk into).
 * @returns The entry.
 */
function entry_classify(path: Buffer, name: string | null, folder: boolean): OutgoingEntry {
  if (folder) return { name, path, kind: 'folder', size: 0 };
  try {
    const stats: ReturnType<typeof statSync> = statSync(path, { throwIfNoEntry: false });
    if (stats?.isFile() === true) return { name, path, kind: 'file', size: stats.size };
    if (stats !== undefined && (stats.isFIFO() || stats.isSocket() || stats.isCharacterDevice() || stats.isBlockDevice())) return { name, path, kind: 'special', size: 0 };
  } catch {
    // An entry that cannot be stat'ed is not a regular file.
  }
  return { name, path, kind: 'other', size: 0 };
}

/**
 * A folder's entries by their bytes, or null when it cannot be read.
 *
 * @param folder - The folder.
 * @returns Its entries.
 */
function folderEntries_read(folder: Buffer): Dirent<Buffer>[] | null {
  try {
    return readdirSync(folder, { withFileTypes: true, encoding: 'buffer' });
  } catch {
    return null;
  }
}

/**
 * Walks one folder's entries into the walk, depth first; a folder with a
 * text name that can be read is walked into, never followed through a link.
 *
 * @param folder - The folder.
 * @param listed - Its entries.
 * @param prefix - Its name relative to the outgoing folder ('' at the top).
 * @param walk - Filled with the entries and the folders walked into.
 */
function folder_walk(folder: Buffer, listed: readonly Dirent<Buffer>[], prefix: string, walk: WalkFill): void {
  for (const entry of listed) {
    const path: Buffer = Buffer.concat([folder, SEPARATOR, entry.name]);
    const text: string | null = name_text(entry.name);
    const name: string | null = text === null ? null : prefix === '' ? text : `${prefix}/${text}`;
    const inside: Dirent<Buffer>[] | null = entry.isDirectory() && name !== null ? folderEntries_read(path) : null;
    if (inside !== null && name !== null) {
      folder_walk(path, inside, name, walk);
      walk.folders.push(path);
      continue;
    }
    walk.entries.push(entry_classify(path, name, entry.isDirectory()));
  }
}

/**
 * The outgoing folder, walked.
 *
 * @param outgoing - The outgoing folder.
 * @returns Its entries and the folders under it; none when it is not there.
 * @throws {Error} When it cannot be read for any reason but its absence: an unread folder is never an empty one.
 *
 * @example
 * ```ts
 * outgoing_walk('/outgoing').entries.map((entry: OutgoingEntry): string | null => entry.name); // ['notes.md', 'results/seg.nii']
 * ```
 */
export function outgoing_walk(outgoing: string): OutgoingWalk {
  const walk: WalkFill = { entries: [], folders: [] };
  const top: Buffer = Buffer.from(outgoing);
  let listed: Dirent<Buffer>[];
  try {
    listed = readdirSync(top, { withFileTypes: true, encoding: 'buffer' });
  } catch (error: unknown) {
    if (errnoCode_get(error) === 'ENOENT') return walk;
    throw new Error(`cannot read ${outgoing} (${errnoCode_get(error) ?? String(error)})`);
  }
  folder_walk(top, listed, '', walk);
  return walk;
}

/**
 * The work of the outgoing folder: every entry but the record a close writes at its top.
 *
 * @param outgoing - The outgoing folder.
 * @returns The entries.
 *
 * @example
 * ```ts
 * outgoingWork_list('/outgoing').length; // 2
 * ```
 */
export function outgoingWork_list(outgoing: string): OutgoingEntry[] {
  return outgoing_walk(outgoing).entries.filter((entry: OutgoingEntry): boolean => entry.name !== BERTH_RECORD_FILE);
}

/**
 * One regular file's size and SHA-256, read whole. Only a path `stat` says is
 * a regular file is opened, and the file opened is checked again before a
 * byte is read: a FIFO, a device or a socket is never read.
 *
 * @param path - The file.
 * @returns Its size and hash; null when it cannot be read or is not a regular file.
 *
 * @example
 * ```ts
 * await fileDigest_read(Buffer.from('/outgoing/notes.md')); // { size: 5, sha256: '…' }
 * ```
 */
export async function fileDigest_read(path: Buffer): Promise<FileDigest | null> {
  try {
    if (!statSync(path).isFile()) return null;
  } catch {
    return null;
  }
  const hash: Hash = createHash('sha256');
  let size: number = 0;
  try {
    await new Promise<void>((resolve: () => void, reject: (error: Error) => void): void => {
      const stream: ReadStream = createReadStream(path);
      stream.on('open', (fd: number): void => {
        // A file that cannot be stat'ed once open is a file that cannot be read.
        try {
          if (!fstatSync(fd).isFile()) stream.destroy(new Error('not a regular file'));
        } catch (error: unknown) {
          stream.destroy(error instanceof Error ? error : new Error(String(error)));
        }
      });
      stream.on('data', (chunk: string | Buffer): void => {
        const bytes: Buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        hash.update(bytes);
        size += bytes.length;
      });
      stream.on('end', resolve);
      stream.on('error', reject);
    });
  } catch {
    return null;
  }
  return { size, sha256: hash.digest('hex') };
}

/**
 * The regular files among some entries, by name, each with its size and
 * hash; a file that cannot be read is left out.
 *
 * @param entries - The entries.
 * @returns The files by name.
 *
 * @example
 * ```ts
 * const before: Map<string, ClosedFile> = await outgoingFiles_hash(outgoingWork_list('/outgoing'));
 * ```
 */
export async function outgoingFiles_hash(entries: readonly OutgoingEntry[]): Promise<Map<string, ClosedFile>> {
  const hashed: Map<string, ClosedFile> = new Map<string, ClosedFile>();
  for (const entry of entries) {
    if (entry.kind !== 'file' || entry.name === null) continue;
    const digest: FileDigest | null = await fileDigest_read(entry.path);
    if (digest !== null) hashed.set(entry.name, { name: entry.name, ...digest });
  }
  return hashed;
}

/**
 * The work of the outgoing folder, hashed.
 *
 * @param outgoing - The outgoing folder.
 * @returns Its entries and its files' hashes.
 *
 * @example
 * ```ts
 * const before: WorkHashed = await outgoingWork_hash('/outgoing');
 * ```
 */
export async function outgoingWork_hash(outgoing: string): Promise<WorkHashed> {
  const entries: OutgoingEntry[] = outgoingWork_list(outgoing);
  return { entries, files: await outgoingFiles_hash(entries) };
}

/**
 * What CUBE lists under the folder a close uploaded to, by name and size; or why it cannot be listed.
 *
 * @param folder - The folder.
 * @returns The sizes by name, or the reason.
 */
async function uploadListing_read(folder: string): Promise<Map<string, number> | string> {
  try {
    const listed: RemoteFile[] = await remoteTree_list(folder);
    return new Map<string, number>(listed.map((file: RemoteFile): [string, number] => [file.name, file.size]));
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * What a close records as closed, once the upload is in: the work hashed
 * again and the folder it uploaded to listed in CUBE, then decided
 * (berthClosed.ts). A folder that cannot be read again closes nothing, and
 * says so: what clear will ask about is then not known.
 *
 * @param outgoing - The outgoing folder.
 * @param folder - The CUBE folder the close uploaded to.
 * @param before - The work as hashed before the upload.
 * @returns The files closed.
 */
async function closedFiles_settle(outgoing: string, folder: string, before: WorkHashed): Promise<ClosedFile[]> {
  let after: WorkHashed;
  try {
    after = await outgoingWork_hash(outgoing);
  } catch (error: unknown) {
    // Nothing is seen unchanged, so nothing is closed; how much clear will ask about is not known.
    sink_dataLine(`berth: close: ${error instanceof Error ? error.message : String(error)} after the upload; nothing is recorded as closed, and what berth clear will ask about is not known`);
    return [];
  }
  return closedFiles_decide(folder, before, after, await uploadListing_read(folder));
}

/**
 * The entries inside a folder link at the top of the work, walked as the
 * upload walks them: the link followed, then folders walked into and
 * everything else classified by `stat`. None for any other entry. A link
 * `stat` says is a folder that cannot be listed is itself a folder close
 * cannot look inside.
 *
 * @param entry - An entry of the work.
 * @param outgoing - The outgoing folder.
 * @returns The entries the upload would meet through it.
 */
function linkedFolderEntries_list(entry: OutgoingEntry, outgoing: string): OutgoingEntry[] {
  if (entry.kind !== 'other' || entry.path.lastIndexOf(SEPARATOR) !== Buffer.byteLength(outgoing)) return [];
  let folder: boolean;
  try {
    folder = statSync(entry.path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    // The upload's own `stat` fails on it too, as an error rather than a wait.
    folder = false;
  }
  if (!folder) return [];
  const listed: Dirent<Buffer>[] | null = folderEntries_read(entry.path);
  if (listed === null) return [{ ...entry, kind: 'folder' }];
  const walk: WalkFill = { entries: [], folders: [] };
  // Only what each entry is matters here, not its name.
  folder_walk(entry.path, listed, entry.name ?? '', walk);
  return walk.entries;
}

/**
 * Entries named by their paths, each told apart by its bytes.
 *
 * @param entries - The entries.
 * @returns The names, joined.
 */
function entriesNamed_say(entries: readonly OutgoingEntry[]): string {
  return entries.map((entry: OutgoingEntry): string => pathBytes_show(entry.path)).join(', ');
}

/**
 * Refuses a close whose upload would wait for ever or send what close
 * cannot see: a FIFO, a socket or a device, in the work or behind a folder
 * link at its top; a folder close cannot look inside; and a record path
 * (`berth.json`) that is not a regular file. Refused before anything is
 * written or uploaded.
 *
 * @param outgoing - The outgoing folder.
 * @param work - The work of the outgoing folder.
 * @throws {BerthRefusal} Naming each such entry.
 */
function uploadBlockers_refuse(outgoing: string, work: readonly OutgoingEntry[]): void {
  const met: OutgoingEntry[] = [...work, ...work.flatMap((entry: OutgoingEntry): OutgoingEntry[] => linkedFolderEntries_list(entry, outgoing))];
  const special: OutgoingEntry[] = met.filter((entry: OutgoingEntry): boolean => entry.kind === 'special');
  if (special.length > 0) {
    const what: string = special.length === 1 ? 'an entry' : `${String(special.length)} entries`;
    throw new BerthRefusal(`close: ${what} that cannot be uploaded (a FIFO, a socket or a device): ${entriesNamed_say(special)}; move or remove them first`);
  }
  const unseen: OutgoingEntry[] = met.filter((entry: OutgoingEntry): boolean => entry.kind === 'folder');
  if (unseen.length > 0) {
    const what: string = unseen.length === 1 ? 'a folder' : `${String(unseen.length)} folders`;
    throw new BerthRefusal(`close: ${what} close cannot look inside (its name is not UTF-8 text, or it cannot be read): ${entriesNamed_say(unseen)}; rename or remove them first`);
  }
  const record: Buffer = Buffer.concat([Buffer.from(outgoing), SEPARATOR, Buffer.from(BERTH_RECORD_FILE)]);
  if (lstatSync(record, { throwIfNoEntry: false })?.isFile() === false) {
    throw new BerthRefusal(`close: ${pathBytes_show(record)} is not a regular file, and the close writes its record there; move or remove it first`);
  }
}

/**
 * The words for an anchor and its node: `sub-01 (pl-fshack_41)`.
 *
 * @param anchor - The anchor.
 * @returns The words.
 */
function anchorWithNode_say(anchor: BerthAnchor): string {
  return anchor.node === null ? `${anchor.name} (no node)` : `${anchor.name} (${anchorNode_show(anchor)})`;
}

/**
 * The work as a child of an anchor's node.
 *
 * @param anchor - The anchor, with a node.
 * @param by - What decided it.
 * @returns The placement.
 */
function childOf_place(anchor: BerthAnchor & { readonly node: number }, by: 'anchors' | '--infeed'): PlacementChild {
  return { kind: 'child', by, parent: anchor.node, parentName: anchorNode_show(anchor), feed: anchor.feed, anchor: by === '--infeed' ? anchor.name : null };
}

/**
 * Where the work's node goes, from the anchors and the flags: a child of
 * the one node every anchor is under, or a new feed when no anchor is under
 * a node; `--infeed` and `--newfeed` choose, and anchors of two nodes, or of
 * a node and of none, want one of them.
 *
 * @param anchors - The berth's anchors.
 * @param request - What was asked.
 * @returns The placement.
 * @throws {BerthRefusal} For anchors that point two ways with no flag, an `--infeed` anchor that is not there or has no node, and `--name` for a node in a feed that stands.
 */
function closePlacement_decide(anchors: readonly BerthAnchor[], request: CloseRequest): BerthPlacement {
  const name: string = request.name ?? request.title;
  const inputs: string[] = anchors.map((anchor: BerthAnchor): string => anchor.path);
  let placement: BerthPlacement;
  if (request.newfeed) {
    placement = { kind: 'newFeed', by: '--newfeed', name, inputs };
  } else if (request.infeed !== null) {
    const chosen: BerthAnchor | undefined = anchors.find((anchor: BerthAnchor): boolean => anchor.name === request.infeed);
    if (chosen === undefined) throw new BerthRefusal(`close: --infeed: no anchor named ${request.infeed}`);
    if (chosen.node === null) throw new BerthRefusal(`close: --infeed: ${chosen.name} has no node; --infeed takes an anchor under a node of your feeds, or --newfeed makes a new feed`);
    placement = childOf_place({ ...chosen, node: chosen.node }, '--infeed');
  } else {
    placement = anchorsPlacement_decide(anchors, name, inputs);
  }
  if (placement.kind === 'child' && request.name !== null) {
    throw new BerthRefusal(`close: --name names a new feed; the work goes into feed ${placement.feed ?? '?'} under ${placement.parentName}`);
  }
  if (placement.kind === 'newFeed') anchorPrefixes_refuse(anchors);
  return placement;
}

/**
 * Refuses a new feed over anchors where one anchored path extends another
 * as text (`…/SAG-anon` and `…/SAG-anon2`): pfcon's fslink staging takes the
 * second for one already copied and never stages it, so CUBE cancels the
 * work's node (HARBOR-Medical-AI/pfcon#180). Refused before anything is
 * uploaded; renaming one folder clears it.
 *
 * @param anchors - The berth's anchors.
 * @throws {BerthRefusal} Naming the first such pair.
 * @example
 * anchorPrefixes_refuse([{ name: 'a', path: '/home/u/x' }, { name: 'b', path: '/home/u/x2' }]); // throws
 */
export function anchorPrefixes_refuse(anchors: readonly Pick<BerthAnchor, 'name' | 'path'>[]): void {
  const trimmed: string[] = anchors.map((anchor: Pick<BerthAnchor, 'name' | 'path'>): string => anchor.path.replace(/^\/+/, '').replace(/\/+$/, ''));
  for (let i: number = 0; i < anchors.length; i++) {
    for (let j: number = 0; j < anchors.length; j++) {
      const short: string = trimmed[i] as string;
      const long: string = trimmed[j] as string;
      if (i === j || long === short || !long.startsWith(short)) continue;
      const a: Pick<BerthAnchor, 'name' | 'path'> = anchors[i] as Pick<BerthAnchor, 'name' | 'path'>;
      const b: Pick<BerthAnchor, 'name' | 'path'> = anchors[j] as Pick<BerthAnchor, 'name' | 'path'>;
      throw new BerthRefusal(`close: anchors ${a.name} (${a.path}) and ${b.name} (${b.path}) would be cancelled by CUBE: one path begins with the other, and pfcon then skips the second (HARBOR-Medical-AI/pfcon#180); rename one folder so neither path begins with the other, drop and anchor it again, then close`);
    }
  }
}

/**
 * Where the anchors alone put the work, with no flag given.
 *
 * @param anchors - The berth's anchors.
 * @param name - The new feed's name, should there be one.
 * @param inputs - Every anchored path.
 * @returns The placement.
 * @throws {BerthRefusal} For anchors of two nodes, or of a node and of none.
 */
function anchorsPlacement_decide(anchors: readonly BerthAnchor[], name: string, inputs: readonly string[]): BerthPlacement {
  const noded: BerthAnchor[] = anchors.filter((anchor: BerthAnchor): boolean => anchor.node !== null);
  if (noded.length === 0) return { kind: 'newFeed', by: 'anchors', name, inputs };
  const first: BerthAnchor = noded[0] as BerthAnchor;
  const other: BerthAnchor | undefined = noded.find((anchor: BerthAnchor): boolean => anchor.node !== first.node);
  const none: BerthAnchor | undefined = anchors.find((anchor: BerthAnchor): boolean => anchor.node === null);
  const choices: string = 'a node has one parent: --infeed <anchor> makes the work a child of that anchor\'s node, --newfeed a new feed over every anchor';
  if (other !== undefined) {
    throw new BerthRefusal(`close: the anchors are under two nodes, ${anchorWithNode_say(first)} and ${anchorWithNode_say(other)}; ${choices}`);
  }
  if (none !== undefined) {
    throw new BerthRefusal(`close: ${anchorWithNode_say(first)} is under a node and ${none.name} is under none; ${choices}`);
  }
  return childOf_place({ ...first, node: first.node as number }, 'anchors');
}

/**
 * Says the person's processes still running in the berth and asks whether
 * to return the work while they run; `--force` answers yes. A question
 * nobody can answer (a surface whose input is closed) is a no, and says so.
 *
 * @param outgoing - The outgoing folder.
 * @param force - Whether the question is answered already.
 * @returns True to go on, false when the person said no or could not answer.
 */
async function processes_settle(outgoing: string, force: boolean): Promise<boolean> {
  const running: BerthProcess[] = processesOwn_list(outgoing);
  if (running.length === 0) return true;
  const rows: string[][] = [
    ['PID', 'COMMAND', `OPEN UNDER ${outgoing}`],
    ...running.map((one: BerthProcess): string[] => [String(one.pid), one.command, one.open.length === 0 ? '-' : one.open.join(', ')]),
  ];
  sink_dataLine(`berth: close: ${running.length} ${running.length === 1 ? 'process' : 'processes'} of yours still ${running.length === 1 ? 'runs' : 'run'} in the berth:`);
  for (const line of columns_render(rows)) sink_dataLine(`  ${line}`);
  if (force) return true;
  try {
    return await repl_confirm(`berth: close: return ${outgoing} while ${running.length === 1 ? 'it runs' : 'they run'}?`);
  } catch (error: unknown) {
    const reason: string = error instanceof Error ? error.message : String(error);
    sink_dataLine(`berth: close: not answered (${reason}); --force returns the work while they run`);
    return false;
  }
}

/**
 * The files ChRIS holds at an anchor's path at the close, named as the anchor named them.
 *
 * @param anchor - The anchor.
 * @returns The files with their sizes; none when nothing stands there.
 * @throws {Error} When ChRIS cannot be read there.
 */
async function anchorFilesNow_read(anchor: BerthAnchor): Promise<AnchoredFile[]> {
  const entry: RemoteEntry | null = await remoteEntry_read(anchor.path);
  if (entry === null) return [];
  if (entry.kind === 'file') return [{ name: posix.basename(anchor.path), size: entry.size }];
  return (await remoteTree_list(anchor.path)).map((file: RemoteFile): AnchoredFile => ({ name: file.name, size: file.size }));
}

/**
 * Says what changed in one comparison: the counts, or why it could not be made.
 *
 * @param changes - The comparison.
 * @returns The words.
 */
function changes_say(changes: AnchorChanges): string {
  if (changes.unreadable !== null) return `cannot compare with ChRIS: ${changes.unreadable}`;
  const parts: string[] = [];
  if (changes.added.length > 0) parts.push(`${count_say(changes.added.length, 'file')} added`);
  if (changes.removed.length > 0) parts.push(`${count_say(changes.removed.length, 'file')} gone`);
  if (changes.resized.length > 0) parts.push(`${count_say(changes.resized.length, 'file')} of another size`);
  return `changed in ChRIS since anchored: ${parts.join(', ')}`;
}

/**
 * Compares every anchor with no node against what ChRIS holds at the close, and says
 * what differs; an anchor under a node is skipped, since a finished node
 * does not change.
 *
 * @param anchors - The berth's anchors.
 * @returns The anchors as the record holds them.
 */
async function anchorsChanges_read(anchors: readonly BerthAnchor[]): Promise<RecordAnchor[]> {
  const recorded: RecordAnchor[] = [];
  for (const anchor of anchors) {
    if (anchor.node !== null) {
      recorded.push({ ...anchor, changes: null });
      continue;
    }
    let changes: AnchorChanges;
    try {
      changes = anchorChanges_compare(anchor.files, await anchorFilesNow_read(anchor));
    } catch (error: unknown) {
      changes = { added: [], removed: [], resized: [], unreadable: error instanceof Error ? error.message : String(error) };
    }
    if (anchorChanges_any(changes)) sink_dataLine(`berth: close: ${anchor.name}: ${changes_say(changes)}; ${BERTH_RECORD_FILE} lists them`);
    recorded.push({ ...anchor, changes });
  }
  return recorded;
}

/** The node a close made, or why it made none. */
interface AttachResult {
  /** The node, when it was made. */
  readonly attached: BerthAttachment | null;
  /** CUBE's reason, when it was not. */
  readonly reason: string | null;
  /** A new feed's root made before the work failed; else null. */
  readonly root: AttachOutcome | null;
}

/**
 * Makes the work's node where the placement says.
 *
 * @param placement - Where it goes.
 * @param folder - The uploaded folder in the person's CUBE files.
 * @param title - The work node's title.
 * @returns The node, or CUBE's reason.
 */
async function work_attach(placement: BerthPlacement, folder: string, title: string): Promise<AttachResult> {
  if (placement.kind === 'child') {
    const work: AttachOutcome = await pluginChild_run(WORK_PLUGIN, placement.parent, { dir: folder, title });
    if (!work.ok) return { attached: null, reason: work.reason, root: null };
    return { attached: { feed: work.feed ?? placement.feed, node: work.instance, plugin: work.pluginName, root: null }, reason: null, root: null };
  }
  if (placement.inputs.length === 0) {
    // No anchor: the work is the feed's root, so its title is the node's,
    // and the feed is named after it unless a name was given.
    const root: AttachOutcome = await feedRoot_create([folder], title);
    if (!root.ok) return { attached: null, reason: root.reason, root: null };
    if (placement.name !== title && root.feed !== null) {
      const refused: string | null = await feedName_set(root.feed, placement.name);
      if (refused !== null) sink_dataLine(`berth: close: feed ${root.feed} keeps the name ${title}: ${refused}`);
    }
    return { attached: { feed: root.feed, node: root.instance, plugin: root.pluginName, root: null }, reason: null, root: null };
  }
  const root: AttachOutcome = await feedRoot_create(placement.inputs, placement.name);
  if (!root.ok) return { attached: null, reason: root.reason, root: null };
  const work: AttachOutcome = await pluginChild_run(WORK_PLUGIN, root.instance, { dir: folder, title });
  if (!work.ok) return { attached: null, reason: work.reason, root };
  return { attached: { feed: root.feed, node: work.instance, plugin: work.pluginName, root: root.instance }, reason: null, root };
}

/**
 * Puts the node made into the session's job index, so `/proc` shows it at
 * once, and follows its run until it settles.
 *
 * @param placement - Where it went.
 * @param attached - The node made.
 * @param who - The person.
 */
async function work_index(placement: BerthPlacement, attached: BerthAttachment, who: string): Promise<void> {
  if (attached.feed === null) return;
  const { newFeed_cacheAdd, run_follow } = await import('../feedCreation.js');
  if (placement.kind === 'child') {
    const { procCache_get } = await import('@fnndsc/cumin');
    procCache_get().instance_add({ id: attached.node, feedID: attached.feed, parentID: placement.parent, pluginName: attached.plugin, params: null, status: 'scheduled' });
  } else {
    newFeed_cacheAdd({
      feedID: attached.feed,
      title: placement.name,
      ownerUsername: who,
      rootInstanceID: attached.root ?? attached.node,
      ...(attached.root === null ? {} : { child: { id: attached.node, pluginName: attached.plugin } }),
    });
  }
  run_follow(attached.feed);
}

/**
 * Where the work went, in words.
 *
 * @param placement - Where it was placed.
 * @param attached - The node made.
 * @returns The line.
 */
function whereWent_say(placement: BerthPlacement, attached: BerthAttachment): string {
  const node: string = `node ${attached.node} (${attached.plugin})`;
  const feed: string = `feed ${attached.feed ?? '?'}`;
  if (placement.kind === 'child') return `${feed}, ${node}, a child of ${placement.parentName}`;
  if (attached.root === null) return `the new ${feed} "${placement.name}", ${node}, its root`;
  return `the new ${feed} "${placement.name}", ${node}, a child of pl-dircopy_${attached.root} over ${count_say(placement.inputs.length, 'anchored path')}`;
}

/**
 * The record of a close, before its node is made.
 *
 * @param places - The berth's places.
 * @param who - The person.
 * @param anchors - The anchors with what changed.
 * @param folder - The CUBE files folder.
 * @param placement - Where the node goes.
 * @param title - The work node's title.
 * @returns The record.
 */
function closeRecord_build(places: BerthPlaces, who: string, anchors: readonly RecordAnchor[], folder: string, placement: BerthPlacement, title: string): BerthRecord {
  const image: string | undefined = process.env[BERTH_IMAGE_ENV];
  return {
    version: 1,
    who,
    session: hostname(),
    image: image === undefined || image === '' ? null : image,
    source: berthSource_read(process.cwd()),
    closedAt: new Date().toISOString(),
    title,
    anchors,
    outgoing: places.outgoing,
    folder,
    placement,
    attached: null,
  };
}

/**
 * `berth close [--infeed <anchor> | --newfeed] [--name <feed>] [--title <text>] [--force]`:
 * returns the outgoing folder to ChRIS as one node.
 *
 * @param places - The berth's places.
 * @param request - Its options.
 * @returns Where the work went and its files folder, or that nothing closed.
 * @throws {BerthRefusal} For `--infeed` with `--newfeed`, an empty outgoing folder, a placement the anchors do not decide, and an upload that fails.
 *
 * @example
 * ```ts
 * await close_run({ anchors: '/anchors', outgoing: '/outgoing' }, { infeed: null, newfeed: true, name: 'seg run', title: WORK_TITLE, force: false });
 * ```
 */
export async function close_run(places: BerthPlaces, request: CloseRequest): Promise<CommandEnvelope> {
  if (request.infeed !== null && request.newfeed) throw new BerthRefusal('close: --infeed and --newfeed are two places; give one');
  const work: OutgoingEntry[] = outgoingWork_list(places.outgoing);
  if (work.length === 0) throw new BerthRefusal(`close: ${places.outgoing} is empty; nothing to close`);
  uploadBlockers_refuse(places.outgoing, work);
  const state: BerthState = berthState_read(places.anchors);
  const placement: BerthPlacement = closePlacement_decide(state.anchors, request);
  const home: string = (await berthHome_get()).replace(/\/$/, '');
  if (home === '') throw new BerthRefusal('close: the session names no ChRIS home to upload to; connect first');
  if (!await processes_settle(places.outgoing, request.force)) {
    exitCode_set(1);
    return envelope_ok('berth: close: nothing closed\n');
  }
  const anchors: RecordAnchor[] = await anchorsChanges_read(state.anchors);
  const who: string = posix.basename(home);
  const folder: string = `${home}/${BERTH_FILES_FOLDER}/${randomUUID()}`;
  const record: BerthRecord = closeRecord_build(places, who, anchors, folder, placement, request.title);
  berthRecord_write(places.outgoing, record);
  const before: WorkHashed = await outgoingWork_hash(places.outgoing);

  const total: number = work.reduce((sum: number, file: OutgoingEntry): number => sum + file.size, 0);
  sink_dataLine(`berth: close: uploading ${count_say(work.length, 'file')}, ${size_format(total)}, and ${BERTH_RECORD_FILE} to ${folder}`);
  let sent: UploadOutcome;
  try {
    sent = await folderContents_upload(places.outgoing, folder);
  } catch (error: unknown) {
    throw new BerthRefusal(`close: upload to ${folder}: ${error instanceof Error ? error.message : String(error)}; nothing attached`);
  }
  if (sent.failed > 0) {
    throw new BerthRefusal(`close: ${count_say(sent.failed, 'file')} did not reach ${folder}; nothing attached, and what did reach it stays there`);
  }
  const closed: ClosedFile[] = await closedFiles_settle(places.outgoing, folder, before);

  const made: AttachResult = await work_attach(placement, folder, request.title);
  if (made.attached === null) {
    exitCode_set(1);
    const root: string = made.root?.ok === true ? `; the new feed ${made.root.feed ?? '?'} holds the anchored paths under pl-dircopy_${made.root.instance}` : '';
    return envelope_ok(`${chalk.yellow(`berth: close: uploaded, not attached: ${made.reason ?? 'CUBE gave no reason'}${root}`)}\n${chalk.gray(`berth: close: the work stays in ${folder}`)}\n`);
  }
  const written: string = berthRecord_write(places.outgoing, { ...record, attached: made.attached });
  await work_index(placement, made.attached, who);
  const receipt: ClosedFile = closedReceipt_make(written);
  berthState_update(places.anchors, (now: BerthState): BerthState => ({ ...now, lastClosedAt: new Date().toISOString(), closed: [...closed, receipt] }));
  return envelope_ok(`${chalk.green(`berth: close: the work is ${whereWent_say(placement, made.attached)}`)}\n${chalk.gray(`berth: close: its files are in ${folder}`)}\n`);
}
