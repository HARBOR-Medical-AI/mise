/**
 * @file What the last close returned, decided on evidence: the entries of the
 * outgoing folder as walked, each regular file's size and SHA-256, what a
 * close records as closed and how a clear matches an entry against it.
 *
 * A name that is not UTF-8 text is never a key. A close records a file only
 * when its bytes did not change between its two hashes and CUBE lists it at
 * the size hashed; a clear counts an entry closed only when the record holds
 * its name with the size and hash it has now. The berth's own `berth.json` is
 * recorded from the text the close wrote last, never read back. This module
 * touches no disk: the walk and the reads are the close's (berthClose.ts),
 * the removal is the clear's (berth.ts).
 *
 * Key components:
 * - OutgoingEntry, OutgoingWalk, WorkHashed, FileDigest, ClearJudgement: the shapes.
 * - name_text: a name's bytes as text, when they come back whole.
 * - closedFiles_decide: what a close records, from its two hashes and CUBE's listing.
 * - closedRecord_match / digests_agree: how a clear matches an entry.
 * - closedReceipt_make: the record's own entry, from the text the close wrote.
 *
 * Typical usage:
 * ```ts
 * const closed: ClosedFile[] = closedFiles_decide(folder, before, after, listing);
 * ```
 *
 * Dependencies: Node.js crypto; the session's sink.
 *
 * @module
 */

import { createHash } from 'node:crypto';

import { BERTH_RECORD_FILE } from './berthRecord.js';
import type { ClosedFile } from './berthState.js';
import { count_say } from './berthWords.js';
import { sink_dataLine } from '../../core/sink.js';

/**
 * One entry of the outgoing folder, as walked.
 *
 * @example
 * ```ts
 * const entry: OutgoingEntry = { name: 'results/seg.nii', path: Buffer.from('/outgoing/results/seg.nii'), kind: 'file', size: 7 };
 * ```
 */
export interface OutgoingEntry {
  /** Its name relative to the outgoing folder, with `/` between parts; null when its own name is not UTF-8 text. */
  readonly name: string | null;
  /** Its path, as the bytes the filesystem holds. */
  readonly path: Buffer;
  /**
   * A regular file, a link followed to one; a FIFO, a socket or a device
   * (`special`), never read nor uploaded; a folder the walk could not look
   * inside (`folder`: its name is not text, or it cannot be read), never
   * removed; or anything else (a link to a folder, an entry `stat` refuses).
   */
  readonly kind: 'file' | 'special' | 'folder' | 'other';
  /** A regular file's size in bytes; 0 for anything else. */
  readonly size: number;
}

/**
 * The outgoing folder as walked: its entries, and the folders walked into.
 *
 * @example
 * ```ts
 * const walk: OutgoingWalk = { entries: [], folders: [Buffer.from('/outgoing/results')] };
 * ```
 */
export interface OutgoingWalk {
  /** Every entry that is not a folder walked into. */
  readonly entries: readonly OutgoingEntry[];
  /** Every folder walked into, each after the folders inside it. */
  readonly folders: readonly Buffer[];
}

/**
 * The work as hashed before an upload: every entry, and the regular files by name.
 *
 * @example
 * ```ts
 * const before: WorkHashed = { entries: [], files: new Map() };
 * ```
 */
export interface WorkHashed {
  /** Every entry of the work. */
  readonly entries: readonly OutgoingEntry[];
  /** Its regular files that could be read, by name, with their sizes and hashes. */
  readonly files: ReadonlyMap<string, ClosedFile>;
}

/**
 * What a clear judged: the entries closed, the entries not, and the folders walked.
 *
 * @example
 * ```ts
 * const judged: ClearJudgement = { closed: [], unclosed: [], folders: [], kept: [] };
 * ```
 */
export interface ClearJudgement {
  /** The entries the last close returned as they stand. */
  readonly closed: readonly OutgoingEntry[];
  /** Every other entry. */
  readonly unclosed: readonly OutgoingEntry[];
  /** The folders walked into, each after the folders inside it. */
  readonly folders: readonly Buffer[];
  /** The folders the walk could not look inside: never removed. */
  readonly kept: readonly OutgoingEntry[];
}

/**
 * One file's size and SHA-256, as read.
 *
 * @example
 * ```ts
 * const digest: FileDigest = { size: 5, sha256: 'e3b0c442…' };
 * ```
 */
