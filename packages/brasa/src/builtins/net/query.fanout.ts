import { Err, Ok, errorStack, type Result } from '@fnndsc/fond';
/**
 * @file A PACS question that names several patients is several questions.
 *
 * A PACS will not match a list. `PatientID:4356325\4433255` — the DICOM
 * multi-value form — returns nothing from PACSDCM, and the standard agrees:
 * *List of UID Matching* is defined only for attributes whose VR is `UI`,
 * and `PatientID` is `LO`. So two hundred MRNs is two hundred C-FINDs. The
 * fan-out is forced, not chosen.
 *
 * This module is the arithmetic of that: reading a cohort out of what the
 * operator typed (or out of a file in CFS), turning multi-valued terms into
 * the individual questions they stand for, and refusing by name when the
 * cross-product would launch hundreds.
 *
 * Key components:
 * - queryTerms_parse, jsonTerms_parse: the question as typed, read into terms.
 * - queryTerms_expand: terms into the questions they stand for.
 * - patients_read, fanout_permit: a cohort read, and its size refused by name.
 *
 * Typical usage:
 * ```ts
 * const questions: Array<Record<string, string>> = queryTerms_expand(queryTerms_parse('PatientID:1,2') ?? {});
 * ```
 *
 * Dependencies: fond's error stack; salsa's CFS read, for a cohort file.
 *
 * @module
 */

/** The DICOM key a cohort is expressed in. */
export const PATIENT_KEY: string = 'PatientID';

/**
 * The most questions one inline expression may stand for.
 *
 * A handful of MRNs typed on a line is the case this serves; a real cohort
 * belongs in `--patients`, which is why the refusal names that flag. The
 * cross-product of several multi-valued terms grows fast enough that a typo
 * could otherwise launch hundreds of C-FINDs at a shared clinical system.
 */
export const QUERY_INLINE_FANOUT_MAX: number = 32;

/**
 * The most questions `--patients` may stand for.
 *
 * Deliberately generous — a two-hundred-MRN audit is the point of the flag —
 * but not unbounded: a file of the wrong kind should be refused rather than
 * walked.
 */
export const QUERY_COHORT_MAX: number = 500;

/** Marks a `--patients` value as naming a file rather than listing MRNs. */
const FILE_SIGIL: string = '@';

/**
 * Parses a query expression into terms, each of which may carry several
 * values.
 *
 * The operator's own syntax, accepted as written:
 *
 * ```
 * PatientID:1234,4532,6654          one key, three values  → three questions
 * PatientID:1234,StudyDate:20240101 two keys, one value each → one question
 * ```
 *
 * There is no ambiguity to resolve: every genuine term carries a colon, so a
 * bare segment can only be another value for the key before it.
 *
 * @param expr - The expression as typed.
 * @returns Each key with its values in order, or null when the expression is
 *   malformed.
 */
export function queryTerms_parse(expr: string): Record<string, string[]> | null {
  const terms: Record<string, string[]> = {};
  let current: string | null = null;
  for (const raw of expr.split(',')) {
    const part: string = raw.trim();
    if (part === '') return null;
    const colon: number = part.indexOf(':');
    if (colon < 1) {
      // A bare segment before any key names nothing.
      if (current === null) return null;
      terms[current].push(part);
      continue;
    }
    const key: string = part.slice(0, colon).trim();
    const value: string = part.slice(colon + 1).trim();
    if (key === '' || value === '') return null;
    current = key;
    terms[key] = [...(terms[key] ?? []), value];
  }
  return Object.keys(terms).length > 0 ? terms : null;
}

/**
 * The keys whose JSON value must be a string, by keyword and by DICOM tag:
 * an identifier (a record number, a name, an accession) or a UID. Written
 * as a JSON number either has lost its leading zeros, or its precision,
 * before anything could ask about it. Any keyword ending in `UID` is one
 * too, whatever this list holds.
 */
const STRING_KEYS: ReadonlySet<string> = new Set([
  'patientid', '00100020', 'patientname', '00100010', 'otherpatientids', '00101000',
  'otherpatientnames', '00101001', 'patientmotherbirthname', '00101060', 'accessionnumber', '00080050',
  // The UID tags: transfer syntax, media storage, SOP class and instance,
  // referenced SOP, study, series, frame of reference, and their kin.
  '00020002', '00020003', '00020010', '00020012', '00080014', '00080016', '00080018', '00081150',
  '00081155', '0020000d', '0020000e', '00200052', '00200200', '00083010', '0040a124', '00880140',
]);

/**
 * A key as the string-only check reads it: no case, no underscores, and a
 * tag without its brackets and comma (`(0010,0020)` is `00100020`).
 *
 * @param key - The key, as typed.
 * @returns The key, plain.
 */
function key_plain(key: string): string {
  return key.replace(/[_(),\s]/g, '').toLowerCase();
}

/**
 * Whether a key's JSON value must be a string.
 *
 * @param key - The key, as typed.
 * @returns True for an identifier or a UID, by keyword or by tag.
 */
function key_takesString(key: string): boolean {
  const plain: string = key_plain(key);
  return STRING_KEYS.has(plain) || plain.endsWith('uid');
}

