/**
 * @file Proof of what holds a CUBE path, and of a folder's emptiness.
 *
 * A listing made for showing keeps the rows it has when part of it fails, and
 * the lookups a writer uses to avoid a collision treat a parent that would
 * not list as holding nothing. Both are right for their purpose and neither
 * is proof. An act that destroys or overwrites (removing a folder taken to be
 * empty, uploading over a place taken to be free, swapping a file into a
 * name) needs proof, and this module is where proof is defined, once.
 *
 * A proof reads every row of the parent's three listings and trusts none it
 * cannot place. A proof an act will be made on is given the client the act
 * is bound to: the parent is then found fresh on that client (never
 * through the session's memo of folder lookups, which may name a folder
 * since replaced at the path), and its three collections are read by that
 * folder's id. A proof made only for showing may use the memo: a row that is not directly inside the parent, one with no
 * name, or one with no usable id fails the whole proof, since any of them
 * could be the entry asked about. A row CUBE lists twice is one holder; one
 * listed twice at two addresses fails the proof.
 *
 * Key components:
 * - PathHolderRecord: one entry holding a path: its kind, CUBE id and address.
 * - PathProof: what a strict lookup proved: `held`, `ambiguous` or `absent` (HeldProof, AmbiguousProof, AbsentProof).
 * - PathAnswer: a proof, or the failure to make one (ProofFailure, a file on the way told apart).
 * - pathHolders_answer / pathHolders_prove: prove what holds a path, or that nothing does (fresh, on a bound client, for an act).
 * - holders_describe: the holders of an ambiguous path, in words.
 * - folderEmptiness_prove: prove whether a proved folder holds nothing, asked of it by its id.
 * - folderHolders_prove: one whole proof of every name a folder holds, for an act that writes many into it.
 * - listingRows_place: one whole listing's rows placed, or nothing proved.
 * - freshListingRows_place: the same, of a folder opened by its id (a copy's source walk).
 * - pathProof_convertToHolderProof: a proof as a mount hands it on.
 *
 * Typical usage:
 * ```ts
 * const proof: Result<PathProof> = await pathHolders_prove('/home/ada/uploads/scan');
 * if (!proof.ok) return refuse();                 // could not be proved
 * if (proof.value.kind === 'absent') create();    // nothing is there
 * ```
 *
 * Dependencies: `files_listWhole` of `./index.js`, the strict listing, for
 * the three listings a folder has (dirs, files, links) in a proof for
 * showing; a bound `HolderClient` of cumin's, for a parent found fresh and
 * its listings read by id in a proof for an act, and for a proved folder's
 * own collections; `listedRow_name` of `./listing.js`, the one rule for a
 * row directly inside its folder; and cumin's error stack, where the
 * reason a proof failed is left. Paths are absolute CUBE paths.
 *
 * @module
 */

import * as path from 'path';

import { errorStack, Ok, Err, type FilteredResourceData, type FolderOpening, type FreshFolder, type HolderClient, type Result } from '@fnndsc/cumin';
import type { HolderProof } from '@fnndsc/fond';

import { files_listWhole, type ListingOutcome, type PathHolder } from './index.js';
import { listedRow_name } from './listing.js';

/**
 * One thing holding a path: what it is, the id CUBE knows it by, and the
 * address its listing row gave it.
 *
 * @example
 * ```ts
 * const holder: PathHolderRecord = { kind: 'dir', id: 7, href: 'https://cube/api/v1/filebrowser/7/' };
 * ```
 */
export interface PathHolderRecord {
  /** What kind of entry holds the path. */
  readonly kind: PathHolder;
  /** Its id in CUBE; 0 for the root, which has none. */
  readonly id: number;
  /** Its own REST address, as its row carried it; null when the row carried none (a link never lacks one). */
  readonly href: string | null;
}

/**
 * One thing holds the path, and no part of the lookup went unread.
 *
 * @example
 * ```ts
 * const held: HeldProof = { kind: 'held', holder: { kind: 'file', id: 41, href: null } };
 * ```
 */
export interface HeldProof {
  /** The proof's kind. */
  readonly kind: 'held';
  /** The one holder. */
  readonly holder: PathHolderRecord;
}

