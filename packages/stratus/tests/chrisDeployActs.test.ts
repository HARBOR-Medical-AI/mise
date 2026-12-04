/**
 * @file What menu's acting-line check reads of a `chris deploy` line is what
 * the command's own declaration parses: the value options it names are the
 * grammar's, a value option takes the next word whatever it spells, `--`
 * ends the options. A plan by one is a plan by the other.
 */
import { describe, it, expect } from '@jest/globals';
import { commandLine_parse, lineWords_read } from '@fnndsc/brasa/core';
import { line_commands, STRATUS_VALUE_OPTIONS, stratusLine_acts } from '@fnndsc/menu';
import { chrisCommand_make } from '../src/commands/chris.js';

const chris = chrisCommand_make({} as never);

describe('a chris deploy line, as menu reads it and as the command parses it', () => {
  it('names the value options deploy declares', () => {
    const deploy = chris.grammar.subcommands.deploy;
    const declared: string[] = Object.values(deploy.options)
      .filter((option: { long: string; value?: unknown }): boolean => option.value !== undefined)
      .map((option: { long: string }): string => `--${option.long}`);
    expect([...(STRATUS_VALUE_OPTIONS['chris deploy'] ?? [])].sort()).toEqual(declared.sort());
  });

  it.each([
    'chris deploy store --plan',
    'chris deploy store',
    'chris deploy store --profile minimal --plan',
    'chris deploy store --profile minimal --compute --plan',
    "chris deploy store --profile minimal --compute '--plan'",
    'chris deploy store --compute=--plan',
    'chris deploy store --compute=x --plan',
    'chris deploy store --host --plan',
    'chris deploy -- --plan',
  ])('%s', async (line: string) => {
    const words: string[] = (line_commands(line) ?? [])[0] ?? [];
    const parsed = await commandLine_parse(chris, lineWords_read(words.slice(1)));
    if (!parsed.ok) throw new Error(parsed.refusal);
    expect(parsed.args.subcommand).toBe('deploy');
    expect(stratusLine_acts(line)).toBe(parsed.args.options['plan'] !== true);
  });
});
