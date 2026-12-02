/**
 * @file trek, against the original: every fixture game's transcript is the
 * one the NetBSD C printed for the same seed and the same answers
 * (tests/fixtures/trek, recorded from the C built with glibc's random()),
 * byte for byte. Then the pieces the transcripts cannot reach: the dump
 * slot, a win and its promotion, the styled scans and the flags; and the
 * branches of the long routines (events, phaser, computer, move, torped,
 * warp, srscan) no transcript takes, each pinned by its exact output and
 * state on a game laid out by setup().
 */
import { describe, it, expect, beforeEach } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const chalk = (await import('chalk')).default;
const { trek_play, trekArgs_parse } = await import('../src/trek.js');
const { trekLine_style } = await import('../src/style.js');
const { TrekIO, TrekReset } = await import('../src/io.js');
const { TrekRandom } = await import('../src/rand.js');
const { state_create } = await import('../src/state.js');
const { win } = await import('../src/win.js');
const {
  ENTERPRISE, QUEENE, E_HIDDEN, E_GHOST, E_KDESB, E_ENSLV, MAXEVENTS, E_LRTB, E_KATSB, E_ISSUE, E_REPRO, E_FIXDV, DOCKED, GREEN,
  MAXDISTR, MAXKLQUAD, NQUADS, NSECTS, SSRADIO, SINS, COMPUTER, SRSCAN, EMPTY, KLINGON, BASE, HOLE,
} = await import('../src/consts.js');
const { setup } = await import('../src/setup.js');
const { events } = await import('../src/events.js');
const { phaser } = await import('../src/phaser.js');
const { computer } = await import('../src/computer.js');
const { move } = await import('../src/move.js');
const { torped } = await import('../src/torped.js');
const { srscan } = await import('../src/srscan.js');
const { warp } = await import('../src/warp.js');
const { compkldist } = await import('../src/compkl.js');
const { skiptonl } = await import('../src/getpar.js');
const { abandon } = await import('../src/abandon.js');
const { setwarp } = await import('../src/setwarp.js');
const { dumpssradio } = await import('../src/dumpssradio.js');
const { schedule } = await import('../src/schedule.js');
const { sprintf } = await import('../src/printf.js');
const { snapshot_take, snapshot_restore } = await import('../src/state.js');
type TrekTerminal = import('../src/io.js').TrekTerminal;
type Trek = import('../src/context.js').Trek;
type TrekDump = import('../src/context.js').TrekDump;
type TrekState = import('../src/state.js').TrekState;
type TrekEvent = import('../src/state.js').TrekEvent;
type Snapshot = import('../src/state.js').Snapshot;
type Now = import('../src/state.js').Now;
type Quad = import('../src/state.js').Quad;
type XY = import('../src/state.js').XY;

/** A scripted terminal and the transcript of what it was shown. */
interface ScriptedTerminal {
  /** The terminal the game plays on. */
  terminal: TrekTerminal;
  /** Everything the terminal was shown, prompts included. */
  transcript_get: () => string;
}

/** A game on a scripted terminal and the transcript of what it printed. */
interface ScriptedTrek {
  /** The game: state, terminal and random numbers. */
  t: Trek;
  /** Everything printed so far, the game's output flushed first. */
  transcript_get: () => string;
}

const FIXTURES: string = join(process.cwd(), 'tests', 'fixtures', 'trek');

/**
 * Strips the ANSI colour codes from text.
 *
 * @param text - Styled text.
 * @returns The text without its escape sequences.
 */
const text_unstyle: (text: string) => string = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, '');

/**
 * Makes a terminal that answers from a script and keeps what it is shown; EOF when the script ends.
 *
 * @param script - The answers, in order.
 * @returns The terminal and its transcript.
 */
function scriptedTerminal_make(script: string[]): ScriptedTerminal {
  let out: string = '';
  const terminal: TrekTerminal = {
    text_write: (text: string): void => { out += text; },
    question_ask: async (prompt: string): Promise<string | null> => { out += prompt; return script.length > 0 ? (script.shift() as string) : null; },
    seconds_sleep: async (): Promise<void> => {},
  };
  return { terminal, transcript_get: (): string => out };
}

/**
 * Reads the lines of an input fixture.
 *
 * @param file - The fixture's path.
 * @returns Its lines, without a trailing empty one.
 */
function script_read(file: string): string[] {
  const lines: string[] = readFileSync(file, 'utf8').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}


describe('trek plays as the original', () => {
  const games: string[] = readdirSync(FIXTURES).filter((name: string): boolean => name.endsWith('.in')).sort();

  it('has fixture games', () => {
    expect(games.length).toBeGreaterThan(4);
  });

  for (const game of games) {
    it(`${game}: the C's transcript, byte for byte`, async () => {
      const seed: number = Number(/-(\d+)\.in$/.exec(game)?.[1]);
      const { terminal, transcript_get } = scriptedTerminal_make(script_read(join(FIXTURES, game)));
      const code: number = await trek_play(terminal, { seed, fast: 1, trace: 0, styled: false }, { saved: null });
      expect(transcript_get()).toBe(readFileSync(join(FIXTURES, game.replace(/\.in$/, '.out')), 'utf8'));
      expect([0, 1]).toContain(code);
    }, 30_000);
  }
});

describe('the dump slot', () => {
  it('dump keeps the game, and a restart length brings it back', async () => {
    const dump: TrekDump = { saved: null };
    const first: ScriptedTerminal = scriptedTerminal_make(['', 's', 'n', 'pw', 'srscan', 'dump', 'terminate', 'y', 'restart', 'srscan', 'terminate', 'n']);
    expect(await trek_play(first.terminal, { seed: 9, fast: 1, trace: 0, styled: false }, dump)).toBe(0);
    expect(dump.saved).not.toBeNull();
    const scans: string[] = first.transcript_get().split('Short range sensor scan').slice(2).map((scan: string): string => scan.split('\nCommand')[0] as string);
    expect(scans).toHaveLength(2);
    expect(scans[1]).toBe(scans[0]);
  });

  it('restart with nothing dumped says so and asks again', async () => {
    const { terminal, transcript_get } = scriptedTerminal_make(['', 'restart', 's', 'n', 'pw', 'terminate', 'n']);
    expect(await trek_play(terminal, { seed: 9, fast: 1, trace: 0, styled: false }, { saved: null })).toBe(0);
    expect(transcript_get()).toContain('cannot restart\nWhat length game: ');
  });
});

