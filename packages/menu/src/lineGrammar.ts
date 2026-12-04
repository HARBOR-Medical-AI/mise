/**
 * @file The mise shell's line grammar: how a typed line is read into words,
 * the operators between its commands, and the options of a command.
 *
 * One reading, so that the engine that runs a line, the shell that keeps it
 * in history, and a surface that asks whether it acts all see the same
 * commands and the same words:
 *
 * - quotes: inside single quotes every character is literal, a backslash
 *   included; inside double quotes a backslash escapes only `$`, `` ` ``,
 *   `"`, `\` and newline; outside quotes it escapes the next character,
 *   whatever it is (POSIX);
 * - operators: `;`, `&&`, `||`, `|` and `&` outside quotes end a word, and
 *   the first three end a command of the line's list;
 * - options: `--` ends them; `--name=value` carries its value in its own
 *   word; an option that takes a value takes the next word, whatever it is.
 *
 * Key components:
 * - backslash_escapesNext, quoteOpen_find: the quoting rule.
 * - line_scan: a line read into words and operators.
 * - commandList_parse: a line's list of commands and the condition each runs under.
 * - options_bind: a command's words bound to the options it declares.
 *
 * Typical usage:
 * ```ts
 * commandList_parse('cd /x && ls; pwd'); // three commands, `ls` after a success
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/** What a backslash escapes inside double quotes; before anything else it stays. */
const DOUBLE_QUOTE_ESCAPES: ReadonlySet<string> = new Set(['$', '`', '"', '\\', '\n']);

/**
 * Whether a backslash, where it stands, escapes the character after it.
 *
 * @param inSingle - Whether it stands inside single quotes.
 * @param inDouble - Whether it stands inside double quotes.
 * @param next - The character after it, or undefined at the line's end.
 * @returns True when the two are one escaped character; false when the
 *   backslash is a character of its own.
 *
 * @example
 * ```ts
 * backslash_escapesNext(false, true, 'n'); // false: "\n" in double quotes keeps its backslash
 * ```
 */
export function backslash_escapesNext(inSingle: boolean, inDouble: boolean, next: string | undefined): boolean {
  if (inSingle) return false;
  if (!inDouble) return true;
  return next !== undefined && DOUBLE_QUOTE_ESCAPES.has(next);
}

/**
 * A quote a line leaves open: which, and the column (from 1) it opened at.
 *
 * @example
 * ```ts
 * quoteOpen_find('echo "a b'); // { quote: '"', column: 6 }
 * ```
 */
export interface OpenQuote {
  /** The quote mark. */
  quote: "'" | '"';
  /** Where it opened, counted from 1. */
  column: number;
}

/** An operator between commands: a list's joiners, a pipe, a background mark. */
export type LineOperator = ';' | '&&' | '||' | '|' | '&';

/**
 * One piece of a line: a word, or an operator.
 *
 * @example
 * ```ts
 * line_scan('ls; pwd')?.[1]; // { kind: 'op', start: 2, end: 3, value: ';' }
 * ```
 */
export interface LinePiece {
  /** `word`, or `op` for an operator. */
  readonly kind: 'word' | 'op';
  /** Where it starts in the line. */
  readonly start: number;
  /** One past where it ends. */
  readonly end: number;
  /** A word with its quoting and escapes read, as the shell hands it on; an operator as written. */
  readonly value: string;
}

/** A line read: its pieces, and the quote it leaves open (whose word runs to the line's end). */
interface LineRead {
  /** The pieces in order. */
  readonly pieces: LinePiece[];
  /** The quote left open, or null. */
  readonly open: OpenQuote | null;
}

/** A character that ends a word outside quotes. */
const WORD_END: RegExp = /[\s;&|]/;

/** A word's value so far, where the reading stands, and a quote left open. */
interface WordRead {
  /** The value read. */
  value: string;
  /** Where the reading stands. */
  at: number;
  /** The quote left open, or null. */
  open: OpenQuote | null;
}

/**
 * Reads one quoted run of a word: from its opening quote to its closing one,
 * or to the line's end when it never closes.
 *
 * @param line - The line.
 * @param word - The word so far; its value and place advance.
 */
function quoted_read(line: string, word: WordRead): void {
  const quote: "'" | '"' = line[word.at] as "'" | '"';
  const opened: number = word.at;
  let at: number = word.at + 1;
  while (at < line.length && line[at] !== quote) {
    const char: string = line[at];
    if (char === '\\' && backslash_escapesNext(quote === "'", quote === '"', line[at + 1])) {
      word.value += line[at + 1];
      at += 2;
    } else {
      word.value += char;
      at += 1;
    }
  }
  if (at >= line.length) {
    word.open = { quote, column: opened + 1 };
    word.at = line.length;
    return;
  }
  word.at = at + 1;
}

