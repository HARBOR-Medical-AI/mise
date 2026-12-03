/**
 * @file The escape grammar: what it reads each class of sequence as, that a
 * text read in any cut reads the same as whole (strings at UTF-16
 * boundaries, bytes at byte boundaries), that its words never hold a
 * control, that its memory stays bounded however long a sequence runs, and
 * that it strips at least what each pattern it replaced stripped.
 *
 * @module
 */
import { describe, it, expect, jest } from '@jest/globals';
import {
  ANSI_PAYLOAD_KEPT_BYTES,
  AnsiPlainStream,
  AnsiTokenizer,
  ansiTokens_merge,
  ansi_present,
  ansi_strip,
  ansi_tokenize,
  ansi_width,
  byteChunkings_list,
  random_make,
  textChunkings_list,
  type AnsiToken,
} from '../src/ansi/ansi';

const ESC: string = '\u001b';

// The property and flood cases read megabytes a code unit at a time; under coverage they take seconds.
jest.setTimeout(60_000);

/**
 * A text's tokens read through the given chunks.
 *
 * @param chunks - The chunks.
 * @returns The tokens, merged.
 */
function streamed_tokens(chunks: ReadonlyArray<string>): AnsiToken[] {
  const reader: AnsiTokenizer = new AnsiTokenizer();
  const tokens: AnsiToken[] = [];
  for (const chunk of chunks) tokens.push(...reader.chunk_push(chunk));
  tokens.push(...reader.stream_end());
  return ansiTokens_merge(tokens);
}

/**
 * A text's tokens read through the given byte chunks.
 *
 * @param chunks - The chunks.
 * @returns The tokens, merged.
 */
function streamedBytes_tokens(chunks: ReadonlyArray<Uint8Array>): AnsiToken[] {
  const reader: AnsiTokenizer = new AnsiTokenizer();
  const tokens: AnsiToken[] = [];
  for (const chunk of chunks) tokens.push(...reader.bytes_push(chunk));
  tokens.push(...reader.stream_end());
  return ansiTokens_merge(tokens);
}

/** What the property test's texts are made of: weighted to what makes sequences start, run and end. */
const ALPHABET: string[] = [
  ESC, ESC, ESC, ESC, '[', '[', ']', 'P', 'X', '^', '_', '\\', '\u0007', '\u0090', '\u009b', '\u009c', '\u009d', '\u0018', '\u001a',
  '0', '1', '2', '3', '8', ';', ';', ':', '?', '>', ' ', '#', '(', '7', 'm', 'm', 'K', 'A', 's', 'u', 'B', 'a', 'z', '~',
  '\n', '\r', '\t', 'é', '漢', '\u{1F600}', '\u007f',
];

/**
 * A random text from the alphabet.
 *
 * @param random - The generator.
 * @param longest - The most picks.
 * @returns The text.
 */
function text_random(random: () => number, longest: number): string {
  const length: number = Math.floor(random() * (longest + 1));
  let text: string = '';
  for (let index: number = 0; index < length; index += 1) text += ALPHABET[Math.floor(random() * ALPHABET.length)] as string;
  return text;
}

