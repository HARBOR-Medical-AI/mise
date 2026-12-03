/**
 * @file The console's live output, kept as completed lines plus one pending
 * line, read through menu's escape grammar.
 *
 * A chunk is not a line. Progress output redraws itself by returning to
 * column zero with `\r` and rewriting, so the stream is kept as completed
 * lines plus one pending line: `\n` (or `\r\n`) completes the pending line,
 * a lone `\r` discards it, and anything else extends it. Each channel's
 * chunks are read as one stream by the grammar, so a sequence cut across two
 * chunks is read whole, a `\r\n` cut across two is one line end, and line
 * ends are found among the words only, never inside a sequence. Colour is
 * carried from line to line as a terminal carries it: a style set on one
 * line goes on into the next until something resets it.
 *
 * Key components:
 * - StreamLine: the pending line and the style it starts in, painted and committed through its host.
 *
 * Typical usage:
 * ```ts
 * const line: StreamLine = new StreamLine({ line_commit: (html) => { … }, pending_paint: (html) => { … } });
 * line.chunk_write('data', '\x1b[32mok\x1b[0m\n');
 * line.stream_close();
 * ```
 *
 * Dependencies: `@fnndsc/menu/ansi` (the grammar, the HTML rendering).
 */
import { AnsiTokenizer, ansiStyle_copy, ansiStyle_make, ansiTokens_renderHtml, type AnsiStyle, type AnsiToken } from '@fnndsc/menu/ansi';

import type { OutputChannel } from '../calypso/client.js';

/**
 * Where a stream line's HTML goes.
 *
 * @example
 * ```ts
 * const host: StreamLineHost = { line_commit: (html) => block.insertAdjacentHTML('beforeend', `${html}\n`), pending_paint: (html) => { pending.innerHTML = html; } };
 * ```
 */
export interface StreamLineHost {
  /** Puts a completed line into the transcript, above the pending one. */
  line_commit(html: string): void;
  /** Repaints the pending line in place. */
  pending_paint(html: string): void;
}

/**
 * The live output's pending line, its channel, and the style it starts in.
 *
 * @example
 * ```ts
 * const line: StreamLine = new StreamLine(host);
 * line.chunk_write('status', '\r[|] warming');
 * ```
 */
export class StreamLine {
  private tokens: AnsiToken[] = [];
  private channel: OutputChannel = 'data';
  private style: AnsiStyle = ansiStyle_make();
  private readers: Map<OutputChannel, AnsiTokenizer> = new Map();
  /** A `\r` a chunk ended on: a line end if the next chunk begins with `\n`, a rewind if not. */
  private returnHeld: boolean = false;

  /**
   * @param host - Where its HTML goes.
   */
  constructor(private readonly host: StreamLineHost) {}

  /**
   * Takes one live chunk from the executing command and repaints the pending line.
   *
   * @param channel - The producing channel; status renders dimmed.
   * @param chunk - The text chunk.
   *
   * @example
   * ```ts
   * line.chunk_write('data', 'one\ntw');
   * ```
   */
  public chunk_write(channel: OutputChannel, chunk: string): void {
    let reader: AnsiTokenizer | undefined = this.readers.get(channel);
    if (reader === undefined) {
      reader = new AnsiTokenizer();
      this.readers.set(channel, reader);
    }
    this.tokens_take(channel, reader.chunk_push(chunk));
    this.host.pending_paint(this.pending_render(ansiStyle_copy(this.style)));
  }

  /**
   * Ends the stream at the end of a command. A command may end mid-line (a
   * spinner's last frame carries no newline), so the pending line is
   * committed rather than dropped, unless a `\r` already erased it.
   *
   * @example
   * ```ts
   * line.stream_close();
   * ```
   */
  public stream_close(): void {
    for (const [channel, reader] of this.readers) this.tokens_take(channel, reader.stream_end());
    if (this.returnHeld) this.line_rewind();
    if (this.tokens.some((token: AnsiToken): boolean => token.kind === 'text' && token.text !== '')) this.line_commit();
    this.state_reset();
  }

  /**
   * Starts afresh: no pending line, a plain style, nothing held of a sequence.
   *
   * @example
   * ```ts
   * line.state_reset();
   * ```
   */
  public state_reset(): void {
    this.tokens = [];
    this.channel = 'data';
    this.style = ansiStyle_make();
    this.readers = new Map();
    this.returnHeld = false;
  }

  /**
   * Places tokens on the pending line, ending and rewinding it at the line ends among their words.
   *
   * @param channel - The channel they came from.
   * @param tokens - The tokens.
   */
  private tokens_take(channel: OutputChannel, tokens: ReadonlyArray<AnsiToken>): void {
    for (const token of tokens) {
      if (token.kind === 'text') this.words_take(channel, token.text);
      else if (token.kind === 'sgr') this.token_add(channel, token);
    }
  }

  /**
   * Places words on the pending line.
   *
   * @param channel - The channel they came from.
   * @param text - The words.
   */
  private words_take(channel: OutputChannel, text: string): void {
    let rest: string = text;
    if (this.returnHeld && rest !== '') {
      this.returnHeld = false;
      if (rest.startsWith('\n')) {
        this.line_commit();
        rest = rest.slice(1);
      } else {
        this.line_rewind();
      }
    }
    while (rest.length > 0) {
      const breakAt: number = rest.search(/[\r\n]/);
      if (breakAt === -1) { this.token_add(channel, { kind: 'text', text: rest }); return; }
      if (breakAt > 0) this.token_add(channel, { kind: 'text', text: rest.slice(0, breakAt) });
      // A `\r\n` pair is one line ending, not a rewind followed by a blank line; only a lone `\r` rewinds.
      let advance: number = 1;
      if (rest[breakAt] === '\n') this.line_commit();
      else if (breakAt + 1 === rest.length) this.returnHeld = true;
      else if (rest[breakAt + 1] === '\n') { this.line_commit(); advance = 2; }
      else this.line_rewind();
      rest = rest.slice(breakAt + advance);
    }
  }

  /**
   * Adds a token to the pending line, adopting the channel when the line is new.
   *
   * @param channel - The producing channel.
   * @param token - The token.
   */
  private token_add(channel: OutputChannel, token: AnsiToken): void {
    if (this.tokens.length === 0) this.channel = channel;
    const last: AnsiToken | undefined = this.tokens[this.tokens.length - 1];
    // Words cut across chunks are one run, drawn as one span: the line reads as it would whole.
    if (token.kind === 'text' && last?.kind === 'text') this.tokens[this.tokens.length - 1] = { kind: 'text', text: last.text + token.text };
    else this.tokens.push(token);
  }

  /** Moves the pending line into the transcript; its style carries into the next. */
  private line_commit(): void {
    this.host.line_commit(this.pending_render(this.style));
    this.tokens = [];
  }

  /** Discards the pending line's words; the style it set stands, as on a terminal. */
  private line_rewind(): void {
    ansiTokens_renderHtml(this.tokens, this.style);
    this.tokens = [];
  }

  /**
   * Renders the pending line with its channel's styling.
   *
   * @param style - The style it starts in; left as the line leaves it.
   * @returns Its HTML, empty when it has no words.
   */
  private pending_render(style: AnsiStyle): string {
    const html: string = ansiTokens_renderHtml(this.tokens, style);
    if (html === '') return '';
    return this.channel === 'status' ? `<span class="dim">${html}</span>` : html;
  }
}