/**
 * Reads one word from where it starts: plain characters, escapes and quoted
 * runs joined, up to whitespace or an operator outside quotes.
 *
 * @param line - The line.
 * @param start - Where the word starts.
 * @returns The word's value, where it ends, and a quote it leaves open.
 */
function word_read(line: string, start: number): WordRead {
  const word: WordRead = { value: '', at: start, open: null };
  while (word.at < line.length && word.open === null) {
    const char: string = line[word.at];
    if (WORD_END.test(char)) break;
    if (char === '\\') {
      if (word.at + 1 < line.length) word.value += line[word.at + 1];
      word.at += 2;
    } else if (char === "'" || char === '"') {
      quoted_read(line, word);
    } else {
      word.value += char;
      word.at += 1;
    }
  }
  word.at = Math.min(word.at, line.length);
  return word;
}

/**
 * Reads a line into its pieces. A quote left open runs to the line's end, so
 * an operator after it is text, and is reported.
 *
 * @param line - The line.
 * @returns The pieces and the quote left open.
 */
function line_read(line: string): LineRead {
  const pieces: LinePiece[] = [];
  let at: number = 0;
  while (at < line.length) {
    const char: string = line[at];
    if (/\s/.test(char)) { at += 1; continue; }
    const two: string = line.slice(at, at + 2);
    if (two === '&&' || two === '||') { pieces.push({ kind: 'op', start: at, end: at + 2, value: two }); at += 2; continue; }
    if (char === ';' || char === '|' || char === '&') { pieces.push({ kind: 'op', start: at, end: at + 1, value: char }); at += 1; continue; }
    const word: WordRead = word_read(line, at);
    pieces.push({ kind: 'word', start: at, end: word.at, value: word.value });
    if (word.open !== null) return { pieces, open: word.open };
    at = word.at;
  }
  return { pieces, open: null };
}

/**
 * Reads a line into shell words and the operators between its commands:
 * quotes (single, and double with its escapes), a backslash before any
 * character outside quotes, quoted pieces joined to what touches them
 * (`'it''s'`, `a\ b`).
 *
 * @param line - The line as typed.
 * @returns The pieces in order, or null when a quote is left open.
 *
 * @example
 * ```ts
 * line_scan("vm status; vm teardown 'store'").map((piece) => piece.value); // ['vm', 'status', ';', 'vm', 'teardown', 'store']
 * ```
 */
export function line_scan(line: string): LinePiece[] | null {
  const read: LineRead = line_read(line);
  return read.open === null ? read.pieces : null;
}

/**
 * Finds a quote a line opens and never closes, so a refusal names exactly
 * what the word reader would have run past (#1260).
 *
 * @param line - The line.
 * @returns The open quote, or null when every quote closes.
 *
 * @example
 * ```ts
 * quoteOpen_find('echo "a'); // { quote: '"', column: 6 }
 * ```
 */
export function quoteOpen_find(line: string): OpenQuote | null {
  return line_read(line).open;
}

/** When a command of a list runs: always (`;`), after a success (`&&`), after a failure (`||`). */
export type ListCondition = 'always' | 'success' | 'failure';

/**
 * One command of a list, and the condition its joiner puts on it.
 *
 * @example
 * ```ts
 * commandList_parse('make && ls')[1]; // { command: 'ls', when: 'success' }
 * ```
 */
export interface ListCommand {
  /** The command, as written, without the space around it. */
  command: string;
  /** `always` for the first command and after `;`; `success` after `&&`; `failure` after `||`. */
  when: ListCondition;
}

/** The condition each list joiner puts on the command after it. */
const JOINERS: Readonly<Record<string, ListCondition>> = { ';': 'always', '&&': 'success', '||': 'failure' };

/**
 * Reads a line into its list: commands joined by `;`, `&&` and `||`, as
 * POSIX `sh` reads them. A joiner inside quotes is text. A single `|` is a
 * pipe and a single `&` a background mark; neither splits here, and each
 * stays in its command's text.
 *
 * @param line - The full command line.
 * @returns The commands in order, each with the condition it runs under.
 *
 * @example
 * ```ts
 * commandList_parse('cd ~/uploads && pwd'); // [{ command: 'cd ~/uploads', when: 'always' }, { command: 'pwd', when: 'success' }]
 * commandList_parse("echo 'a && b'");       // one command
 * ```
 */
