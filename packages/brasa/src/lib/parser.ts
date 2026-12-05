/**
 * @file Command line argument tokenizer.
 *
 * Splits a command line into words while respecting single/double quotes and
 * backslash escapes. Quotes are stripped from rendered values, but their
 * pathname-expansion meaning is retained.
 */
import { backslash_escapesNext } from '@fnndsc/menu';

/**
 * One piece of a word: literal text, or a reference the line asked for.
 *
 * The tokenizer records references rather than resolving them, because
 * resolving is asynchronous (a pronoun asks the session) and tokenizing is
 * not. What it must record is the QUOTING, since that is known only here:
 * inside single quotes a `$` is text, inside double quotes a reference is
 * one operand however many values it carries, and bare it may become
 * several — the shell's rule, which the stack claims to wear.
 */
export interface ShellSegment {
  /** Literal text, when this piece is text. */
  text: string;
  /** The reference's name, when this piece is one. */
  ref: string | null;
  /** Whether the reference stood inside double quotes. */
  quoted: boolean;
}

/** A rendered shell word and the glob pattern it may contribute. */
export interface ShellWord {
  value: string;
  globPattern: string;
  pathnameExpansion: boolean;
  pathnameExpanded: boolean;
  /** The word's pieces, when it holds a reference; absent when it is plain text. */
  segments?: ShellSegment[];
}

/** String arguments with per-operand pathname-expansion provenance. */
export type ShellArguments = string[] & {
  pathnameExpanded?: readonly boolean[];
  pathnameExpansion?: readonly boolean[];
  /**
   * The words themselves, quoting kept, for a declared command: its operands
   * expand by kind after the line is parsed, so its words reach it unglobbed.
   */
  words?: readonly ShellWord[];
};

/**
 * What a reference looks like: `${name}` or a bare `$NAME`.
 *
 * A braced name may carry dots, which is how a variable names a field
 * of what it refers to (`${gather.series.folderPath}`); a bare one may not, so
 * `$HOME.txt` keeps its extension.
 */
const REFERENCE_PATTERN: RegExp = /^\$(?:\{([A-Za-z_][A-Za-z0-9_.]*)\}|([A-Za-z_][A-Za-z0-9_]*))/;

/**
 * What an index looks like: `@SER3`, `@STD001`, `@FIL2,3,7`, `@DIR2-4`.
 *
 * A row of the session's last answer, named by the handle the listing shows
 * beside it — the KIND it counts, then its place in that kind's sequence.
 * The sigil keeps it unambiguous: a directory called `SER3` is a path, and
 * `@SER3` never is.
 */
const INDEX_PATTERN: RegExp = /^@([A-Z]{3}\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)/;

/** Escapes wildcard metacharacters for literal minimatch use. */
function globLiteral_escape(value: string): string {
  return value.replace(/[\\*?\[\]]/g, '\\$&');
}

/**
 * Creates a shell word from a literal value.
 *
 * @param value - Rendered word value.
 * @returns A word that cannot trigger pathname expansion.
 */
export function shellWord_literal(value: string): ShellWord {
  return {
    value,
    globPattern: globLiteral_escape(value),
    pathnameExpansion: false,
    pathnameExpanded: false,
  };
}

/**
 * Creates an unquoted shell word from a compatibility string value.
 *
 * @param value - Rendered word value.
 * @returns A word whose wildcard syntax is eligible for pathname expansion.
 */
export function shellWord_unquoted(value: string): ShellWord {
  return {
    value,
    globPattern: value,
    pathnameExpansion: /[*?[\]]/.test(value),
    pathnameExpanded: false,
  };
}

/**
 * Converts shell words to compatibility string arguments.
 *
 * @param words - Parsed or expanded shell words.
 * @returns String arguments annotated with expansion provenance.
 */
export function shellWords_values(words: readonly ShellWord[]): ShellArguments {
  const values: ShellArguments = words.map((word: ShellWord): string => word.value) as ShellArguments;
  Object.defineProperty(values, 'pathnameExpanded', {
    value: words.map((word: ShellWord): boolean => word.pathnameExpanded),
    enumerable: false,
  });
  Object.defineProperty(values, 'pathnameExpansion', {
    value: words.map((word: ShellWord): boolean => word.pathnameExpansion),
    enumerable: false,
  });
  Object.defineProperty(values, 'words', { value: [...words], enumerable: false });
  return values;
}