describe('winning', () => {
  it('congratulates, scores, promotes a clean captain, and asks for another game', async () => {
    const { terminal, transcript_get } = scriptedTerminal_make(['']);
    const t: Trek = { s: state_create(), io: new TrekIO(terminal), rnd: new TrekRandom(1), dump: { saved: null } };
    Object.assign(t.s.Game, { skill: 2, killk: 20, helps: 0, killb: 0, killinhab: 0, kills: 0, deaths: 0 });
    Object.assign(t.s.Param, { klingpwr: 400, date: 2000 });
    Object.assign(t.s.Now, { date: 2002, klings: 0 });
    t.s.Ship.ship = ENTERPRISE;
    await expect(win(t)).rejects.toBeInstanceOf(TrekReset);
    t.io.fflush();
    expect(transcript_get()).toContain('Congratulations, you have saved the Federation');
    expect(transcript_get()).toContain('from fair to good');
  });
});

/**
 * Makes a game state on a scripted terminal, for one routine at a time.
 *
 * @param script - The answers, in order.
 * @returns The game and its transcript.
 */
function scriptedTrek_make(script: string[]): ScriptedTrek {
  const { terminal, transcript_get } = scriptedTerminal_make(script);
  const t: Trek = { s: state_create(), io: new TrekIO(terminal), rnd: new TrekRandom(3), dump: { saved: null } };
  return { t, transcript_get: (): string => { t.io.fflush(); return transcript_get(); } };
}

describe('routines the transcripts rarely reach', () => {
  it('abandon: a captain with captives to trade is put in charge of the Faire Queene', async () => {
    const { t, transcript_get } = scriptedTrek_make([]);
    Object.assign(t.s.Game, { skill: 1, captives: 40 });
    Object.assign(t.s.Now, { bases: 1 });
    t.s.Now.base[0] = { x: 2, y: 3 };
    Object.assign(t.s.Ship, { ship: ENTERPRISE, cond: 0, crew: 300, quadx: 0, quady: 0, sectx: 4, secty: 4 });
    t.s.Param.damprob.fill(100);
    t.s.Event.forEach((e: TrekEvent): void => { e.date = 1e300; e.evcode = 0; });
    for (const row of t.s.Sect) row.fill('.');
    await abandon(t, 0);
    expect(t.s.Ship.ship).toBe(QUEENE);
    expect(transcript_get()).toContain('Entire crew of 300 left to die in outer space');
    expect(transcript_get()).toContain('the Fairie Queene');
    await abandon(t, 0);
    expect(transcript_get()).toContain('You may not abandon ye Faire Queene');
  });

  it('setwarp: refuses below 1 and above 10, warns above 6', async () => {
    const { t, transcript_get } = scriptedTrek_make(['0.5', '11', '8', '-1']);
    for (let n: number = 0; n < 4; n++) await setwarp(t, 0);
    expect(transcript_get()).toContain('Minimum warp speed is 1.0');
    expect(transcript_get()).toContain('Maximum speed is warp 10.0');
    expect(transcript_get()).toContain('Damage to warp engines may occur above warp 6.0');
    expect(t.s.Ship.warp).toBe(8);
    expect(t.s.Ship.warp3).toBe(512);
  });

  it('dumpssradio: a ghost call is cleared, a hidden one stays (as the C, which switches on the hidden code)', () => {
    const { t, transcript_get } = scriptedTrek_make([]);
    t.s.Event.forEach((e: TrekEvent): void => { e.evcode = 0; });
    t.s.Quad[1]![2]!.qsystemname = 5;
    const ghost: number = schedule(t, E_ENSLV | E_GHOST, 1, 1, 2, 5);
    t.s.Event[ghost]!.evcode |= E_HIDDEN;
    const hidden: number = schedule(t, E_KDESB, 1, 3, 3, 0);
    t.s.Event[hidden]!.evcode |= E_HIDDEN;
    expect(dumpssradio(t)).toBe(0);
    expect(transcript_get()).toMatch(/Starsystem .+ in quadrant 1,2 is no longer distressed/);
    expect(t.s.Event[ghost]!.evcode).toBe(0);
    expect(t.s.Event[hidden]!.evcode).toBe(E_KDESB | E_HIDDEN);
  });

  it('schedule: a full queue is fatal, as errx', () => {
    const { t, transcript_get } = scriptedTrek_make([]);
    t.s.Event.forEach((e: TrekEvent): void => { e.evcode = 1; });
    expect(() => schedule(t, E_KDESB, 1, 0, 0, 0)).toThrow('trek exited 1');
    expect(transcript_get()).toContain('Cannot schedule event');
    expect(MAXEVENTS).toBe(t.s.Event.length);
  });

  it('a snapshot restores in place: what a routine holds stays the live state', () => {
    const s: TrekState = state_create();
    s.Now.date = 2100;
    s.Quad[0]![0]!.stars = 4;
    const snap: Snapshot = snapshot_take(s);
    const held: Now = s.Now;
    const quad: Quad = s.Quad[0]![0]!;
    s.Now.date = 2200;
    quad.stars = 9;
    snapshot_restore(s, snap);
    expect(held.date).toBe(2100);
    expect(quad.stars).toBe(4);
    expect(s.Now).toBe(held);
  });
});

describe('printf, as C', () => {
  it('pads, signs, rounds half to even, and takes widths from arguments', () => {
    expect(sprintf('%5d|%-5d|%05d|%+d|% d', 42, 42, 42, 42, 42)).toBe('   42|42   |00042|+42| 42');
    expect(sprintf('%.0f %.0f %.1f %.2f', 2.5, 3.5, 0.25, 1.005)).toBe('2 4 0.2 1.00');
    expect(sprintf('%*d|%-*s|%.*f', 4, 7, 3, 'a', 1, 2.25)).toBe('   7|a  |2.2');
    expect(sprintf('%x %o %X %c %c %%', 255, 8, 255, 65, 'B')).toBe('ff 10 FF A B %');
    expect(sprintf('%e %g %g', 12345.678, 0.0001, 1e20)).toBe('1.234568e+04 0.0001 1e+20');
    expect(sprintf('%14.14s|%-3s|%ld', 'abcdefghijklmnopq', 'x', 7)).toBe('abcdefghijklmn|x  |7');
  });
});

