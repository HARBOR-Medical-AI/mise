/**
 * @file The terminal escape grammar: one ECMA-48 state machine, read whole or
 * as a stream, for every surface and engine that needs to know what in a
 * text is words and what is control.
 *
 * The machine follows the DEC/vt100.net parser, reduced to what a reader of
 * output needs. It recognises CSI (`ESC [` and the one-code-point C1 U+009B,
 * with private, parameter and intermediate bytes), the string controls OSC
 * (`ESC ]`, U+009D), DCS (`ESC P`, U+0090), SOS (`ESC X`, U+0098), PM
 * (`ESC ^`, U+009E) and APC (`ESC _`, U+009F), each ended by ST in both
 * spellings (`ESC \`, U+009C) and OSC also by BEL; nF escapes (`ESC ( B`,
 * `ESC # 8`); and the two-byte Fp, Fe and Fs escapes (`ESC 7`, `ESC M`,
 * `ESC c`). CAN and SUB abort a sequence; an ESC aborts it and opens the
 * next; another C0 inside an escape or CSI is executed, i.e. it is text, and
 * the sequence goes on, as xterm does. An ESC that is not followed by `\`
 * ends a string control unterminated and opens the next sequence, so a
 * string closed in one spelling can never swallow the words after it.
 *
 * Memory is bounded whatever the input: a string control keeps the first
 * {@link ANSI_PAYLOAD_KEPT_BYTES} UTF-8 bytes of its payload and discards the
 * rest (a sixel of any size is dropped whole, never let through), and a CSI
 * keeps {@link ANSI_PARAMETERS_KEPT} parameter code units before it is read
 * to its final byte and dropped. At the end of input an unfinished sequence
 * is control, never text: it is discarded and reported as unterminated.
 *
 * Text tokens never contain ESC or a C1 code point (U+0080–U+009F).
 *
 * Key components:
 * - AnsiToken: what the machine reads a text as (text, SGR, cursor save and restore, other control).
 * - AnsiTokenizer: the streaming face; chunks in, tokens out, the same tokens however the text is cut.
 * - AnsiPlainStream: the streaming face for a reader that wants the words alone.
 * - ansi_tokenize, ansi_strip, ansi_width, ansi_present: the whole-string face.
 * - textChunkings_list, byteChunkings_list: the cuts a consumer's own tests stream through.
 *
 * Typical usage:
 * ```ts
 * ansi_strip('\x1b[1;32mfeed_21\x1b[0m'); // 'feed_21'
 * const log: AnsiPlainStream = new AnsiPlainStream();
 * const words: string = log.chunk_push(chunk) + log.stream_end();
 * ```
 *
 * Dependencies: none; strings in, strings out (TextDecoder for byte input).
 *
 * @module
 */

/** The family of a control that is neither SGR nor a cursor save or restore. */
export type AnsiControlFamily = 'csi' | 'esc' | 'nf' | 'osc' | 'dcs' | 'sos' | 'pm' | 'apc' | 'c1';

/**
 * One piece of a terminal text, as the grammar reads it.
 *
 * @example
 * ```ts
 * const tokens: AnsiToken[] = ansi_tokenize('\x1b[31mred');
 * // [{ kind: 'sgr', params: [31], raw: '\x1b[31m' }, { kind: 'text', text: 'red' }]
 * ```
 */
export type AnsiToken = AnsiTextToken | AnsiSgrToken | AnsiCursorToken | AnsiControlToken;

/**
 * Words a reader sees, C0 controls (newline, carriage return, BEL, tab) included.
 *
 * @example
 * ```ts
 * const token: AnsiTextToken = { kind: 'text', text: 'ok\n' };
 * ```
 */
export interface AnsiTextToken {
  /** What it is. */
  readonly kind: 'text';
  /** The words. */
  readonly text: string;
}

/**
 * Select Graphic Rendition: a colour or attribute change.
 *
 * @example
 * ```ts
 * const token: AnsiSgrToken = { kind: 'sgr', params: [[38, 2, null, 255, 0, 0]], raw: '\x1b[38:2::255:0:0m' };
 * ```
 */
