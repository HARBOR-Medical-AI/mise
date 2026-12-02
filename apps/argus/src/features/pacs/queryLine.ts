/**
 * @file The PACS pane's query line, read as words: which switches it gives,
 * and where one goes when the pane adds it.
 *
 * The pane's line is editable, so a flag cannot be found or removed by
 * searching its text: `--fresh` inside a quoted description is not the
 * switch, and a flag after `--` is an operand. This reads the line once, as
 * the shell will, and every question about its switches is answered from
 * those words. A line it cannot read completely (a quote left open, a list
 * operator such as `;`, `&&` or `|`) reads as null: nothing about it can be
 * said with certainty.
 *
 * Key components:
 * - lineTokens_read: the line's words, where each stands.
 * - switch_has, switch_drop, switch_place: a switch found, removed, added.
 *
 * Typical usage:
 * ```ts
 * const line: string | null = switch_place('pacs query PatientID:1', '--anon');
 * ```
 *
 * Dependencies: menu's line words.
 */
import { line_split, line_tokens } from '@fnndsc/menu';

/**
 * One word of a line: as written, as the shell reads it, and where it stands.
 *
 * @example
 * ```ts
 * const token: LineToken = { raw: "'a b'", value: 'a b', start: 11, end: 16 };
 * ```
 */
export interface LineToken {
  /** The word as written, quotes and all. */
  readonly raw: string;
  /** The word as the shell reads it. */
  readonly value: string;
  /** Where it begins in the line. */
  readonly start: number;
  /** Where it ends. */
  readonly end: number;
}

/** What a word quotes, which is no operator however it reads. */
const QUOTED: RegExp = /'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]/g;

/** What ends, joins or redirects a command outside quotes. */
const OPERATOR: RegExp = /[;&|<>`]|\$\(/;

/** The word after which nothing is an option. */
const OPTIONS_END: string = '--';

/**
 * The line's words, where each stands; null when the line cannot be read
 * completely.
 *
 * @param line - The line.
 * @returns The words, or null for an open quote or a list operator.
 *
 * @example
 * ```ts
 * lineTokens_read("pacs query 'PatientName:DOE TEST'")?.map((token) => token.value); // ['pacs', 'query', 'PatientName:DOE TEST']
 * ```
 */
export function lineTokens_read(line: string): LineToken[] | null {
  const raws: string[] | null = line_tokens(line);
  if (raws === null) return null;
  const tokens: LineToken[] = [];
  let at: number = 0;
  for (const raw of raws) {
    if (OPERATOR.test(raw.replace(QUOTED, ''))) return null;
    const start: number = line.indexOf(raw, at);
    at = start + raw.length;
    tokens.push({ raw, value: line_split(raw)?.[0] ?? '', start, end: at });
  }
  return tokens;
}

/**
 * Where a line's options end: the `--`, or past its last word.
 *
 * @param tokens - The line's words.
 * @returns The index of the first word that cannot be an option.
 */
function optionsEnd_find(tokens: readonly LineToken[]): number {
  const end: number = tokens.findIndex((token: LineToken): boolean => token.value === OPTIONS_END);
  return end < 0 ? tokens.length : end;
}

/**
 * Whether a line gives a switch, as a switch: before any `--`.
 *
 * @param line - The line.
 * @param flag - The switch (`--fresh`).
 * @returns True when it does; false too for a line that cannot be read.
 *
 * @example
 * ```ts
 * switch_has('pacs query StudyDescription:--fresh', '--fresh'); // false
 * ```
 */
export function switch_has(line: string, flag: string): boolean {
  const tokens: LineToken[] | null = lineTokens_read(line);
  if (tokens === null) return false;
  return tokens.slice(0, optionsEnd_find(tokens)).some((token: LineToken): boolean => token.value === flag);
}

/**
 * A line without a switch: each word that gives it, before any `--`,
 * removed with the space before it. An operand that happens to hold the
 * same letters is left alone, and so is a line that cannot be read.
 *
 * @param line - The line.
 * @param flag - The switch.
 * @returns The line without it.
 *
 * @example
 * ```ts
 * switch_drop('pacs query Modality:MR --fresh', '--fresh'); // 'pacs query Modality:MR'
 * ```
 */
export function switch_drop(line: string, flag: string): string {
  const tokens: LineToken[] | null = lineTokens_read(line);
  if (tokens === null) return line;
  let out: string = line;
  const kept: LineToken[] = tokens.slice(0, optionsEnd_find(tokens));
  for (let index: number = kept.length - 1; index >= 0; index--) {
    const token: LineToken = kept[index] as LineToken;
    if (token.value !== flag) continue;
    const from: number = index > 0 ? (kept[index - 1] as LineToken).end : token.start;
    out = `${out.slice(0, from)}${out.slice(token.end)}`;
  }
  return out.trim();
}

/**
 * A line with a switch given: as it is when it gives it already, else with
 * the switch before any `--` (or at its end). Null when the line cannot be
 * read, since a switch put into a line nobody can read may not be one.
 *
 * @param line - The line.
 * @param flag - The switch.
 * @returns The line giving it, or null.
 *
 * @example
 * ```ts
 * switch_place('pacs query -- PatientID:1', '--anon'); // 'pacs query --anon -- PatientID:1'
 * ```
 */
export function switch_place(line: string, flag: string): string | null {
  const tokens: LineToken[] | null = lineTokens_read(line);
  if (tokens === null) return null;
  const end: number = optionsEnd_find(tokens);
  if (tokens.slice(0, end).some((token: LineToken): boolean => token.value === flag)) return line;
  const before: LineToken | undefined = tokens[end];
  return before === undefined ? `${line.trimEnd()} ${flag}` : `${line.slice(0, before.start)}${flag} ${line.slice(before.start)}`;
}
