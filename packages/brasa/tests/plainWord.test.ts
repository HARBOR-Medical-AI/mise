/**
 * @file A value brasa writes back into a line is bare by menu's one rule:
 * a word that begins with `%`, `@` or `-` is quoted, as the surface verbs
 * read such a word as a job, a reference or an option.
 */
import { describe, it, expect } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';

cuminMock_install(() => ({ path_isInFeed: (): boolean => false, path_extractPluginInstanceID: (): null => null }));

const { echoValue_render } = await import('../src/builtins/runEcho.js');

describe('a value written as one word of a line', () => {
  it('is bare when menu says so, and quoted otherwise', () => {
    expect(echoValue_render('/in/a.nii')).toBe('/in/a.nii');
    expect(echoValue_render('a=b')).toBe('a=b');
    expect(echoValue_render(5)).toBe('5');
    expect(echoValue_render('')).toBe("''");
    expect(echoValue_render('two words')).toBe("'two words'");
    expect(echoValue_render("it's")).toBe("'it'\\''s'");
  });

  it('quotes a word that begins with `%`, `@` or `-`', () => {
    expect(echoValue_render('%1')).toBe("'%1'");
    expect(echoValue_render('@x')).toBe("'@x'");
    expect(echoValue_render('-rf')).toBe("'-rf'");
  });
});