/**
 * Distinct things hold the path: distinct kinds, or distinct ids of one
 * kind. Nothing may choose between them.
 *
 * @example
 * ```ts
 * const twins: AmbiguousProof = { kind: 'ambiguous', holders: [{ kind: 'dir', id: 7, href: null }, { kind: 'file', id: 8, href: null }] };
 * ```
 */
export interface AmbiguousProof {
  /** The proof's kind. */
  readonly kind: 'ambiguous';
  /** Every distinct holder, folders first. */
  readonly holders: readonly PathHolderRecord[];
}

/**
 * Nothing holds the path, and every listing that says so answered in full.
 *
 * @example
 * ```ts
 * const free: AbsentProof = { kind: 'absent' };
 * const noFolder: AbsentProof = { kind: 'absent', folderAbsent: true };
 * ```
 */
export interface AbsentProof {
  /** The proof's kind. */
  readonly kind: 'absent';
  /** True when the folder the path would be in is itself proved absent: a write there makes that folder too. */
  readonly folderAbsent?: boolean;
}

/**
 * What a strict lookup of a path proved.
 *
 * @example
 * ```ts
 * const proof: PathProof = { kind: 'held', holder: { kind: 'file', id: 41, href: null } };
 * ```
 */
export type PathProof = HeldProof | AmbiguousProof | AbsentProof;

/**
 * A lookup that proved nothing, its reason on the error stack.
 *
 * @example
 * ```ts
 * const failed: ProofFailure = { kind: 'error', notDirectory: true };
 * ```
 */
export interface ProofFailure {
  /** The answer's kind. */
  readonly kind: 'error';
  /** The one failure with a name of its own: a file stands where a folder is needed on the way. */
  readonly notDirectory: boolean;
}

/**
 * A proof, or the failure to make one.
 *
 * @example
 * ```ts
 * const answer: PathAnswer = { kind: 'error', notDirectory: true };
 * ```
 */
export type PathAnswer = PathProof | ProofFailure;

/** The path a proof is of: as asked from the root, its parent, and its name in the parent. */
interface ProofPlace {
  /** The target, from the root. */
  readonly clean: string;
  /** The folder listed. */
  readonly parent: string;
  /** The name looked for in it. */
  readonly name: string;
}

/** One listing of the parent: the place, and the kind of holder the listing yields. */
interface ListingPlace extends ProofPlace {
  /** The kind of holder this listing's rows are. */
  readonly kind: PathHolder;
}

/** One listing's rows being read: the place, the kind, and the listing's name, for the words. */
interface RowsPlace extends ListingPlace {
  /** Which listing (`dirs`, `files`, `links`). */
  readonly asset: string;
}

/** The holders of the name one listing named. */
interface ListingHolders {
  /** The read's kind. */
  readonly kind: 'read';
  /** The holders of the name. */
  readonly holders: readonly PathHolderRecord[];
}

/** A listing that could not be made for the parent: settled one level up. */
interface ListingUnmade {
  /** The read's kind. */
  readonly kind: 'unmade';
}

/** A listing that failed, its reason stacked: the proof fails. */
interface ListingFailed {
  /** The read's kind. */
  readonly kind: 'failed';
}

/** What one listing of the parent came to. */
type ListingRead = ListingHolders | ListingUnmade | ListingFailed;

/**
 * Each name a folder holds, with what holds it: a name not in it is free.
 *
 * @example
 * ```ts
 * const held: FolderHolders = new Map([['scan.dcm', [{ kind: 'file', id: 41, href: null }]]]);
 * ```
 */
export type FolderHolders = ReadonlyMap<string, readonly PathHolderRecord[]>;

/** The three listings a folder has, each with the kind of holder it yields. */
const HOLDER_KINDS: ReadonlyArray<readonly ['dirs' | 'files' | 'links', PathHolder]> = [['dirs', 'dir'], ['files', 'file'], ['links', 'link']];

/** A row id written as text: decimal digits and nothing else. */
const ID_DIGITS: RegExp = /^[0-9]+$/;

/** A failed lookup with no name of its own. */
const UNPROVED: ProofFailure = { kind: 'error', notDirectory: false };

/**
 * The id a listing's row carries, when it is one a delete may be given.
 *
 * An id is acted on, so it has to be exactly the one CUBE sent. A number
 * beyond the range JavaScript holds exactly has already been rounded to a
 * neighbour by the time it is read, and text such as `1e3` or ` 7 ` would
 * coerce to a number nobody wrote.
 *
 * @param row - One row of a listing.
 * @returns A positive whole number within the exact range, or null for
 *   anything else: missing, null, zero, negative, fractional, out of range,
 *   or text that is not plain digits.
 */