describe('the styled scans', () => {
  beforeEach(() => { chalk.level = 1; });

  it('a short range row keeps its columns, wears glyphs, colours its condition', () => {
    const row: string = '1 . * # @ K E . . . . 1   condition     RED';
    const shown: string = trekLine_style(row);
    expect(shown).not.toBe(row);
    expect(text_unstyle(shown)).toBe('1 · ✶ ◈ ◉ K E · · · · 1   condition     RED');
    expect(shown).toContain(chalk.red.bold('RED'));
    expect(text_unstyle(shown).length).toBe(row.length);
  });

  it('a long range row colours its counts by place, and other lines pass', () => {
    const row: string = '0 !   7 ! 113 ! /// !';
    expect(text_unstyle(trekLine_style(row))).toBe(row);
    expect(trekLine_style(row)).toContain(chalk.red.bold('1'));
    expect(trekLine_style('Command: ')).toBe('Command: ');
  });

  it('styled play shows the same words as classic', async () => {
    const script: string[] = ['', 's', 'n', 'pw', 'lrscan', 'terminate', 'n'];
    const classic: ScriptedTerminal = scriptedTerminal_make([...script]);
    await trek_play(classic.terminal, { seed: 5, fast: 1, trace: 0, styled: false }, { saved: null });
    const styled: ScriptedTerminal = scriptedTerminal_make([...script]);
    await trek_play(styled.terminal, { seed: 5, fast: 1, trace: 0, styled: true }, { saved: null });
    expect(styled.transcript_get()).not.toBe(classic.transcript_get());
    expect(text_unstyle(styled.transcript_get()).replace(/·/g, '.').replace(/✶/g, '*').replace(/◈/g, '#').replace(/◉/g, '@')).toBe(classic.transcript_get());
  });
});

describe('the flags', () => {
  it('reads --classic, -f, -s, --seed and --credits, and refuses anything else by name', () => {
    expect(trekArgs_parse(['--classic', '-f', '-f', '--seed', '42'], 7)).toEqual({ classic: true, fast: 3, seed: 42, credits: false });
    expect(trekArgs_parse(['-s'], 7)).toEqual({ classic: false, fast: 0, seed: 7, credits: false });
    expect(trekArgs_parse(['--credits'], 7)).toEqual({ classic: false, fast: 1, seed: 7, credits: true });
    expect(trekArgs_parse(['--warp'], 7)).toEqual({ refusal: "trek: unknown option '--warp'\ntrek: usage: trek [--classic] [-f | -s] [--seed N] [--credits]" });
    expect(trekArgs_parse(['extra'], 7)).toEqual({ refusal: 'trek: usage: trek [--classic] [-f | -s] [--seed N] [--credits]' });
    expect(trekArgs_parse(['--seed'], 7)).toHaveProperty('refusal');
  });
});

describe('the credits', () => {
  it('the credits command shows them at the Command: prompt, last in ? and free of time', async () => {
    const { terminal, transcript_get } = scriptedTerminal_make(['', 's', 'n', 'pw', '?', 'credits', 'terminate', 'n']);
    await trek_play(terminal, { seed: 42, fast: 1, trace: 0, styled: false });
    const shown: string = transcript_get();
    expect(shown).toContain('Ported line for line to TypeScript by Rudolph Pienaar');
    expect(shown).toContain('https://chrisproject.org');
    expect(shown).toMatch(/warp\s+credits\n/);
    const dates: string[] = [...shown.matchAll(/stardate\s+([\d.]+)/g)].map((m: RegExpMatchArray): string => m[1] as string);
    expect(new Set(dates).size).toBe(1);
  });
});

describe('the state shown', () => {
  it('is shown at every Command: prompt, as a deep copy, and prints nothing', async () => {
    const shown: TrekState[] = [];
    const script: string[] = ['', 's', 'n', 'pw', 'srscan', 'terminate', 'n'];
    let out: string = '';
    const terminal: TrekTerminal = {
      text_write: (text: string): void => { out += text; },
      question_ask: async (prompt: string): Promise<string | null> => { out += prompt; return script.length > 0 ? (script.shift() as string) : null; },
      seconds_sleep: async (): Promise<void> => {},
      state_show: (state: TrekState): void => { shown.push(state); },
    };
    await trek_play(terminal, { seed: 42, fast: 1, trace: 0, styled: false }, { saved: null });
    // one state per Command: prompt (srscan, terminate), none for the setup questions
    expect(shown.length).toBe((out.match(/\nCommand: /g) ?? []).length);
    expect(shown.length).toBeGreaterThanOrEqual(2);
    const first: TrekState = shown[0] as TrekState;
    expect(first.Ship.energy).toBeGreaterThan(0);
    expect(first.Now.klings).toBeGreaterThan(0);
    expect(first.Quad.length).toBe(8);
    expect(first.Sect.length).toBe(10);
    // a copy: the host's keeping an old state does not hold the live one
    expect(shown[1]).not.toBe(first);
    expect((shown[1] as TrekState).Ship).not.toBe(first.Ship);
    // nothing printed for it: the transcript is the game's own words only
    expect(out).not.toContain('state');
  });

  it('a styled game shows its state too: the styling wrapper passes it through', async () => {
    const shown: TrekState[] = [];
    const script: string[] = ['', 's', 'n', 'pw', 'terminate', 'n'];
    const terminal: TrekTerminal = {
      text_write: (): void => undefined,
      question_ask: async (): Promise<string | null> => (script.length > 0 ? (script.shift() as string) : null),
      seconds_sleep: async (): Promise<void> => {},
      state_show: (state: TrekState): void => { shown.push(state); },
    };
    await trek_play(terminal, { seed: 42, fast: 1, trace: 0, styled: true }, { saved: null });
    expect(shown.length).toBeGreaterThanOrEqual(1);
  });

  it('end of input is asked for once: after a null the terminal is not asked again, and the game ends', async () => {
    let asks: number = 0;
    let nulls: number = 0;
    const script: string[] = ['', 's', 'n', 'pw'];
    const terminal: TrekTerminal = {
      text_write: (): void => undefined,
      question_ask: async (): Promise<string | null> => { asks++; if (script.length > 0) return script.shift() as string; nulls++; return null; },
      seconds_sleep: async (): Promise<void> => {},
    };
    const code: number = await trek_play(terminal, { seed: 42, fast: 1, trace: 0, styled: false }, { saved: null });
    expect(nulls).toBe(1);
    expect(asks).toBe(5);
    expect(code).toBe(1);
  });

  it('a terminal without state_show is never asked for it', async () => {
    const { terminal, transcript_get } = scriptedTerminal_make(['', 's', 'n', 'pw', 'terminate', 'n']);
    await trek_play(terminal, { seed: 42, fast: 1, trace: 0, styled: false }, { saved: null });
    expect(transcript_get()).toContain('\nCommand: ');
  });
});

/** A game laid out by setup() on a scripted terminal, its input ready for one routine. */
interface SetTrek {
  /** The game: state, terminal and random numbers. */
  t: Trek;
  /** What was printed since the game was laid out, the game's output flushed first. */
  shown_get: () => string;
}

/**
 * Lays out a short novice game with setup(), then reads past the password's newline as play() does.
 *
 * @param seed - The random seed.
 * @param script - The answers the routine under test will read, in order.
 * @returns The game and what it prints from here on.
 */
