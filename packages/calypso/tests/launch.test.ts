/**
 * @file Tests for the daemon's launch: what it reads of the launcher's options, and when.
 *
 * The launch is run whole over a stub engine and backend, with the parts that write the host (the berth record,
 * the attach note) or wait on it (a rival's probe, the code watch) stood in for, and node-pty's spawn stood in for
 * where a pty is offered. The stand-ins record what the launch did, in order.
 *
 * @module
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { BrasaEngine, Backend } from '@fnndsc/brasa/core';

import type { PtyProcess, PtySpawn } from '../src/daemon/terminals.js';

const berthActual = await import('../src/daemon/berth.js');
const rivalActual = await import('../src/daemon/rival.js');
const attachFileActual = await import('../src/daemon/attachFile.js');
const codeIdentityActual = await import('../src/daemon/codeIdentity.js');
const terminalsActual = await import('../src/daemon/terminals.js');

/** What the launch did, in order, as the stand-ins saw it. */
const events: string[] = [];
/** What stood in the turn after the berth was written: the attach note, and a SIGTERM handler. */
let afterBerth: { note: boolean; sigterm: boolean } | null = null;
/** How many SIGTERM handlers there were before the launch. */
let sigtermBefore: number = 0;

/** A spawn that is never called: the launch only offers terminals with it. */
const spawnUnused: PtySpawn = (): PtyProcess => { throw new Error('no pty is started at launch'); };

jest.unstable_mockModule('../src/daemon/berth.js', () => ({
  ...berthActual,
  berth_write: (): void => {
    events.push('berth');
    queueMicrotask((): void => { afterBerth = { note: events.includes('note'), sigterm: process.listenerCount('SIGTERM') > sigtermBefore }; });
  },
  closing_take: (): null => null,
}));
jest.unstable_mockModule('../src/daemon/rival.js', () => ({ ...rivalActual, rival_read: async (): Promise<null> => null }));
jest.unstable_mockModule('../src/daemon/attachFile.js', () => ({ ...attachFileActual, attachFile_write: (): null => { events.push('note'); return null; } }));
jest.unstable_mockModule('../src/daemon/codeIdentity.js', () => ({
  ...codeIdentityActual,
  codeWatch_start: async () => ({ check: async (): Promise<boolean> => false, stop: (): void => undefined }),
}));
jest.unstable_mockModule('../src/daemon/terminals.js', () => ({ ...terminalsActual, ptySpawn_load: async (): Promise<PtySpawn> => spawnUnused }));

const { daemon_launch } = await import('../src/daemon/launch.js');
const { backend_install } = await import('@fnndsc/brasa/core');

/** An engine that takes what the launch installs and runs nothing. */
const engine: BrasaEngine = {
  sink_install: (): void => undefined,
  surface_install: (): void => undefined,
  jobs_resume: (): number => 0,
  line_execute: async () => [],
  line_complete: async (prefix: string) => ({ candidates: [], prefix }),
} as unknown as BrasaEngine;

backend_install({ id: 'test', session: { identity_get: async () => ({ user: 'demo', where: 'test.invalid', connected: true }) } } as unknown as Backend);

/** Launcher options whose `surfaceLaunch` counts how often it is read, and whose `webRoot` read is recorded. */
function options_counted(): { options: { surfaceLaunch?: { command: string; args: string[] }; webRoot?: string | null }; reads: () => number } {
  let reads: number = 0;
  const options = {
    get surfaceLaunch(): { command: string; args: string[] } {
      reads += 1;
      return { command: 'chell', args: [] };
    },
    get webRoot(): null {
      events.push('webRoot');
      return null;
    },
  };
  return { options, reads: (): number => reads };
}

describe('daemon_launch', () => {
  const stops: Array<() => Promise<void>> = [];
  const signalsBefore: Map<string, Array<(...args: unknown[]) => void>> = new Map(['SIGTERM', 'SIGINT'].map((signal: string) => [signal, process.listeners(signal as NodeJS.Signals) as Array<(...args: unknown[]) => void>]));
  let noPtyIncoming: string | undefined;

  beforeEach(() => {
    noPtyIncoming = process.env['CALYPSO_NO_PTY'];
    events.splice(0);
    afterBerth = null;
    sigtermBefore = process.listenerCount('SIGTERM');
    jest.spyOn(console, 'log').mockImplementation((): void => undefined);
  });

  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
    for (const [signal, before] of signalsBefore) {
      for (const listener of process.listeners(signal as NodeJS.Signals)) if (!before.includes(listener as (...args: unknown[]) => void)) process.removeListener(signal, listener);
    }
    if (noPtyIncoming === undefined) delete process.env['CALYPSO_NO_PTY'];
    else process.env['CALYPSO_NO_PTY'] = noPtyIncoming;
    jest.restoreAllMocks();
  });

  it('with no terminals, never reads how a terminal\'s chell is run, and writes the note and takes SIGTERM in the berth\'s turn', async () => {
    process.env['CALYPSO_NO_PTY'] = '1';
    const { options, reads } = options_counted();
    const info = await daemon_launch(engine, undefined, options as never);
    stops.push((): Promise<void> => info.daemon.stop());
    expect(reads()).toBe(0);
    expect(afterBerth).toEqual({ note: true, sigterm: true });
  });

  it('reads how a terminal\'s chell is run once, when it offers terminals', async () => {
    process.env['CALYPSO_NO_PTY'] = '0';
    const { options, reads } = options_counted();
    const info = await daemon_launch(engine, undefined, options as never);
    stops.push((): Promise<void> => info.daemon.stop());
    expect(reads()).toBe(1);
  });

  it('reads the bundle the launcher found last, after the working directory is sampled', async () => {
    process.env['CALYPSO_NO_PTY'] = '1';
    const cwd = process.cwd.bind(process);
    jest.spyOn(process, 'cwd').mockImplementation((): string => { events.push('cwd'); return cwd(); });
    const { options } = options_counted();
    const info = await daemon_launch(engine, undefined, options as never);
    stops.push((): Promise<void> => info.daemon.stop());
    expect(events.indexOf('webRoot')).toBeGreaterThan(events.indexOf('cwd'));
    expect(events.indexOf('cwd')).toBeGreaterThanOrEqual(0);
  });
});