describe('the grammar, class by class', () => {
  const cases: Array<[string, string, AnsiToken[]]> = [
    ['SGR', `${ESC}[1;32mok`, [{ kind: 'sgr', params: [1, 32], raw: `${ESC}[1;32m` }, { kind: 'text', text: 'ok' }]],
    ['SGR reset, empty', `${ESC}[m`, [{ kind: 'sgr', params: [0], raw: `${ESC}[m` }]],
    ['SGR 256 and colon truecolour', `${ESC}[38;5;196m${ESC}[38:2::1:2:3m`, [{ kind: 'sgr', params: [38, 5, 196], raw: `${ESC}[38;5;196m` }, { kind: 'sgr', params: [38, 2, 0, 1, 2, 3], raw: `${ESC}[38:2::1:2:3m` }]],
    ['C1 CSI SGR', '\u009b31mx', [{ kind: 'sgr', params: [31], raw: '\u009b31m' }, { kind: 'text', text: 'x' }]],
    ['private CSI is not SGR', `${ESC}[>4;2m`, [{ kind: 'control', family: 'csi', final: 'm', params: '>4;2', payload: '', truncated: false, terminated: true }]],
    ['erase', `${ESC}[2K`, [{ kind: 'control', family: 'csi', final: 'K', params: '2', payload: '', truncated: false, terminated: true }]],
    ['cursor hide', `${ESC}[?25l`, [{ kind: 'control', family: 'csi', final: 'l', params: '?25', payload: '', truncated: false, terminated: true }]],
    ['CSI intermediate', `${ESC}[2 q`, [{ kind: 'control', family: 'csi', final: 'q', params: '2 ', payload: '', truncated: false, terminated: true }]],
    ['save and restore, both spellings', `${ESC}7${ESC}[s${ESC}8${ESC}[u`, [{ kind: 'cursorSave' }, { kind: 'cursorSave' }, { kind: 'cursorRestore' }, { kind: 'cursorRestore' }]],
    ['CSI u with parameters is not a restore', `${ESC}[1u`, [{ kind: 'control', family: 'csi', final: 'u', params: '1', payload: '', truncated: false, terminated: true }]],
    ['OSC to BEL', `${ESC}]0;title\u0007x`, [{ kind: 'control', family: 'osc', final: '', params: '', payload: '0;title', truncated: false, terminated: true }, { kind: 'text', text: 'x' }]],
    ['OSC 8 to ESC \\', `${ESC}]8;;https://x${ESC}\\link`, [{ kind: 'control', family: 'osc', final: '', params: '', payload: '8;;https://x', truncated: false, terminated: true }, { kind: 'text', text: 'link' }]],
    ['C1 OSC to C1 ST', '\u009d2;t\u009cx', [{ kind: 'control', family: 'osc', final: '', params: '', payload: '2;t', truncated: false, terminated: true }, { kind: 'text', text: 'x' }]],
    ['DCS sixel to ST; BEL is payload', `${ESC}Pq#0\u0007~-${ESC}\\`, [{ kind: 'control', family: 'dcs', final: '', params: '', payload: 'q#0\u0007~-', truncated: false, terminated: true }]],
    ['SOS, PM, APC', `${ESC}Xa${ESC}\\${ESC}^b${ESC}\\${ESC}_c\u009c`, [
      { kind: 'control', family: 'sos', final: '', params: '', payload: 'a', truncated: false, terminated: true },
      { kind: 'control', family: 'pm', final: '', params: '', payload: 'b', truncated: false, terminated: true },
      { kind: 'control', family: 'apc', final: '', params: '', payload: 'c', truncated: false, terminated: true },
    ]],
    ['a newline inside a payload is payload', `${ESC}]0;a\nb\u0007`, [{ kind: 'control', family: 'osc', final: '', params: '', payload: '0;a\nb', truncated: false, terminated: true }]],
    ['nF charset', `${ESC}(Bx`, [{ kind: 'control', family: 'nf', final: 'B', params: '(', payload: '', truncated: false, terminated: true }, { kind: 'text', text: 'x' }]],
    ['two-byte Fe/Fs', `${ESC}M${ESC}c`, [{ kind: 'control', family: 'esc', final: 'M', params: '', payload: '', truncated: false, terminated: true }, { kind: 'control', family: 'esc', final: 'c', params: '', payload: '', truncated: false, terminated: true }]],
    ['lone C1', 'a\u0085b', [{ kind: 'text', text: 'a' }, { kind: 'control', family: 'c1', final: '\u0085', params: '', payload: '', truncated: false, terminated: true }, { kind: 'text', text: 'b' }]],
    ['CAN aborts a CSI', `${ESC}[31\u0018x`, [{ kind: 'text', text: 'x' }]],
    ['C0 inside a CSI is executed, the CSI goes on', `${ESC}[3\n1mx`, [{ kind: 'text', text: '\n' }, { kind: 'sgr', params: [31], raw: `${ESC}[31m` }, { kind: 'text', text: 'x' }]],
    ['ESC inside a CSI opens the next', `${ESC}[3${ESC}[1mx`, [{ kind: 'sgr', params: [1], raw: `${ESC}[1m` }, { kind: 'text', text: 'x' }]],
    ['an ESC that is not ST ends a string and opens the next', `${ESC}]0;t${ESC}[1mx`, [
      { kind: 'control', family: 'osc', final: '', params: '', payload: '0;t', truncated: false, terminated: false },
      { kind: 'sgr', params: [1], raw: `${ESC}[1m` }, { kind: 'text', text: 'x' },
    ]],
    ['a DCS closed by C1 ST cannot swallow what follows (Codex r2 #5)', `${ESC}Pq\u009cREPORT${ESC}]0;t${ESC}\\END`, [
      { kind: 'control', family: 'dcs', final: '', params: '', payload: 'q', truncated: false, terminated: true },
      { kind: 'text', text: 'REPORT' },
      { kind: 'control', family: 'osc', final: '', params: '', payload: '0;t', truncated: false, terminated: true },
      { kind: 'text', text: 'END' },
    ]],
    ['a non-sequence code point after ESC is read afresh', `${ESC}éx`, [{ kind: 'text', text: 'éx' }]],
    ['unfinished at the end is control, unterminated', `ok${ESC}[3`, [{ kind: 'text', text: 'ok' }, { kind: 'control', family: 'csi', final: '', params: '3', payload: '', truncated: false, terminated: false }]],
    ['ESC alone at the end', `ok${ESC}`, [{ kind: 'text', text: 'ok' }, { kind: 'control', family: 'esc', final: '', params: '', payload: '', truncated: false, terminated: false }]],
    ['plain text and a bare bracket are words', 'a [1m] b', [{ kind: 'text', text: 'a [1m] b' }]],
  ];
  it.each(cases)('%s', (_name: string, text: string, tokens: AnsiToken[]) => {
    expect(ansi_tokenize(text)).toEqual(tokens);
  });

  it('strips, measures and detects through the same reading', () => {
    expect(ansi_strip(`${ESC}[1;32mfeed_21${ESC}[0m ${ESC}]8;;https://x\u0007link${ESC}]8;;\u0007`)).toBe('feed_21 link');
    expect(ansi_width(`${ESC}[31mred${ESC}[0m`)).toBe(3);
    expect(ansi_present(`${ESC}[1mx`)).toBe(true);
    expect(ansi_present('[1mx')).toBe(false);
  });
});