async function trekSet_make(seed: number, script: string[]): Promise<SetTrek> {
  const { terminal, transcript_get } = scriptedTerminal_make(['s', 'n', 'pw', ...script]);
  const t: Trek = { s: state_create(), io: new TrekIO(terminal), rnd: new TrekRandom(seed), dump: { saved: null } };
  t.s.Etc.fast = 1;
  await setup(t);
  await skiptonl(t, 0);
  await t.io.getchar();
  t.io.fflush();
  const start: number = transcript_get().length;
  return { t, shown_get: (): string => { t.io.fflush(); return transcript_get().slice(start); } };
}

/**
 * Empties the current quadrant but for the ship, placed at a sector.
 *
 * @param t - The game.
 * @param sectx - The ship's sector row.
 * @param secty - The ship's sector column.
 */
function quadrant_clear(t: Trek, sectx: number, secty: number): void {
  for (const row of t.s.Sect) row.fill(EMPTY);
  t.s.Etc.nkling = 0;
  t.s.Quad[t.s.Ship.quadx]![t.s.Ship.quady]!.klings = 0;
  t.s.Ship.sectx = sectx;
  t.s.Ship.secty = secty;
  t.s.Sect[sectx]![secty] = t.s.Ship.ship;
}

/**
 * Puts a Klingon into the current quadrant and sorts the list by distance.
 *
 * @param t - The game.
 * @param x - The sector row.
 * @param y - The sector column.
 * @param power - Its power.
 */
function klingon_put(t: Trek, x: number, y: number, power: number): void {
  Object.assign(t.s.Etc.klingon[t.s.Etc.nkling++]!, { x, y, power, srndreq: 0 });
  t.s.Sect[x]![y] = KLINGON;
  t.s.Quad[t.s.Ship.quadx]![t.s.Ship.quady]!.klings = t.s.Etc.nkling;
  compkldist(t, 1);
}

/**
 * Empties the event list and sets how long this move takes.
 *
 * @param t - The game.
 * @param time - Move.time.
 */
function eventsQuiet_make(t: Trek, time: number): void {
  for (const e of t.s.Event) { e.evcode = 0; e.date = 1e300; }
  t.s.Now.eventptr.fill(-1);
  t.s.Move.time = time;
}

/**
 * Lists the events pending: code, quadrant, system name and date.
 *
 * @param t - The game.
 * @returns One row per pending event, in slot order.
 */
function eventsLeft_list(t: Trek): Array<Array<number | string>> {
  return t.s.Event.filter((e: TrekEvent): boolean => e.evcode !== 0).map((e: TrekEvent): Array<number | string> => [e.evcode, e.x, e.y, e.systemname, e.date.toFixed(6)]);
}