export interface AnsiSgrToken {
  /** What it is. */
  readonly kind: 'sgr';
  /**
   * Its parameters as written: one entry per `;`-separated parameter, each the
   * list of its `:`-separated subparameters (`38:2::255:0:0` is one entry of
   * six, its colour space empty), an empty one null. `ESC [ m` is `[[null]]`.
   */
  readonly params: ReadonlyArray<ReadonlyArray<number | null>>;
  /** The sequence as written, for a reader that passes colour on. */
  readonly raw: string;
}

/**
 * A cursor save (`ESC 7`, `CSI s`) or restore (`ESC 8`, `CSI u`).
 *
 * @example
 * ```ts
 * const token: AnsiCursorToken = { kind: 'cursorSave' };
 * ```
 */
export interface AnsiCursorToken {
  /** Which. */
  readonly kind: 'cursorSave' | 'cursorRestore';
}

/**
 * Any other control: a cursor move, an erase, a mode, a title, a link, an image.
 *
 * @example
 * ```ts
 * const token: AnsiControlToken = { kind: 'control', family: 'osc', final: '', params: '', payload: '0;title', truncated: false, terminated: true };
 * ```
 */
export interface AnsiControlToken {
  /** What it is. */
  readonly kind: 'control';
  /** Its family. */
  readonly family: AnsiControlFamily;
  /** Its final code point (a CSI's or an escape's), or the C1 itself; empty for a string control. */
  readonly final: string;
  /** A CSI's parameter and intermediate code units, or an nF escape's intermediates. */
  readonly params: string;
  /** A string control's payload, at most {@link ANSI_PAYLOAD_KEPT_BYTES} UTF-8 bytes of it. */
  readonly payload: string;
  /** Whether more payload or parameters came than were kept. */
  readonly truncated: boolean;
  /** False for a sequence the input ended in, or a string another sequence cut off. */
  readonly terminated: boolean;
}

/** The UTF-8 bytes of a string control's payload kept; the rest is counted out and dropped. */
export const ANSI_PAYLOAD_KEPT_BYTES: number = 4096;

/** The parameter code units of a CSI kept; past them the CSI is read to its end and dropped. */
export const ANSI_PARAMETERS_KEPT: number = 64;

/** The intermediate code units of a CSI or nF escape kept. */
const INTERMEDIATES_KEPT: number = 16;

const ESC: number = 0x1b;
const BEL: number = 0x07;
const CAN: number = 0x18;
const SUB: number = 0x1a;
const DEL: number = 0x7f;
const ST_C1: number = 0x9c;

/** Where the machine stands between two code units. */
type GrammarState = 'ground' | 'escape' | 'escInter' | 'csi' | 'string' | 'stringEsc';

/** The string control each opener begins, ESC-prefixed (by its second code unit) or C1. */
const STRING_OPENERS: ReadonlyMap<number, AnsiControlFamily> = new Map<number, AnsiControlFamily>([
  [0x5d, 'osc'], [0x50, 'dcs'], [0x58, 'sos'], [0x5e, 'pm'], [0x5f, 'apc'],
  [0x9d, 'osc'], [0x90, 'dcs'], [0x98, 'sos'], [0x9e, 'pm'], [0x9f, 'apc'],
]);

/** The next code unit that is not plain text in GROUND: ESC or a C1. */
const GROUND_STOP: RegExp = /[\u001b\u0080-\u009f]/g;

/** The next code unit a string control must look at: its ends, its aborts, a C1. */
const STRING_STOP: RegExp = /[\u0007\u0018\u001a\u001b\u0080-\u009f]/g;

/**
 * Whether a code unit is a C0 an escape or CSI executes (as text) without ending.
 *
 * @param code - The code unit.
 * @returns True for 0x00–0x17, 0x19 and 0x1C–0x1F.
 */
function c0_executes(code: number): boolean {
  return code <= 0x1f && code !== ESC && code !== CAN && code !== SUB;
}

/** What a lone surrogate half stands for in a payload: U+FFFD, as UTF-8 writes it (3 bytes). */
const REPLACEMENT: string = '\ufffd';

