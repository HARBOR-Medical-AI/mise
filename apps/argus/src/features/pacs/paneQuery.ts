/**
 * @file The PACS pane's question as structured state, and the one line built
 * from it.
 *
 * The pane never edits shell text. What it asks is held as its words and its
 * options; every line it sends is written from that state through menu's
 * quoting functions, with `--anon` straight after the verb. A line the
 * operator typed into the pane's command field is read once into that state,
 * with the options the kernel's own grammar has (menu's PACS_QUERY_OPTIONS),
 * or refused when it cannot be read whole: an open quote, a list operator,
 * redirect or expansion outside quotes, an expansion inside double quotes,
 * a control character, an option the query does not take, or a value
 * option whose value would begin with a dash.
 *
 * Key components:
 * - paneQuery_parse: a typed line read into state, or null.
 * - paneQuery_line: the line built from state.
 * - QUERY_LINE_HIDDEN: what any line of the pane reads as while ANON is on.
 *
 * Typical usage:
 * ```ts
 * const query: PaneQuery | null = paneQuery_parse(field.value);
 * if (query !== null) send(paneQuery_line(query));
 * ```
 *
 * Dependencies: menu's query options, line words and writers.
 */
import { PACS_QUERY_OPTIONS, line_split, line_tokens, word_write, type PacsQueryOption } from '@fnndsc/menu';

/** Any line the pane shows while ANON is on: the echo, its mirror, the tile, a replay. */
export const QUERY_LINE_HIDDEN: string = 'pacs query ‹anonymised›';

/** An option's value in state: true for a switch, the value, or null for a value to be asked. */
export type PaneOptionValue = true | string | null;

/**
 * A PACS question as the pane holds it.
 *
 * @example
 * ```ts
 * const query: PaneQuery = { operands: ['PatientID:1234'], options: new Map([['anon', true]]) };
 * ```
 */
export interface PaneQuery {
  /** The question's words, as values. */
  readonly operands: readonly string[];
  /** Each option given, by its long name. */
  readonly options: ReadonlyMap<string, PaneOptionValue>;
}

/** What ends, joins, redirects or expands outside any quotes. */
const SHELL_GRAMMAR: ReadonlySet<string> = new Set([';', '&', '|', '<', '>', '`', '$']);

/** What expands even inside double quotes. */
const EXPANSION: ReadonlySet<string> = new Set(['`', '$']);

/** Where a scan of a line stands: outside quotes, or inside one kind. */
type QuoteState = 'none' | 'single' | 'double';

/** A control character anywhere: a newline in a value is a second line. */
const CONTROL: RegExp = /[\x00-\x1f\x7f]/;

/**
 * Advances the quote state for one non-escaped character while scanning a
 * line for unquoted shell grammar or double-quoted expansions.
 *
 * @param state - The current quote state.
 * @param char - The character at the cursor.
 * @returns The next quote state, or null when the character is forbidden in `state`.
 */
function quoteState_step(state: QuoteState, char: string): QuoteState | null {
  if (state === 'double') {
    if (EXPANSION.has(char)) return null;
    return char === '"' ? 'none' : 'double';
  }
  if (SHELL_GRAMMAR.has(char)) return null;
  if (char === "'" || char === '"') return char === "'" ? 'single' : 'double';
  return 'none';
}

/**
 * Whether a line is plain words to the shell: read left to right, tracking
 * which quote it stands in, it holds no list operator, redirect or
 * expansion outside quotes, no expansion inside double quotes, and no quote
 * left open. Inside single quotes anything goes; an apostrophe inside double
 * quotes is only a character, and hides nothing after it.
 *
 * @param line - The line.
 * @returns True when it is plain words.
 */
function line_isPlain(line: string): boolean {
  let state: QuoteState = 'none';
  for (let at: number = 0; at < line.length; at++) {
    const char: string = line[at] as string;
    if (state === 'single') {
      if (char === "'") state = 'none';
      continue;
    }
    if (char === '\\') {
      at++;
      continue;
    }
    const next: QuoteState | null = quoteState_step(state, char);
    if (next === null) return false;
    state = next;
  }
  return state === 'none';
}

/**
 * One option word read into state, and where the read stands after it.
 *
 * @param words - The words after the verb.
 * @param at - Where the option stands.
 * @param options - The options so far.
 * @returns The index of the last word it took, or null to refuse the line.
 */
