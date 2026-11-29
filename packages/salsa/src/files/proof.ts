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
 * cannot place: a row that is not directly inside the parent, one with no
 * name, or one with no usable id fails the whole proof, since any of them
 * could be the entry asked about. A row CUBE lists twice is one holder; one
 * listed twice at two addresses fails the proof.
 *
 * Key components:
 * - PathHolderRecord: one entry holding a path: its kind, CUBE id and address.
 * - PathProof: what a strict lookup proved: `held`, `ambiguous` or `absent` (HeldProof, AmbiguousProof, AbsentProof).
 * - PathAnswer: a proof, or the failure to make one (ProofFailure, a file on the way told apart).
 * - pathHolders_answer / pathHolders_prove: prove what holds a path, or that nothing does.
 * - holders_describe: the holders of an ambiguous path, in words.
 * - folderEmptiness_prove: prove whether a folder holds nothing.
 *
 * Typical usage:
 * ```ts
 * const proof: Result<PathProof> = await pathHolders_prove('/home/ada/uploads/scan');
 * if (!proof.ok) return refuse();                 // could not be proved
 * if (proof.value.kind === 'absent') create();    // nothing is there
 * ```
 *
 * Dependencies: `files_listWhole` of `./index.js`, the strict listing, for
 * the three listings a folder has (dirs, files, links); `listedRow_name` of
 * `./listing.js`, the one rule for a row directly inside its folder; and
 * cumin's error stack, where the reason a proof failed is left. Paths are
 * absolute CUBE paths.
 *
 * @module
 */

import * as path from 'path';