/**
 * One JSON value as a term's value: a string as it is; a finite number,
 * for any key but an identifier or a UID, as its decimal
 * (`{"SeriesNumber": 7}` and `{"StudyDate": 20260101}` ask as before);
 * anything else refused. This is the check on what is asked, and stands
 * apart from what a screen-safe answer shows.
 *
 * @param key - The key.
 * @param value - The value the JSON held.
 * @returns The value as asked, or null to refuse the question.
 */
function jsonValue_read(key: string, value: unknown): string | null {
  if (typeof value === 'string') return value;
  return typeof value === 'number' && Number.isFinite(value) && !key_takesString(key) ? String(value) : null;
}

/**
 * Reads a JSON question as single-valued terms.
 *
 * The JSON form predates multi-value and stays what it was: one question,
 * spelled as an object. An identifier (a record number, a name, an
 * accession) must be a string: written as a JSON number it has already lost
 * its leading zeros, or its precision, before anything could ask about it.
 *
 * @param expr - The expression, starting with `{`.
 * @returns Terms with one value each; null when the JSON is not an object;
 *   'unquoted' when a value is neither a string nor a number a key may take.
 *
 * @example
 * ```ts
 * jsonTerms_parse('{"PatientID": "MRN-TEST-0001"}'); // { PatientID: ['MRN-TEST-0001'] }
 * jsonTerms_parse('{"SeriesNumber": 7}');            // { SeriesNumber: ['7'] }
 * jsonTerms_parse('{"PatientID": 1234}');            // 'unquoted'
 * ```
 */
export function jsonTerms_parse(expr: string): Record<string, string[]> | 'unquoted' | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(expr);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const terms: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const asked: string | null = jsonValue_read(key, value);
    if (asked === null) return 'unquoted';
    terms[key] = [asked];
  }
  return terms;
}

/**
 * Expands multi-valued terms into the individual questions they stand for.
 *
 * Several multi-valued keys fan out over their cross-product, in the order
 * the keys were written, so the questions come out in the order an operator
 * would have listed them.
 *
 * @param terms - Parsed terms.
 * @returns One criteria record per question.
 */
export function queryTerms_expand(terms: Record<string, string[]>): Array<Record<string, string>> {
  let expanded: Array<Record<string, string>> = [{}];
  for (const [key, values] of Object.entries(terms)) {
    const grown: Array<Record<string, string>> = [];
    for (const partial of expanded) {
      for (const value of values) grown.push({ ...partial, [key]: value });
    }
    expanded = grown;
  }
  return expanded;
}

/**
 * Reads a `--patients` value: MRNs listed inline, or `@` and a CFS path.
 *
 * The file is read through the session's own CFS path, never the engine's
 * host filesystem, so the flag behaves identically from a local shell, a
 * remote shell and a browser — and a list sitting on somebody's own machine
 * reaches it through `upload`, which is the gated door, rather than through
 * a second ungated one.
 *
 * One MRN per line; blank lines and `#` comments are ignored. An inline
 * value is comma-separated, which is what a handful of MRNs looks like.
 *
 * @param value - The flag's value.
 * @returns The MRNs in the order given, or a failure with the reason on the
 *   error stack.
 */
export async function patients_read(value: string): Promise<Result<string[]>> {
  if (!value.startsWith(FILE_SIGIL)) {
    const listed: string[] = value.split(',')
      .map((entry: string): string => entry.trim())
      .filter((entry: string): boolean => entry !== '');
    if (listed.length === 0) {
      errorStack.stack_push('error', 'query: --patients names no patients.');
      return Err();
    }
    return Ok(listed);
  }

  const named: string = value.slice(FILE_SIGIL.length);
  if (named === '') {
    errorStack.stack_push('error', 'query: --patients @ names no file.');
    return Err();
  }
  // Imported where they are used: a cohort file is a rare path, and
  // pulling the session and storage stacks into this module's graph would
  // load both for every query that never names one.
  const { storePath_resolve } = await import('../utils.js');
  const { fileContent_get } = await import('@fnndsc/salsa');
  const resolved: string = await storePath_resolve(named);
  const content: Result<string> = await fileContent_get(resolved);
  if (!content.ok) {
    const problem: { message: string } | undefined = errorStack.stack_pop();
    errorStack.stack_push('error', `query: cannot read ${resolved}: ${problem?.message ?? 'unreadable'}`);
    return Err();
  }
  const mrns: string[] = content.value
    .split('\n')
    .map((line: string): string => line.trim())
    .filter((line: string): boolean => line !== '' && !line.startsWith('#'));
  if (mrns.length === 0) {
    errorStack.stack_push('error', `query: ${resolved} lists no patients.`);
    return Err();
  }
  return Ok(mrns);
}

/**
 * Guards a fan-out's size, refusing by name rather than launching it.
 *
 * @param count - How many questions the expansion came to.
 * @param limit - The ceiling that applies to how they were asked.
 * @returns True when the fan-out may proceed; otherwise the reason is on the
 *   error stack.
 */
export function fanout_permit(count: number, limit: number): boolean {
  if (count <= limit) return true;
  errorStack.stack_push(
    'error',
    `query: refusing: ${count} queries; use --patients with a file, or narrow the terms.`,
  );
  return false;
}