function rowId_derive(row: Record<string, unknown>): number | null {
  const raw: unknown = row.id;
  if (typeof raw === 'string' && !ID_DIGITS.test(raw)) return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const id: number = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * One row of a folder's listing, placed: its name in the folder (a link's
 * `.chrislink` mark dropped) and the holder it is.
 *
 * @example
 * ```ts
 * const row: PlacedRow = { name: 'scan.dcm', holder: { kind: 'file', id: 41, href: null } };
 * ```
 */
export interface PlacedRow {
  /** Its name directly inside the folder listed. */
  readonly name: string;
  /** What it is, by its id and address. */
  readonly holder: PathHolderRecord;
}

/** Rows being placed: the path asked (for the words), the folder listed, which listing, and the kind it yields. */
interface PlacingRows {
  /** The path a proof is of, or the folder itself, for the words. */
  readonly clean: string;
  /** The folder listed. */
  readonly parent: string;
  /** Which listing (`dirs`, `files`, `links`). */
  readonly asset: string;
  /** The kind of holder this listing's rows are. */
  readonly kind: PathHolder;
  /** The name a proof looks for, when it looks for one: its own failures say so. */
  readonly name?: string;
}

/**
 * Every row of one listing placed, or none: a row not directly inside the
 * folder, with no name, or with no usable id fails them all (stacked), since
 * any of them could be the entry asked about.
 *
 * A folder row names itself by `path`, a file or link row by `fname`, each
 * as a store path; the row counts only when that path is directly inside
 * the folder (`listedRow_name`). A link's `fname` ends in `.chrislink`,
 * CUBE's mark and no part of its name; a file or folder so named keeps it.
 *
 * @param rows - The listing's rows.
 * @param where - The folder, which listing, and the kind it yields.
 * @returns The rows placed, or null (the reason stacked).
 */
function rows_place(rows: readonly Record<string, unknown>[], where: PlacingRows): PlacedRow[] | null {
  const placedRows: PlacedRow[] = [];
  for (const row of rows) {
    const placedRow: PlacedRow | null = row_place(row, where);
    if (placedRow === null) return null;
    placedRows.push(placedRow);
  }
  return placedRows;
}

/**
 * Whether a row's name field holds a name at all: text, not empty.
 *
 * @param raw - The field's value.
 * @returns True when it is a non-empty string.
 */
function rowName_isGiven(raw: unknown): raw is string {
  return typeof raw === 'string' && raw !== '';
}

/**
 * One row of a listing placed ({@link rows_place}): its name directly
 * inside the folder and the holder it is, or the reason it cannot be
 * placed stacked.
 *
 * @param row - The row.
 * @param where - The folder, which listing, and the kind it yields.
 * @returns The row placed, or null (the reason stacked).
 */
function row_place(row: Record<string, unknown>, where: PlacingRows): PlacedRow | null {
  const { clean, parent, asset, kind }: PlacingRows = where;
  const raw: unknown = kind === 'dir' ? row.path : row.fname;
  const placed: string | null = rowName_isGiven(raw) ? listedRow_name(parent, raw) : null;
  if (placed === null) {
    const why: string = rowName_isGiven(raw) ? `names ${JSON.stringify(raw)}, which is not directly inside it` : 'has no name';
    errorStack.stack_push('error', `Cannot check ${clean}: a row among the ${asset} of ${parent} ${why}`);
    return null;
  }
  const entry: string = kind === 'link' ? placed.replace(/\.chrislink$/, '') : placed;
  const id: number | null = rowId_derive(row);
  if (id === null) {
    errorStack.stack_push('error', entry === where.name
      ? `Cannot check ${clean}: the ${kind} of that name in ${parent} has no usable id`
      : `Cannot check ${clean}: a row among the ${asset} of ${parent} has no usable id`);
    return null;
  }
  const href: string | null = typeof row.href === 'string' && row.href !== '' ? row.href : null;
  return { name: entry, holder: { kind, id, href } };
}