describe('any cut reads as the whole (property)', () => {
  it('strings cut at UTF-16 boundaries: the same tokens, the same words', () => {
    const random: () => number = random_make(20261202);
    for (let round: number = 0; round < 1500; round += 1) {
      const text: string = text_random(random, 60);
      const whole: AnsiToken[] = ansi_tokenize(text);
      const words: string = ansi_strip(text);
      for (const chunks of textChunkings_list(text, round)) {
        expect(streamed_tokens(chunks)).toEqual(whole);
        const plain: AnsiPlainStream = new AnsiPlainStream();
        expect(chunks.map((chunk: string): string => plain.chunk_push(chunk)).join('') + plain.stream_end()).toBe(words);
      }
    }
  });

  it('bytes cut at byte boundaries, characters split across writes: the same tokens', () => {
    const random: () => number = random_make(4242);
    const encoder: TextEncoder = new TextEncoder();
    for (let round: number = 0; round < 800; round += 1) {
      const text: string = text_random(random, 50);
      const bytes: Uint8Array = encoder.encode(text);
      const whole: AnsiToken[] = ansi_tokenize(new TextDecoder().decode(bytes));
      for (const chunks of byteChunkings_list(bytes, round)) expect(streamedBytes_tokens(chunks)).toEqual(whole);
    }
  });

  it('long texts with long string controls, cut randomly', () => {
    const random: () => number = random_make(7);
    for (let round: number = 0; round < 60; round += 1) {
      const text: string = `${text_random(random, 40)}${ESC}P${'q#0~'.repeat(1500)}${text_random(random, 40)}${ESC}\\tail${text_random(random, 40)}`;
      const whole: AnsiToken[] = ansi_tokenize(text);
      for (const chunks of textChunkings_list(text, round).slice(-5)) expect(streamed_tokens(chunks)).toEqual(whole);
    }
  });
});

describe('words never hold a control', () => {
  it('no ESC and no C1 in what is stripped, and stripping twice changes nothing', () => {
    const random: () => number = random_make(99);
    for (let round: number = 0; round < 5000; round += 1) {
      const text: string = text_random(random, 80);
      const words: string = ansi_strip(text);
      expect(/[\u001b\u0080-\u009f]/.test(words)).toBe(false);
      expect(ansi_strip(words)).toBe(words);
    }
  });
});

