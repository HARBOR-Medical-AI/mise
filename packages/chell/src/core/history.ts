/**
 * @file The shell's history: where it is kept, who may read it, and what a
 * line may not carry into it.
 *
 * A history is everything its operator typed. It is kept in one private
 * place of theirs, a file only they can read in a folder only they can
 * enter, and never in whatever folder the shell happened to be started in,
 * where it would be left behind in a checkout or a shared directory. A line
 * that carries a secret (a password or a token given as an option, a
 * password in a `user:password@host`, a token in an attach address) is
 * kept with the secret's place marked and the secret gone, in the file and
 * in the reader's own recall alike; a line that cannot be read word by word
 * is not kept at all.
 *
 * Privacy is established before a byte is written: the file is opened,
 * looked at, and written through that same open file only when it is a
 * regular file of this user's that nobody else can read. When that cannot
 * be had, nothing is written.
 *
 * @module
 */
import * as fs from 'fs';
import * as path from 'path';

import { xdgDir_resolve } from '@fnndsc/fond';
import { arg_quote, line_scan, PASSWORD_VERBS, secretOptions_list, type LinePiece, word_write } from '@fnndsc/menu';

/** The name a history had when it was written into the folder the shell started in. */
export const LEGACY_HISTORY_NAME: string = '.chell_history';

/** What stands where a secret was. */
export const REDACTED: string = '***';

/**
 * The mark as one literal argument of a shell: quoted, since recalled and
 * run in a host shell a bare `***` would be matched against file names.
 */
const REDACTED_WORD: string = `'${REDACTED}'`;

/** The options of `chell` that carry a whole line of the shell's own to run. */
const COMMAND_OPTIONS: ReadonlyArray<string> = ['-c', '--command'];

/** A history file: its owner reads and writes it, nobody else anything. */
const HISTORY_FILE_MODE: number = 0o600;

/** A history's folder: its owner alone may enter it. */
const HISTORY_FOLDER_MODE: number = 0o700;

/** The permission bits of anybody but the owner. */
const OTHERS_MASK: number = 0o077;

/** Where a history is kept, and whether its folder is the shell's own to keep private. */
export interface HistoryPlace {
  /** The history file. */
  readonly file: string;
  /** True for the shell's own state folder; false for a file the operator placed, whose folder is theirs. */
  readonly ownFolder: boolean;
}

/**
 * Where the history is kept.
 *
 * `$XDG_STATE_HOME/chell/history` when that variable is an absolute path,
 * else `~/.local/state/chell/history`. A relative `XDG_STATE_HOME` is not
 * a place of the operator's own: it would put the history in whatever
 * folder the shell was started in, so it is passed over. A history file
 * the operator configured by an absolute path is theirs to place and is
 * kept there. The old default, a `.chell_history` relative to wherever
 * the shell was started, is not: such a file in a checkout is neither
 * read nor written nor removed.
 *
 * @param configured - The configured history file.
 * @param env - The environment.
 * @returns The history file and whose its folder is.
 */
export function historyFile_resolve(configured: string, env: NodeJS.ProcessEnv = process.env): HistoryPlace {
  if (configured !== LEGACY_HISTORY_NAME && path.isAbsolute(configured)) return { file: configured, ownFolder: false };
  return { file: path.join(xdgDir_resolve('state', env), 'chell', 'history'), ownFolder: true };
}

/** `scheme://user:password@…` at the start of a word. */
const SCHEME_FIRST: RegExp = /^([a-z][a-z0-9+.-]*:\/\/[^:@/]+):([^@]+)@(.+)$/i;

/** `user:password@scheme://…`, as `connect` takes an identity. */
const USER_FIRST: RegExp = /^([^:@/]+):([^@]+)@([a-z][a-z0-9+.-]*:\/\/.+)$/i;

/** A bare `user:password@host`; the password may hold anything but an at sign, a space included when the word was quoted. */
const BARE: RegExp = /^([^:@/\s]+):([^@]+)@([^@\s]+)$/;

/**
 * A word as it is written back into a kept line: quoted when it was typed
 * quoted, or when it holds anything the shell would read as more than part
 * of one word, so the kept line has the words the typed line had.
 *
 * @param value - The word's value, a secret in it already replaced.
 * @param typed - The word as it was typed.
 * @returns The word to write.
 */
