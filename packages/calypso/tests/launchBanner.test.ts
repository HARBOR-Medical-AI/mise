/**
 * @file Tests for the lines a launched daemon prints.
 *
 * The lines are built from facts alone, so each case states the facts and reads the lines back, colour off: the
 * loopback launch, host control (and its exposure off loopback), a served web root, and tasks picked up again.
 *
 * @module
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { stackBanner_rows } from '@fnndsc/brasa/core';
import chalk from 'chalk';

import { HOST_CONTROL_OFF, type HostControlPolicy } from '../src/daemon/hostControl.js';
import { launchBanner_lines, type LaunchBanner } from '../src/daemon/launchBanner.js';
import { tokenWords_say } from '../src/daemon/token.js';

const BERTH: string = '/run/user/1000/calypso/chris@cube.json';

/** A loopback launch with nothing else declared. */
function banner_make(overrides: Partial<LaunchBanner> = {}): LaunchBanner {
  return {
    stackRows: stackBanner_rows({ chell: '9.1.0', calypso: '0.29.15' }),
    url: 'ws://127.0.0.1:4100',
    build: 'abc1234',
    hostControl: HOST_CONTROL_OFF,
    bindHost: '127.0.0.1',
    resumed: 0,
    identity: 'chris@cube',
    words: tokenWords_say('t0k3n', true, BERTH),
    berthPath: BERTH,
    attachHint: ' chris@cube',
    displayHost: '127.0.0.1',
    port: 4100,
    webRoot: null,
    notePath: null,
    ...overrides,
  };
}

describe('launchBanner_lines', () => {
  let level: typeof chalk.level;
  beforeAll(() => { level = chalk.level; chalk.level = 0; });
  afterAll(() => { chalk.level = level; });

  it('says where a loopback daemon listens and how to attach to it', () => {
    const lines: string[] = launchBanner_lines(banner_make());
    expect(lines).toHaveLength(2 + 5);
    expect(lines[0]).toMatch(/^ {4}\S.* {2}9\.1\.0$/);
    expect(lines.slice(2)).toEqual([
      '[+] CALYPSO listening on ws://127.0.0.1:4100 (build abc1234)',
      '    identity:  chris@cube',
      '    token:     t0k3n',
      `    berth:     ${BERTH}`,
      '    attach a surface with:  chell --remote chris@cube',
    ]);
  });

  it('annunciates host control, and its exposure off loopback, with the address to paste elsewhere', () => {
    const exposed: HostControlPolicy = { tiers: new Set(['shell']), exposed: true };
    const lines: string[] = launchBanner_lines(banner_make({ hostControl: exposed, bindHost: '0.0.0.0', url: 'ws://pangea.example.org:4100' }));
    expect(lines).toContain("[!] HOST CONTROL: shell — `!`, pipes, and the disk are this host's");
    expect(lines).toContain('[!] HOST CONTROL EXPOSED ON 0.0.0.0: the attach URL is a shell on this host');
    expect(lines[lines.length - 1]).toBe('    from another machine:   chell --remote --attach ws://pangea.example.org:4100 --token t0k3n');
  });

  it('says a session of tasks alone may change the cloud, and does not call loopback exposed', () => {
    const tasks: HostControlPolicy = { tiers: new Set(['tasks']), exposed: true };
    const lines: string[] = launchBanner_lines(banner_make({ hostControl: tasks }));
    expect(lines).toContain('[!] HOST CONTROL: tasks — this session may start jobs that change the cloud and bill');
    expect(lines.some((line: string): boolean => line.includes('EXPOSED'))).toBe(false);
  });

  it('names the web surface it serves, and the note the lines are kept in', () => {
    const lines: string[] = launchBanner_lines(banner_make({ webRoot: '/opt/argus/dist', notePath: '/run/user/1000/calypso/attach.txt' }));
    expect(lines.slice(-4)).toEqual([
      '[+] ARGUS web surface at http://127.0.0.1:4100/?token=t0k3n',
      '    serving:   /opt/argus/dist',
      '    these lines also in:  /run/user/1000/calypso/attach.txt',
      '    or run:               calypso --berths',
    ]);
  });

  it('counts the tasks picked up again after a restart', () => {
    expect(launchBanner_lines(banner_make({ resumed: 1 }))).toContain('[!] 1 task picked up again after the restart (ls /proc)');
    expect(launchBanner_lines(banner_make({ resumed: 3 }))).toContain('[!] 3 tasks picked up again after the restart (ls /proc)');
  });

  it('keeps the token off a banner that is not read off a terminal', () => {
    const lines: string[] = launchBanner_lines(banner_make({ words: tokenWords_say('t0k3n', false, BERTH), webRoot: '/opt/argus/dist' }));
    expect(lines.join('\n')).not.toContain('t0k3n');
  });
});