/**
 * Slices compatibility arguments while rebasing pathname metadata.
 *
 * @param args - Compatibility arguments with pathname metadata.
 * @param start - Inclusive offset of the first returned argument.
 * @returns The sliced arguments with matching provenance entries.
 */
export function shellArguments_slice(args: readonly string[], start: number): ShellArguments {
  const source: ShellArguments = args as ShellArguments;
  const values: ShellArguments = args.slice(start) as ShellArguments;
  Object.defineProperty(values, 'pathnameExpanded', {
    value: source.pathnameExpanded?.slice(start),
    enumerable: false,
  });
  Object.defineProperty(values, 'pathnameExpansion', {
    value: source.pathnameExpansion?.slice(start),
    enumerable: false,
  });
  Object.defineProperty(values, 'words', { value: source.words?.slice(start), enumerable: false });
  return values;
}

/**
 * The word being read: its value, its glob pattern, its pieces, and whether
 * it has begun. Each finished word joins the words read so far.
 */
class ShellWordBuilder {
  /** The words finished so far, in order. */
  readonly words: ShellWord[] = [];
  /** The current word's value as written. */
  private currentValue: string = '';
  /** The current word's glob pattern, quoted characters escaped. */
  private currentPattern: string = '';
  /** Whether an unquoted wildcard stands in the current word. */
  private pathnameExpansion: boolean = false;
  /** Whether the current word has begun (an empty quoted word has). */
  private wordStarted: boolean = false;
  /** The current word's pieces, text and references. */
  private segments: ShellSegment[] = [];
  /** Text read since the last piece closed. */
  private pendingText: string = '';

  /** Whether the current word has begun. */
  get begun(): boolean {
    return this.wordStarted;
  }

  /**
   * Begins the current word without adding to it: a quote or an escape has
   * been read.
   */
  word_begin(): void {
    this.wordStarted = true;
  }

  /**
   * Closes the text read since the last piece into a piece of its own.
   */
  private text_flush(): void {
    if (this.pendingText.length === 0) return;
    this.segments.push({ text: this.pendingText, ref: null, quoted: false });
    this.pendingText = '';
  }

  /**
   * Adds one character to the current word.
   *
   * @param char - The character.
   * @param literal - True when quoting or an escape makes it literal.
   */
  character_append(char: string, literal: boolean): void {
    this.currentValue += char;
    this.currentPattern += literal ? globLiteral_escape(char) : char;
    this.pathnameExpansion ||= !literal && /[*?[\]]/.test(char);
    this.pendingText += char;
    this.wordStarted = true;
  }

  /**
   * Adds a reference to the current word, as a piece of its own.
   *
   * @param name - The reference's name.
   * @param raw - The reference as written.
   * @param quoted - Whether it stands in double quotes.
   */
  reference_append(name: string, raw: string, quoted: boolean): void {
    this.text_flush();
    this.segments.push({ text: '', ref: name, quoted });
    // The value keeps the reference as written: every reader that does not
    // resolve references (completion, help, the tests) sees the line as the
    // operator typed it.
    this.currentValue += raw;
    this.currentPattern += globLiteral_escape(raw);
    this.wordStarted = true;
  }

  /**
   * Finishes the current word, when one has begun, and starts afresh.
   */
  word_finish(): void {
    if (!this.wordStarted) return;
    this.text_flush();
    const held: ShellSegment[] = this.segments;
    this.words.push({
      value: this.currentValue,
      globPattern: this.currentPattern,
      pathnameExpansion: this.pathnameExpansion,
      pathnameExpanded: false,
      ...(held.some((segment: ShellSegment): boolean => segment.ref !== null) ? { segments: held } : {}),
    });
    this.currentValue = '';
    this.currentPattern = '';
    this.pathnameExpansion = false;
    this.wordStarted = false;
    this.segments = [];
    this.pendingText = '';
  }
}