describe('events, case by case', () => {
  it('LRTB: no pull while docked', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Ship.cond = DOCKED;
    schedule(t, E_LRTB, 0.05, 0, 0, 0);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Ship.quadx, t.s.Ship.quady, t.s.Ship.sectx, t.s.Ship.secty, t.s.Move.time]).toEqual([6, 2, 9, 3, 0.1]);
    expect(eventsLeft_list(t)).toEqual([[1, 0, 0, 0, '3704.567644']]);
  });

  it('LRTB: a pull to the quadrant we are in moves nothing', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    for (const row of t.s.Quad) for (const q of row) q.klings = 0;
    t.s.Now.klings = 3;
    t.s.Quad[t.s.Ship.quadx]![t.s.Ship.quady]!.klings = 3;
    schedule(t, E_LRTB, 0.05, 0, 0, 0);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Ship.quadx, t.s.Ship.quady, t.s.Ship.sectx, t.s.Ship.secty, t.s.Move.time]).toEqual([6, 2, 9, 3, 0.1]);
  });

  it('KATSB: forgotten with no bases left', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Now.bases = 0;
    schedule(t, E_KATSB, 0.05, 0, 0, 0);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect(eventsLeft_list(t)).toEqual([]);
  });

  it('KATSB: another base under attack does not stop this one; radio out, the call is hidden', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Now.bases = 1;
    t.s.Now.base[0] = { x: 2, y: 3 };
    t.s.Quad[2]![3]!.klings = 2;
    schedule(t, E_KDESB, 50, 5, 5, 0);
    schedule(t, E_FIXDV, 50, 0, 0, SSRADIO);
    schedule(t, E_KATSB, 0.05, 0, 0, 0);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect(eventsLeft_list(t)).toEqual([[3, 5, 5, 0, '3750.000000'], [7, 0, 0, 8, '3750.000000'], [2, 0, 0, 0, '3700.953529'], [131, 2, 3, 0, '3720.307108']]);
  });

  it('KDESB: ignored once the base is gone', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Quad[4]![4]!.bases = 0;
    t.s.Quad[4]![4]!.klings = 2;
    schedule(t, E_KDESB, 0.05, 4, 4, 0);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect(eventsLeft_list(t)).toEqual([]);
  });

  it('KDESB: the base in this quadrant falls, Spock reports', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    const { quadx, quady } = t.s.Ship;
    t.s.Quad[quadx]![quady]!.klings = 1;
    const bases: number = t.s.Now.bases;
    schedule(t, E_KDESB, 0.05, quadx, quady, 0);
    await events(t, 0);
    expect(shown_get()).toBe('\nSpock: Starbase at 7,7 destroyed\n');
    expect([bases, t.s.Now.bases, t.s.Quad[quadx]![quady]!.bases]).toEqual([5, 4, 0]);
  });

  it('KDESB: a base in another quadrant falls', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    const other: XY = t.s.Now.base[1]!;
    t.s.Quad[other.x]![other.y]!.klings = 1;
    schedule(t, E_KDESB, 0.05, other.x, other.y, 0);
    await events(t, 0);
    expect(shown_get()).toBe('Uhura: Starfleet command reports that the starbase in\n   quadrant 2,2 has been destroyed\n');
    expect([t.s.Now.bases, t.s.Quad[other.x]![other.y]!.bases]).toEqual([4, 0]);
  });

  it('ISSUE: thrown away with too many distress calls out', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Ship.distressed = MAXDISTR;
    schedule(t, E_ISSUE, 0.05, 0, 0, 0);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect(eventsLeft_list(t)).toEqual([[4, 0, 0, 0, '3700.953529']]);
  });

  it('ISSUE while resting: the captain is asked to cancel the rest, and yes cuts the move', async () => {
    const { t, shown_get } = await trekSet_make(11, ['y']);
    eventsQuiet_make(t, 0.4);
    t.s.Move.resting = 1;
    schedule(t, E_ISSUE, 0.05, 0, 0, 0);
    await events(t, 0);
    expect(shown_get()).toBe('\nUhura: Captain, starsystem Scalos IV in quadrant 7,7 is under attack\n');
    expect(t.s.Move.time.toFixed(6)).toBe('0.050000');
  });

  it('ENSLV: no Klingons left, the system gets its name back', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Quad[3]![3]!.klings = 0;
    t.s.Quad[3]![3]!.qsystemname = 0o200 | 4;
    schedule(t, E_ENSLV, 0.05, 3, 3, 7);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Quad[3]![3]!.qsystemname, eventsLeft_list(t)]).toEqual([7, []]);
  });

  it('ENSLV: radio out, the first baby is hidden', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Quad[3]![3]!.klings = 2;
    schedule(t, E_FIXDV, 50, 0, 0, SSRADIO);
    schedule(t, E_ENSLV, 0.05, 3, 3, 7);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect(eventsLeft_list(t)).toEqual([[7, 0, 0, 8, '3750.000000'], [134, 3, 3, 7, '3701.836407']]);
  });

  it('REPRO: no Klingons left, the call ends and the name comes back', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Quad[3]![3]!.klings = 0;
    schedule(t, E_REPRO, 0.05, 3, 3, 7);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Quad[3]![3]!.qsystemname, eventsLeft_list(t)]).toEqual([7, []]);
  });

  it('REPRO: the galaxy is full at 127', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Quad[3]![3]!.klings = 2;
    t.s.Now.klings = 127;
    schedule(t, E_REPRO, 0.05, 3, 3, 7);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Now.klings, t.s.Quad[3]![3]!.klings, eventsLeft_list(t)]).toEqual([127, 2, [[6, 3, 3, 7, '3701.857058']]]);
  });

  it('REPRO: a full quadrant sends the child next door, past a full one and a supernova', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    expect(t.s.Ship.quady).toBeLessThan(6);
    eventsQuiet_make(t, 0.1);
    t.s.Quad[7]![7]!.klings = MAXKLQUAD;
    t.s.Quad[6]![6]!.klings = MAXKLQUAD;
    t.s.Quad[6]![7]!.stars = -1;
    t.s.Quad[7]![6]!.klings = 1;
    const klings: number = t.s.Now.klings;
    schedule(t, E_REPRO, 0.05, 7, 7, 7);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Now.klings - klings, t.s.Quad[7]![7]!.klings, t.s.Quad[7]![6]!.klings, t.s.Quad[6]![7]!.klings]).toEqual([1, 9, 2, 0]);
  });

  it('REPRO: a full quadrant with every neighbour full cannot have the child yet', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    for (const [x, y] of [[0, 0], [0, 1], [1, 0], [1, 1]] as Array<[number, number]>) t.s.Quad[x]![y]!.klings = MAXKLQUAD;
    const klings: number = t.s.Now.klings;
    schedule(t, E_REPRO, 0.05, 0, 0, 7);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Now.klings - klings, eventsLeft_list(t)]).toEqual([0, [[6, 0, 0, 7, '3701.857058']]]);
  });

  it('REPRO: a child born in our quadrant is placed in a sector, the list recomputed fresh', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    const { quadx, quady } = t.s.Ship;
    quadrant_clear(t, 5, 5);
    t.s.Quad[quadx]![quady]!.klings = 1;
    schedule(t, E_REPRO, 0.05, quadx, quady, 7);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Etc.nkling, t.s.Etc.klingon[0], t.s.Sect.map((row: string[]): string => row.join(''))]).toEqual([1, { x: 7, y: 1, power: 250, dist: 4.47213595499958, avgdist: 2.23606797749979, srndreq: 0 }, ['..........', '..........', '..........', '..........', '..........', '.....E....', '..........', '.K........', '..........', '..........']]);
  });

  it('REPRO: a child born beside a Klingon that has moved keeps the average', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    const { quadx, quady } = t.s.Ship;
    quadrant_clear(t, 5, 5);
    klingon_put(t, 1, 1, 200);
    t.s.Etc.klingon[0]!.avgdist = 9;
    schedule(t, E_REPRO, 0.05, quadx, quady, 7);
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Etc.nkling, t.s.Etc.klingon.slice(0, 2)]).toEqual([2, [{ x: 7, y: 1, power: 250, dist: 4.47213595499958, avgdist: 4.47213595499958, srndreq: 0 }, { x: 1, y: 1, power: 200, dist: 5.656854249492381, avgdist: 5.656854249492381, srndreq: 0 }]]);
  });

  it('FIXDV: SINS fixed while docked needs no recalibration', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Ship.cond = DOCKED;
    schedule(t, E_FIXDV, 0.05, 0, 0, SINS);
    await events(t, 0);
    expect(shown_get()).toBe('Chekov reports repair work on the navigation system finished.\n');
    expect(t.s.Ship.sinsbad).toBe(0);
  });

  it('cloaked, the move eats energy', async () => {
    const { t, shown_get } = await trekSet_make(11, []);
    eventsQuiet_make(t, 0.1);
    t.s.Ship.cloaked = 1;
    await events(t, 0);
    expect(shown_get()).toBe('');
    expect([t.s.Ship.energy, t.s.Ship.shield]).toEqual([4901, 1500]);
  });
});