/**
 * Whether a code unit is the first half of a surrogate pair.
 *
 * @param code - The code unit.
 * @returns True for 0xD800–0xDBFF.
 */
function high_is(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * Whether a code unit is the second half of a surrogate pair.
 *
 * @param code - The code unit.
 * @returns True for 0xDC00–0xDFFF.
 */
function low_is(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * The UTF-8 bytes a whole code point below U+10000 (not a surrogate) takes.
 *
 * @param code - The code point.
 * @returns 1, 2 or 3.
 */
function utf8Bytes_count(code: number): number {
  if (code < 0x80) return 1;
  return code < 0x800 ? 2 : 3;
}

/**
 * An SGR sequence's parameters, their subparameters kept apart.
 *
 * @param params - The parameter code units (`1;38:2::255:0:0`).
 * @returns One list per `;` parameter, of its `:` subparameters; an empty one is null.
 */
function sgrParams_parse(params: string): Array<Array<number | null>> {
  return params.split(';').map((parameter: string): Array<number | null> =>
    parameter.split(':').map((part: string): number | null => (part === '' ? null : Number(part))));
}

/**
 * The streaming face of the grammar: hands in chunks of one text, takes out
 * its tokens. The tokens of a text are the same however it is cut (adjacent
 * text tokens merged); the machine's own memory is bounded.
 *
 * @example
 * ```ts
 * const reader: AnsiTokenizer = new AnsiTokenizer();
 * reader.chunk_push('\x1b[3');      // []
 * reader.chunk_push('2mOK');        // [{ kind: 'sgr', params: [32], raw: '\x1b[32m' }, { kind: 'text', text: 'OK' }]
 * reader.stream_end();               // []
 * ```
 */
export class AnsiTokenizer {
  private state: GrammarState = 'ground';
  private family: AnsiControlFamily = 'esc';
  private params: string = '';
  private intermediates: string = '';
  private ignoring: boolean = false;
  private payload: string = '';
  private payloadBytes: number = 0;
  /** A payload's high surrogate whose low half has not come yet. */
  private payloadHigh: string = '';
  private truncated: boolean = false;
  private raw: string = '';
  private text: string = '';
  private out: AnsiToken[] = [];
  private decoder: TextDecoder | null = null;

  /**
   * Reads one chunk of text.
   *
   * @param chunk - The chunk.
   * @returns The tokens it completed; a sequence it ends in the middle of is held for the next.
   *
   * @example
   * ```ts
   * reader.chunk_push('\x1b[1mbold');
   * ```
   */
  public chunk_push(chunk: string): AnsiToken[] {
    if (this.decoder !== null) this.units_read(this.decoder.decode());
    this.decoder = null;
    this.units_read(chunk);
    return this.out_take(false);
  }

  /**
   * Reads one chunk of UTF-8 bytes; a character cut across chunks is held whole for the next.
   *
   * @param bytes - The bytes.
   * @returns The tokens they completed.
   *
   * @example
   * ```ts
   * reader.bytes_push(Buffer.from('\x1b[31mred'));
   * ```
   */
  public bytes_push(bytes: Uint8Array): AnsiToken[] {
    // A leading U+FEFF is a character of the text, as the string face reads it, not a mark to drop.
    this.decoder ??= new TextDecoder('utf-8', { ignoreBOM: true });
    this.units_read(this.decoder.decode(bytes, { stream: true }));
    return this.out_take(false);
  }

  /**
   * Ends the text: a sequence still open is discarded, reported as an unterminated control.
   *
   * @returns The last tokens.
   *
   * @example
   * ```ts
   * reader.chunk_push('a\x1b[');
   * reader.stream_end(); // [{ kind: 'control', family: 'csi', ..., terminated: false }]
   * ```
   */
  public stream_end(): AnsiToken[] {
    if (this.decoder !== null) this.units_read(this.decoder.decode());
    this.decoder = null;
    if (this.state === 'string' || this.state === 'stringEsc') this.string_dispatch(false);
    else if (this.state !== 'ground') this.control_emit(this.state === 'escInter' ? 'nf' : this.state === 'csi' ? 'csi' : 'esc', '', this.params + this.intermediates, false);
    this.state = 'ground';
    return this.out_take(true);
  }

  /**
   * Forgets everything held: a new text starts.
   *
   * @example
   * ```ts
   * reader.state_reset();
   * ```
   */
  public state_reset(): void {
    this.state = 'ground';
    this.sequence_clear();
    this.text = '';
    this.out = [];
    this.decoder = null;
  }

  /**
   * How many code units the machine holds for a sequence not yet ended:
   * bounded, however long the sequence runs.
   *
   * @returns The count.
   *
   * @example
   * ```ts
   * reader.heldSize_get(); // 0 between sequences
   * ```
   */
  public heldSize_get(): number {
    return this.params.length + this.intermediates.length + this.payload.length + this.payloadHigh.length + this.raw.length + this.text.length;
  }

  /**
   * The words held back for the next chunk (a high surrogate whose low half
   * has not come), read without taking them: what a snapshot of a stream
   * shows of a text that may go on.
   *
   * @returns The held words, or nothing.
   *
   * @example
   * ```ts
   * reader.chunk_push('a\ud83d'); // [{ kind: 'text', text: 'a' }]
   * reader.heldText_peek();        // '\ud83d'
   * ```
   */
  public heldText_peek(): string {
    return this.text;
  }

  /**
   * Hands over what has been read, the pending words last. A chunk that ends
   * on a high surrogate keeps it back for the next, so a character cut
   * between its halves is handed over whole.
   *
   * @param final - True at the end of the text: nothing is kept back.
   * @returns The tokens.
   */
  private out_take(final: boolean): AnsiToken[] {
    const last: number = this.text.charCodeAt(this.text.length - 1);
    const kept: string = !final && this.text !== '' && high_is(last) ? this.text.slice(-1) : '';
    if (kept !== '') this.text = this.text.slice(0, -1);
    this.text_flush();
    this.text = kept;
    const out: AnsiToken[] = this.out;
    this.out = [];
    return out;
  }

  /** Ends the current run of words as a token. */
  private text_flush(): void {
    if (this.text === '') return;
    this.out.push({ kind: 'text', text: this.text });
    this.text = '';
  }

  /**
   * Adds a token after the words before it.
   *
   * @param token - The token.
   */
  private token_emit(token: AnsiToken): void {
    this.text_flush();
    this.out.push(token);
  }

  /**
   * Adds a control token and returns to GROUND.
   *
   * @param family - Its family.
   * @param final - Its final code point.
   * @param params - Its parameters.
   * @param terminated - Whether it ended.
   */
  private control_emit(family: AnsiControlFamily, final: string, params: string, terminated: boolean): void {
    this.token_emit({ kind: 'control', family, final, params, payload: '', truncated: this.ignoring, terminated });
    this.state = 'ground';
    this.sequence_clear();
  }

  /** Forgets the sequence being read. */
  private sequence_clear(): void {
    this.params = '';
    this.intermediates = '';
    this.ignoring = false;
    this.payload = '';
    this.payloadBytes = 0;
    this.payloadHigh = '';
    this.truncated = false;
    this.raw = '';
  }

  /**
   * Opens a sequence from GROUND or from an ESC.
   *
   * @param state - The state it opens.
   * @param raw - What it has read so far.
   */
  private sequence_open(state: GrammarState, raw: string): void {
    this.sequence_clear();
    this.state = state;
    this.raw = raw;
  }

  /**
   * Reads code units, a run of plain text at a time.
   *
   * @param units - The code units.
   */
  private units_read(units: string): void {
    let at: number = 0;
    while (at < units.length) {
      if (this.state === 'ground') {
        GROUND_STOP.lastIndex = at;
        const stop: RegExpExecArray | null = GROUND_STOP.exec(units);
        const end: number = stop === null ? units.length : stop.index;
        this.text += units.slice(at, end);
        if (stop === null) return;
        this.ground_take(units.charCodeAt(end), units[end]);
        at = end + 1;
      } else if (this.state === 'string') {
        at = this.payload_take(units, at);
      } else {
        this.unit_take(units.charCodeAt(at), units[at]);
        at += 1;
      }
    }
  }

  /**
   * Reads ESC or a C1 code point in GROUND.
   *
   * @param code - The code unit.
   * @param unit - It, as a string.
   */
  private ground_take(code: number, unit: string): void {
    if (code === ESC) { this.sequence_open('escape', unit); return; }
    if (code === 0x9b) { this.sequence_open('csi', unit); return; }
    const family: AnsiControlFamily | undefined = STRING_OPENERS.get(code);
    if (family !== undefined) {
      this.sequence_open('string', unit);
      this.family = family;
      return;
    }
    this.control_emit('c1', unit, '', true);
  }

  /**
   * Reads one code unit inside an escape, an nF escape, a CSI, or after an ESC in a string.
   *
   * @param code - The code unit.
   * @param unit - It, as a string.
   */
  private unit_take(code: number, unit: string): void {
    if (this.state === 'stringEsc') { this.stringEsc_take(code, unit); return; }
    if (c0_executes(code)) { this.text += unit; return; }
    if (code === CAN || code === SUB) { this.state = 'ground'; this.sequence_clear(); return; }
    if (code === ESC) { this.sequence_open('escape', unit); return; }
    if (code === DEL) return;
    if (code < 0x20 || code > 0x7e) {
      // Not part of any sequence: the sequence is abandoned and the code unit read afresh.
      this.state = 'ground';
      this.sequence_clear();
      this.units_read(unit);
      return;
    }
    if (this.state === 'escape') this.escape_take(code, unit);
    else if (this.state === 'escInter') this.escInter_take(code, unit);
    else this.csi_take(code, unit);
  }

  /**
   * Reads the code unit after an ESC.
   *
   * @param code - The code unit (0x20–0x7E).
   * @param unit - It, as a string.
   */
  private escape_take(code: number, unit: string): void {
    this.raw += unit;
    if (code === 0x5b) { this.state = 'csi'; return; }
    const family: AnsiControlFamily | undefined = STRING_OPENERS.get(code);
    if (family !== undefined) {
      this.state = 'string';
      this.family = family;
      return;
    }
    if (code <= 0x2f) {
      this.state = 'escInter';
      this.intermediates = unit;
      return;
    }
    if (unit === '7' || unit === '8') {
      this.token_emit({ kind: unit === '7' ? 'cursorSave' : 'cursorRestore' });
      this.state = 'ground';
      this.sequence_clear();
      return;
    }
    this.control_emit('esc', unit, '', true);
  }

  /**
   * Reads a code unit of an nF escape.
   *
   * @param code - The code unit (0x20–0x7E).
   * @param unit - It, as a string.
   */
  private escInter_take(code: number, unit: string): void {
    if (code <= 0x2f) {
      if (this.intermediates.length < INTERMEDIATES_KEPT) this.intermediates += unit;
      else this.ignoring = true;
      return;
    }
    this.control_emit('nf', unit, this.intermediates, true);
  }

  /**
   * Reads a code unit of a CSI.
   *
   * @param code - The code unit (0x20–0x7E).
   * @param unit - It, as a string.
   */
  private csi_take(code: number, unit: string): void {
    if (code >= 0x40) { this.csi_dispatch(unit); return; }
    if (code >= 0x30) {
      if (this.intermediates !== '' || this.params.length >= ANSI_PARAMETERS_KEPT) this.ignoring = true;
      else this.params += unit;
      return;
    }
    if (this.intermediates.length < INTERMEDIATES_KEPT) this.intermediates += unit;
    else this.ignoring = true;
  }

  /**
   * Ends a CSI at its final code point.
   *
   * @param final - The final code point.
   */
  private csi_dispatch(final: string): void {
    const plain: boolean = !this.ignoring && this.intermediates === '' && !/^[<=>?]/.test(this.params);
    if (plain && final === 'm') {
      this.token_emit({ kind: 'sgr', params: sgrParams_parse(this.params), raw: `${this.raw}${this.params}m` });
    } else if (plain && this.params === '' && (final === 's' || final === 'u')) {
      this.token_emit({ kind: final === 's' ? 'cursorSave' : 'cursorRestore' });
    } else {
      this.control_emit('csi', final, this.params + this.intermediates, true);
      return;
    }
    this.state = 'ground';
    this.sequence_clear();
  }

  /**
   * Reads a string control's payload up to the next code unit that may end it.
   *
   * @param units - The code units.
   * @param at - Where to start.
   * @returns Where reading stopped.
   */
  private payload_take(units: string, at: number): number {
    STRING_STOP.lastIndex = at;
    const stop: RegExpExecArray | null = STRING_STOP.exec(units);
    const end: number = stop === null ? units.length : stop.index;
    this.payload_add(units, at, end);
    if (stop === null) return end;
    const code: number = units.charCodeAt(end);
    if ((code === BEL && this.family === 'osc') || code === ST_C1) {
      this.string_dispatch(true);
    } else if (code === ESC) {
      this.state = 'stringEsc';
    } else if (code === CAN || code === SUB) {
      this.state = 'ground';
      this.sequence_clear();
    } else if (code === BEL) {
      this.payload_add(units, end, end + 1);
    } else {
      // Another C1: the string is cut off, and the C1 read afresh.
      this.string_dispatch(false);
      this.units_read(units[end]);
    }
    return end + 1;
  }

  /**
   * Keeps payload code points until the byte bound, counted in the UTF-8
   * bytes each whole code point takes; past it they are only counted out. A
   * surrogate pair cut across chunks is held until its second half comes; a
   * half alone is kept as U+FFFD, so no payload ever holds a dangling half.
   *
   * @param units - The code units.
   * @param from - The first.
   * @param to - One past the last.
   */
  private payload_add(units: string, from: number, to: number): void {
    for (let index: number = from; index < to && !this.truncated; index += 1) {
      const code: number = units.charCodeAt(index);
      const unit: string = units[index];
      if (this.payloadHigh !== '') {
        const high: string = this.payloadHigh;
        this.payloadHigh = '';
        if (low_is(code)) { this.codePoint_keep(high + unit, 4); continue; }
        this.codePoint_keep(REPLACEMENT, 3);
      }
      if (high_is(code)) this.payloadHigh = unit;
      else if (low_is(code)) this.codePoint_keep(REPLACEMENT, 3);
      else this.codePoint_keep(unit, utf8Bytes_count(code));
    }
  }

  /**
   * Keeps one code point of a payload, or marks the payload truncated when it does not fit.
   *
   * @param point - The code point, as UTF-16.
   * @param bytes - The UTF-8 bytes it takes.
   */
  private codePoint_keep(point: string, bytes: number): void {
    if (this.truncated) return;
    if (this.payloadBytes + bytes > ANSI_PAYLOAD_KEPT_BYTES) {
      this.truncated = true;
      return;
    }
    this.payloadBytes += bytes;
    this.payload += point;
  }

  /**
   * Reads the code unit after an ESC inside a string control.
   *
   * @param code - The code unit.
   * @param unit - It, as a string.
   */
  private stringEsc_take(code: number, unit: string): void {
    if (unit === '\\') { this.string_dispatch(true); return; }
    // An ESC that does not make ST ends the string unterminated and opens the next sequence.
    this.string_dispatch(false);
    this.sequence_open('escape', String.fromCharCode(ESC));
    this.unit_take(code, unit);
  }

  /**
   * Ends a string control.
   *
   * @param terminated - Whether ST (or BEL, for OSC) ended it.
   */
  private string_dispatch(terminated: boolean): void {
    if (this.payloadHigh !== '') this.codePoint_keep(REPLACEMENT, 3);
    this.payloadHigh = '';
    this.token_emit({ kind: 'control', family: this.family, final: '', params: '', payload: this.payload, truncated: this.truncated, terminated });
    this.state = 'ground';
    this.sequence_clear();
  }
}
