/**
 * @file Porter's state root and session layout, read one way by porter (which
 * makes the folders) and by calypso's clients (which look for berths in them).
 */
import { describe, it, expect } from '@jest/globals';
import { berth_pathIn, berthFolder_pathIn, berthKey_compute, closing_pathIn, porterSessionRuntime_path, porterStateRoot_resolve } from '../src/daemon/berth.js';

describe('porterStateRoot_resolve', () => {
  it('reads PORTER_STATE_DIR before the XDG state folder (porter\'s and calypso\'s form)', () => {
    expect(porterStateRoot_resolve({ PORTER_STATE_DIR: '/var/lib/porter' }, '/home/me')).toBe('/var/lib/porter');
    expect(porterStateRoot_resolve({ XDG_STATE_HOME: '/state', PORTER_STATE_DIR: '/srv/porter' }, '/home/me')).toBe('/srv/porter');
    expect(porterStateRoot_resolve({ XDG_STATE_HOME: '/state' }, '/home/me')).toBe('/state/porter');
    expect(porterStateRoot_resolve({}, '/home/me')).toBe('/home/me/.local/state/porter');
    expect(porterStateRoot_resolve({ XDG_STATE_HOME: '' }, '/home/me')).toBe('/home/me/.local/state/porter');
  });

  it('keeps a `..` as spelled, for the state root\'s check to refuse', () => {
    expect(porterStateRoot_resolve({}, '/home/me/x/..')).toBe('/home/me/x/../.local/state/porter');
    expect(porterStateRoot_resolve({ XDG_STATE_HOME: '/s/x/..' }, '/home/me')).toBe('/s/x/../porter');
  });

  // The drift: porter took an empty PORTER_STATE_DIR as its root (`??`), calypso passed it over (truthiness).
  it('takes an empty PORTER_STATE_DIR as unset', () => {
    expect(porterStateRoot_resolve({ PORTER_STATE_DIR: '' }, '/home/me')).toBe('/home/me/.local/state/porter');
    expect(porterStateRoot_resolve({ PORTER_STATE_DIR: '', XDG_STATE_HOME: '/state' }, '/home/me')).toBe('/state/porter');
  });

  // The drift: porter trimmed a trailing `/` from the state home and not from PORTER_STATE_DIR; calypso joined both.
  it('trims a trailing `/`, so both sides name one root by one string', () => {
    expect(porterStateRoot_resolve({ PORTER_STATE_DIR: '/srv/porter/' }, '/home/me')).toBe('/srv/porter');
    expect(porterStateRoot_resolve({ XDG_STATE_HOME: '/state/' }, '/home/me')).toBe('/state/porter');
    expect(porterStateRoot_resolve({}, '/home/me/')).toBe('/home/me/.local/state/porter');
    expect(porterStateRoot_resolve({ PORTER_STATE_DIR: '/' }, '/home/me')).toBe('/');
  });
});

describe('a porter session\'s layout', () => {
  const identity: string = 'chris@https://cube.example.org/api/v1/';
  const key: string = berthKey_compute(identity);

  it('keeps a session\'s runtime at <root>/<key>/run (porter\'s dirs_build and calypso\'s session scan)', () => {
    expect(porterSessionRuntime_path('/srv/porter', key)).toBe(`/srv/porter/${key}/run`);
    expect(porterSessionRuntime_path('/srv/porter/', key)).toBe(`/srv/porter/${key}/run`);
  });

  it('keeps a berth and its closing reason in <runtime>/calypso (porter\'s reader and the launcher\'s container read)', () => {
    expect(berthFolder_pathIn(`/srv/porter/${key}/run`)).toBe(`/srv/porter/${key}/run/calypso`);
    expect(berth_pathIn('/run/mise', identity)).toBe(`/run/mise/calypso/berth-${key}.json`);
    expect(closing_pathIn('/run/mise', identity)).toBe(`/run/mise/calypso/closing-${key}.json`);
  });
});
