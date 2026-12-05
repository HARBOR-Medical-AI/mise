import { describe, it, expect } from '@jest/globals';
import { args_tokenize, shellWords_referencesExpand, shellWords_tokenize } from '../src/lib/parser.js';

describe('args_tokenize', () => {
  it('should split simple whitespace-delimited tokens', () => {
    expect(args_tokenize('ls /home/user')).toEqual(['ls', '/home/user']);
  });

  it('should preserve spaces inside double quotes', () => {
    expect(args_tokenize('cd "Feed for data"')).toEqual(['cd', 'Feed for data']);
  });

  it('should preserve spaces inside single quotes', () => {
    expect(args_tokenize("cd 'Feed for data'")).toEqual(['cd', 'Feed for data']);
  });

  it('should handle escaped spaces', () => {
    expect(args_tokenize('cd Feed\\ for\\ data')).toEqual(['cd', 'Feed for data']);
  });

  it('should handle mixed quotes and normal args', () => {
    expect(args_tokenize('cp "Feed for data"/file.txt /tmp')).toEqual(['cp', 'Feed for data/file.txt', '/tmp']);
  });

  it('retains unquoted wildcard eligibility', () => {
    expect(shellWords_tokenize('cat *.nii')).toEqual([
      expect.objectContaining({ value: 'cat', pathnameExpansion: false }),
      expect.objectContaining({ value: '*.nii', globPattern: '*.nii', pathnameExpansion: true }),
    ]);
  });

  it('keeps quoted and escaped wildcard syntax literal', () => {
    expect(shellWords_tokenize("cat '*.nii' \\*.mha")).toEqual([
      expect.objectContaining({ value: 'cat', pathnameExpansion: false }),
      expect.objectContaining({ value: '*.nii', globPattern: '\\*.nii', pathnameExpansion: false }),
      expect.objectContaining({ value: '*.mha', globPattern: '\\*.mha', pathnameExpansion: false }),
    ]);
  });

  it('expands only the unquoted wildcard fragment of a mixed word', () => {
    expect(shellWords_tokenize('cat "scan-"*.nii')).toEqual([
      expect.objectContaining({ value: 'cat', pathnameExpansion: false }),
      expect.objectContaining({ value: 'scan-*.nii', globPattern: 'scan-*.nii', pathnameExpansion: true }),
    ]);
  });

  it('retains an empty quoted argument', () => {
    expect(args_tokenize('touch ""')).toEqual(['touch', '']);
  });
});

describe('shellWords_tokenize references', () => {
  it('keeps a reference as written in the value, and as a segment beside the text around it', () => {
    const [word] = shellWords_tokenize('a$X/b');
    expect(word?.value).toBe('a$X/b');
    expect(word?.segments).toEqual([
      { text: 'a', ref: null, quoted: false },
      { text: '', ref: 'X', quoted: false },
      { text: '/b', ref: null, quoted: false },
    ]);
  });

  it('marks a reference in double quotes as quoted, and leaves one in single quotes as text', () => {
    expect(shellWords_tokenize('"$X y"')[0]?.segments).toEqual([
      { text: '', ref: 'X', quoted: true },
      { text: ' y', ref: null, quoted: false },
    ]);
    const [single] = shellWords_tokenize("'$X'");
    expect(single?.value).toBe('$X');
    expect(single?.segments).toBeUndefined();
  });

  it('reads @KINDn as an index only at the start of a word, and not in quotes', () => {
    expect(shellWords_tokenize('@SER2-4')[0]?.segments).toEqual([{ text: '', ref: '@SER2-4', quoted: false }]);
    expect(shellWords_tokenize('user@SER2')[0]?.segments).toBeUndefined();
    expect(shellWords_tokenize('"@SER2"')[0]?.segments).toBeUndefined();
    expect(shellWords_tokenize('@notanindex')[0]?.segments).toBeUndefined();
    expect(shellWords_tokenize('$')[0]?.segments).toBeUndefined();
  });

  it('keeps an escaped wildcard literal in the pattern, and an empty quoted word', () => {
    expect(shellWords_tokenize('a\\*b c*')).toEqual([
      expect.objectContaining({ value: 'a*b', globPattern: 'a\\*b', pathnameExpansion: false }),
      expect.objectContaining({ value: 'c*', globPattern: 'c*', pathnameExpansion: true }),
    ]);
    expect(shellWords_tokenize("x '' y").map((word) => word.value)).toEqual(['x', '', 'y']);
  });

  it('expands a bare reference carrying 140,000 values without overflowing the call stack', async () => {
    const values: string[] = Array.from({ length: 140_000 }, (_unused, index: number): string => `item_${index}`);
    const expanded = await shellWords_referencesExpand(
      shellWords_tokenize('$BIG'),
      async (name: string) => (name === 'BIG' ? { values } : null),
    );
    expect(expanded.ok).toBe(true);
    if (expanded.ok) {
      expect(expanded.words).toHaveLength(140_000);
      expect(expanded.words[139_999]?.value).toBe('item_139999');
    }
  });
});
