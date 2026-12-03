/**
 * @file The escape grammar's faces for readers who want words: a whole text
 * stripped or measured, and a stream of chunks stripped as it arrives. Each
 * is the one state machine in `grammar.ts`, fed once and ended or fed as the
 * chunks come; there is no second pattern to drift from it.
 *
 * Key components:
 * - ansi_tokenize: a whole text's tokens, adjacent words merged.
 * - ansi_strip: a whole text's words.
 * - ansi_width: the columns a whole text's words take, as `.length` counts them.
 * - ansi_present: whether a text holds any control at all.
 * - AnsiPlainStream: the words of a text that arrives in chunks, strings or bytes.
 * - ansiTokens_merge: tokens with adjacent words joined, the form two readings compare in.
 *
 * Typical usage:
 * ```ts
 * const said: string = ansi_strip(envelope.renderedErr ?? '').trim();
 * const log: AnsiPlainStream = new AnsiPlainStream();
 * for (const chunk of chunks) lines_take(log.chunk_push(chunk));
 * lines_take(log.stream_end());
 * ```
 *
 * Dependencies: `grammar.ts`.
 *
 * @module
 */

import { AnsiTokenizer, type AnsiToken } from './grammar.js';

/**
 * Tokens with each run of adjacent words joined into one text token: the
 * form in which a streamed reading and a whole one are the same.
 *
 * @param tokens - The tokens.
 * @returns The tokens, merged.
 *
 * @example
 * ```ts
 * ansiTokens_merge([{ kind: 'text', text: 'a' }, { kind: 'text', text: 'b' }]); // [{ kind: 'text', text: 'ab' }]
 * ```
 */
export function ansiTokens_merge(tokens: ReadonlyArray<AnsiToken>): AnsiToken[] {
  const merged: AnsiToken[] = [];
  for (const token of tokens) {
    const last: AnsiToken | undefined = merged[merged.length - 1];
    if (token.kind === 'text' && last?.kind === 'text') merged[merged.length - 1] = { kind: 'text', text: last.text + token.text };
    else if (token.kind !== 'text' || token.text !== '') merged.push(token);
  }
  return merged;
}

/**
 * A whole text's tokens.
 *
 * @param text - The text.
 * @returns Its tokens, adjacent words merged; an unfinished sequence at its end is an unterminated control.
 *
 * @example
 * ```ts
 * ansi_tokenize('\x1b[2Kok'); // [{ kind: 'control', family: 'csi', final: 'K', params: '2', ... }, { kind: 'text', text: 'ok' }]
 * ```
 */
export function ansi_tokenize(text: string): AnsiToken[] {
  const reader: AnsiTokenizer = new AnsiTokenizer();
  return ansiTokens_merge([...reader.chunk_push(text), ...reader.stream_end()]);
}

/**
 * The words of a text tokens carry.
 *
 * @param tokens - The tokens.
 * @returns Their text tokens, joined.
 */
function tokensText_join(tokens: ReadonlyArray<AnsiToken>): string {
  let text: string = '';
  for (const token of tokens) if (token.kind === 'text') text += token.text;
  return text;
}

/**
 * A whole text's words: every escape sequence and C1 control taken out,
 * including one the text ends in the middle of. Newlines, carriage returns,
 * tabs and BEL outside a sequence are words, left to the caller.
 *
 * @param text - The text.
 * @returns The words; they hold no ESC and no C1 code point.
 *
 * @example
 * ```ts
 * ansi_strip('\x1b[1;32mfeed_21\x1b[0m \x1b]8;;https://x\x07link\x1b]8;;\x07'); // 'feed_21 link'
 * ```
 */
export function ansi_strip(text: string): string {
  const reader: AnsiTokenizer = new AnsiTokenizer();
  return tokensText_join(reader.chunk_push(text)) + tokensText_join(reader.stream_end());
}

