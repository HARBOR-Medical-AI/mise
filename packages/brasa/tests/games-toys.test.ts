/**
 * @file The text toys on the games shelf: each answers in kind, bounded
 * where the original ran forever, and reads what was piped in.
 */
import { jest, describe, it, expect } from '@jest/globals';
import { ansi_strip, ansi_tokenize, type AnsiToken } from '@fnndsc/menu';
import { cuminMock_install } from './support/cuminMock.js';
import { words_run } from './support/words.js';
cuminMock_install(() => ({
  envelope_ok: (rendered: string, model?: unknown) => ({ status: 'ok', rendered, model }),
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => (renderedErr !== undefined ? { status: 'error', rendered, renderedErr } : { status: 'error', rendered }),
}));
const { text_rev, text_tac, text_rot13, seq_numbers, lines_shuffle, yesCommand, seqCommand, revCommand, tacCommand, shufCommand, rot13Command, YES_DEFAULT } = await import('../src/builtins/games/text.js');
const yes_words = words_run(yesCommand);
const seq_words = words_run(seqCommand);
const rev_words = words_run(revCommand);
const tac_words = words_run(tacCommand);
const shuf_words = words_run(shufCommand);
const rot13_words = words_run(rot13Command);
const { factors_compute, primes_between, dice_roll, calc_evaluate, units_convert, unitsCommand, rollCommand, factorCommand, primesCommand, builtin_calc } = await import('../src/builtins/games/numbers.js');
const units_words = words_run(unitsCommand);
const roll_words = words_run(rollCommand);
const factor_words = words_run(factorCommand);
const primes_words = words_run(primesCommand);
const { cowsay_render, text_wrap, bubble_draw, BRAIN, cowsayCommand } = await import('../src/builtins/games/cowsay.js');
const cowsay_words = words_run(cowsayCommand);
const { figlet_render, FACE_ROWS, figletCommand, bannerCommand } = await import('../src/builtins/games/figlet.js');
const figlet_words = words_run(figletCommand);
const banner_words = words_run(bannerCommand);
const { lolcat_paint, rainbow_rgb, lolcatCommand } = await import('../src/builtins/games/lolcat.js');
const lolcat_words = words_run(lolcatCommand);
const { morse_encode, morse_decode, builtin_morse } = await import('../src/builtins/games/morse.js');
const { stdin_set, stdin_take, text_input } = await import('../src/builtins/games/stdin.js');


describe('piped input', () => {
  it('is taken once, and the arguments stand in for it', () => {
    stdin_set('from the pipe\n');
    expect(text_input(['ignored'])).toBe('from the pipe\n');
    expect(stdin_take()).toBeNull();
    expect(text_input(['a', 'b'])).toBe('a b');
    expect(text_input([])).toBeNull();
  });
});