import { errorStack, Ok, Err, type Result } from '@fnndsc/cumin';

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
 * ```
 */
export interface AbsentProof {
  /** The proof's kind. */
  readonly kind: 'absent';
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
 * The holders of a name among one listing's rows, every row placed first.
 *
 * A folder row names itself by `path`, a file or link row by `fname`, each
 * as a store path; the row counts only when that path is directly inside
 * the parent (`listedRow_name`). A link's `fname` ends in `.chrislink`,
 * CUBE's mark and no part of its name; a file or folder so named keeps it.
 *
 * @param rows - The listing's rows.
 * @param where - The clean target, its parent, its name, and which listing this is.
 * @returns The holders of the name, or null when a row could not be placed (stacked).
 */
function rows_read(rows: readonly Record<string, unknown>[], where: RowsPlace): PathHolderRecord[] | null {
  const { clean, parent, name, asset, kind }: RowsPlace = where;
  const holders: PathHolderRecord[] = [];
  for (const row of rows) {
    const raw: unknown = kind === 'dir' ? row.path : row.fname;
    const placed: string | null = typeof raw === 'string' && raw !== '' ? listedRow_name(parent, raw) : null;
    if (placed === null) {
      const why: string = typeof raw === 'string' && raw !== '' ? `names ${JSON.stringify(raw)}, which is not directly inside it` : 'has no name';
      errorStack.stack_push('error', `Cannot check ${clean}: a row among the ${asset} of ${parent} ${why}`);
      return null;
    }
    const entry: string = kind === 'link' ? placed.replace(/\.chrislink$/, '') : placed;
    const id: number | null = rowId_derive(row);
    if (id === null) {
      errorStack.stack_push('error', entry === name
        ? `Cannot check ${clean}: the ${kind} of that name in ${parent} has no usable id`
        : `Cannot check ${clean}: a row among the ${asset} of ${parent} has no usable id`);
      return null;
    }
    if (entry !== name) continue;
    const href: string | null = typeof row.href === 'string' && row.href !== '' ? row.href : null;
    if (kind === 'link' && href === null) {
      errorStack.stack_push('error', `Cannot check ${clean}: the link of that name in ${parent} carries no address to act on it by`);
      return null;
    }
    holders.push({ kind, id, href });
  }
  return holders;
}

/**
 * One of the parent's listings, read whole.
 *
 * @param asset - Which listing.
 * @param where - The clean target, its parent, its name, and the kind the listing yields.
 * @returns Its holders of the name, that it could not be made, or that it failed.
 */
async function listing_read(asset: 'dirs' | 'files' | 'links', where: ListingPlace): Promise<ListingRead> {
  const mark: number = errorStack.checkpoint_mark();
  const outcome: ListingOutcome = await files_listWhole(asset, where.parent, { hrefs: true });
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
 * Holders as a proof: one, several, or none. Holders are told apart by kind
 * and id: CUBE lists some links twice, and that is one link. Two rows of
 * one kind and id with different addresses are not one thing told twice,
 * and prove nothing.
 *
 * @param found - Every holder the listings named.
 * @param clean - The path, for the words.
 * @returns The proof, or the failure (stacked).
 */
function proof_settle(found: readonly PathHolderRecord[], clean: string): PathAnswer {
  const distinct: PathHolderRecord[] = [];
  for (const holder of found) {
    const seen: PathHolderRecord | undefined = distinct.find((one: PathHolderRecord): boolean => one.kind === holder.kind && one.id === holder.id);
    if (seen === undefined) distinct.push(holder);
    else if (seen.href !== holder.href) {
      errorStack.stack_push('error', `Cannot check ${clean}: CUBE lists the ${holder.kind} of that name (id ${String(holder.id)}) twice, at two addresses`);
      return UNPROVED;
    }
  }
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
 * @param target - The CUBE path; one written without its leading slash is
 *   read from the root.
 * @returns The proof, or the failure (its reason on the error stack).
 *
 * @example
 * ```ts
 * const answer: PathAnswer = await pathHolders_answer('/home/ada/report.txt/x');
 * const notDirectory: boolean = answer.kind === 'error' && answer.notDirectory;
 * ```
 */
export async function pathHolders_answer(target: string): Promise<PathAnswer> {
  // One spelling for the walk up: a path written without its leading slash
  // would otherwise climb from `.` to `.` and never reach the root.
  const clean: string = path.posix.resolve('/', target);
  if (clean === '/') return { kind: 'held', holder: { kind: 'dir', id: 0, href: null } };
  const parent: string = path.posix.dirname(clean);
  const where: ProofPlace = { clean, parent, name: path.posix.basename(clean) };
  const found: PathHolderRecord[] = [];
  let unmade: boolean = false;
  for (const [asset, kind] of HOLDER_KINDS) {
    const read: ListingRead = await listing_read(asset, { ...where, kind });
    if (read.kind === 'failed') return UNPROVED;
    if (read.kind === 'unmade') unmade = true;
    else found.push(...read.holders);
  }
  if (!unmade) return proof_settle(found, clean);
  const above: PathAnswer = await pathHolders_answer(parent);
  if (above.kind === 'error') return above;
  if (above.kind === 'absent' && found.length === 0) return { kind: 'absent' };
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
 * @returns What holds it, or that nothing does; Err when neither could be
 *   proved, with the reason on the error stack.
 *
 * @example
 * ```ts
 * const proof: Result<PathProof> = await pathHolders_prove('/home/ada/uploads/scan');
 * const free: boolean = proof.ok && proof.value.kind === 'absent';
 * ```
 */
export async function pathHolders_prove(target: string): Promise<Result<PathProof>> {
  const answer: PathAnswer = await pathHolders_answer(target);
  return answer.kind === 'error' ? Err() : Ok(answer);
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
 * Proves whether a folder holds nothing.
 *
 * Every one of the folder's three listings must answer, in full: a listing
 * refused, one that could not be made, or one cut short leaves the question
 * open, and an open question is not "empty".
 *
 * @param target - The absolute CUBE path of a folder that is there.
 * @returns True when all three listings answered in full and hold nothing,
 *   false when any holds a row; Err when the question stays open, with the
 *   reason on the error stack.
 *
 * @example
 * ```ts
 * const empty: Result<boolean> = await folderEmptiness_prove('/home/ada/uploads/old');
 * const removable: boolean = empty.ok && empty.value;
 * ```
 */
export async function folderEmptiness_prove(target: string): Promise<Result<boolean>> {
  let rows: number = 0;
  for (const [asset] of HOLDER_KINDS) {
    const outcome: ListingOutcome = await files_listWhole(asset, target);
    if (outcome.kind === 'refused') {
      errorStack.stack_push('error', `Cannot tell whether ${target} is empty: its ${asset} could not be read (${outcome.error.message})`);
      return Err();
    }
    if (outcome.kind === 'missing') {
      errorStack.stack_push('error', `Cannot tell whether ${target} is empty: its ${asset} could not be listed`);
      return Err();
    }
    if (outcome.kind !== 'listing') continue;
    if (outcome.data.incomplete !== undefined) {
      errorStack.stack_push('error', `Cannot tell whether ${target} is empty: its ${asset} were not all read (${outcome.data.incomplete.reason})`);
      return Err();
    }
    rows += (outcome.data.tableData ?? []).length;
  }
  return Ok(rows === 0);
}