describe('memory is bounded however long a sequence runs', () => {
  const bound: number = ANSI_PAYLOAD_KEPT_BYTES + 64 + 16 + 2;

  it.each([
    ['a DCS sixel', `${ESC}Pq`, `${ESC}\\`],
    ['an OSC', `${ESC}]0;`, '\u0007'],
    ['a CSI parameter run', `${ESC}[`, 'm'],
  ])('%s of 10 MB in 64 KiB chunks is dropped whole, and the words after it come through', (_name: string, open: string, close: string) => {
    const reader: AnsiTokenizer = new AnsiTokenizer();
    const body: string = (open.endsWith('[') ? '1;' : 'q#0~').repeat(16 * 1024);
    let words: string = '';
    let held: number = 0;
    const take = (tokens: AnsiToken[]): void => {
      for (const token of tokens) if (token.kind === 'text') words += token.text;
      held = Math.max(held, reader.heldSize_get());
    };
    take(reader.chunk_push(`before${open}`));
    for (let sent: number = 0; sent < 10 * 1024 * 1024; sent += body.length) take(reader.chunk_push(body));
    take(reader.chunk_push(`${close}OK`));
    take(reader.stream_end());
    expect(words).toBe('beforeOK');
    expect(held).toBeLessThanOrEqual(bound);
  });

  it('a 1 MB sixel fed a code unit at a time stays bounded and is cut at the same byte', () => {
    const reader: AnsiTokenizer = new AnsiTokenizer();
    const text: string = `${ESC}Pq${'é~'.repeat(512 * 1024)}${ESC}\\OK`;
    const tokens: AnsiToken[] = [];
    let held: number = 0;
    for (const unit of text) {
      tokens.push(...reader.chunk_push(unit));
      held = Math.max(held, reader.heldSize_get());
    }
    tokens.push(...reader.stream_end());
    expect(held).toBeLessThanOrEqual(bound);
    expect(ansiTokens_merge(tokens)).toEqual(ansi_tokenize(text));
    const dcs: AnsiToken | undefined = tokens[0];
    expect(dcs?.kind === 'control' && dcs.truncated && new TextEncoder().encode(dcs.payload).length <= ANSI_PAYLOAD_KEPT_BYTES).toBe(true);
    expect(ansi_strip(text)).toBe('OK');
  });
});

describe('it strips at least what each pattern it replaced stripped (differential)', () => {
  // The patterns the grammar replaced, kept here as the measure.
  const replaced: RegExp[] = [
    /\x1b\[[0-9;]*m/g,
    /\x1b\[[0-9;?]*[a-zA-Z]/g,
    /\x1b\[[0-9;:]*[A-Za-z]/g,
    /\x1b\[[0-9;]*[A-Za-z]/g,
    /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g,
    /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g,
  ];
  const corpus: string[] = [
    `${ESC}[32mok${ESC}[0m`, `${ESC}[38;5;196mx${ESC}[39m`, `${ESC}[38;2;1;2;3mx`, `${ESC}[38:2::1:2:3mx`,
    `${ESC}[2K${ESC}[1A${ESC}[?25lspin${ESC}[?25h`, `${ESC}[2 qx`, `${ESC}]8;;https://x${ESC}\\link${ESC}]8;;${ESC}\\`,
    `${ESC}]0;title\u0007t`, `${ESC}]2;t${ESC}\\t`, `${ESC}(B${ESC}#8x`, `${ESC}7${ESC}M${ESC}c${ESC}8x`, '\u009b31mx',
    'plain [1m] text', 'a [ bracket', `ends${ESC}`, `ends${ESC}[`, `${ESC}Pq#0;2;0;0;0~${ESC}\\after`,
  ];
  it.each(corpus)('%j', (text: string) => {
    const words: string = ansi_strip(text);
    for (const pattern of replaced) {
      const old: string = text.replace(pattern, '');
      // Everything the old pattern kept that the grammar kept is in the same order; the grammar keeps no more.
      expect(old.length).toBeGreaterThanOrEqual(words.length);
      expect(old.includes(words) || subsequence_is(words, old)).toBe(true);
    }
    if (!/[\u001b\u009b]/.test(text)) expect(words).toBe(text);
  });
});

/**
 * Whether one text is a subsequence of another.
 *
 * @param inner - The shorter.
 * @param outer - The longer.
 * @returns True when every character of inner appears in outer in order.
 */
function subsequence_is(inner: string, outer: string): boolean {
  let at: number = 0;
  for (const char of outer) if (char === inner[at]) at += 1;
  return at === inner.length;
}