/**
 * The holders of a name among one listing's rows, every row placed first
 * ({@link rows_place}). A link holding the name must carry its address.
 *
 * @param rows - The listing's rows.
 * @param where - The clean target, its parent, its name, and which listing this is.
 * @returns The holders of the name, or null when a row could not be placed (stacked).
 */
function rows_read(rows: readonly Record<string, unknown>[], where: RowsPlace): PathHolderRecord[] | null {
  const placed: PlacedRow[] | null = rows_place(rows, where);
  if (placed === null) return null;
  const holders: PathHolderRecord[] = placed.filter((row: PlacedRow): boolean => row.name === where.name).map((row: PlacedRow): PathHolderRecord => row.holder);
  if (where.kind === 'link' && holders.some((holder: PathHolderRecord): boolean => holder.href === null)) {
    errorStack.stack_push('error', `Cannot check ${where.clean}: the link of that name in ${where.parent} carries no address to act on it by`);
    return null;
  }
  return holders;
}

/**
 * What one listing of the parent came to, read as a proof reads it.
 *
 * @param outcome - The listing.
 * @param asset - Which listing.
 * @param where - The clean target, its parent, its name, and the kind the listing yields.
 * @param mark - The error stack's mark from before the listing, drained when it could not be made.
 * @returns Its holders of the name, that it could not be made, or that it failed.
 */
function listingOutcome_read(outcome: ListingOutcome, asset: 'dirs' | 'files' | 'links', where: ListingPlace, mark: number): ListingRead {
  if (outcome.kind === 'refused') {
    errorStack.stack_push('error', `Cannot check ${where.clean}: ${outcome.error.message}`);
    return { kind: 'failed' };
  }
  if (outcome.kind === 'missing') {
    // What the lookup said on the way is settled one level up.
    errorStack.checkpoint_drain(mark);
    return { kind: 'unmade' };
  }
  if (outcome.kind !== 'listing') return { kind: 'read', holders: [] };
  if (outcome.data.incomplete !== undefined) {
    errorStack.stack_push('error', `Cannot check ${where.clean}: the ${asset} of ${where.parent} were not all read (${outcome.data.incomplete.reason})`);
    return { kind: 'failed' };
  }
  const holders: PathHolderRecord[] | null = rows_read(outcome.data.tableData ?? [], { ...where, asset });
  return holders === null ? { kind: 'failed' } : { kind: 'read', holders };
}

/**
 * One listing of a folder found fresh, read whole by its id.
 *
 * @param folder - The folder.
 * @param asset - Which listing.
 * @returns The listing, as the strict listing would answer it.
 */
