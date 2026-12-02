/**
 * @file A PACS query line as a screen may show it while ANON is on, and the
 * line the pane sends so that ANON is in force.
 *
 * The PACS pane masks its own fields under ANON, and the line it runs spells
 * the same values back. Wherever that line is shown rather than run (the
 * console's echo and its mirror, the launcher's tile, a desktop replay's
 * echo) it is shown masked: only the command, the options the query knows,
 * and the values that name nobody are shown. A line it cannot read
 * completely, or that gives an option the query does not know, is shown as
 * one fixed line. Worked out here from the line alone, with the same reader
 * the pane's submission uses, so no daemon is asked and a line the operator
 * edited by hand is masked as surely as one the form wrote.
 *
 * Key components:
 * - lineMasked_derive: the line as shown.
 * - lineAnon_place: the line as sent while ANON is on, or null.
 *
 * Typical usage:
 * ```ts
 * terminal.line_echo(lineMasked_derive(line));
 * ```
 *
 * Dependencies: menu's modality codes and line writer; queryLine.ts for the words.
 */
import { modality_isKnown, word_write } from '@fnndsc/menu';

import { lineTokens_read, switch_place, type LineToken } from './queryLine.js';

/** What a hidden value reads as. */
const HIDDEN: string = '‹hidden›';

/** A private line the pane cannot read, as shown: one fixed line. */
const LINE_HIDDEN: string = 'pacs query ‹anonymised›';

/** The flag that asks for a screen-safe answer. */
const ANON_WORD: string = '--anon';

/** Keys whose values name nobody once they are DICOM modality codes; every other key's value is hidden. */
const SAYS_NOBODY: ReadonlySet<string> = new Set(['modality', 'modalitiesinstudy']);

/** The query's switches: they take no value. */
const SWITCHES: ReadonlySet<string> = new Set(['--anon', '--csv', '--force', '--table', '--series', '--fresh']);

/** Options whose value may name a patient: a patient list, a title. */
const VALUE_HIDDEN: ReadonlySet<string> = new Set(['--patients', '--title']);

/** Options whose value names a server or a place, shown as typed. */
const VALUE_SHOWN: ReadonlySet<string> = new Set(['--pacsserver', '--csv-to']);

/** How the word after an option is shown: hidden, as typed, or read for itself. */
type NextWord = 'hidden' | 'shown' | 'free';

/** An option word as shown, and how the word after it is shown. */
interface OptionShown {
  /** The option as shown. */
  shown: string;
  /** How the next word is shown. */
  next: NextWord;
}

/**
 * One value of a key that names nobody, as shown: only a DICOM modality code.
 *
 * @param value - The value.
 * @returns It, or the hidden mark.
 */
function modality_show(value: string): string {
  return modality_isKnown(value) ? value : HIDDEN;
}

/**
 * One word of a question, masked: each value hidden unless its key names
 * nobody and the value is a modality code, a segment without a key hidden,
 * and a JSON question hidden whole.
 *
 * @param word - The expression word.
 * @returns It, as shown.
 */
function expression_mask(word: string): string {
  if (word.trimStart().startsWith('{')) return HIDDEN;
  return word.split(',').map((part: string): string => {
    const colon: number = part.indexOf(':');
    // A segment without a key is never shown: what it continues is a guess.
    if (colon < 1) return HIDDEN;
    const key: string = part.slice(0, colon);
    return SAYS_NOBODY.has(key.toLowerCase()) ? `${key}:${modality_show(part.slice(colon + 1))}` : `${key}:${HIDDEN}`;
  }).join(',');
}

/**
 * One word as a line shows it: quoted only when it holds a space.
 *
 * @param word - The word.
 * @returns It, as one word of a line.
 */
function word_show(word: string): string {
  return /\s/.test(word) ? word_write(word) : word;
}

/**
 * One option word, and how the word after it is shown; null for an option
 * the query does not know.
 *
 * @param word - The option, perhaps with `=value`.
 * @returns The option as shown, and what the next word is, or null.
 */