function word_quote(value: string, typed: string): string {
  return /['"\\]/.test(typed) ? arg_quote(value) : word_write(value);
}

/** A span of the input line to replace with its redacted text. */
interface RedactSwap {
  /** Start character offset. */
  start: number;
  /** End character offset. */
  end: number;
  /** Replacement text. */
  text: string;
}

/**
 * Tests whether `value` is an ambiguous combined short flag containing `p` or `c` (other than `-pVALUE`).
 *
 * @param first - True when `value` is the command verb.
 * @param passwordVerb - True when the command verb accepts `-p`.
 * @param value - Word text.
 * @returns True when the flag is an ambiguous combined short flag.
 */
function ambiguousShortFlag_is(first: boolean, passwordVerb: boolean, value: string): boolean {
  return !first && passwordVerb && !value.startsWith('--') && value.length > 2 && /^-[A-Za-z]*[pc]/.test(value);
}

/**
 * Tests whether `value` is `-c` or `--command` (standalone or `=`) on a `chell` invocation.
 *
 * @param verb - Current command verb.
 * @param value - Word text.
 * @returns True when the word is a `chell` command carrier flag.
 */
function chellCommandOption_is(verb: string, value: string): boolean {
  if (verb !== 'chell') return false;
  return COMMAND_OPTIONS.includes(value) || COMMAND_OPTIONS.some((option: string): boolean => value.startsWith(`${option}=`));
}

/**
 * Redacts an inline secret option (`--password=x`, `-pVALUE`) if `piece` carries one.
 *
 * @param piece - Scanned word piece.
 * @param first - True when `piece` is the command verb.
 * @param passwordVerb - True when the command verb accepts `-p`.
 * @param secrets - Secret option names for `verb`.
 * @returns The replacement swap, or null.
 */
function inlineSecret_swap(piece: LinePiece, first: boolean, passwordVerb: boolean, secrets: ReadonlyArray<string>): RedactSwap | null {
  const inline: string | undefined = secrets.find((option: string): boolean => piece.value.startsWith(`${option}=`));
  if (inline !== undefined) return { start: piece.start, end: piece.end, text: `${inline}=${REDACTED_WORD}` };
  // Commander takes a short option's value attached to it: `-pVALUE` is `-p VALUE`.
  if (!first && passwordVerb && /^-p./.test(piece.value)) return { start: piece.start, end: piece.end, text: `-p${REDACTED_WORD}` };
  return null;
}

/**
 * Evaluates a `chell -c "<line>"` option and returns whether to refuse the outer line, any swap, and whether `next` was consumed.
 *
 * @param piece - Current flag or `flag=value` piece.
 * @param next - Following piece on the line.
 * @returns Evaluation outcome for the carrier option.
 */
function chellCommandCarrier_evaluate(
  piece: LinePiece,
  next: LinePiece | undefined,
): { /** True when the inner line must not be kept. */ refuse: boolean; /** Redaction swap, if any. */ swap: RedactSwap | null; /** True when `next` was consumed. */ consumeNext: boolean } {
  const attached: string | undefined = COMMAND_OPTIONS.find((option: string): boolean => piece.value.startsWith(`${option}=`));
  const carrier: LinePiece | undefined = attached !== undefined ? piece : (next?.kind === 'word' ? next : undefined);
  if (carrier === undefined) return { refuse: false, swap: null, consumeNext: false };
  const inner: string = attached !== undefined ? piece.value.slice(attached.length + 1) : carrier.value;
  const innerKept: string | null = historyLine_redact(inner);
  if (innerKept === null) return { refuse: true, swap: null, consumeNext: false };
  const prefix: string = attached !== undefined ? `${attached}=` : '';
  const swap: RedactSwap | null = innerKept !== inner
    ? { start: carrier.start, end: carrier.end, text: `${prefix}'${innerKept.replace(/'/g, `'\\''`)}'` }
    : null;
  return { refuse: false, swap, consumeNext: attached === undefined };
}

/**
 * Redacts credentials embedded in a URL or `token=` query parameter within `piece`.
 *
 * @param piece - Scanned word piece.
 * @param first - True when `piece` is the command verb.
 * @param passwordVerb - True when the command verb accepts bare `user:pw@host`.
 * @param line - Full input line.
 * @returns The replacement swap, or null.
 */
function addressSecret_swap(piece: LinePiece, first: boolean, passwordVerb: boolean, line: string): RedactSwap | null {
  const address: RegExpExecArray | null = first
    ? null
    : SCHEME_FIRST.exec(piece.value) ?? USER_FIRST.exec(piece.value) ?? (passwordVerb ? BARE.exec(piece.value) : null);
  let kept: string = address !== null ? `${address[1]}:${REDACTED}@${address[3]}` : piece.value;
  kept = kept.replace(/((?:^|[?&])token=)[^&]+/g, (_whole: string, lead: string): string => `${lead}${REDACTED}`);
  return kept !== piece.value ? { start: piece.start, end: piece.end, text: word_quote(kept, line.slice(piece.start, piece.end)) } : null;
}

/**
 * Applies `swaps` in reverse order to `line`.
 *
 * @param line - Original input line.
 * @param swaps - Replacements in ascending offset order.
 * @returns The redacted line.
 */
function swaps_apply(line: string, swaps: RedactSwap[]): string {
  let out: string = line;
  for (const swap of swaps.reverse()) out = `${out.slice(0, swap.start)}${swap.text}${out.slice(swap.end)}`;
  return out;
}

/**
 * Advances the current command verb when `piece` starts or resets a command segment.
 *
 * @param verb - Current verb or null at segment start.
 * @param piece - Current scanned piece.
 * @returns Updated verb and whether `piece` was the verb word.
 */
function segmentVerb_advance(verb: string | null, piece: LinePiece): { /** Active verb or null. */ verb: string | null; /** True when `piece` is the verb word. */ first: boolean } {
  if (piece.kind === 'op') return { verb: null, first: false };
  if (verb !== null) return { verb, first: false };
  if (piece.value === '!') return { verb: null, first: false };
  return { verb: piece.value.replace(/^!/, '').split('/').pop() ?? '', first: true };
}

/** Outcome of evaluating one word piece in `historyLine_redact`. */
interface PieceRedactStep {
  /** True when the entire line must be refused. */
  refuse: boolean;
  /** Redaction swap for this piece or its consumed argument, if any. */
  swap: RedactSwap | null;
  /** True when `next` was consumed as the option's argument. */
  consumeNext: boolean;
}

/**
 * Evaluates a single piece inside an active command segment.
 *
 * @param verb - Active command verb.
 * @param first - True when `piece` is the verb word.
 * @param piece - Current scanned piece.
 * @param next - Following scanned piece.
 * @param line - Full input line.
 * @returns The redaction outcome and whether `next` was consumed.
 */
function commandPiece_evaluate(
  verb: string,
  first: boolean,
  piece: LinePiece,
  next: LinePiece | undefined,
  line: string,
): PieceRedactStep {
  const passwordVerb: boolean = PASSWORD_VERBS.includes(verb);
  const secrets: ReadonlyArray<string> = secretOptions_list(verb);
  if (secrets.includes(piece.value)) {
    const swap: RedactSwap | null = next?.kind === 'word' ? { start: next.start, end: next.end, text: REDACTED_WORD } : null;
    return { refuse: false, swap, consumeNext: swap !== null };
  }
  const inlineSwap: RedactSwap | null = inlineSecret_swap(piece, first, passwordVerb, secrets);
  if (inlineSwap !== null) return { refuse: false, swap: inlineSwap, consumeNext: false };
  if (ambiguousShortFlag_is(first, passwordVerb, piece.value)) return { refuse: true, swap: null, consumeNext: false };
  if (chellCommandOption_is(verb, piece.value)) {
    return chellCommandCarrier_evaluate(piece, next);
  }
  return { refuse: false, swap: addressSecret_swap(piece, first, passwordVerb, line), consumeNext: false };
}

/**
 * Returns the line as the history keeps it: every password and every token
 * replaced by `'***'`, or null when the line cannot be shown to have its
 * secret gone, whatever quoting it was typed in.
 *
 * The line is read as shell words, so a secret is the whole word after its
 * option, joined quotes and escaped spaces included:
 *
 * - `--password x`, `--password=x`, `--password "x y"`, `--password 'it''s'`,
 *   and the same for `--adminPassword`, `--token` and `--auth-token`;
 * - `-p x`, `-p=x` and the attached `-px` in a command whose verb is
 *   `connect`, `chell`, `calypso` or `auth`, wherever on the line that command
 *   stands (`cd /x; connect -p x`); elsewhere `-p` is not a password;
 * - the line `chell -c "<line>"` carries, kept as that line would be kept;
 * - the password of `scheme://user:password@host` and of
 *   `user:password@scheme://host` in any word, and of a bare
 *   `user:password@host` in a `connect`, `chell`, `calypso` or `auth` command;
 * - the `token=` of an address.
 *
 * Where a secret stood, the mark stands as one quoted argument (`'***'`),
 * and a word rewritten around it is quoted whole: recalled and run in a
 * host shell, a bare `***` would be matched against file names.
 *
 * A line with a quote left open cannot be read that way, and so cannot be
 * shown to hold no secret: it is not kept, whatever it seems to say. A
 * `connect`, `chell`, `calypso` or `auth` command with a single-dash word that
 * begins with a run of letters holding a `p` or a `c` (other than
 * `-pVALUE`) is not kept either: what such a run attaches is not this
 * reader's to guess.
 *
 * @param line - The line as typed.
 * @returns The line to keep, or null for one that must not be kept at all.
 *
 * @example
 * ```ts
 * historyLine_redact('connect --user rudolph --password "my secret" https://cube/api/v1/'); // "connect --user rudolph --password '***' https://cube/api/v1/"
 * ```
 */
export function historyLine_redact(line: string): string | null {
  const pieces: LinePiece[] | null = line_scan(line);
  // A line that cannot be read into words cannot be shown to hold no secret: it is not kept.
  if (pieces === null) return null;
  const swaps: RedactSwap[] = [];
  let verb: string | null = null;
  for (let at: number = 0; at < pieces.length; at++) {
    const piece: LinePiece = pieces[at] as LinePiece;
    const step = segmentVerb_advance(verb, piece);
    verb = step.verb;
    if (verb === null) continue;
    const evaluated: PieceRedactStep = commandPiece_evaluate(verb, step.first, piece, pieces[at + 1], line);
    if (evaluated.refuse) return null;
    if (evaluated.swap !== null) swaps.push(evaluated.swap);
    if (evaluated.consumeNext) at++;
  }
  return swaps_apply(line, swaps);
}

/**
 * Puts a line just read into the reader's recall as the history keeps it.
 *
 * readline keeps every line it reads the moment it reads it, and hands it
 * on afterwards. The line as typed goes on to be run; what stays in recall
 * for the up arrow is its kept form, or nothing for a line that is not
 * kept. Done as each line is accepted, so a line typed ahead of a running
 * command is clean in recall before it ever runs, and stays so if it is
 * thrown away unrun.
 *
 * @param recall - readline's own list, newest first.
 * @param line - The line as typed.
 */
export function recall_accept(recall: unknown, line: string): void {
  if (!Array.isArray(recall) || recall[0] !== line) return;
  const kept: string | null = historyLine_redact(line);
  if (kept === null) recall.shift();
  else recall[0] = kept;
}

/** Why a history could not be made, or shown to be, private. */
export class HistoryPrivacyError extends Error {}

/**
 * Makes the shell's own history folder, and shows it to be a folder of
 * this user's alone, before anything about it is changed.
 *
 * The folder is opened as a directory, without following a link at its own
 * name, and looked at through that open handle: what is checked is what is
 * then tightened. A link standing where the folder should be, a file there,
 * or a folder that is somebody else's is refused untouched.
 *
 * @param folder - The folder.
 * @throws {HistoryPrivacyError} When it is not this user's own folder, or cannot be made theirs alone.
 */
async function ownFolder_secure(folder: string): Promise<void> {
  await fs.promises.mkdir(folder, { recursive: true, mode: HISTORY_FOLDER_MODE });
  const handle: fs.promises.FileHandle = await fs.promises.open(folder, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    let stat: fs.Stats = await handle.stat();
    if (!stat.isDirectory() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
      throw new HistoryPrivacyError(`${folder} is not a folder of this user's own`);
    }
    if ((stat.mode & OTHERS_MASK) !== 0) {
      await handle.chmod(HISTORY_FOLDER_MODE);
      stat = await handle.stat();
    }
    if ((stat.mode & OTHERS_MASK) !== 0) throw new HistoryPrivacyError(`${folder} could not be made this user's alone`);
  } finally {
    await handle.close();
  }
}

/**
 * Wraps a non-privacy error with `messagePrefix` into a `HistoryPrivacyError`.
 *
 * @param error - Thrown error.
 * @param messagePrefix - Prefix describing the failed operation.
 * @returns A `HistoryPrivacyError` instance.
 */
function historyPrivacyError_wrap(error: unknown, messagePrefix: string): HistoryPrivacyError {
  if (error instanceof HistoryPrivacyError) return error;
  return new HistoryPrivacyError(`${messagePrefix}: ${error instanceof Error ? error.message : String(error)}`);
}

/**
 * Verifies that `stat` is a regular file owned by the current user.
 *
 * @param stat - File stats from the open handle.
 * @param file - History file path.
 * @throws {HistoryPrivacyError} When not a regular file owned by the current user.
 */
function regularFileOwnership_verify(stat: fs.Stats, file: string): void {
  if (!stat.isFile() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw new HistoryPrivacyError(`${file} is not a file of this user's own`);
  }
}

/**
 * Opens the history file and shows, through that open file, that it is a
 * regular file of this user's that nobody else can read, making it so
 * first if it was looser. A link is not followed, and the open does not
 * wait: a pipe put where the history should be is found to be no file and
 * refused, where a waiting open would hang the shell on it.
 *
 * @param place - Where the history is kept.
 * @param flags - How to open it.
 * @returns The open file.
 * @throws {HistoryPrivacyError} When privacy cannot be shown; nothing has been written.
 */
async function history_open(place: HistoryPlace, flags: number): Promise<fs.promises.FileHandle> {
  let handle: fs.promises.FileHandle;
  try {
    if (place.ownFolder) await ownFolder_secure(path.dirname(place.file));
    handle = await fs.promises.open(place.file, flags | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, HISTORY_FILE_MODE);
  } catch (error: unknown) {
    throw historyPrivacyError_wrap(error, `${place.file} could not be opened privately`);
  }
  try {
    let stat: fs.Stats = await handle.stat();
    // What it is and whose, before its mode is touched.
    regularFileOwnership_verify(stat, place.file);
    if ((stat.mode & OTHERS_MASK) !== 0) {
      await handle.chmod(HISTORY_FILE_MODE);
      stat = await handle.stat();
    }
    if ((stat.mode & OTHERS_MASK) !== 0) throw new HistoryPrivacyError(`${place.file} could not be made this user's alone`);
    return handle;
  } catch (error: unknown) {
    await handle.close();
    throw historyPrivacyError_wrap(error, `${place.file} could not be made private`);
  }
}

/**
 * Reads the history, every line as the history keeps it: a file written
 * before lines were redacted is redacted as it is read, and a line that
 * must not be kept is dropped.
 *
 * @param place - Where the history is kept.
 * @returns The lines, oldest first; none when there is no history yet.
 * @throws {HistoryPrivacyError} When the file is there and cannot be shown private; it is not read.
 */
export async function history_readPrivate(place: HistoryPlace): Promise<string[]> {
  if (!fs.existsSync(place.file)) return [];
  const handle: fs.promises.FileHandle = await history_open(place, fs.constants.O_RDONLY);
  try {
    const content: string = await handle.readFile('utf-8');
    return content.split('\n').filter((line: string): boolean => line.trim() !== '')
      .map((line: string): string | null => historyLine_redact(line)).filter((line: string | null): line is string => line !== null);
  } finally {
    await handle.close();
  }
}

/**
 * Appends one line to the history, through a file shown private before the
 * line is written.
 *
 * @param place - Where the history is kept.
 * @param line - The line, already redacted.
 * @throws {HistoryPrivacyError} When privacy cannot be shown; the line is not written.
 */
export async function history_appendPrivate(place: HistoryPlace, line: string): Promise<void> {
  const handle: fs.promises.FileHandle = await history_open(place, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT);
  try {
    await handle.appendFile(`${line}\n`);
  } finally {
    await handle.close();
  }
}