describe('phaser, mode by mode', () => {
  it('a newline with the computer out picks manual; zero units fires nothing', async () => {
    const { t, shown_get } = await trekSet_make(12, ['', '0']);
    Object.assign(t.s.Ship, { shldup: 0, cond: GREEN });
    quadrant_clear(t, 5, 5);
    klingon_put(t, 2, 5, 200);
    schedule(t, E_FIXDV, 50, 0, 0, COMPUTER);
    await phaser(t, 0);
    expect(shown_get()).toBe('computer damaged, manual mode selected\n5000 units available\n\nBank 0:\nunits: ');
    expect(t.s.Ship.energy).toBe(5000);
  });

  it('a newline with the scanners out picks manual; negative units ends it', async () => {
    const { t, shown_get } = await trekSet_make(12, ['', '-1']);
    Object.assign(t.s.Ship, { shldup: 0, cond: GREEN });
    quadrant_clear(t, 5, 5);
    klingon_put(t, 2, 5, 200);
    schedule(t, E_FIXDV, 50, 0, 0, SRSCAN);
    await phaser(t, 0);
    expect(shown_get()).toBe('S.R. scanners damaged, manual mode selected\n5000 units available\n\nBank 0:\nunits: ');
  });

  it('manual: too many units asks again, and the units are charged all the same, as the C does', async () => {
    const { t, shown_get } = await trekSet_make(12, ['', 'm', '6000', '100', '180', '1', '0']);
    Object.assign(t.s.Ship, { shldup: 0, cond: GREEN });
    quadrant_clear(t, 5, 5);
    klingon_put(t, 2, 5, 200);
    klingon_put(t, 3, 5, 200);
    await phaser(t, 0);
    expect(shown_get()).toBe([
      'Manual or automatic: 5000 units available',
      '',
      'Bank 0:',
      'units: available energy exceeded.  -1000 units available',
      '',
      'Bank 0:',
      'units: available energy exceeded.  -1100 units available',
      '',
      'Bank 0:',
      'units: available energy exceeded.  -1280 units available',
      '',
      'Bank 0:',
      'units: available energy exceeded.  -1281 units available',
      '',
      'Bank 0:',
      'units: ',
    ].join('\n'));
    expect([t.s.Ship.energy, t.s.Etc.nkling, t.s.Etc.klingon[0]!.power, t.s.Etc.klingon[1]!.power]).toEqual([-1281, 2, 200, 200]);
  });

  it('manual, traced: a wide bank aimed away misses everything; a one-unit bank is spent on the first Klingon', async () => {
    const { t, shown_get } = await trekSet_make(12, ['', 'm', '100', '180', '1', '1', '0', '0', '0']);
    Object.assign(t.s.Ship, { shldup: 0, cond: GREEN });
    quadrant_clear(t, 5, 5);
    klingon_put(t, 2, 5, 200);
    klingon_put(t, 3, 5, 200);
    t.s.Trace = 1;
    await phaser(t, 0);
    expect(shown_get()).toBe([
      'Manual or automatic: 5000 units available',
      '',
      'Bank 0:',
      'units: course: spread: ',
      'Bank 1:',
      'units: course: spread: ',
      'Bank 2:',
      'units: b0 u100 a3.14 s1.00',
      'b1 u1 a0.00 s0.00',
      'b2 u0',
      'b3 u0',
      'b4 u0',
      'b5 u0',
      '',
      'Phaser bank 0 fires:',
      '',
      'Phaser bank 1 fires:',
      '1 unit hit on Klingon at 3,5',
      '',
      '100 units expended on empty space',
      '',
    ].join('\n'));
    expect([t.s.Ship.energy, t.s.Etc.nkling, t.s.Etc.klingon[0]!.power, t.s.Etc.klingon[1]!.power]).toEqual([4899, 2, 199, 200]);
  });

  it('automatic with the computer out falls back to manual', async () => {
    const { t, shown_get } = await trekSet_make(12, ['a', '-1']);
    Object.assign(t.s.Ship, { shldup: 0, cond: GREEN });
    quadrant_clear(t, 5, 5);
    klingon_put(t, 2, 5, 200);
    schedule(t, E_FIXDV, 50, 0, 0, COMPUTER);
    await phaser(t, 0);
    expect(shown_get()).toBe('Computer damaged, manual selected\n5000 units available\n\nBank 0:\nunits: ');
  });

  it('automatic: zero units ends it', async () => {
    const { t, shown_get } = await trekSet_make(12, ['a 0']);
    Object.assign(t.s.Ship, { shldup: 0, cond: GREEN });
    quadrant_clear(t, 5, 5);
    klingon_put(t, 2, 5, 200);
    await phaser(t, 0);
    expect(shown_get()).toBe('Phasers locked on target.  5000 units available\n');
    expect(t.s.Ship.energy).toBe(5000);
  });

  it('automatic, traced: too many units asks again; seven Klingons share six banks, the surplus is overkill', async () => {
    const { t, shown_get } = await trekSet_make(12, ['a 9000', '3000']);
    Object.assign(t.s.Ship, { shldup: 0, cond: GREEN });
    quadrant_clear(t, 5, 5);
    for (const [x, y] of [[0, 0], [0, 2], [0, 4], [0, 6], [0, 8], [9, 0], [9, 9]] as Array<[number, number]>) klingon_put(t, x, y, 50);
    t.s.Now.klings = 50;
    t.s.Trace = 1;
    await phaser(t, 0);
    expect(shown_get()).toBe([
      'Phasers locked on target.  5000 units available',
      'available energy exceeded.  5000 units available',
      'Units to fire: b0 hr308 u857 df307.59 af0.16',
      'b1 hr308 u640 df307.59 af0.16',
      'b2 hr318 u454 df318.08 af0.16',
      'b3 hr322 u295 df321.57 af0.16',
      'b4 hr322 u168 df321.57 af0.16',
      'b5 hr334 u76 df333.81 af0.15',
      '1088 units overkill',
      'b0 u308 a-0.20 s0.00',
      'b1 u308 a0.20 s0.00',
      'b2 u318 a2.36 s0.00',
      'b3 u322 a-0.54 s0.00',
      'b4 u322 a0.54 s0.00',
      'b5 u334 a-2.25 s0.00',
      '',
      'Phaser bank 0 fires:',
      '182 unit hit on Klingon at 0,4',
      '   *** Klingon at 0,4 destroyed ***',
      '87 unit hit on Klingon at 0,6',
      '   *** Klingon at 0,6 destroyed ***',
      '20 unit hit on Klingon at 9,9',
      '10 unit hit on Klingon at 0,2',
      '6 unit hit on Klingon at 0,8',
      '2 unit hit on Klingon at 9,0',
      '1 unit hit on Klingon at 0,0',
      '',
      'Phaser bank 1 fires:',
      '173 unit hit on Klingon at 9,9',
      '   *** Klingon at 9,9 destroyed ***',
      '85 unit hit on Klingon at 0,2',
      '   *** Klingon at 0,2 destroyed ***',
      '25 unit hit on Klingon at 0,8',
      '15 unit hit on Klingon at 9,0',
      '5 unit hit on Klingon at 0,0',
      '',
      'Phaser bank 2 fires:',
      '189 unit hit on Klingon at 0,8',
      '   *** Klingon at 0,8 destroyed ***',
      '67 unit hit on Klingon at 9,0',
      '   *** Klingon at 9,0 destroyed ***',
      '34 unit hit on Klingon at 0,0',
      '',
      'Phaser bank 3 fires:',
      '190 unit hit on Klingon at 0,0',
      '   *** Klingon at 0,0 destroyed ***',
      '',
      'Phaser bank 4 fires:',
      '',
      'Phaser bank 5 fires:',
      '',
      '1909 units expended on empty space',
      '',
    ].join('\n'));
    expect([t.s.Ship.energy, t.s.Etc.nkling]).toEqual([2000, 0]);
  });

  it('automatic: one bank short is topped up from the surplus, the rest is overkill', async () => {
    const { t, shown_get } = await trekSet_make(12, ['a 2000']);
    Object.assign(t.s.Ship, { shldup: 0, cond: GREEN });
    quadrant_clear(t, 5, 5);
    klingon_put(t, 4, 5, 100);
    klingon_put(t, 1, 5, 200);
    await phaser(t, 0);
    expect(shown_get()).toBe([
      'Phasers locked on target.  5000 units available',
      '312 units overkill',
      '',
      'Phaser bank 0 fires:',
      '364 unit hit on Klingon at 4,5',
      '   *** Klingon at 4,5 destroyed ***',
      '120 unit hit on Klingon at 1,5',
      '',
      'Phaser bank 1 fires:',
      '664 unit hit on Klingon at 1,5',
      '   *** Klingon at 1,5 destroyed ***',
      '',
      '852 units expended on empty space',
      '',
    ].join('\n'));
    expect([t.s.Ship.energy, t.s.Etc.nkling]).toEqual([3000, 0]);
  });
});

