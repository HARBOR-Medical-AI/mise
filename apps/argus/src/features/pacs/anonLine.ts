/**
 * @file A PACS query line as a screen may show it while ANON is on.
 *
 * The PACS pane masks its own fields under ANON, and the line it runs spells
 * the same values back. Wherever that line is shown rather than run (the
 * console's echo and its mirror, the launcher's tile, a desktop replay's
 * echo) it is shown masked: every value that could name a patient is
 * hidden. Worked out here, from the line alone, so no daemon is asked and a
 * line the operator edited by hand is masked as surely as one the form wrote.
 *
 * Key components:
 * - lineMasked_derive: the line as shown.
 *
 * Typical usage:
 * ```ts
 * terminal.line_echo(lineMasked_derive(line));
 * ```
 *
 * Dependencies: menu's line words.
 */
import { line_split, word_write } from '@fnndsc/menu';

/** What a hidden value reads as. */
const HIDDEN: string = '‹hidden›';

/** The flag that asks for a screen-safe answer. */
const ANON_WORD: string = '--anon';

/** Keys whose values name nobody, shown as typed; every other key's value is hidden. */
const SAYS_NOBODY: ReadonlySet<string> = new Set(['modality', 'modalitiesinstudy']);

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
 * One word of a question, masked: each value of a key that could name a
 * patient hidden, and a JSON question hidden whole.
 *
 * @param word - The expression word.
 * @returns It, as shown.
 */
function expression_mask(word: string): string {
  if (word.trimStart().startsWith('{')) return HIDDEN;
  let says: boolean = false;
  return word.split(',').map((part: string): string => {
    const colon: number = part.indexOf(':');
    if (colon < 1) return says ? part : HIDDEN;
    const key: string = part.slice(0, colon);
    says = SAYS_NOBODY.has(key.toLowerCase());
    return says ? part : `${key}:${HIDDEN}`;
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
 * One option word, and how the word after it is shown.
 *
 * @param word - The option, perhaps with `=value`.
 * @returns The option as shown, and what the next word is.
 */
function option_mask(word: string): OptionShown {
  const equals: number = word.indexOf('=');
  const flag: string = equals < 0 ? word : word.slice(0, equals);
  if (VALUE_HIDDEN.has(flag)) return equals < 0 ? { shown: flag, next: 'hidden' } : { shown: `${flag}=${HIDDEN}`, next: 'free' };
  return { shown: word_show(word), next: VALUE_SHOWN.has(flag) && equals < 0 ? 'shown' : 'free' };
}

/**
 * A query line as shown while ANON is on: the command and its options as
 * typed, every value that could name a patient hidden. A line without
 * `--anon` is shown as it is.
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
  const words: string[] | null = line_split(line);
  if (words === null) return line.includes(ANON_WORD) ? `${line.trim().split(/\s+/)[0] ?? ''} ${HIDDEN} ${ANON_WORD}` : line;
  if (!words.includes(ANON_WORD)) return line;
  const lead: number = words[0] === 'pacs' && words[1] === 'query' ? 2 : 1;
  const shown: string[] = words.slice(0, lead);
  let next: NextWord = 'free';
  for (const word of words.slice(lead)) {
    const after: NextWord = next;
    next = 'free';
    if (after === 'hidden') shown.push(HIDDEN);
    else if (word.startsWith('--')) {
      const option: OptionShown = option_mask(word);
      shown.push(option.shown);
      next = option.next;
    } else shown.push(after === 'shown' ? word_show(word) : expression_mask(word));
  }
  return shown.join(' ');
}