async function freshListing_read(folder: FreshFolder, asset: 'dirs' | 'files' | 'links'): Promise<ListingOutcome> {
  try {
    const data: FilteredResourceData = await folder.listing_readWhole(asset);
    if (data.incomplete !== undefined) return { kind: 'listing', data };
    return data.tableData.length === 0 ? { kind: 'empty' } : { kind: 'listing', data };
  } catch (error: unknown) {
    return { kind: 'refused', error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/**
 * The parent's three listings, read as a proof reads them: through the
 * strict listing for a proof made for showing, or, for one an act is bound
 * to, of the parent found fresh on that client and read by its id. A
 * listing that fails ends the reading.
 *
 * @param where - The clean target, its parent and its name.
 * @param acts - The client an act is bound to, for a proof an act is made on.
 * @returns What each listing came to, in the order of {@link HOLDER_KINDS}.
 */
async function parentListings_read(where: ProofPlace, acts: HolderClient | undefined): Promise<ListingRead[]> {
  let opened: FolderOpening | null = null;
  if (acts !== undefined) {
    opened = await acts.folder_openFresh(where.parent);
    if (opened.kind === 'refused') {
      errorStack.stack_push('error', `Cannot check ${where.clean}: ${opened.reason}`);
      return [{ kind: 'failed' }];
    }
  }
  const reads: ListingRead[] = [];
  for (const [asset, kind] of HOLDER_KINDS) {
    const mark: number = errorStack.checkpoint_mark();
    const outcome: ListingOutcome = opened === null
      ? await files_listWhole(asset, where.parent, { hrefs: true })
      : opened.kind === 'found' ? await freshListing_read(opened.folder, asset) : { kind: 'missing' };
    const read: ListingRead = listingOutcome_read(outcome, asset, { ...where, kind }, mark);
    reads.push(read);
    if (read.kind === 'failed') break;
  }
  return reads;
}

/**
 * The distinct holders of one name. Holders are told apart by kind and id:
 * CUBE lists some rows twice, and that is one holder. Two rows of one kind
 * and id with different addresses are not one thing told twice, and prove
 * nothing.
 *
 * @param found - Every holder the listings named for the name.
 * @param clean - The path, for the words.
 * @returns Each distinct holder, in the order first listed; null when one
 *   is listed at two addresses (stacked).
 */
function holders_distinct(found: readonly PathHolderRecord[], clean: string): PathHolderRecord[] | null {
  const distinct: PathHolderRecord[] = [];
  for (const holder of found) {
    const seen: PathHolderRecord | undefined = distinct.find((one: PathHolderRecord): boolean => one.kind === holder.kind && one.id === holder.id);
    if (seen === undefined) distinct.push(holder);
    else if (seen.href !== holder.href) {
      errorStack.stack_push('error', `Cannot check ${clean}: CUBE lists the ${holder.kind} of that name (id ${String(holder.id)}) twice, at two addresses`);
      return null;
    }
  }
  return distinct;
}

/**
 * Holders as a proof: one, several, or none, told apart as
 * {@link holders_distinct} tells them.
 *
 * @param found - Every holder the listings named.
 * @param clean - The path, for the words.
 * @returns The proof, or the failure (stacked).
 */
function proof_settle(found: readonly PathHolderRecord[], clean: string): PathAnswer {
  const distinct: PathHolderRecord[] | null = holders_distinct(found, clean);
  if (distinct === null) return UNPROVED;
  const first: PathHolderRecord | undefined = distinct[0];
  if (first === undefined) return { kind: 'absent' };
  return distinct.length === 1 ? { kind: 'held', holder: first } : { kind: 'ambiguous', holders: distinct };
}

/**
 * Proves what holds a path, or that nothing does, and says which failure it
 * met when it could not.
 *
 * A refused listing of the parent, or one cut short, is a failure, and so is
 * a row the proof cannot place. A listing that could not be made at all
 * proves absence only when the parent is itself proved absent, one level up,
 * and so on to the root: a parent that is there and will not list has
 * proved nothing, and one that a file holds is `notDirectory`.
 *
 * Given the client an act is bound to, every parent on the way is found
 * fresh on it and read by its id; without one, through the strict
 * listing, which may use the session's memo of folder lookups.
 *
 * @param target - The CUBE path; one written without its leading slash is
 *   read from the root.
 * @param acts - The client an act on the proof is bound to; omitted for a
 *   proof made only for showing.
 * @returns The proof, or the failure (its reason on the error stack).
 *
 * @example
 * ```ts
 * const answer: PathAnswer = await pathHolders_answer('/home/ada/report.txt/x', acts);
 * const notDirectory: boolean = answer.kind === 'error' && answer.notDirectory;
 * ```
 */
export async function pathHolders_answer(target: string, acts?: HolderClient): Promise<PathAnswer> {
  // One spelling for the walk up: a path written without its leading slash
  // would otherwise climb from `.` to `.` and never reach the root.
  const clean: string = path.posix.resolve('/', target);
  if (clean === '/') return { kind: 'held', holder: { kind: 'dir', id: 0, href: null } };
  const parent: string = path.posix.dirname(clean);
  const where: ProofPlace = { clean, parent, name: path.posix.basename(clean) };
  const found: PathHolderRecord[] = [];
  let unmade: boolean = false;
  for (const read of await parentListings_read(where, acts)) {
    if (read.kind === 'failed') return UNPROVED;
    if (read.kind === 'unmade') unmade = true;
    else found.push(...read.holders);
  }
  if (!unmade) return proof_settle(found, clean);
  const above: PathAnswer = await pathHolders_answer(parent, acts);
  if (above.kind === 'error') return above;
  if (above.kind === 'absent' && found.length === 0) return { kind: 'absent', folderAbsent: true };
  if (above.kind === 'held' && above.holder.kind === 'file') {
    errorStack.stack_push('error', `Cannot check ${clean}: a file holds ${parent}, where a folder is needed`);
    return { kind: 'error', notDirectory: true };
  }
  errorStack.stack_push('error', `Cannot check ${clean}: ${parent} is there and could not be listed`);
  return UNPROVED;
}

/**
 * Proves what holds a path, or that nothing does ({@link pathHolders_answer},
 * its failures as one).
 *
 * @param target - The CUBE path; one written without its leading slash is
 *   read from the root.
 * @param acts - The client an act on the proof is bound to; omitted for a
 *   proof made only for showing.
 * @returns What holds it, or that nothing does; Err when neither could be
 *   proved, with the reason on the error stack.
 *
 * @example
 * ```ts
 * const proof: Result<PathProof> = await pathHolders_prove('/home/ada/uploads/scan', acts);
 * const free: boolean = proof.ok && proof.value.kind === 'absent';
 * ```
 */
export async function pathHolders_prove(target: string, acts?: HolderClient): Promise<Result<PathProof>> {
  const answer: PathAnswer = await pathHolders_answer(target, acts);
  return answer.kind === 'error' ? Err() : Ok(answer);
}

/**
 * Every row of one whole listing of a folder, placed: the listing must have
 * answered, in full, for a folder that is there. A refused listing, one
 * that could not be made, one cut short, or a row that cannot be placed
 * fails it (the reason stacked).
 *
 * @param outcome - The listing, as the strict listing answers it.
 * @param asset - Which listing.
 * @param folder - The folder listed.
 * @returns The rows placed; Err when the listing proves nothing.
 *
 * @example
 * ```ts
 * const files: Result<readonly PlacedRow[]> = listingRows_place(await files_listWhole('files', '/home/ada'), 'files', '/home/ada');
 * ```
 */
export function listingRows_place(outcome: ListingOutcome, asset: 'dirs' | 'files' | 'links', folder: string): Result<readonly PlacedRow[]> {
  if (outcome.kind === 'refused') {
    errorStack.stack_push('error', `Cannot read ${folder} whole: its ${asset}: ${outcome.error.message}`);
    return Err();
  }
  if (outcome.kind === 'missing') {
    errorStack.stack_push('error', `Cannot read ${folder} whole: no folder of CUBE's is there to list`);
    return Err();
  }
  if (outcome.kind === 'empty') return Ok([]);
  if (outcome.data.incomplete !== undefined) {
    errorStack.stack_push('error', `Cannot read ${folder} whole: its ${asset} were not all read (${outcome.data.incomplete.reason})`);
    return Err();
  }
  const kind: PathHolder = HOLDER_KINDS.find(([one]: readonly ['dirs' | 'files' | 'links', PathHolder]): boolean => one === asset)?.[1] ?? 'file';
  const placed: PlacedRow[] | null = rows_place(outcome.data.tableData ?? [], { clean: folder, parent: folder, asset, kind });
  return placed === null ? Err() : Ok(placed);
}

/**
 * Every row of one listing of a folder known by its id, read whole on the
 * client that folder was opened on, and placed directly inside its path.
 *
 * @param folder - The folder, opened by its id.
 * @param asset - Which listing.
 * @param folderPath - The folder's path, which every row must be directly inside.
 * @returns The rows placed; Err when the listing proves nothing (the reason stacked).
 *
 * @example
 * ```ts
 * const files: Result<readonly PlacedRow[]> = await freshListingRows_place(acts.folder_openById(70), 'files', '/home/ada/src/sub');
 * ```
 */
export async function freshListingRows_place(folder: FreshFolder, asset: 'dirs' | 'files' | 'links', folderPath: string): Promise<Result<readonly PlacedRow[]>> {
  return listingRows_place(await freshListing_read(folder, asset), asset, folderPath);
}

/**
 * What every name in a folder is held by: one whole proof of the folder,
 * for an act that writes many names into it (a copy's children). The folder
 * is found fresh on the act's client, never through the memo of lookups,
 * and its three listings are read whole by its id; a folder that is not
 * there, a listing refused or cut short, or a row that cannot be placed
 * proves nothing. A name's holders are told apart as a path's proof tells
 * them ({@link holders_distinct}): a row listed twice is one holder, and
 * one listed at two addresses proves nothing.
 *
 * @param acts - The client the act is bound to.
 * @param folder - The folder's absolute CUBE path.
 * @returns Each name held, with its holders (a name absent is free); Err
 *   when the folder could not be proved whole (the reason stacked).
 *
 * @example
 * ```ts
 * const held: Result<FolderHolders> = await folderHolders_prove(acts, '/home/ada/copy');
 * const free: boolean = held.ok && !held.value.has('scan.dcm');
 * ```
 */
export async function folderHolders_prove(acts: HolderClient, folder: string): Promise<Result<FolderHolders>> {
  const opened: FolderOpening = await acts.folder_openFresh(folder);
  if (opened.kind !== 'found') {
    errorStack.stack_push('error', `Cannot read ${folder} whole: ${opened.kind === 'refused' ? opened.reason : "no folder of CUBE's is there"}`);
    return Err();
  }
  const listed: Map<string, PathHolderRecord[]> = new Map();
  for (const [asset] of HOLDER_KINDS) {
    const placed: Result<readonly PlacedRow[]> = listingRows_place(await freshListing_read(opened.folder, asset), asset, folder);
    if (!placed.ok) return Err();
    for (const row of placed.value) listed.set(row.name, [...(listed.get(row.name) ?? []), row.holder]);
  }
  const held: Map<string, PathHolderRecord[]> = new Map();
  for (const [name, holders] of listed) {
    const distinct: PathHolderRecord[] | null = holders_distinct(holders, path.posix.join(folder, name));
    if (distinct === null) return Err();
    held.set(name, distinct);
  }
  return Ok(held);
}

/**
 * A holder's kind in an operator's word.
 *
 * @param kind - The kind.
 * @returns `folder`, `file` or `link`.
 */
function holderKind_word(kind: PathHolder): string {
  return kind === 'dir' ? 'folder' : kind;
}

/**
 * The holders of an ambiguous path, in an operator's words.
 *
 * @param holders - The holders.
 * @returns `a folder and a file`, `two links`, and the like.
 *
 * @example
 * ```ts
 * holders_describe([{ kind: 'dir', id: 1, href: null }, { kind: 'file', id: 2, href: null }]); // 'a folder and a file'
 * ```
 */
export function holders_describe(holders: readonly PathHolderRecord[]): string {
  const kinds: Set<PathHolder> = new Set(holders.map((holder: PathHolderRecord): PathHolder => holder.kind));
  const only: PathHolder | undefined = [...kinds][0];
  if (kinds.size === 1 && only !== undefined) return `${String(holders.length)} ${holderKind_word(only)}s`;
  return [...kinds].map((kind: PathHolder): string => `a ${holderKind_word(kind)}`).join(' and ');
}

/**
 * A proof as a mount hands it on: the holders' kinds, without their ids.
 *
 * @param proof - The proof.
 * @returns The same proof, in fond's words.
 *
 * @example
 * ```ts
 * pathProof_convertToHolderProof({ kind: 'held', holder: { kind: 'dir', id: 7, href: null } }); // { kind: 'held', holder: 'dir' }
 * ```
 */
export function pathProof_convertToHolderProof(proof: PathProof): HolderProof {
  if (proof.kind === 'absent') return { kind: 'absent' };
  if (proof.kind === 'held') return { kind: 'held', holder: proof.holder.kind };
  return { kind: 'ambiguous', holders: proof.holders.map((holder: PathHolderRecord): string => holder.kind) };
}

/**
 * Proves whether a proved folder holds nothing, asked of the folder itself:
 * its own three collections, by its id, on the client the proof was made
 * with. A path is never listed for it: whatever a path names now may be
 * another folder than the one proved.
 *
 * Every one of the folder's three collections must answer, in full: one
 * refused, one with no count, or one cut short leaves the question open,
 * and an open question is not "empty".
 *
 * @param acts - The client the folder was proved with.
 * @param folder - The folder, as its proof named it.
 * @returns True when all three answered in full and hold nothing, false
 *   when any holds a row; Err when the question stays open, with the
 *   reason on the error stack.
 *
 * @example
 * ```ts
 * const empty: Result<boolean> = await folderEmptiness_prove(acts, { kind: 'dir', id: 7, href: null });
 * const removable: boolean = empty.ok && empty.value;
 * ```
 */
export async function folderEmptiness_prove(acts: HolderClient, folder: PathHolderRecord): Promise<Result<boolean>> {
  if (folder.kind !== 'dir' || folder.id === 0) {
    errorStack.stack_push('error', `Cannot tell whether ${folder.kind} ID ${String(folder.id)} is an empty folder: only a folder of CUBE's own is asked`);
    return Err();
  }
  return acts.folder_isEmptyById(folder.id);
}
