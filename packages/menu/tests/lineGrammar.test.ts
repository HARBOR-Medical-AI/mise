/**
 * @file The one line grammar: the words, operators and options every reader
 * of a line (brasa's engine, chell's history, stratus, argus) takes from menu.
 */
import { describe, it, expect } from '@jest/globals';

import { line_commands, line_scan, options_bind, quoteOpen_find, type LinePiece, type OptionShape } from '../src/lineGrammar.js';

/** The pieces' values, an operator marked so it reads apart from a word. */
const pieces_show = (line: string): string[] | null => line_scan(line)?.map((piece: LinePiece): string => (piece.kind === 'op' ? `<${piece.value}>` : piece.value)) ?? null;

describe('line_scan: words and operators, as chell reads a line for its history', () => {
  it('splits at every operator outside quotes, single | and & included', () => {
    expect(pieces_show('a; b && c || d | e & f')).toEqual(['a', '<;>', 'b', '<&&>', 'c', '<||>', 'd', '<|>', 'e', '<&>', 'f']);
    expect(pieces_show('a;b&&c')).toEqual(['a', '<;>', 'b', '<&&>', 'c']);
  });

  it('joins quoted pieces to what touches them and reads their escapes', () => {
    expect(pieces_show("echo 'it''s' a\\ b \"x\\\"y\" \"a\\b\"")).toEqual(['echo', 'its', 'a b', 'x"y', 'a\\b']);
    expect(pieces_show("echo 'a;b' \"c && d\" e\\;f")).toEqual(['echo', 'a;b', 'c && d', 'e;f']);
  });

  it('places each piece where it stands, so a writer can swap it in the line', () => {
    const line: string = "connect --password 'my secret' x";
    const secret: LinePiece = (line_scan(line) as LinePiece[])[2] as LinePiece;
    expect(line.slice(secret.start, secret.end)).toBe("'my secret'");
    expect(secret.value).toBe('my secret');
  });

  it('gives null for a quote left open, and quoteOpen_find names it', () => {
    expect(line_scan("ls 'x; pwd")).toBeNull();
    expect(quoteOpen_find("ls 'x; pwd")).toEqual({ quote: "'", column: 4 });
    expect(quoteOpen_find('a "b\\" c')).toEqual({ quote: '"', column: 3 });
  });
});

describe('line_commands', () => {
  it('reads each command of a compound line as words', () => {
    expect(line_commands("echo ok && 'vm' build store")).toEqual([['echo', 'ok'], ['vm', 'build', 'store']]);
    expect(line_commands('vm status; vm teardown store --all')).toEqual([['vm', 'status'], ['vm', 'teardown', 'store', '--all']]);
    expect(line_commands(';;')).toEqual([]);
    expect(line_commands('vm build "store')).toBeNull();
  });
});

describe('options_bind: the engine\'s binding of a command\'s words', () => {
  const deploy: OptionShape[] = [{ long: 'profile', value: true }, { long: 'compute', value: true }, { long: 'plan', value: false }];

  it('gives a value option the next word, whatever it is', () => {
    const bound = options_bind(['store', '--profile', 'minimal', '--compute', '--plan'], deploy);
    expect(bound.switches).toEqual([]);
    expect(bound.values.get('compute')).toEqual(['--plan']);
    expect(bound.operands).toEqual(['store']);
  });

  it('ends the options at --', () => {
    const bound = options_bind(['--profile', 'minimal', '--', '--plan'], deploy);
    expect(bound.switches).toEqual([]);
    expect(bound.operands).toEqual(['--plan']);
  });

  it('reads --name=value, a switch, an undeclared option, and a value left wanting', () => {
    const bound = options_bind(['--profile=minimal', '--plan', '--other', '--compute'], deploy);
    expect(bound.values.get('profile')).toEqual(['minimal']);
    expect(bound.switches).toEqual(['plan', 'other']);
    expect(bound.wanting).toEqual(['compute']);
  });
});
