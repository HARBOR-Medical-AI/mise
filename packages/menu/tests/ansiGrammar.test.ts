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
    ['SGR', `${ESC}[1;32mok`, [{ kind: 'sgr', params: [[1], [32]], raw: `${ESC}[1;32m` }, { kind: 'text', text: 'ok' }]],
    ['SGR reset, empty', `${ESC}[m`, [{ kind: 'sgr', params: [[null]], raw: `${ESC}[m` }]],
    ['SGR 256 and colon truecolour', `${ESC}[38;5;196m${ESC}[38:2::1:2:3m`, [{ kind: 'sgr', params: [[38], [5], [196]], raw: `${ESC}[38;5;196m` }, { kind: 'sgr', params: [[38, 2, null, 1, 2, 3]], raw: `${ESC}[38:2::1:2:3m` }]],
    ['C1 CSI SGR', '\u009b31mx', [{ kind: 'sgr', params: [[31]], raw: '\u009b31m' }, { kind: 'text', text: 'x' }]],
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
    ['C0 inside a CSI is executed, the CSI goes on', `${ESC}[3\n1mx`, [{ kind: 'text', text: '\n' }, { kind: 'sgr', params: [[31]], raw: `${ESC}[31m` }, { kind: 'text', text: 'x' }]],
    ['ESC inside a CSI opens the next', `${ESC}[3${ESC}[1mx`, [{ kind: 'sgr', params: [[1]], raw: `${ESC}[1m` }, { kind: 'text', text: 'x' }]],
    ['an ESC that is not ST ends a string and opens the next', `${ESC}]0;t${ESC}[1mx`, [
      { kind: 'control', family: 'osc', final: '', params: '', payload: '0;t', truncated: false, terminated: false },
      { kind: 'sgr', params: [[1]], raw: `${ESC}[1m` }, { kind: 'text', text: 'x' },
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

/** Words, each standing for itself in what is stripped: astral, combining, wide, a BOM, controls a reader keeps. */
const WORDS: string[] = ['plain ', 'é', '😀', '👩‍💻', '漢字', '\n', '\r', 'a\tb', '[1m]', '\ufeff', 'x\u0007', '~'];

/** Whole sequences, each standing for nothing in what is stripped, read class by class in the corpus above. */
const CONTROLS: string[] = [
  `${ESC}[1;32m`, `${ESC}[38:2::255:0:0m`, `${ESC}[48;2;1;2;3m`, `${ESC}[2K`, `${ESC}[?25l`, `${ESC}[2 q`, '\u009b31m',
  `${ESC}]8;;https://x/😀${ESC}\\`, `${ESC}]0;t\u0007`, '\u009d2;t😀\u009c', `${ESC}Pq#0~😀${ESC}\\`, `${ESC}Xs${ESC}\\`,
  `${ESC}^p\u009c`, `${ESC}_a${ESC}\\`, `${ESC}(B`, `${ESC}#8`, `${ESC}7`, `${ESC}8`, `${ESC}M`, `${ESC}[3\u0018`, '\u0085',
];

/**
 * A text made of known words and whole sequences, with the words a reader must see in it: an oracle that
 * is not the grammar.
 *
 * @param random - The generator.
 * @returns The text and its words.
 */
function text_compose(random: () => number): { text: string; words: string; byteWords: string } {
  let text: string = '';
  let words: string = '';
  // As UTF-8 bytes a lone half is U+FFFD: the words the same text says once it is encoded.
  let byteWords: string = '';
  const parts: number = Math.floor(random() * 14);
  for (let part: number = 0; part < parts; part += 1) {
    const draw: number = random();
    if (draw < 0.1) {
      // A pair a sequence stands between: the words hold the character whole.
      text += random() < 0.5 ? `\ud83d${ESC}[31m\ude00` : `\ud83d${ESC}]0;t\u0007\ude00`;
      words += '😀';
      byteWords += '\ufffd\ufffd';
    } else if (draw < 0.55) {
      const word: string = WORDS[Math.floor(random() * WORDS.length)] as string;
      text += word;
      words += word;
      byteWords += word;
    } else {
      text += CONTROLS[Math.floor(random() * CONTROLS.length)] as string;
    }
  }
  return { text, words, byteWords };
}

describe('any cut reads as the literal words (independent oracle)', () => {
  it('strings cut at UTF-16 boundaries, a surrogate pair split between its halves included', () => {
    const random: () => number = random_make(31);
    for (let round: number = 0; round < 400; round += 1) {
      const { text, words } = text_compose(random);
      expect(ansi_strip(text)).toBe(words);
      for (const chunks of textChunkings_list(text, round)) {
        const plain: AnsiPlainStream = new AnsiPlainStream();
        const said: string[] = chunks.map((chunk: string): string => plain.chunk_push(chunk));
        said.push(plain.stream_end());
        expect(said.join('')).toBe(words);
        // No piece handed over ends between the halves of a pair: each one encodes as the words do.
        expect(said.map((piece: string): string => Buffer.from(piece, 'utf-8').toString('utf-8')).join('')).toBe(words);
      }
    }
  });

  it('bytes cut at byte boundaries, a character split across writes, a leading BOM kept', () => {
    const random: () => number = random_make(32);
    const encoder: TextEncoder = new TextEncoder();
    for (let round: number = 0; round < 300; round += 1) {
      const { text, byteWords } = text_compose(random);
      for (const chunks of byteChunkings_list(encoder.encode(`\ufeff${text}`), round)) {
        const plain: AnsiPlainStream = new AnsiPlainStream();
        expect(chunks.map((chunk: Uint8Array): string => plain.bytes_push(chunk)).join('') + plain.stream_end()).toBe(`\ufeff${byteWords}`);
      }
    }
  });

  it('a BOM opens a byte stream as a character, as the string face reads it', () => {
    const plain: AnsiPlainStream = new AnsiPlainStream();
    expect(plain.bytes_push(new TextEncoder().encode('\ufeffHello')) + plain.stream_end()).toBe('\ufeffHello');
  });

  it('a chunk ending between a pair\'s halves hands the pair over whole with the next', () => {
    const reader: AnsiTokenizer = new AnsiTokenizer();
    expect(reader.chunk_push('a\ud83d')).toEqual([{ kind: 'text', text: 'a' }]);
    expect(reader.heldText_peek()).toBe('\ud83d');
    expect(reader.chunk_push('\ude00b')).toEqual([{ kind: 'text', text: '😀b' }]);
    expect(reader.chunk_push('\ud83d')).toEqual([]);
    expect(reader.stream_end()).toEqual([{ kind: 'text', text: '\ud83d' }]);
  });
});

describe('a payload is counted in the UTF-8 bytes of whole code points', () => {
  it('4094 ASCII and an emoji fill 4098 bytes: the emoji is left out whole, never half', () => {
    const tokens: AnsiToken[] = ansi_tokenize(`${ESC}]${'a'.repeat(4094)}😀${ESC}\\`);
    const osc: AnsiToken | undefined = tokens[0];
    expect(osc?.kind === 'control' ? [osc.payload.length, osc.truncated] : null).toEqual([4094, true]);
  });

  it('4092 ASCII and an emoji fill exactly 4096 bytes, kept; cut between its halves, still kept whole', () => {
    const text: string = `${ESC}]${'a'.repeat(4092)}😀${ESC}\\`;
    for (const chunks of [[text], [text.slice(0, 4095), text.slice(4095)]]) {
      const reader: AnsiTokenizer = new AnsiTokenizer();
      const tokens: AnsiToken[] = [...chunks.flatMap((chunk: string): AnsiToken[] => reader.chunk_push(chunk)), ...reader.stream_end()];
      const osc: AnsiToken | undefined = tokens[0];
      expect(osc?.kind === 'control' ? [Buffer.byteLength(osc.payload), osc.payload.endsWith('😀'), osc.truncated] : null).toEqual([4096, true, false]);
    }
  });

  it('a lone surrogate half in a payload is kept as U+FFFD, never as a dangling half', () => {
    const osc: AnsiToken | undefined = ansi_tokenize(`${ESC}]a\ud83db\ude00${ESC}\\`)[0];
    expect(osc?.kind === 'control' ? osc.payload : null).toBe('a\ufffdb\ufffd');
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
      // The text the bytes encode, not a decoder's reading of them: a decoder that drops a leading U+FEFF is not the oracle.
      const whole: AnsiToken[] = ansi_tokenize(text);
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