/**
 * Appends a leading `@` index reference or `$` variable reference when the
 * slice of `line` at `index` matches either grammar.
 *
 * @param word - The shell word builder being populated.
 * @param line - The raw command line input.
 * @param index - The current character offset in `line`.
 * @param inSingle - Whether the scanner is inside single quotes.
 * @param inDouble - Whether the scanner is inside double quotes.
 * @returns The number of characters consumed when a reference matched, or 0.
 */
function referenceToken_tryAppend(
  word: ShellWordBuilder,
  line: string,
  index: number,
  inSingle: boolean,
  inDouble: boolean,
): number {
  const char: string = line[index];
  // An index into the session's last answer, unless it stands in quotes.
  // Only at the START of a word: `user@host` is not an index, and neither
  // is an email address in a tag value.
  if (char === '@' && !inSingle && !inDouble && !word.begun) {
    const rest: string = line.slice(index);
    const match: RegExpMatchArray | null = rest.match(INDEX_PATTERN);
    if (match !== null) {
      word.reference_append(`@${match[1]}`, match[0], false);
      return match[0].length;
    }
  }

  // A reference, unless it stands in single quotes, where a `$` is text —
  // which is what makes a quoted DICOM value or a literal price safe.
  if (char === '$' && !inSingle) {
    const rest: string = line.slice(index);
    const match: RegExpMatchArray | null = rest.match(REFERENCE_PATTERN);
    if (match !== null) {
      word.reference_append(match[1] ?? match[2], match[0], inDouble);
      return match[0].length;
    }
  }

  return 0;
}

/**
 * Processes a non-escape, non-quote-delimiter character during shell word tokenization.
 *
 * @param word - The shell word builder being populated.
 * @param line - The raw command line input.
 * @param index - The current character offset in `line`.
 * @param inSingle - Whether the scanner is inside single quotes.
 * @param inDouble - Whether the scanner is inside double quotes.
 * @returns The number of additional characters consumed after `index`.
 */
function wordChar_consume(
  word: ShellWordBuilder,
  line: string,
  index: number,
  inSingle: boolean,
  inDouble: boolean,
): number {
  const char: string = line[index];
  if (!inSingle && !inDouble && /\s/.test(char)) {
    word.word_finish();
    return 0;
  }
  const consumed: number = referenceToken_tryAppend(word, line, index, inSingle, inDouble);
  if (consumed > 0) {
    return consumed - 1;
  }
  word.character_append(char, inSingle || inDouble);
  return 0;
}

/**
 * Tokenizes a line while preserving quote and escape provenance for globbing.
 *
 * @param line - Raw command line input.
 * @returns Parsed shell words with rendered and glob-pattern representations.
 */
export function shellWords_tokenize(line: string): ShellWord[] {
  const word: ShellWordBuilder = new ShellWordBuilder();
  let inSingle: boolean = false;
  let inDouble: boolean = false;
  let escapeNext: boolean = false;

  for (let i = 0; i < line.length; i++) {
    const char: string = line[i];

    if (escapeNext) {
      word.character_append(char, true);
      escapeNext = false;
      continue;
    }

    // POSIX quoting (menu's line grammar): in single quotes a backslash is a
    // character; in double quotes it escapes only $ ` " \ and newline.
    if (char === '\\' && backslash_escapesNext(inSingle, inDouble, line[i + 1])) {
      escapeNext = true;
      word.word_begin();
      continue;
    }

    if (char === "'" && !inDouble) {
      inSingle = !inSingle;
      word.word_begin();
      continue;
    }

    if (char === '"' && !inSingle) {
      inDouble = !inDouble;
      word.word_begin();
      continue;
    }

    i += wordChar_consume(word, line, i, inSingle, inDouble);
  }

  word.word_finish();
  return word.words;
}

/**
 * Tokenizes a command line preserving quoted segments with spaces.
 *
 * @param line - Raw command line input.
 * @returns Array of tokens with quotes removed.
 */
export function args_tokenize(line: string): string[] {
  return shellWords_tokenize(line).map((word: ShellWord): string => word.value);
}

/** What a reference turned out to be. */
export type ReferenceValue = { values: string[] } | null;

/** Answers what a reference refers to, or null when nothing does. */
export type ReferenceResolver = (name: string) => Promise<ReferenceValue>;