describe('rev, tac, rot13, seq, shuf, yes', () => {
  it('reverse characters, lines, and letters', () => {
    expect(text_rev('abc\nde')).toBe('cba\ned');
    expect(text_tac('1\n2\n3\n')).toBe('3\n2\n1\n');
    expect(text_rot13('Hello, World!')).toBe('Uryyb, Jbeyq!');
    expect(text_rot13(text_rot13('round trip'))).toBe('round trip');
  });

  it('counts as seq does, and refuses nonsense', () => {
    expect(seq_numbers([3])).toEqual({ numbers: [1, 2, 3] });
    expect(seq_numbers([2, 5])).toEqual({ numbers: [2, 3, 4, 5] });
    expect(seq_numbers([10, -5, 0])).toEqual({ numbers: [10, 5, 0] });
    expect(seq_numbers([0, 0.5, 1])).toEqual({ numbers: [0, 0.5, 1] });
    expect('refusal' in seq_numbers([])).toBe(true);
    expect('refusal' in seq_numbers([1, 0, 5])).toBe(true);
  });

  it('shuffles with a given chance, keeping every line', () => {
    const out: string[] = lines_shuffle(['a', 'b', 'c', 'd'], (): number => 0);
    expect([...out].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('yes is bounded and says so', async () => {
    const out: string = ansi_strip((await yes_words([])).rendered);
    expect(out.split('\n').filter((l: string): boolean => l === 'y').length).toBe(YES_DEFAULT);
    expect(out).toContain('of forever');
    const three: string = ansi_strip((await yes_words(['no', '-n', '3'])).rendered);
    expect(three.startsWith('no\nno\nno\n')).toBe(true);
    expect((await yes_words(['-n', 'x'])).status).toBe('error');
  });

  it('reads the pipe before its arguments', async () => {
    stdin_set('piped\n');
    expect((await rev_words(['typed'])).rendered).toBe('depip\n');
    expect((await seq_words(['bogus'])).status).toBe('error');
  });
});

describe('factor, primes, roll, calc, units', () => {
  it('factors and lists primes', () => {
    expect(factors_compute(360)).toEqual([2, 2, 2, 3, 3, 5]);
    expect(factors_compute(97)).toEqual([97]);
    expect(primes_between(2, 20)).toEqual([2, 3, 5, 7, 11, 13, 17, 19]);
    expect(primes_between(90, 100)).toEqual([97]);
  });

  it('rolls dice the tabletop way', () => {
    const r = dice_roll('2d6+1', (): number => 0.99);
    expect(r).toEqual({ rolls: [6, 6], modifier: 1, total: 13 });
    expect(dice_roll('d20', (): number => 0)).toEqual({ rolls: [1], modifier: 0, total: 1 });
    expect('refusal' in dice_roll('two dice')).toBe(true);
    expect('refusal' in dice_roll('1000d2')).toBe(true);
  });

  it('roll bare is one d6', async () => {
    const out: string = ansi_strip((await roll_words([])).rendered);
    expect(out).toMatch(/^1d6: [1-6]\n$/);
  });

  it('calc reads arithmetic without a shell', () => {
    expect(calc_evaluate('2^10')).toBe(1024);
    expect(calc_evaluate('(3+4)*5')).toBe(35);
    expect(calc_evaluate('-2^2')).toBe(4);
    expect(calc_evaluate('10 % 4 + 2 * 3')).toBe(8);
    expect(calc_evaluate('sqrt(2)*pi')).toBeCloseTo(4.44288, 4);
    expect(calc_evaluate('2 ^ 3 ^ 2')).toBe(512);
    expect(() => calc_evaluate('2 +')).toThrow(/expected a number/);
    expect(() => calc_evaluate('foo(2)')).toThrow(/unknown name/);
    expect(() => calc_evaluate('(2')).toThrow(/expected '\)'/);
    expect(() => calc_evaluate('2)')).toThrow(/unexpected/);
  });

  it('units converts within a kind and refuses across kinds', () => {
    const inches = units_convert(254, 'mm', 'in');
    expect('value' in inches && inches.value).toBeCloseTo(10, 9);
    const f = units_convert(100, 'C', 'F');
    expect('value' in f && f.value).toBeCloseTo(212, 9);
    const gib = units_convert(1, 'GiB', 'MB');
    expect('value' in gib && gib.value).toBeCloseTo(1073.741824, 6);
    expect(units_convert(1, 'kg', 'm')).toEqual({ refusal: 'units: cannot convert mass to length' });
    expect('refusal' in units_convert(1, 'furlong', 'm')).toBe(true);
  });

  it('units takes the joining word, and lists what it knows', async () => {
    expect(ansi_strip((await units_words(['72', 'F', 'to', 'C'])).rendered)).toMatch(/^72 F = 22\.2+ C\n$/);
    expect(ansi_strip((await units_words(['list'])).rendered)).toContain('GiB');
    expect((await units_words(['many'])).status).toBe('error');
  });
});

describe('cowsay, figlet, lolcat, morse', () => {
  it('wraps and draws a bubble, speech and thought', () => {
    expect(text_wrap('one two three four', 9)).toEqual(['one two', 'three', 'four']);
    expect(bubble_draw(['hi'], false)).toEqual([' ____', '< hi >', ' ----']);
    const thought: string[] = bubble_draw(['a', 'bb'], true);
    expect(thought[1]).toBe('( a  )');
    expect(bubble_draw(['a', 'b', 'c'], false)[1]).toBe('/ a \\');
  });

  it('puts the brain under the bubble', async () => {
    const picture: string = cowsay_render('moo');
    expect(picture.split('\n')).toEqual(expect.arrayContaining([...BRAIN]));
    expect(picture).toContain('< moo >');
    stdin_set('from fortune\n');
    const said: string = (await cowsay_words([])).rendered;
    expect(said).toContain('< from fortune >');
    expect((await cowsay_words(['-W', '3', 'x'])).status).toBe('error');
    expect((await cowsay_words([])).status).toBe('error');
  });

  it('sets big letters five rows tall, unknown glyphs as ?', () => {
    const rows: string[] = figlet_render('Hi');
    expect(rows.length).toBe(FACE_ROWS);
    expect(rows[0]).toBe('#   # #####');
    expect(figlet_render('~')[0]).toBe(figlet_render('?')[0]);
    expect(figlet_render('a', '█')[0]).toBe(' ███');
    expect(figlet_render('a\nb').length).toBe(FACE_ROWS * 2 + 1);
  });

  it('paints a rainbow, leaving spaces plain and the text intact', () => {
    const painted: string = lolcat_paint('ab c', 24, 0);
    expect(ansi_strip(painted)).toBe('ab c');
    const tokens: AnsiToken[] = ansi_tokenize(painted);
    const before: AnsiToken | undefined = tokens[tokens.findIndex((token: AnsiToken): boolean => token.kind === 'text' && token.text.startsWith('a')) - 1];
    // A 24-bit foreground colour (38;2;r;g;b) stands right before the 'a'.
    expect(before?.kind === 'sgr' ? before.params.map((param: ReadonlyArray<number | null>): number | null => param[0] ?? null).slice(0, 2) : null).toEqual([38, 2]);
    expect(before?.kind === 'sgr' ? before.params.length : 0).toBe(5);
    expect(painted.includes(' ')).toBe(true);
    const [r, g, b] = rainbow_rgb(0, 24);
    for (const c of [r, g, b]) { expect(c).toBeGreaterThanOrEqual(55); expect(c).toBeLessThanOrEqual(255); }
  });

  it('taps text out and reads it back', async () => {
    expect(morse_encode('SOS')).toBe('... --- ...');
    expect(morse_encode('hi there')).toBe('.... .. / - .... . .-. .');
    expect(morse_decode('.... .. / - .... . .-. .')).toBe('HI THERE');
    expect(morse_decode('.... ........')).toBe('H?');
    expect(ansi_strip((await builtin_morse(['-d', '...', '---', '...'])).rendered)).toBe('SOS\n');
    expect((await builtin_morse(['~'])).status).toBe('error');
  });
});

describe('the toys as commands', () => {
  it('tac, shuf and rot13 read the pipe or the words, and refuse nothing to work on', async () => {
    stdin_set('1\n2\n');
    expect((await tac_words([])).rendered).toBe('2\n1\n');
    expect((await tac_words([])).status).toBe('error');
    stdin_set('a\nb\nc\n');
    const shuffled = await shuf_words([]);
    expect(((shuffled.model as { data: { lines: string[] } }).data.lines).sort()).toEqual(['a', 'b', 'c']);
    expect((await shuf_words(['x'])).rendered).toBe('x\n');
    expect((await shuf_words([])).status).toBe('error');
    expect((await rot13_words(['Hello'])).rendered).toBe('Uryyb\n');
    expect((await rot13_words([])).status).toBe('error');
    expect((await seq_words(['x'])).status).toBe('error');
  });

  it('factor, primes and calc answer and refuse by name', async () => {
    expect((await factor_words(['12', '7'])).rendered).toBe('12: 2 2 3\n7: 7\n');
    expect((await factor_words(['1'])).rendered).toBe('1:\n');
    expect((await factor_words([])).status).toBe('error');
    expect((await factor_words(['-3'])).status).toBe('error');
    expect((await primes_words(['10'])).rendered).toBe('2 3 5 7\n');
    expect((await primes_words(['10', '20'])).rendered).toBe('11 13 17 19\n');
    expect((await primes_words([])).status).toBe('error');
    expect((await primes_words(['a'])).status).toBe('error');
    expect((await builtin_calc(['2^10'])).rendered).toBe('1024\n');
    expect((await builtin_calc(['1/3'])).rendered).toBe('0.333333333333\n');
    expect((await builtin_calc([])).status).toBe('error');
    expect((await builtin_calc(['2 +'])).status).toBe('error');
  });

  it('figlet and banner set the words; lolcat paints them, with its two flags', async () => {
    const big = await figlet_words(['HI']);
    expect(big.rendered.split('\n').length - 1).toBe(FACE_ROWS);
    expect(big.rendered).toContain('█');
    expect((await banner_words(['HI'])).rendered).toContain('#');
    expect((await figlet_words([])).status).toBe('error');
    const painted = await lolcat_words(['-p', '10', '-S', '3', 'rainbow']);
    expect(ansi_strip(painted.rendered)).toBe('rainbow\n');
    expect(painted.model).toEqual({ kind: 'games.lolcat', data: { text: 'rainbow', spread: 10, phase: 3 } });
    stdin_set('piped\n');
    expect(ansi_strip((await lolcat_words([])).rendered)).toBe('piped\n');
    expect((await lolcat_words([])).status).toBe('error');
    expect((await lolcat_words(['-p', 'x'])).status).toBe('error');
    expect((await lolcat_words(['-p', '0'])).status).toBe('error');
    expect((await lolcat_words(['-z'])).status).toBe('error');
  });
});
