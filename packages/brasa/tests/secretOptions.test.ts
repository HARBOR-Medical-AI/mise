/**
 * @file The options marked secret in brasa's declarations are the ones
 * menu lists, and the reverse: one list, read by chell's history and the
 * argv lint, and the declarations held to it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, it, expect } from '@jest/globals';
import { SECRET_LONG_OPTIONS } from '@fnndsc/menu';

/** brasa's sources. */
const SOURCES: string = join(import.meta.dirname, '..', 'src');

/** One option declared in a source, as its line spells it. */
interface DeclaredOption {
  readonly where: string;
  readonly long: string;
  readonly secret: boolean;
}

/**
 * Every option a source declares on one line, `long: '<name>'` with or without `secret: true`.
 *
 * @returns The options found.
 */
function options_declared(): DeclaredOption[] {
  const found: DeclaredOption[] = [];
  for (const file of readdirSync(SOURCES, { recursive: true, encoding: 'utf8' }).filter((name: string): boolean => name.endsWith('.ts'))) {
    readFileSync(join(SOURCES, file), 'utf8').split('\n').forEach((line: string, index: number): void => {
      for (const option of line.matchAll(/\{[^{}]*\blong: '([^']+)'[^{}]*/g)) {
        found.push({ where: `${file}:${index + 1}`, long: `--${option[1]}`, secret: /\bsecret: true\b/.test(option[0]) });
      }
    });
  }
  return found;
}

describe('the options whose value is a secret', () => {
  const found: DeclaredOption[] = options_declared();

  it('are marked secret wherever brasa declares one by menu\'s name', () => {
    expect(found.filter((option) => SECRET_LONG_OPTIONS.includes(option.long) && !option.secret)).toEqual([]);
    expect(found.filter((option) => option.secret).map((option) => option.long).sort()).toEqual(['--adminPassword', '--password']);
  });

  it('are all of them in menu\'s list', () => {
    expect(found.filter((option) => option.secret && !SECRET_LONG_OPTIONS.includes(option.long))).toEqual([]);
  });
});