/**
 * The columns a text's words take, counted as `.length` counts them (a wide
 * glyph is one).
 *
 * @param text - The text.
 * @returns The count.
 *
 * @example
 * ```ts
 * ansi_width('\x1b[31mred\x1b[0m'); // 3
 * ```
 */
export function ansi_width(text: string): number {
  return ansi_strip(text).length;
}

/**
 * Whether a text holds any escape sequence or C1 control.
 *
 * @param text - The text.
 * @returns True when anything in it is not words.
 *
 * @example
 * ```ts
 * ansi_present('\x1b[1mx'); // true
 * ansi_present('[1mx');     // false
 * ```
 */
export function ansi_present(text: string): boolean {
  return ansi_tokenize(text).some((token: AnsiToken): boolean => token.kind !== 'text');
}

/**
 * The words of a text that arrives in chunks (a pipe, a log, a terminal's
 * writes), strings or UTF-8 bytes: a sequence cut across chunks is read whole,
 * and a character cut across byte chunks too. Its output, joined, is
 * {@link ansi_strip} of the whole text, however the text was cut.
 *
 * @example
 * ```ts
 * const stream: AnsiPlainStream = new AnsiPlainStream();
 * stream.chunk_push('\x1b[');     // ''
 * stream.chunk_push('32mOK\n');   // 'OK\n'
 * stream.stream_end();             // ''
 * ```
 */
export class AnsiPlainStream {
  private readonly reader: AnsiTokenizer = new AnsiTokenizer();
  /**
   * A high surrogate the words handed over so far ended on: held until the
   * words go on, so a pair a sequence stands between (`\ud83d ESC[31m \ude00`)
   * is handed over whole, never as two halves a writer encodes apart.
   */
  private heldHigh: string = '';

  /**
   * Reads one chunk of text.
   *
   * @param chunk - The chunk.
   * @returns The words it completed.
   *
   * @example
   * ```ts
   * lines_take(stream.chunk_push(chunk));
   * ```
   */
  public chunk_push(chunk: string): string {
    return this.words_hand(tokensText_join(this.reader.chunk_push(chunk)), false);
  }

  /**
   * Reads one chunk of UTF-8 bytes.
   *
   * @param bytes - The bytes.
   * @returns The words they completed.
   *
   * @example
   * ```ts
   * lines_take(stream.bytes_push(buffer));
   * ```
   */
  public bytes_push(bytes: Uint8Array): string {
    return this.words_hand(tokensText_join(this.reader.bytes_push(bytes)), false);
  }

  /**
   * The words held back for the next chunk (a high surrogate whose low half
   * has not come), read without taking them: what a snapshot of a stream that
   * may go on shows.
   *
   * @returns The held words, or nothing.
   *
   * @example
   * ```ts
   * const sofar: string = said + stream.heldText_peek();
   * ```
   */
  public heldText_peek(): string {
    return this.heldHigh + this.reader.heldText_peek();
  }

  /**
   * Ends the text; a sequence left open is control, and dropped.
   *
   * @returns The last words.
   *
   * @example
   * ```ts
   * lines_take(stream.stream_end());
   * ```
   */
  public stream_end(): string {
    return this.words_hand(tokensText_join(this.reader.stream_end()), true);
  }

  /**
   * Forgets everything held: a new text starts.
   *
   * @example
   * ```ts
   * stream.state_reset();
   * ```
   */
  public state_reset(): void {
    this.reader.state_reset();
    this.heldHigh = '';
  }

  /**
   * Hands words over, keeping back a high surrogate they end on unless the text ends.
   *
   * @param words - The words the grammar read.
   * @param final - True at the end of the text: nothing is kept back.
   * @returns The words to hand over.
   */
  private words_hand(words: string, final: boolean): string {
    const all: string = this.heldHigh + words;
    const last: number = all.charCodeAt(all.length - 1);
    if (final || all === '' || last < 0xd800 || last > 0xdbff) {
      this.heldHigh = '';
      return all;
    }
    this.heldHigh = all.slice(-1);
    return all.slice(0, -1);
  }
}
