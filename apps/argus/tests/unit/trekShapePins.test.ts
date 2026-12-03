/**
 * @jest-environment jsdom
 */
/**
 * @file The bridge pinned by what it draws: whole games played through it
 * on a scripted surface (the engine's lines, states and questions as the
 * console sends them, the answers by question), the markup hashed at every
 * question with the sounds heard; every question's control with and
 * without a readout; and readouts built from shown states.
 */
import { describe, it, expect } from '@jest/globals';
import { createHash } from 'node:crypto';
import { trek_play } from 'bsd-trek';
import type { TrekState, TrekTerminal } from 'bsd-trek/host';
import { TrekBridge } from '../../src/features/trek/bridge.js';
import { question_control, readout_build, type TrekQuestion } from '../../src/features/trek/model.js';

// jsdom has no structuredClone, which the engine uses to copy the state it shows
if (typeof globalThis.structuredClone !== 'function') (globalThis as { structuredClone?: <T>(v: T) => T }).structuredClone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
// the picture plays its frames at once here: reduced motion, as a viewer may ask for it
(window as unknown as { matchMedia: (q: string) => { matches: boolean } }).matchMedia = (): { matches: boolean } => ({ matches: true });

/** The commands the surface sends at each Command: prompt, in turn. */
const COMMANDS: string[] = [
  'srscan', 'torpedo', 'phasers', 'move', 'lrscan', 'shields', 'impulse', 'computer', 'cloak', 'rest', 'phasers', 'warp', 'dock', 'damages',
  'torpedo', 'capture', 'help', 'visual', 'computer', 'ram', 'undock', 'shields', 'abandon', 'srscan', 'status', 'move', 'torpedo', 'phasers',
];

/** The answer the surface gives each other question. */
const ANSWERS: Partial<Record<TrekQuestion, string[]>> = {
  length: ['s'], skill: ['n', 'f', 'g'], course: ['45', '200', '0', '300'], distance: ['0.5', '1.2', '0.1'], 'warp-factor': ['6', '3'], 'how-long': ['1'],
  'manual-automatic': ['a', 'm'], units: ['300', '0'], 'bank-units': ['200', '0'], 'bank-course': ['90'], spread: ['0.3'], 'torpedo-course': ['10', '120', '270'],
  burst: ['n', 'y'], 'burst-angle': ['5'], 'up-down': ['u', 'd'], request: ['ch', 't', 's', 'c', 'w'], quadrant: ['3'], 'quadrant-y': ['4'], sector: ['5'], 'sector-y': ['5'],
  range: ['1'], 'computer-distance': ['1'], 'computer-warp': ['5'], direction: ['90'], 'status-report': ['y'], another: ['n'], 'yes-no': ['y', 'n'], unknown: ['y', 'n', ''],
};

/** The markup of the bridge, hashed. */
const markup_hash = (root: HTMLElement): string => createHash('sha256').update(root.outerHTML).digest('hex').slice(0, 16);

/**
 * Plays a game through a bridge: the engine's terminal is the harness, and each question the bridge leaves open is answered by the surface.
 *
 * @param seed - The game's seed.
 * @param offset - Where in the command list the surface starts.
 * @returns What was seen at each question, and the sounds heard.
 */
async function game_play(seed: number, offset: number): Promise<{ seen: string[]; sounds: string[] }> {
  const sounds: string[] = [];
  const voice = { pill: (label: string): void => { sounds.push(`pill:${label}`); }, cue: (name: string): void => { sounds.push(name); } };
  const bridge: TrekBridge = new TrekBridge({ voice, leave: (): void => undefined }, seed);
  document.body.append(bridge.root);
  const harness = bridge.harness_get();
  const seen: string[] = [];
  let commands: number = offset;
  const used: Map<string, number> = new Map();
  let asked: number = 0;
  const terminal: TrekTerminal = {
    text_write: (text: string): void => { harness.text_take(text); },
    question_ask: async (prompt: string): Promise<string | null> => {
      asked += 1;
      // a game that will not end is ended: end of input
      if (asked > 400) return null;
      const answer: Promise<string | null> = harness.ask(prompt);
      await bridge.frames_settle();
      const open = harness.question_get();
      seen.push(`${asked}:${open?.question ?? 'answered'}:${markup_hash(bridge.root)}`);
      if (open !== null) {
        if (open.question === 'command') harness.answer(asked > 160 ? 'terminate' : COMMANDS[commands++ % COMMANDS.length] as string);
        else {
          const choices: string[] = ANSWERS[open.question] ?? [''];
          const n: number = used.get(open.question) ?? 0;
          used.set(open.question, n + 1);
          harness.answer(choices[n % choices.length] as string);
        }
      }
      return answer;
    },
    seconds_sleep: async (): Promise<void> => {},
    state_show: (state: TrekState): void => { harness.event_take('games.trek.state', state); },
  };
  const code: number = await trek_play(terminal, { seed, fast: 1, trace: 0, styled: false }, { saved: null });
  await bridge.frames_settle();
  seen.push(`end:${code}:${markup_hash(bridge.root)}`);
  bridge.root.remove();
  return { seen, sounds };
}

