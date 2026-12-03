/**
 * @file Counts the screen rows a terminal has scrolled through.
 *
 * A readout that rewrites one of its earlier rows in place must know how
 * many rows lie between that row and the cursor now, and rows are not
 * newlines: a line longer than the terminal wraps into several rows while
 * carrying one newline, and a spinner's carriage-return redraws carry none
 * while occupying columns. The counter reads every write to the terminal
 * as one stream through menu's escape grammar (escapes take no column; a
 * cursor save and restore are read where they stand) and keeps the running
 * row total and the column the cursor stands in.
 *
 * @module
 */

import { AnsiTokenizer, type AnsiToken } from '@fnndsc/menu';

/** What the counter needs of the terminal: its width, read at each write. */
export interface RowTerminal {
  columns?: number;
}

/** Where the cursor stands, as an autowrapping terminal keeps it. */
interface RowPlace {
  /** Rows scrolled since the count began. */
  row: number;
  /** Columns filled on the current row; equal to the width when a wrap is pending (the next word goes to the next row). */
  column: number;
}

/** A running count of rows scrolled and the cursor's column. */
export class RowCounter {
  private place: RowPlace = { row: 0, column: 0 };
  private saved: RowPlace | null = null;
  /** Every write is one stream to the terminal: a sequence cut across two writes is read whole. */
  private readonly reader: AnsiTokenizer = new AnsiTokenizer();

  /**
   * @param terminal - The terminal whose width wraps lines.
   */
  public constructor(private readonly terminal: RowTerminal) {}

  /**
   * Absorbs one write, its escapes read by the one grammar in their order.
   *
   * The cursor moves as an autowrapping terminal moves it: a word in the
   * last column leaves a wrap pending, and the next word starts the next
   * row; a newline starts the next row (a pending wrap is not a second
   * one); a carriage return returns to column zero on the same row (a
   * spinner frame, a progress redraw). A save-cursor puts a mark down where
   * it stands in the write and a restore-cursor returns to it, so a repaint
   * that saves, moves up, paints, and restores nets to nothing, as it does
   * on the screen. The result is the same however the text was cut into
   * writes.
   *
   * @param text - The text written, escapes included; or its UTF-8 bytes.
   * @returns The rows this write scrolled, net of any restore.
   */
  public count(text: string | Uint8Array): number {
    const before: number = this.place.row;
    const columns: number = this.terminal.columns || 80;
    const tokens: AnsiToken[] = typeof text === 'string' ? this.reader.chunk_push(text) : this.reader.bytes_push(text);
    for (const token of tokens) {
      if (token.kind === 'text') this.words_take(token.text, columns);
      else if (token.kind === 'cursorSave') this.saved = { ...this.place };
      // A terminal keeps the saved place after a restore: a second restore with no new save returns there again.
      else if (token.kind === 'cursorRestore' && this.saved !== null) this.place = { ...this.saved };
    }
    return this.place.row - before;
  }

  /**
   * Moves the cursor over words.
   *
   * @param text - The words, newlines and carriage returns included.
   * @param columns - The terminal's width.
   */
  private words_take(text: string, columns: number): void {
    for (const char of text) {
      if (char === '\n') {
        this.place = { row: this.place.row + 1, column: 0 };
      } else if (char === '\r') {
        this.place.column = 0;
      } else if (this.place.column >= columns) {
        this.place = { row: this.place.row + 1, column: 1 };
      } else {
        this.place.column += 1;
      }
    }
  }

  /** Rows scrolled since the counter started, or was last reset. */
  public rows_get(): number {
    return this.place.row;
  }

  /** The column the cursor stands in on the current row; the width itself while a wrap is pending. */
  public column_get(): number {
    return this.place.column;
  }

  /** Starts the count over, at column zero, with nothing held of a sequence. */
  public reset(): void {
    this.place = { row: 0, column: 0 };
    this.saved = null;
    this.reader.state_reset();
  }
}

/** A write's completion callback, as the stream API passes it. */
type WriteCallback = (error?: Error | null) => void;

/** What hooking needs of the stream: a write to wrap and a width. */
export interface RowStream extends RowTerminal {
  write(chunk: string | Uint8Array, callback?: WriteCallback): boolean;
  write(chunk: string | Uint8Array, encoding?: BufferEncoding, callback?: WriteCallback): boolean;
}

/** A stream hooked to a counter, with a way past the hook. */
export interface StreamRows {
  counter: RowCounter;
  /** Writes without counting, for a write the counter must not see. */
  write_raw: (text: string) => void;
  /** Unhooks the stream. */
  stop: () => void;
}

/**
 * Hooks a stream's write so every write is counted before it lands.
 *
 * @param stream - The stream; `process.stdout` in a running shell.
 * @param counter - The counter to feed; a fresh one by default. Several
 *   streams sharing one terminal share one counter.
 * @returns The counter, a raw writer past the hook, and a stop.
 */
export function streamRows_track(stream: RowStream, counter: RowCounter = new RowCounter(stream)): StreamRows {
  const original: RowStream['write'] = stream.write;
  const counting = (
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | WriteCallback,
    callback?: WriteCallback,
  ): boolean => {
    const encoding: BufferEncoding | undefined = typeof encodingOrCallback === 'string' ? encodingOrCallback : undefined;
    // Counted as the bytes the stream is handed, as Node encodes this one write: a surrogate half written alone
    // reaches the terminal as U+FFFD, and a character the terminal will draw is the one these bytes make.
    counter.count(typeof chunk === 'string' ? Buffer.from(chunk, encoding ?? 'utf8') : chunk);
    const done: WriteCallback | undefined = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
    return original.call(stream, chunk, encoding, done);
  };
  stream.write = counting;
  return {
    counter,
    write_raw: (text: string): void => { original.call(stream, text, undefined, undefined); },
    stop: (): void => {
      if (stream.write === counting) stream.write = original;
    },
  };
}

/**
 * The one row tracker over `process.stdout`, shared by everything that
 * scrolls the boot screen — the brain animation and the boot readout —
 * so they agree on how far the screen has moved and neither installs a
 * second `write` hook that would double-count the other.
 */
let sharedStdout: StreamRows | null = null;

/**
 * Ensures the shared `process.stdout` tracker is installed, and returns it.
 *
 * Idempotent: the first caller installs it, the rest get the same one.
 *
 * @returns The shared tracker.
 */
export function stdoutRows_ensure(): StreamRows {
  if (sharedStdout === null) sharedStdout = streamRows_track(process.stdout);
  return sharedStdout;
}

/**
 * The shared `process.stdout` tracker, if one is installed.
 *
 * @returns The tracker, or null when nothing is tracking stdout.
 */
export function stdoutRows_current(): StreamRows | null {
  return sharedStdout;
}

/** Uninstalls the shared `process.stdout` tracker, if one is installed. */
export function stdoutRows_release(): void {
  if (sharedStdout !== null) {
    sharedStdout.stop();
    sharedStdout = null;
  }
}
