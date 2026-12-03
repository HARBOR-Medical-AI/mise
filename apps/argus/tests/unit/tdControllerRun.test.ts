/**
 * @jest-environment jsdom
 */
/**
 * @file The TD controller judges a line it ran by the line's own exit status:
 * `cd /nope || pwd` that ended 0 draws no refusal, and a line whose answers
 * were all ok but that ended with a status other than 0 draws one.
 *
 * Seam: the screen is a stand-in that keeps the hooks it is given; the
 * voice is silent.
 */
import { describe, it, expect, jest } from '@jest/globals';
import type { ExecuteOutcome } from '../../src/calypso/client.js';

/** The hooks the controller was opened with. */
let hooks: { run: (line: string) => Promise<boolean> } | null = null;
/** A screen that draws nothing and keeps its hooks. */
class FakeController {
  public readonly root: HTMLElement = document.createElement('div');
  constructor(given: { run: (line: string) => Promise<boolean> }) { hooks = given; }
  cluster_choose(): void { /* nothing drawn */ }
  clusters_take(): void { /* nothing drawn */ }
  since_refresh(): void { /* nothing drawn */ }
  output_take(): void { /* nothing drawn */ }
  ask_take(message: string, kind: string, about: unknown): Promise<string | null> { taken.push({ message, kind, about }); return Promise.resolve('y'); }
}
/** The questions the controller was given, with what each is for and about. */
const taken: Array<{ message: string; kind: string; about: unknown }> = [];
jest.unstable_mockModule('../../src/features/controller/screen.js', () => ({ TdController: FakeController }));
jest.unstable_mockModule('../../src/lcars/synth.js', () => ({ synthVoice: { preload: (): void => undefined, cue_play: (): void => undefined, pill_play: (): void => undefined } }));

const { tdController_wire, CONTROLLER_MIN_WIDTH } = await import('../../src/app/tdController.js');

/**
 * The controller's run hook, over a client that answers every line with the outcome given.
 *
 * @param outcome - What each line answers.
 * @returns The hook.
 */
async function run_open(outcome: ExecuteOutcome): Promise<(line: string) => Promise<boolean>> {
  Object.defineProperty(window, 'innerWidth', { value: CONTROLLER_MIN_WIDTH, configurable: true });
  const client = { line_execute: async (): Promise<ExecuteOutcome> => outcome, stop_send: (): void => undefined };
  const wired = tdController_wire({ client: client as never, manage_is: () => null, elevation_is: () => false, elevate_ask: async () => false }, () => undefined);
  await wired.open('');
  if (hooks === null) throw new Error('the controller was not opened');
  return hooks.run;
}

describe('a question the session puts to the TD controller', () => {
  it('reaches the strip with its purpose and subject, as the session sent them', async () => {
    await run_open({ envelopes: [], liveChannels: new Set() });
    taken.length = 0;
    const wired = tdController_wire({ client: { line_execute: async (): Promise<ExecuteOutcome> => ({ envelopes: [], liveChannels: new Set() }), stop_send: (): void => undefined } as never, manage_is: () => null, elevation_is: () => false, elevate_ask: async () => false }, () => undefined);
    await wired.open('');
    expect(await wired.ask({ message: 'go on?', kind: 'confirm', purpose: 'stratus.cluster.build.bill', subject: { cluster: 'quay' } })).toBe('y');
    expect(taken).toEqual([{ message: 'go on?', kind: 'confirm', about: { mine: false, line: null, purpose: 'stratus.cluster.build.bill', subject: { cluster: 'quay' }, raise: null } }]);
  });
});

describe('a line the TD controller runs', () => {
  it('that answered an error and ended 0 (`cd /nope || pwd`) took: no refusal is drawn', async () => {
    const run = await run_open({ envelopes: [{ status: 'error', rendered: '' }, { status: 'ok', rendered: '/\n' }], liveChannels: new Set(), exitCode: 0 });
    expect(await run('cd /nope || pwd')).toBe(true);
  });

  it('whose answers were all ok but that ended with a status other than 0 did not take: a refusal is drawn', async () => {
    const run = await run_open({ envelopes: [{ status: 'ok', rendered: 'nothing closed\n' }], liveChannels: new Set(), exitCode: 1 });
    expect(await run('cluster teardown x')).toBe(false);
  });
});