function option_mask(word: string): OptionShown | null {
  const equals: number = word.indexOf('=');
  const flag: string = equals < 0 ? word : word.slice(0, equals);
  if (SWITCHES.has(flag)) return equals < 0 ? { shown: flag, next: 'free' } : null;
  if (VALUE_HIDDEN.has(flag)) return equals < 0 ? { shown: flag, next: 'hidden' } : { shown: `${flag}=${HIDDEN}`, next: 'free' };
  if (VALUE_SHOWN.has(flag)) return { shown: word_show(word), next: equals < 0 ? 'shown' : 'free' };
  return null;
}

/**
 * The words after the command, masked; null when one is an option the
 * query does not know.
 *
 * @param words - The words after `pacs query` (or `query`).
 * @returns The words as shown, or null.
 */
function words_mask(words: readonly string[]): string[] | null {
  const shown: string[] = [];
  let next: NextWord = 'free';
  let operands: boolean = false;
  for (const word of words) {
    const after: NextWord = next;
    next = 'free';
    if (after === 'hidden') shown.push(HIDDEN);
    else if (!operands && word === '--') { operands = true; shown.push(word); }
    else if (!operands && word.startsWith('-') && (after !== 'shown' || word.startsWith('--'))) {
      const option: OptionShown | null = option_mask(word);
      if (option === null) return null;
      shown.push(option.shown);
      next = option.next;
    } else shown.push(after === 'shown' ? word_show(word) : expression_mask(word));
  }
  return shown;
}

/**
 * How many words a line's command takes: two for `pacs query`, one for
 * `query`, none for anything else.
 *
 * @param tokens - The line's words.
 * @returns The count.
 */
function lead_count(tokens: readonly LineToken[]): number {
  if (tokens[0]?.value === 'pacs' && tokens[1]?.value === 'query') return 2;
  return tokens[0]?.value === 'query' ? 1 : 0;
}

/**
 * A query line as shown while ANON is on: the command and the options as
 * typed, every value that could name a patient hidden. A line that gives
 * `--anon` but cannot be read completely, or that gives an option the query
 * does not know, is shown as one fixed line. A line without `--anon` is
 * shown as it is.
 *
 * @param line - The line that runs.
 * @returns The line a screen shows.
 *
 * @example
 * ```ts
 * lineMasked_derive('pacs query PatientID:MRN-TEST-0001,Modality:MR --anon'); // 'pacs query PatientID:‹hidden›,Modality:MR --anon'
 * ```
 */
export function lineMasked_derive(line: string): string {
  const tokens: LineToken[] | null = lineTokens_read(line);
  // Any line that names --anon, however, is private: `--anon=true` too.
  if (!line.includes(ANON_WORD)) return line;
  if (tokens === null) return LINE_HIDDEN;
  const lead: number = lead_count(tokens);
  const words: string[] | null = lead === 0 ? null : words_mask(tokens.slice(lead).map((token: LineToken): string => token.value));
  if (words === null) return LINE_HIDDEN;
  return [...tokens.slice(0, lead).map((token: LineToken): string => token.value), ...words].join(' ');
}

/**
 * The line the pane sends while ANON is on: `--anon` in force as an option,
 * placed before any `--`. Null when that cannot be done with certainty: a
 * line that is not a query, or that cannot be read completely.
 *
 * @param line - The line as the operator left it.
 * @returns The line to send, or null to refuse it.
 *
 * @example
 * ```ts
 * lineAnon_place('pacs query PatientID:MRN-TEST-0001'); // 'pacs query PatientID:MRN-TEST-0001 --anon'
 * ```
 */
export function lineAnon_place(line: string): string | null {
  const tokens: LineToken[] | null = lineTokens_read(line);
  if (tokens === null || lead_count(tokens) === 0) return null;
  return switch_place(line, ANON_WORD);
}
