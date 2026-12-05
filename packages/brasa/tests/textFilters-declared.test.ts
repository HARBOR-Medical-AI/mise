/**
 * @file The text filters and grep as declared commands: a flag not taken is
 * refused by the parser before the handler runs, `-5` is `-n 5`, long
 * options take `=value`, `--` ends the options, and grep's system line is
 * written back from the typed options.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { ansi_strip } from '@fnndsc/menu';
import { words_run } from './support/words.js';

const FILES: Record<string, string> = {
  '/home/chris/-n': 'dash\n',
  '/home/chris/ten.txt': `${Array.from({ length: 12 }, (_v: unknown, i: number): string => `l${i + 1}`).join('\n')}\n`,
};
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: () => ({
    read: async (target: string) => (target in FILES ? { ok: true, value: FILES[target] } : { ok: false, errno: 'ENOENT' }),
  }),
}));
jest.unstable_mockModule('../src/builtins/utils.js', () => ({
  storePath_resolve: async (word: string): Promise<string> => (word.startsWith('/') ? word : `/home/chris/${word}`),
}));
jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: async (): Promise<string> => '/home/chris' },
}));
jest.unstable_mockModule('../src/builtins/res/gather.store.js', () => ({
  cohort_read: async (): Promise<unknown> => ({ version: 1, name: null, feed: null, series: [] }),
}));
const surface = {
  capabilities: { pipeSegments: false },
  pipeSegment: jest.fn(async (_line: string, input: Buffer): Promise<Buffer> => Buffer.from(`system:${input.toString('utf-8')}`)),
};
jest.unstable_mockModule('../src/core/surface.js', () => ({ surface_get: () => surface }));

const { headCommand, tailCommand, sortCommand, uniqCommand, cutCommand, wcCommand } = await import('../src/builtins/sys/textFilters.js');
const head_words = words_run(headCommand);
const tail_words = words_run(tailCommand);
const sort_words = words_run(sortCommand);
const uniq_words = words_run(uniqCommand);
const cut_words = words_run(cutCommand);
const wc_words = words_run(wcCommand);
const { grepCommand } = await import('../src/builtins/sys/grep.js');
const grep_words = words_run(grepCommand);
const { stdin_set } = await import('../src/builtins/games/stdin.js');

const twelve: string = FILES['/home/chris/ten.txt'] as string;

beforeEach(() => { stdin_set(null); process.exitCode = 0; surface.capabilities.pipeSegments = false; surface.pipeSegment.mockClear(); });

describe('a flag a filter does not take', () => {
  it('is refused in the parser\'s words, exit 1, before anything is read', async () => {
    stdin_set('a\n');
    const short = await head_words(['-q']);
    expect(short.status).toBe('error');
    expect(ansi_strip(short.renderedErr ?? '')).toContain("head: invalid option -- 'q'; usage: head");
    expect(process.exitCode).toBe(1);
    expect(ansi_strip((await cut_words(['--nosuch', '-f', '1'])).renderedErr ?? '')).toContain("cut: unrecognized option '--nosuch'; usage: cut");
  });

  it('refuses a value the handler does not take, in its own words', async () => {
    stdin_set('a b\n');
    expect(ansi_strip((await sort_words(['-k2n'])).renderedErr ?? '')).toContain("sort: -k takes whole fields, N or N,M, not '2n'");
    stdin_set('a b\n');
    expect(ansi_strip((await sort_words(['-k2n'])).renderedErr ?? '')).toContain('command sort');
    stdin_set('a b\n');
    expect(ansi_strip((await sort_words(['-t', '::'])).renderedErr ?? '')).toContain("sort: -t takes one character, not '::'");
    stdin_set('a\n');
    expect(ansi_strip((await cut_words(['-f', '1', '-c', '2'])).renderedErr ?? '')).toContain('cut: only one of -f, -c or -b');
    stdin_set('a\n');
    expect(ansi_strip((await head_words(['-n', '+3'])).renderedErr ?? '')).toContain("head: -n takes a number (-N: all but the last N), not '+3'");
    stdin_set('a\n');
    expect(ansi_strip((await tail_words(['-c', 'bad'])).renderedErr ?? '')).toContain("tail: -c takes a number (+N: from byte N), not 'bad'");
  });

  it('refuses uniq\'s second operand (an output file) as the grammar does', async () => {
    const two = await uniq_words(['ten.txt', 'out.txt']);
    expect(ansi_strip(two.renderedErr ?? '')).toContain("uniq: unexpected operand 'out.txt'; usage: uniq");
  });
});

describe('typed options', () => {
  it('reads -5 as -n 5, for head and tail', async () => {
    expect((await head_words(['-2', 'ten.txt'])).rendered).toBe('l1\nl2\n');
    expect((await tail_words(['-2', 'ten.txt'])).rendered).toBe('l11\nl12\n');
  });

  it('takes --lines=3 and --lines 3, and still -n -N and -n +N', async () => {
    stdin_set(twelve);
    expect((await head_words(['--lines=3'])).rendered).toBe('l1\nl2\nl3\n');
    stdin_set(twelve);
    expect((await tail_words(['--lines', '1'])).rendered).toBe('l12\n');
    stdin_set(twelve);
    expect((await head_words(['-n', '-10'])).rendered).toBe('l1\nl2\n');
    stdin_set(twelve);
    expect((await tail_words(['-n', '+12'])).rendered).toBe('l12\n');
  });

  it('takes long options with their values, and switches bundled', async () => {
    stdin_set('b,2\na,1\n');
    expect((await sort_words(['--field-separator=,', '--key', '2', '-r'])).rendered).toBe('b,2\na,1\n');
    stdin_set('a:b\n');
    expect((await cut_words(['--delimiter=:', '--fields=2'])).rendered).toBe('b\n');
    stdin_set('a b\n');
    expect((await wc_words(['--words', '--lines'])).rendered).toBe('1 2\n');
  });
});

describe('-- ends the options', () => {
  it('makes a dash-word a file', async () => {
    expect((await head_words(['-n', '1', '--', '-n'])).rendered).toBe('dash\n');
    expect((await wc_words(['-l', '--', '-n'])).rendered).toBe('1 -n\n');
  });
});

describe('grep\'s system line', () => {
  it('is written back from the typed options, never the raw words', async () => {
    surface.capabilities.pipeSegments = true;
    stdin_set('alpha\nbeta\n');
    const out = await grep_words(['-vi', '--regexp=a', '-eb']);
    expect(surface.pipeSegment).toHaveBeenCalledWith('grep -i -v -e a -e b', Buffer.from('alpha\nbeta\n'));
    expect(out.rendered).toBe('system:alpha\nbeta\n');
    stdin_set('x\n');
    await grep_words(['-c', '--', '-x y']);
    expect(surface.pipeSegment).toHaveBeenLastCalledWith("grep -c -e '-x y'", Buffer.from('x\n'));
  });

  it('carries the text flags too: -n -l -o -h and the context counts', async () => {
    surface.capabilities.pipeSegments = true;
    stdin_set('x\n');
    await grep_words(['-noh', '--after-context=2', '-B1', '-C', '3', 'x']);
    expect(surface.pipeSegment).toHaveBeenLastCalledWith('grep -n -o -h -A 2 -B 1 -C 3 x', Buffer.from('x\n'));
    stdin_set('x\n');
    await grep_words(['-l', 'x']);
    expect(surface.pipeSegment).toHaveBeenLastCalledWith('grep -l x', Buffer.from('x\n'));
  });

  it('carries -H and --color, bare or with its word', async () => {
    surface.capabilities.pipeSegments = true;
    stdin_set('x\n');
    await grep_words(['-H', '--color=auto', 'x']);
    expect(surface.pipeSegment).toHaveBeenLastCalledWith('grep -H --color=auto x', Buffer.from('x\n'));
    stdin_set('x\n');
    await grep_words(['--color', 'x']);
    expect(surface.pipeSegment).toHaveBeenLastCalledWith('grep --color x', Buffer.from('x\n'));
  });
});