/** How reference expansion went. */
export type ReferenceExpansion =
  | { ok: true; words: ShellWord[] }
  | { ok: false; missing: string };

/**
 * Formats an unresolved reference back into its source notation (`@handle` or `${name}`).
 *
 * @param ref - The reference identifier.
 * @returns The source representation of the reference.
 */
function unresolvedReference_render(ref: string): string {
  // As written: an index is its own sigil, a name its `${…}`.
  return ref.startsWith('@') ? ref : `\${${ref}}`;
}

/**
 * Checks whether a word's segments consist of a single unquoted reference.
 *
 * @param segments - The segments composing the shell word.
 * @returns True when the word is a single bare reference.
 */
function wordIsLoneReference_check(segments: readonly ShellSegment[]): boolean {
  return segments.length === 1 && segments[0].ref !== null && !segments[0].quoted;
}

/**
 * Applies a resolved reference value to the running word accumulator, returning
 * `null` when the reference is missing and `unresolvedStands` is false.
 *
 * @param ref - The reference name.
 * @param held - The resolved reference value, or null if missing.
 * @param lone - Whether the word is a single bare reference.
 * @param unresolvedStands - Whether to leave unresolved references as written.
 * @param rendered - Running rendered string for the word.
 * @param split - Multi-word split array when a lone reference expands to multiple values.
 * @returns Updated `[rendered, split]` tuple, or `null` when expansion must refuse.
 */
function resolvedSegment_apply(
  ref: string,
  held: ReferenceValue,
  lone: boolean,
  unresolvedStands: boolean,
  rendered: string,
  split: string[] | null,
): [string, string[] | null] | null {
  if (held === null) {
    if (!unresolvedStands) return null;
    return [rendered + unresolvedReference_render(ref), split];
  }
  if (lone && held.values.length !== 1) return [rendered, held.values];
  return [rendered + held.values.join(' '), split];
}

/**
 * Appends the expanded word(s) of a segmented shell word to `expanded`.
 *
 * @param expanded - Destination array of expanded shell words.
 * @param rendered - Joined text when the word remains a single operand.
 * @param split - Separate values when a lone bare reference expanded into a list, or null.
 */
function expandedWord_append(
  expanded: ShellWord[],
  rendered: string,
  split: readonly string[] | null,
): void {
  if (split !== null) {
    for (const value of split) expanded.push(shellWord_literal(value));
    return;
  }
  expanded.push(shellWord_literal(rendered));
}

/**
 * Resolves the references in a line's words, respecting how they were quoted.
 *
 * The shell's rule, kept: a bare reference carrying several values becomes
 * several operands, a double-quoted one stays a single operand however many
 * values it holds, and a single-quoted `$` never got here at all. An
 * expanded value never globs afterwards — a filename with a bracket in it is
 * a filename, not a pattern.
 *
 * @param words - The tokenized words.
 * @param resolve - Answers what a reference refers to.
 * @param unresolvedStands - Leave an unanswerable reference as written
 *   instead of refusing: what a dry run does, having run nothing.
 * @returns The expanded words, or the reference nothing could answer.
 */
export async function shellWords_referencesExpand(
  words: readonly ShellWord[],
  resolve: ReferenceResolver,
  unresolvedStands: boolean = false,
): Promise<ReferenceExpansion> {
  const expanded: ShellWord[] = [];

  for (const word of words) {
    const segments: ShellSegment[] | undefined = word.segments;
    if (segments === undefined) {
      expanded.push(word);
      continue;
    }

    // A word that is nothing but one bare reference is the list case: it may
    // leave as several operands. Anything else joins into one word.
    const lone: boolean = wordIsLoneReference_check(segments);
    let rendered: string = '';
    let split: string[] | null = null;

    for (const segment of segments) {
      if (segment.ref === null) { rendered += segment.text; continue; }
      const held: ReferenceValue = await resolve(segment.ref);
      const next = resolvedSegment_apply(segment.ref, held, lone, unresolvedStands, rendered, split);
      if (next === null) return { ok: false, missing: segment.ref };
      [rendered, split] = next;
    }

    expandedWord_append(expanded, rendered, split);
  }

  return { ok: true, words: expanded };
}