function option_read(words: readonly string[], at: number, options: Map<string, PaneOptionValue>): number | null {
  const text: string = (words[at] as string).slice(2);
  const equals: number = text.indexOf('=');
  const name: string = equals < 0 ? text : text.slice(0, equals);
  const option: PacsQueryOption | undefined = PACS_QUERY_OPTIONS.find((one: PacsQueryOption): boolean => one.long === name);
  if (option === undefined) return null;
  if (!option.value) {
    if (equals >= 0) return null;
    options.set(name, true);
    return at;
  }
  if (equals >= 0) {
    options.set(name, text.slice(equals + 1));
    return at;
  }
  // A value option never takes an option as its value: given none, it asks
  // or is refused; and a value that begins with a dash is refused outright.
  const next: string | undefined = words[at + 1];
  if (next === undefined || next.startsWith('--')) {
    if (!option.asks) return null;
    options.set(name, null);
    return at;
  }
  if (next.startsWith('-')) return null;
  options.set(name, next);
  return at + 1;
}

/**
 * The words after the verb read into state.
 *
 * @param words - The words.
 * @returns The state, or null to refuse the line.
 */
function words_read(words: readonly string[]): PaneQuery | null {
  const operands: string[] = [];
  const options: Map<string, PaneOptionValue> = new Map();
  for (let at: number = 0; at < words.length; at++) {
    const word: string = words[at] as string;
    if (word === '--') {
      operands.push(...words.slice(at + 1));
      break;
    }
    if (word.startsWith('--')) {
      const last: number | null = option_read(words, at, options);
      if (last === null) return null;
      at = last;
      continue;
    }
    // The query takes no short option: a word like this is one it would refuse.
    if (word.startsWith('-') && word !== '-') return null;
    operands.push(word);
  }
  return { operands, options };
}

/**
 * A line the operator typed, read once into the pane's state; null when it
 * cannot be read whole or is not a PACS query.
 *
 * @param line - The line.
 * @returns The state, or null.
 *
 * @example
 * ```ts
 * paneQuery_parse('pacs query PatientID:1234 --title "hip audit"'); // { operands: ['PatientID:1234'], options: title → 'hip audit' }
 * paneQuery_parse('pacs query PatientID:1234; ls');                 // null
 * ```
 */
export function paneQuery_parse(line: string): PaneQuery | null {
  if (CONTROL.test(line) || !line_isPlain(line)) return null;
  const raws: string[] | null = line_tokens(line);
  if (raws === null) return null;
  const words: string[] = raws.map((raw: string): string => line_split(raw)?.[0] ?? '');
  const lead: number = words[0] === 'pacs' && words[1] === 'query' ? 2 : (words[0] === 'query' ? 1 : 0);
  return lead === 0 ? null : words_read(words.slice(lead));
}

/**
 * The option words of a line, in the grammar's order, `--anon` left out
 * (it stands after the verb) and a value to be asked last.
 *
 * @param options - The options.
 * @returns The words.
 */
function optionWords_write(options: ReadonlyMap<string, PaneOptionValue>): string[] {
  const words: string[] = [];
  for (const option of PACS_QUERY_OPTIONS) {
    const given: PaneOptionValue | undefined = options.get(option.long);
    if (option.long === 'anon' || given === undefined) continue;
    words.push(given === true || given === null ? `--${option.long}` : `--${option.long}=${word_write(given)}`);
  }
  return words;
}

/**
 * The line built from the pane's state, every value written by menu's
 * quoting: `pacs query`, `--anon` when it is given, the question, then the
 * options. A question with a word that begins with a dash follows the
 * options after `--`, where no word is an option.
 *
 * @param query - The state.
 * @returns The line.
 *
 * @example
 * ```ts
 * paneQuery_line({ operands: ['PatientID:1234'], options: new Map([['anon', true], ['title', 'hip audit']]) });
 * // "pacs query --anon PatientID:1234 --title='hip audit'"
 * ```
 */
export function paneQuery_line(query: PaneQuery): string {
  const lead: string[] = query.options.has('anon') ? ['pacs', 'query', '--anon'] : ['pacs', 'query'];
  const operands: string[] = query.operands.map((operand: string): string => word_write(operand));
  const options: string[] = optionWords_write(query.options);
  const dashed: boolean = query.operands.some((operand: string): boolean => operand.startsWith('-'));
  return (dashed ? [...lead, ...options, '--', ...operands] : [...lead, ...operands, ...options]).join(' ');
}

/**
 * The state with one option set, or taken away.
 *
 * @param query - The state.
 * @param name - The option's long name.
 * @param value - Its value; undefined to take it away.
 * @returns The new state.
 *
 * @example
 * ```ts
 * const anonymised: PaneQuery = paneQuery_set(query, 'anon', true);
 * ```
 */
export function paneQuery_set(query: PaneQuery, name: string, value: PaneOptionValue | undefined): PaneQuery {
  const options: Map<string, PaneOptionValue> = new Map(query.options);
  if (value === undefined) options.delete(name);
  else options.set(name, value);
  return { operands: query.operands, options };
}
