/**
 * @file What menu's acting-line check reads of a `play` line is what play's
 * own declaration parses: the value options it names are the grammar's, a
 * value option takes the next word whatever it spells, `--` ends the
 * options. A line that only reads (`--status`, `--dry-run`) by one reads by
 * the other.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { line_commands, STRATUS_VALUE_OPTIONS, stratusLine_acts } from '@fnndsc/menu';
import { cuminMock_install } from './support/cuminMock.js';

cuminMock_install(() => ({
  envelope_ok: (rendered: string, model?: unknown) => ({ status: 'ok', rendered, model }),
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => ({ status: 'error', rendered, renderedErr }),
  listCache_get: () => ({ cache_invalidate: (): void => undefined }),
  errorStack: { checkpoint_mark: (): number => 0, checkpoint_drain: (): unknown[] => [] },
}));
jest.unstable_mockModule('../src/builtins/res/gather.store.js', () => ({ cohort_read: async (): Promise<null> => null }));

const { playCommand } = await import('../src/builtins/res/play.js');
const { commandLine_parse } = await import('../src/core/commandParse.js');
const { shellWord_literal } = await import('../src/lib/parser.js');

describe('a play line, as menu reads it and as play parses it', () => {
  it('names the value options play declares', () => {
    const declared: string[] = Object.values(playCommand.grammar.options)
      .filter((option: { long: string; value?: unknown }): boolean => option.value !== undefined)
      .map((option: { long: string }): string => `--${option.long}`);
    expect([...(STRATUS_VALUE_OPTIONS.play ?? [])].sort()).toEqual(declared.sort());
  });

  it.each([
    'play x.mise --status',
    'play x.mise --dry-run',
    'play x.mise',
    'play -- --status',
    'play x.mise --text --status',
    'play x.mise --text=--status',
    "play x.mise --text '--status'",
    'play x.mise --param --status',
    'play x.mise --pace 1s --status',
    "play x.mise --status --text='vm new x'",
  ])('%s', async (line: string) => {
    const words: string[] = (line_commands(line) ?? [])[0] ?? [];
    const parsed = await commandLine_parse(playCommand, words.slice(1).map(shellWord_literal));
    if (!parsed.ok) throw new Error(parsed.refusal);
    expect(stratusLine_acts(line)).toBe(!(parsed.args.options['status'] === true || parsed.args.options['dryRun'] === true));
  });
});