describe('computer, request by request', () => {
  it('trajectory with the short range scanners out', async () => {
    const { t, shown_get } = await trekSet_make(13, ['trajectory']);
    schedule(t, E_FIXDV, 50, 0, 0, SRSCAN);
    await computer(t, 0);
    expect(shown_get()).toBe('Scotty reports S.R. scanners are damaged\n');
  });

  it('course from this quadrant, refusals out of range, costs refused, warp factor defaulted, and the distress list', async () => {
    const { t, shown_get } = await trekSet_make(13, ['course / 3 4; course 1 10; course 1 1 10; course 1 1 1 10; pheff -1; warpcost -1; warpcost 1 0; impcost -1; distresslist']);
    schedule(t, E_KDESB, 50, 1, 2, 0);
    schedule(t, E_ENSLV, 50, 3, 4, 5);
    schedule(t, E_REPRO, 50, 5, 6, 6);
    const hidden: number = schedule(t, E_ENSLV, 50, 6, 7, 8);
    t.s.Event[hidden]!.evcode |= E_HIDDEN;
    await computer(t, 0);
    expect(shown_get()).toBe([
      '7,6/9,1 to 7,6/3,4: course 27  dist 0.671',
      'Warp 5.00 distance 1.00 cost 0.40 stardates 131 (262 w/ shlds up) units',
      '',
      'Klingon is attacking starbase in quadrant 1,2',
      'Starsystem Icarus I in quadrant 3,4 is distressed',
      'Starsystem Prometheus II in quadrant 5,6 is distressed',
      '',
    ].join('\n'));
  });
});

describe('move, the paths the games miss', () => {
  it('traced, with SINS uncalibrated: the course wanders', async () => {
    const { t, shown_get } = await trekSet_make(14, []);
    quadrant_clear(t, 5, 5);
    t.s.Ship.sinsbad = 1;
    t.s.Trace = 1;
    const used: number = await move(t, 0, 90, 0.2, 1);
    expect(shown_get()).toBe([
      'move: ramflag 0 course 90 time 0.20 speed 1.00',
      'E.ep = 1, ->evcode = 1, ->date = 3217.53, evtime = 117.53',
      'dx = -0.00, dy = 1.00, xn = 2.00, n = 2',
      'ix = 5, x = 5.50, iy = 6, y = 6.50',
      'ix = 5, x = 5.50, iy = 7, y = 7.50',
      '',
    ].join('\n'));
    expect([used.toFixed(6), t.s.Ship.sectx, t.s.Ship.secty]).toEqual(['0.200000', 5, 7]);
  });

  it('traced, off the galaxy to the west with the computer out: the negative energy barrier', async () => {
    const { t, shown_get } = await trekSet_make(14, ['']);
    t.s.Ship.quady = 0;
    quadrant_clear(t, 5, 1);
    schedule(t, E_FIXDV, 50, 0, 0, COMPUTER);
    t.s.Trace = 1;
    await expect(move(t, 0, 270, 0.5, 1)).rejects.toBeInstanceOf(TrekReset);
    expect(shown_get()).toBe([
      'move: ramflag 0 course 270 time 0.50 speed 1.00',
      'E.ep = 1, ->evcode = 1, ->date = 3217.53, evtime = 117.53',
      'dx = 0.00, dy = -1.00, xn = 5.00, n = 5',
      'ix = 5, x = 5.50, iy = 0, y = 0.50',
      'ix = 5, x = 5.50, iy = 0, y = -0.50',
      'New quad: ix = 5, iy = -1',
      '',
      'You ran into the negative energy barrier',
      '',
      '*** Your score:',
      'Penalty for 5 klingons remaining              -2000',
      'Penalty for getting killed                     -500',
      '',
      '***  TOTAL                                    -2500',
      '',
    ].join('\n'));
  });

  it('into a black hole: dumped elsewhere', async () => {
    const { t, shown_get } = await trekSet_make(14, []);
    quadrant_clear(t, 5, 5);
    t.s.Sect[4]![5] = HOLE;
    const used: number = await move(t, 1, 0, 0.3, 1);
    expect(shown_get()).toBe('Enterprise falls into a black hole.\nYou are now in quadrant 0,3.  It is stardate 3101.12\n');
    expect([used.toFixed(6), t.s.Ship.quadx, t.s.Ship.quady, t.s.Ship.sectx, t.s.Ship.secty]).toEqual(['0.300000', 0, 3, 0, 4]);
  });
});