export interface FileDigest {
  /** The bytes read. */
  readonly size: number;
  /** Their SHA-256, in lowercase hex. */
  readonly sha256: string;
}

/**
 * A name as text, when its bytes are UTF-8 text that comes back to the same bytes.
 *
 * @param raw - The name's bytes.
 * @returns The text; null when it does not come back whole.
 *
 * @example
 * ```ts
 * name_text(Buffer.from([0x66, 0xff])); // null
 * ```
 */
export function name_text(raw: Buffer): string | null {
  const text: string = raw.toString('utf8');
  return Buffer.from(text, 'utf8').equals(raw) ? text : null;
}

/**
 * The record's own entry: the text the close wrote last, hashed as written,
 * never read back. The berth's record is a receipt (CUBE's copy has no node
 * yet), so an edit to it after the close makes a clear ask.
 *
 * @param text - The text written.
 * @returns The entry.
 *
 * @example
 * ```ts
 * closedReceipt_make('{}\n'); // { name: 'berth.json', size: 3, sha256: '…' }
 * ```
 */
export function closedReceipt_make(text: string): ClosedFile {
  const bytes: Buffer = Buffer.from(text, 'utf8');
  return { name: BERTH_RECORD_FILE, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/**
 * How many bytes a UTF-8 sequence starting with `lead` spans, or 1 when `lead` is not a multi-byte start.
 *
 * @param lead - The leading byte.
 * @returns The byte count (1 to 4).
 */
function utf8Lead_length(lead: number): number {
  if (lead < 0x80) return 1;
  if (lead >= 0xf0) return 4;
  if (lead >= 0xe0) return 3;
  if (lead >= 0xc0) return 2;
  return 1;
}

/**
 * Decodes one UTF-8 character starting at `at` when its bytes round-trip cleanly.
 *
 * @param path - The path's bytes.
 * @param at - The start offset.
 * @param lead - The leading byte at `at`.
 * @param length - Expected sequence length.
 * @returns The decoded character, or null when the bytes are not valid UTF-8.
 */
function utf8Slice_decode(path: Buffer, at: number, lead: number, length: number): string | null {
  const part: Buffer = path.subarray(at, at + length);
  const text: string = part.toString('utf8');
  if (part.length === length && (lead < 0x80 || lead >= 0xc0) && Buffer.from(text, 'utf8').equals(part)) {
    return text;
  }
  return null;
}

/**
 * A path's bytes as words that tell any two paths apart: UTF-8 text as it
 * is, a backslash as `\\`, and each byte that is not part of UTF-8 text as
 * `\xHH`.
 *
 * @param path - The path's bytes.
 * @returns The words.
 *
 * @example
 * ```ts
 * pathBytes_show(Buffer.from([0x72, 0x2d, 0xfe])); // 'r-\\xfe'
 * ```
 */
export function pathBytes_show(path: Buffer): string {
  let shown: string = '';
  for (let at: number = 0; at < path.length;) {
    const lead: number = path[at] ?? 0;
    const length: number = utf8Lead_length(lead);
    const text: string | null = utf8Slice_decode(path, at, lead, length);
    if (text !== null) {
      shown += text === '\\' ? '\\\\' : text;
      at += length;
    } else {
      shown += `\\x${lead.toString(16).padStart(2, '0')}`;
      at += 1;
    }
  }
  return shown;
}

/**
 * The code of a system error (`ENOENT`, `EACCES`), when it has one.
 *
 * @param error - What was thrown.
 * @returns The code, or null.
 *
 * @example
 * ```ts
 * errnoCode_get(Object.assign(new Error('gone'), { code: 'ENOENT' })); // 'ENOENT'
 * ```
 */
export function errnoCode_get(error: unknown): string | null {
  // Not `instanceof Error`: an error from another realm (a test's VM, a worker) is still an error.
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : null;
}

/**
 * Whether two hashes of a file agree.
 *
 * @param one - One.
 * @param other - The other, or none.
 * @returns True when both are there with the same size and hash.
 *
 * @example
 * ```ts
 * digests_agree(file, file); // true
 * ```
 */
export function digests_agree(one: ClosedFile, other: ClosedFile | undefined): boolean {
  return other !== undefined && other.size === one.size && other.sha256 === one.sha256;
}

/**
 * What a close records as closed, once the upload is in: every file hashed
 * before it whose bytes are the same after it and that CUBE lists under the
 * folder at that size. What it cannot stand behind is said, with the counts
 * expected and listed, the files that appeared during the upload, and
 * "changed" only for bytes seen to change.
 *
 * @param folder - The CUBE folder the close uploaded to.
 * @param before - The work as hashed before the upload.
 * @param after - The work as walked and hashed after it.
 * @param listing - What CUBE lists under the folder, sizes by name; or why it could not be listed.
 * @returns The files closed.
 *
 * @example
 * ```ts
 * const closed: ClosedFile[] = closedFiles_decide('/home/alice/berth/0b6c…', before, after, listing);
 * ```
 */
export function closedFiles_decide(folder: string, before: WorkHashed, after: WorkHashed, listing: ReadonlyMap<string, number> | string): ClosedFile[] {
  const expected: number = before.entries.length;
  const walkedBefore: ReadonlySet<string> = new Set<string>(before.entries.map((entry: OutgoingEntry): string => entry.path.toString('latin1')));
  const appeared: number = after.entries.filter((entry: OutgoingEntry): boolean => !walkedBefore.has(entry.path.toString('latin1'))).length;
  const appearedSaid: string = appeared > 0 ? `; ${count_say(appeared, 'file')} appeared during the upload` : '';
  if (typeof listing === 'string') {
    sink_dataLine(`berth: close: cannot list ${folder} to check the upload (${listing}): ${String(expected)} expected, none listed${appearedSaid}; ${clearAsks_say(after, [])}`);
    return [];
  }
  const files: ClosedFile[] = [...before.files.values()];
  const changed: number = files.filter((file: ClosedFile): boolean => after.files.has(file.name) && !digests_agree(file, after.files.get(file.name))).length;
  const closed: ClosedFile[] = files.filter((file: ClosedFile): boolean => digests_agree(file, after.files.get(file.name)) && listing.get(file.name) === file.size);
  if (closed.length < expected || appeared > 0) {
    const listed: number = before.entries.filter((entry: OutgoingEntry): boolean => entry.name !== null && listing.has(entry.name)).length;
    const changes: string = changed > 0 ? `; ${count_say(changed, 'file')} changed during the upload` : '';
    sink_dataLine(`berth: close: ${folder} lists ${String(listed)} of the ${String(expected)} expected${changes}${appearedSaid}; ${clearAsks_say(after, closed)}`);
  }
  return closed;
}

/**
 * What a clear will ask about after this close, in words: every entry of
 * the work as it stands after the upload that is not closed, less the
 * folders clear keeps without asking.
 *
 * @param after - The work as walked and hashed after the upload.
 * @param closed - The files the close records as closed.
 * @returns The words.
 */
function clearAsks_say(after: WorkHashed, closed: readonly ClosedFile[]): string {
  const closedNames: ReadonlySet<string> = new Set<string>(closed.map((file: ClosedFile): string => file.name));
  const asked: number = after.entries.filter((entry: OutgoingEntry): boolean => entry.kind !== 'folder' && (entry.name === null || !closedNames.has(entry.name))).length;
  return asked === 0 ? 'berth clear has nothing to ask about' : `${count_say(asked, 'file')} not recorded as closed, so berth clear will ask about them`;
}

/**
 * The record a clear compares an entry with: the closed file of its name and
 * size, for a regular file with a text name; none otherwise, and none when
 * the state's list cannot be read.
 *
 * @param entry - The entry.
 * @param recorded - The files closed, by name; null when the state's list cannot be read.
 * @returns The record, or null when the entry is not closed whatever its bytes.
 *
 * @example
 * ```ts
 * closedRecord_match(entry, recorded); // { name: 'notes.md', size: 5, sha256: '…' }
 * ```
 */
export function closedRecord_match(entry: OutgoingEntry, recorded: ReadonlyMap<string, ClosedFile> | null): ClosedFile | null {
  if (recorded === null || entry.kind !== 'file' || entry.name === null) return null;
  const closed: ClosedFile | undefined = recorded.get(entry.name);
  return closed === undefined || closed.size !== entry.size ? null : closed;
}