describe('games played through the bridge', () => {
  for (const [seed, offset] of [[42, 0], [7, 5], [128, 11], [3, 17], [99, 23]] as Array<[number, number]>) {
    it(`seed ${seed}: the same markup at every question, and the same sounds`, async () => {
      expect(await game_play(seed, offset)).toMatchSnapshot();
    }, 60_000);
  }
});

describe('the controls and the readout', () => {
  it('every question has the same control, before a readout and after', async () => {
    const states: TrekState[] = [];
    const script: string[] = ['', 's', 'n', 'pw', 'srscan', 'move', '45', '1', 'terminate', 'n'];
    const terminal: TrekTerminal = {
      text_write: (): void => undefined,
      question_ask: async (): Promise<string | null> => (script.length > 0 ? (script.shift() as string) : null),
      seconds_sleep: async (): Promise<void> => {},
      state_show: (state: TrekState): void => { states.push(state); },
    };
    await trek_play(terminal, { seed: 42, fast: 1, trace: 0, styled: false }, { saved: null });
    const questions: TrekQuestion[] = [
      'return', 'length', 'skill', 'password', 'tournament', 'command', 'course', 'distance', 'warp-factor', 'how-long', 'manual-automatic', 'units', 'bank-units',
      'bank-course', 'spread', 'torpedo-course', 'burst', 'burst-angle', 'up-down', 'request', 'quadrant', 'quadrant-y', 'sector', 'sector-y', 'range',
      'computer-distance', 'computer-warp', 'direction', 'password-verify', 'status-report', 'another', 'yes-no', 'unknown',
    ];
    const readouts = states.map((state: TrekState) => readout_build(state));
    expect(readouts).toMatchSnapshot();
    expect(questions.map((q: TrekQuestion) => [q, question_control(q, null), question_control(q, readouts[readouts.length - 1] ?? null)])).toMatchSnapshot();
    expect(question_control('constructor' as TrekQuestion, null)).toEqual({ kind: 'text' });
  });
});

describe('every line the picture plays', () => {
  it('plays each kind of line on a shown state, to the same markup and sounds', async () => {
    const states: TrekState[] = [];
    const script: string[] = ['', 's', 'n', 'pw', 'srscan', 'terminate', 'n'];
    const terminal: TrekTerminal = {
      text_write: (): void => undefined,
      question_ask: async (): Promise<string | null> => (script.length > 0 ? (script.shift() as string) : null),
      seconds_sleep: async (): Promise<void> => {},
      state_show: (state: TrekState): void => { states.push(state); },
    };
    await trek_play(terminal, { seed: 42, fast: 1, trace: 0, styled: false }, { saved: null });
    const sounds: string[] = [];
    const voice = { pill: (label: string): void => { sounds.push(`pill:${label}`); }, cue: (name: string): void => { sounds.push(name); } };
    const bridge: TrekBridge = new TrekBridge({ voice, leave: (): void => undefined }, 42);
    document.body.append(bridge.root);
    const harness = bridge.harness_get();
    harness.event_take('games.trek.state', states[0]);
    await bridge.frames_settle();
    const seen: string[] = [markup_hash(bridge.root)];
    const lines: string[] = [
      'Torpedo track:\n', '   3.0    4.0\n', '   3.5    4.5\n', 'Torpedo missed\n', 'Torpedo track, torpedo number 2:\n', '   2.0    2.0\n',
      '*** Klingon at 2,2 destroyed ***\n', 'Starbase at 1,1 destroyed\n', 'Spock: Star at 3,3 gone nova\n', 'Photon tubes misfire\n',
      '300 unit hit on Klingon at 4,4\n', 'HIT: 200 units from 1,2, shields absorb 50%, effective hit 100\n', 'HIT: 150 units\n',
      'Klingon at 5,5 moves to 6,6\n', 'Klingon at 0,0 escapes to quadrant 0,0\n', 'Klingon at 9,9 escapes to quadrant 7,7\n', 'Klingon at 4,0 escapes to quadrant 1,9\n',
      'RED ALERT: supernova occurring at 7,7\n', '  in quadrant 3,3.  Caution is advised\n', 'nothing at all\n',
    ];
    for (const line of lines) {
      harness.text_take(line);
      await bridge.frames_settle();
      seen.push(markup_hash(bridge.root));
    }
    harness.event_take('games.trek.state', states[states.length - 1]);
    await bridge.frames_settle();
    seen.push(markup_hash(bridge.root));
    bridge.root.remove();
    expect({ seen, sounds }).toMatchSnapshot();
  });
});