describe('torpedoes, the paths the games miss', () => {
  it('a course out of range fires nothing', async () => {
    const { t, shown_get } = await trekSet_make(15, ['-1']);
    await torped(t, 0);
    expect(shown_get()).toBe('');
    expect(t.s.Ship.torped).toBe(10);
  });

  it('a digit after the course is a burst; too wide a burst is refused', async () => {
    const { t, shown_get } = await trekSet_make(15, ['10 20']);
    await torped(t, 0);
    expect(shown_get()).toBe('Maximum burst angle is 15 degrees\n');
    expect(t.s.Ship.torped).toBe(10);
  });

  it('a burst of zero degrees fires nothing', async () => {
    const { t, shown_get } = await trekSet_make(15, ['10 0']);
    await torped(t, 0);
    expect(shown_get()).toBe('');
    expect(t.s.Ship.torped).toBe(10);
  });

  it('a starbase hit is destroyed and counted', async () => {
    const { t, shown_get } = await trekSet_make(15, ['0', 'n']);
    quadrant_clear(t, 5, 5);
    t.s.Ship.shldup = 0;
    t.s.Sect[4]![5] = BASE;
    t.s.Etc.starbase = { x: 4, y: 5 };
    await torped(t, 0);
    expect(shown_get()).toBe('Do you want a burst: Torpedo track:\n   5.5\t 5.5\n   4.5\t 5.5\nStarbase at 4,5 destroyed\n');
    expect([t.s.Game.killb, t.s.Now.bases, t.s.Ship.torped]).toEqual([1, 4, 9]);
  });

  it('an unknown object is destroyed', async () => {
    const { t, shown_get } = await trekSet_make(15, ['0', 'n']);
    quadrant_clear(t, 5, 5);
    t.s.Ship.shldup = 0;
    t.s.Sect[4]![5] = QUEENE;
    await torped(t, 0);
    expect(shown_get()).toBe([
      'Do you want a burst: Torpedo track:',
      '   5.5\t 5.5',
      '   4.5\t 5.5',
      'Unknown object Q at 4,5 destroyed',
      '',
    ].join('\n'));
    expect(t.s.Sect[4]![5]).toBe('.');
  });

  it('the Klingon hit is found past a nearer one', async () => {
    const { t, shown_get } = await trekSet_make(15, ['0', 'n']);
    quadrant_clear(t, 5, 5);
    t.s.Ship.shldup = 0;
    klingon_put(t, 5, 6, 300);
    klingon_put(t, 3, 5, 300);
    await torped(t, 0);
    expect(shown_get()).toBe([
      'Do you want a burst: Torpedo track:',
      '   5.5\t 5.5',
      '   4.5\t 5.5',
      '   3.5\t 5.5',
      '   *** Klingon at 3,5 destroyed ***',
      '',
    ].join('\n'));
    expect([t.s.Etc.nkling, t.s.Etc.klingon[0]]).toEqual([1, { x: 5, y: 6, power: 300, dist: 1, avgdist: 1, srndreq: 0 }]);
  });
});

/**
 * Readies a warp ten move of one quadrant across an empty quadrant, with energy and time to spare.
 *
 * @param t - The game.
 * @returns The course: away from the galaxy's nearer edge.
 */
function warpTen_ready(t: Trek): number {
  quadrant_clear(t, 5, 5);
  Object.assign(t.s.Ship, { warp: 10, warp2: 100, warp3: 1000, energy: 1e7, shldup: 0 });
  t.s.Now.time = 1e4;
  t.s.Game.snap = 0;
  return t.s.Ship.quady < 4 ? 90 : 270;
}

describe('warp, past warp nine', () => {
  it('a positive time portal moves the date and the repairs and tractor beams with it', async () => {
    const { t, shown_get } = await trekSet_make(3, []);
    await warp(t, -1, warpTen_ready(t), 1);
    expect(shown_get()).toBe([
      '\twarp drive damaged',
      '',
      '',
      '  ___ Speed exceeding warp nine ___',
      '',
      'Ship\'s safety systems malfunction',
      'Crew experiencing extreme sensory distortion',
      'Positive time portal entered -- it is now Stardate 2801.78',
      '',
    ].join('\n'));
    expect([t.s.Now.date.toFixed(6), eventsLeft_list(t)]).toEqual(['2801.783639', [[10, 0, 0, 0, '2803.248278'], [1, 0, 0, 0, '2851.988494'], [2, 0, 0, 0, '2815.460261'], [4, 0, 0, 0, '2804.587930'], [9, 0, 0, 0, '2800.581589'], [7, 0, 0, 0, '2805.464156']]]);
  });

  it('extreme damage: every device damaged, the shields down', async () => {
    const { t, shown_get } = await trekSet_make(9, []);
    await warp(t, -1, warpTen_ready(t), 1);
    expect(shown_get()).toBe([
      '\twarp drive damaged',
      '',
      '',
      '  ___ Speed exceeding warp nine ___',
      '',
      'Ship\'s safety systems malfunction',
      'Crew experiencing extreme sensory distortion',
      'Equilibrium restored -- extreme damage occurred to ship systems',
      '\twarp drive damaged',
      '\tS.R. scanners damaged',
      '\tL.R. scanners damaged',
      '\tphasers damaged',
      '\tphoton tubes damaged',
      '\timpulse engines damaged',
      '\tshield control damaged',
      '\tcomputer damaged',
      '\tsubspace radio damaged',
      '\tlife support damaged',
      '\tnavigation system damaged',
      '\tcloaking device damaged',
      '\ttransporter damaged',
      '\tshuttlecraft damaged',
      '',
    ].join('\n'));
    expect([t.s.Ship.shldup, eventsLeft_list(t)]).toEqual([0, [[10, 0, 0, 0, '2504.099080'], [1, 0, 0, 0, '2504.907895'], [2, 0, 0, 0, '2506.156126'], [4, 0, 0, 0, '2502.597504'], [9, 0, 0, 0, '2501.853151'], [7, 0, 0, 0, '2503.226023'], [7, 0, 0, 1, '2502.166029'], [7, 0, 0, 2, '2501.637599'], [7, 0, 0, 3, '2502.635986'], [7, 0, 0, 4, '2501.729131'], [7, 0, 0, 5, '2501.367569'], [7, 0, 0, 6, '2502.564442'], [7, 0, 0, 7, '2502.179352'], [7, 0, 0, 8, '2501.603039'], [7, 0, 0, 9, '2500.851512'], [7, 0, 0, 10, '2501.179163'], [7, 0, 0, 11, '2502.225977'], [7, 0, 0, 12, '2502.309561'], [7, 0, 0, 13, '2502.140115']]]);
  });

  it('the ship torn apart', async () => {
    const { t, shown_get } = await trekSet_make(15, ['', '', '']);
    await expect(warp(t, -1, warpTen_ready(t), 1)).rejects.toBeInstanceOf(TrekReset);
    expect(shown_get()).toBe([
      '',
      '',
      '  ___ Speed exceeding warp nine ___',
      '',
      'Ship\'s safety systems malfunction',
      'Crew experiencing extreme sensory distortion',
      '',
      '',
      '\x1a\x0c ***\x07 Ship\'s hull has imploded\x07 ***',
      '',
      '*** Your score:',
      'Penalty for 5 klingons remaining              -2000',
      'Penalty for getting killed                     -500',
      '',
      '***  TOTAL                                    -2500',
      '',
    ].join('\n'));
  });
});

describe('srscan, the status lines', () => {
  it('a cloaked ship says so', async () => {
    const { t, shown_get } = await trekSet_make(16, []);
    t.s.Ship.cloaked = 1;
    await srscan(t, -1);
    expect(shown_get()).toBe([
      'stardate      3700.00',
      'condition     GREEN, CLOAKED',
      'position      7,2/3,8',
      'warp factor   5.0',
      'total energy  5000',
      'torpedoes     10',
      'shields       up, 100%',
      'Klingons left 5',
      'time left     8.00',
      'life support  active',
      'current crew  387',
      'brig space    400',
      'Klingon power 250',
      'Length, Skill short, novice',
      '',
    ].join('\n'));
  });
});