export function commandList_parse(line: string): ListCommand[] {
  const commands: ListCommand[] = [];
  let when: ListCondition = 'always';
  let first: LinePiece | null = null;
  let last: LinePiece | null = null;
  for (const piece of line_read(line).pieces) {
    const joiner: ListCondition | undefined = piece.kind === 'op' ? JOINERS[piece.value] : undefined;
    if (joiner === undefined) {
      first ??= piece;
      last = piece;
      continue;
    }
    if (first !== null && last !== null) commands.push({ command: line.slice(first.start, last.end), when });
    first = null;
    last = null;
    when = joiner;
  }
  if (first !== null && last !== null) commands.push({ command: line.slice(first.start, last.end), when });
  return commands;
}

/**
 * A line's commands as words: split at every operator outside quotes
 * (`;`, `&&`, `||`, `|`, `&`), each command's words read.
 *
 * @param line - The line.
 * @returns Each command's words, or null when a quote is left open.
 *
 * @example
 * ```ts
 * line_commands('echo ok && vm build store'); // [['echo', 'ok'], ['vm', 'build', 'store']]
 * ```
 */
export function line_commands(line: string): string[][] | null {
  const pieces: LinePiece[] | null = line_scan(line);
  if (pieces === null) return null;
  const commands: string[][] = [[]];
  for (const piece of pieces) {
    if (piece.kind === 'op') commands.push([]);
    else commands[commands.length - 1].push(piece.value);
  }
  return commands.filter((words: string[]): boolean => words.length > 0);
}

/**
 * An option a command declares, as far as binding its words needs.
 *
 * @example
 * ```ts
 * const compute: OptionShape = { long: 'compute', value: true };
 * ```
 */
export interface OptionShape {
  /** Its long name, without the dashes. */
  readonly long: string;
  /** Whether it takes a value. */
  readonly value: boolean;
}

/**
 * A command's words bound to its options.
 *
 * @example
 * ```ts
 * options_bind(['--pace', '2', 'x'], [{ long: 'pace', value: true }]).operands; // ['x']
 * ```
 */
export interface BoundOptions {
  /** The options given as switches (no value), by long name, as typed. */
  readonly switches: string[];
  /** The values given to options that take one, by long name. */
  readonly values: Map<string, string[]>;
  /** The options that take a value, given as the last word with none. */
  readonly wanting: string[];
  /** The words that are no option and no option's value. */
  readonly operands: string[];
}

/**
 * Adds a value an option was given, after any it was given before.
 *
 * @param bound - The binding so far.
 * @param name - The option's long name.
 * @param value - The value.
 */
function optionValue_add(bound: BoundOptions, name: string, value: string): void {
  bound.values.set(name, [...(bound.values.get(name) ?? []), value]);
}

/**
 * Binds a command's words to the long options it declares, the way the
 * engine binds them: `--` ends the options, and every word after it is an
 * operand; `--name=value` carries its value in its own word; an option that
 * takes a value takes the next word, whatever it is (`--compute --plan`
 * gives `--compute` the value `--plan`). A long option not declared is a
 * switch.
 *
 * @param words - The command's words after its verb, quotes read.
 * @param shapes - The options it declares.
 * @returns The switches, the values, the options left wanting one, and the operands.
 *
 * @example
 * ```ts
 * options_bind(['store', '--compute', '--plan'], [{ long: 'compute', value: true }, { long: 'plan', value: false }]).switches; // []
 * ```
 */
export function options_bind(words: ReadonlyArray<string>, shapes: ReadonlyArray<OptionShape>): BoundOptions {
  const bound: BoundOptions = { switches: [], values: new Map(), wanting: [], operands: [] };
  let at: number = 0;
  while (at < words.length) {
    const word: string = words[at];
    at += 1;
    if (word === '--') {
      bound.operands.push(...words.slice(at));
      break;
    }
    if (!word.startsWith('--')) {
      bound.operands.push(word);
      continue;
    }
    const equals: number = word.indexOf('=');
    const name: string = equals === -1 ? word.slice(2) : word.slice(2, equals);
    const shape: OptionShape | undefined = shapes.find((one: OptionShape): boolean => one.long === name);
    if (shape?.value !== true) {
      bound.switches.push(name);
      continue;
    }
    if (equals !== -1) optionValue_add(bound, name, word.slice(equals + 1));
    else if (at < words.length) optionValue_add(bound, name, words[at++]);
    else bound.wanting.push(name);
  }
  return bound;
}
