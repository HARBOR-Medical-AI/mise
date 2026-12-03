/**
 * @file The one `~` rule: `~` and `~/…` are the home folder, anything else is as given.
 */
import { describe, it, expect } from '@jest/globals';
import { home_expand } from '../src/hostPlace.js';

describe('home_expand', () => {
  it('makes `~` and `~/…` the home folder', () => {
    expect(home_expand('~', (): string => '/home/chris')).toBe('/home/chris');
    expect(home_expand('~/', (): string => '/home/chris')).toBe('/home/chris');
    expect(home_expand('~/.oci/config', (): string => '/home/chris')).toBe('/home/chris/.oci/config');
  });

  it('leaves a relative path relative: the caller decides what it is relative to (stratus reads it from its working folder)', () => {
    expect(home_expand('keys/id.pub', (): string => '/home/chris')).toBe('keys/id.pub');
    expect(home_expand('/etc/x', (): string => '/home/chris')).toBe('/etc/x');
  });

  it('leaves `~name` as given: another account\'s home is not looked up', () => {
    expect(home_expand('~other/x', (): string => '/home/chris')).toBe('~other/x');
  });

  it('reads the home folder of the account it runs as by default', () => {
    expect(home_expand('~/x').endsWith('/x')).toBe(true);
    expect(home_expand('~/x').startsWith('~')).toBe(false);
  });
});

describe('home_expand without a home', () => {
  const homeless = (): string => { throw new Error('no home folder for this account'); };

  it('reads the home folder only for a `~` path: an absolute or a relative one is had without it', () => {
    expect(home_expand('/etc/x', homeless)).toBe('/etc/x');
    expect(home_expand('keys/id.pub', homeless)).toBe('keys/id.pub');
    expect(home_expand('~other/x', homeless)).toBe('~other/x');
    expect(() => home_expand('~/x', homeless)).toThrow('no home folder');
  });
});

