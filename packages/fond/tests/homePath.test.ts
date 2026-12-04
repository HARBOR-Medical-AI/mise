/**
 * @file The home folder's shared readings: the one `~` rule and the one XDG
 * rule every package's own folders are found by.
 */
import { describe, it, expect } from '@jest/globals';
import { home_expand, xdgDir_resolve, type XdgKind } from '../src/homePath.js';

const HOME = (): string => '/home/chris';
const homeless = (): string => { throw new Error('no home folder for this account'); };

describe('home_expand', () => {
  it('makes `~` and `~/…` the home folder', () => {
    expect(home_expand('~', HOME)).toBe('/home/chris');
    expect(home_expand('~/', HOME)).toBe('/home/chris');
    expect(home_expand('~/.oci/config', HOME)).toBe('/home/chris/.oci/config');
  });

  it('leaves a relative path relative: the caller decides what it is relative to (stratus reads it from its working folder)', () => {
    expect(home_expand('keys/id.pub', HOME)).toBe('keys/id.pub');
    expect(home_expand('/etc/x', HOME)).toBe('/etc/x');
  });

  // Where porter's old copy differed: it read `~other/x` as `$HOME/other/x`.
  it('leaves `~name` as given: another account\'s home is not looked up', () => {
    expect(home_expand('~other/x', HOME)).toBe('~other/x');
  });

  it('reads the home folder of the account it runs as by default', () => {
    expect(home_expand('~/x').endsWith('/x')).toBe(true);
    expect(home_expand('~/x').startsWith('~')).toBe(false);
  });

  it('reads the home folder only for a `~` path: an absolute or a relative one is had without it', () => {
    expect(home_expand('/etc/x', homeless)).toBe('/etc/x');
    expect(home_expand('keys/id.pub', homeless)).toBe('keys/id.pub');
    expect(home_expand('~other/x', homeless)).toBe('~other/x');
    expect(() => home_expand('~/x', homeless)).toThrow('no home folder');
  });
});

describe('xdgDir_resolve', () => {
  const kinds: ReadonlyArray<[XdgKind, string, string]> = [
    ['config', 'XDG_CONFIG_HOME', '/home/chris/.config'],
    ['state', 'XDG_STATE_HOME', '/home/chris/.local/state'],
    ['cache', 'XDG_CACHE_HOME', '/home/chris/.cache'],
    ['data', 'XDG_DATA_HOME', '/home/chris/.local/share'],
  ];

  it.each(kinds)('%s: the variable when it is an absolute folder (every former copy\'s form)', (kind: XdgKind, variable: string) => {
    expect(xdgDir_resolve(kind, { [variable]: '/srv/x' }, homeless)).toBe('/srv/x');
  });

  it.each(kinds)('%s: the home\'s default when the variable is unset (every former copy\'s form)', (kind: XdgKind, _variable: string, fallback: string) => {
    expect(xdgDir_resolve(kind, {}, HOME)).toBe(fallback);
  });

  // The drift: the `??` copies (cumin's checkpoints, salsa's packages, chell's settings, stratus's session)
  // took an empty variable as the folder, so caches and settings were written beside the working folder.
  it.each(kinds)('%s: an empty variable is unset, never the working folder', (kind: XdgKind, variable: string, fallback: string) => {
    expect(xdgDir_resolve(kind, { [variable]: '' }, HOME)).toBe(fallback);
  });

  // The drift: every copy but chell's history took a relative variable, so files landed under whatever folder the
  // program was started in. The specification calls a relative value invalid.
  it.each(kinds)('%s: a relative variable is passed over', (kind: XdgKind, variable: string, fallback: string) => {
    expect(xdgDir_resolve(kind, { [variable]: 'rel/x' }, HOME)).toBe(fallback);
  });

  it('keeps the folders spelled, as porter and calypso check them: `..` reaches the check, a home\'s trailing `/` goes', () => {
    expect(xdgDir_resolve('state', { XDG_STATE_HOME: '/s/x/..' }, homeless)).toBe('/s/x/..');
    expect(xdgDir_resolve('state', {}, (): string => '/home/me/x/..')).toBe('/home/me/x/../.local/state');
    expect(xdgDir_resolve('state', {}, (): string => '/home/me//')).toBe('/home/me/.local/state');
    expect(xdgDir_resolve('state', {}, (): string => '/')).toBe('/.local/state');
  });

  it('reads the account\'s home and process.env by default', () => {
    expect(xdgDir_resolve('cache', {}).endsWith('/.cache')).toBe(true);
    expect(typeof xdgDir_resolve('config')).toBe('string');
  });
});
