/**
 * @file trek's long routines pinned by what they print: seeded games driven
 * by a seeded bot (every command, odd answers among them), each game's
 * transcript held by its hash, its length and its tail; printf over mixed
 * formats whose `*` widths and precisions take their arguments in order;
 * and the branches the games seldom reach, each by its output and state on
 * a game laid out by hand.
 */
import { describe, it, expect } from '@jest/globals';
import { createHash } from 'node:crypto';
const { trek_play } = await import('../src/trek.js');
const { TrekIO } = await import('../src/io.js');
const { TrekRandom } = await import('../src/rand.js');
const { state_create } = await import('../src/state.js');
const { sprintf } = await import('../src/printf.js');
const { nova } = await import('../src/nova.js');
const { snova } = await import('../src/snova.js');
const { help } = await import('../src/help.js');
const { shield } = await import('../src/shield.js');
const { lrscan } = await import('../src/lrscan.js');
const { killb } = await import('../src/kill.js');
const { dock } = await import('../src/dock.js');
const { attack } = await import('../src/attack.js');
const { abandon } = await import('../src/abandon.js');
const { srscan } = await import('../src/srscan.js');
const { STAR, KLINGON, INHABIT, BASE, ENTERPRISE, QUEENE, EMPTY, HOLE, DOCKED, GREEN, SSRADIO, SHUTTLE, SHIELD, CLOAK, LRSCAN, MAXEVENTS, E_FIXDV } = await import('../src/consts.js');
type TrekTerminal = import('../src/io.js').TrekTerminal;
type Trek = import('../src/context.js').Trek;
type TrekEvent = import('../src/state.js').TrekEvent;

/** A game on a scripted terminal and what it printed. */
interface PinnedTrek {
  /** The game. */
  t: Trek;
  /** Everything printed so far, the game's output flushed first. */
  output_read: () => string;
}

/**
 * Makes a terminal that answers from a script; EOF when the script ends.
 *
 * @param script - The answers, in order.
 * @returns The terminal and what it was shown.
 */
function terminal_make(script: string[]): { terminal: TrekTerminal; output_get: () => string } {
  let out: string = '';
  const terminal: TrekTerminal = {
    text_write: (text: string): void => { out += text; },
    question_ask: async (prompt: string): Promise<string | null> => { out += prompt; return script.length > 0 ? (script.shift() as string) : null; },
    seconds_sleep: async (): Promise<void> => {},
  };
  return { terminal, output_get: (): string => out };
}

/**
 * Makes a bare game, every sector empty and every event slot free, for one routine at a time.
 *
 * @param script - The answers, in order.
 * @param seed - The random seed.
 * @returns The game and what it printed.
 */
function trek_make(script: string[] = [], seed: number = 3): PinnedTrek {
  const { terminal, output_get } = terminal_make(script);
  const t: Trek = { s: state_create(), io: new TrekIO(terminal), rnd: new TrekRandom(seed), dump: { saved: null } };
  for (const row of t.s.Sect) row.fill(EMPTY);
  t.s.Event.forEach((e: TrekEvent): void => { e.date = 1e300; e.evcode = 0; });
  Object.assign(t.s.Ship, { ship: ENTERPRISE, shipname: 'Enterprise', cond: GREEN, quadx: 2, quady: 2, sectx: 5, secty: 5, energy: 3000, shield: 1000, crew: 300 });
  Object.assign(t.s.Param, { energy: 5000, shield: 1500, torped: 10, crew: 400, shupengy: 50, klingpwr: 400, hitfac: 0.5, phasfac: 0.8 });
  t.s.Param.damprob.fill(60);
  t.s.Param.damfac.fill(1);
  Object.assign(t.s.Now, { bases: 0, klings: 5, date: 2000, resource: 100, time: 10 });
  t.s.Sect[5]![5] = ENTERPRISE;
  return { t, output_read: (): string => { t.io.fflush(); return output_get(); } };
}

/**
 * Runs a routine that may end the game (a TrekReset or TrekExit), keeping what it threw.
 *
 * @param act - The routine.
 * @returns The name of what it threw, or 'returned'.
 */
async function ending_read(act: () => Promise<unknown>): Promise<string> {
  try {
    await act();
    return 'returned';
  } catch (caught: unknown) {
    return (caught as { constructor: { name: string } }).constructor.name;
  }
}

/** The commands the bot plays from, some with odd answers. */
const BOT_COMMANDS: string[][] = [
  ['srscan', 'yes'], ['srscan', 'no'], ['lrscan'], ['status'], ['damages'], ['chart'], ['computer', 'chart'], ['computer', 'trajectory'],
  ['computer', 'course', '3,4'], ['computer', 'score'], ['phasers', 'automatic', '400'], ['phasers', 'manual', '200', '45', '0.5', '0'],
  ['phasers'], ['torpedo', '45'], ['torpedo', '0', 'yes', '20'], ['torpedo', '400'], ['shields', 'up'], ['shields', 'down'], ['shields'],
  ['cloak', 'up'], ['cloak', 'down'], ['help'], ['abandon'], ['rest', '1.5'], ['rest', '0'], ['dock'], ['undock'], ['move', '90', '1.5'],
  ['move', '200', '0.3'], ['impulse', '45', '0.5'], ['warp', '7'], ['warp', '2.5'], ['ram', '0', '0.5'], ['capture'], ['visual', '0'],
  ['destruct'], ['?'], ['nonsense'], ['dump'], ['srscan', '?'],
];

/** The game lengths and skill levels the bot plays, every one of the C's tables. */
const LENGTHS: string[] = ['short', 'medium', 'long'];
const SKILLS: string[] = ['novice', 'fair', 'good', 'expert', 'commodore', 'impossible'];

/** What a bot's script chose: the length, the skill, and the commands' indices in BOT_COMMANDS, in order. */
interface BotChoice {
  /** The game's length. */
  length: string;
  /** The skill level. */
  skill: string;
  /** The commands played, as indices into BOT_COMMANDS. */
  commands: number[];
}

/**
 * Chooses a bot's game by its number, deterministically: every length and skill in turn, and the whole command
 * table walked from a starting point that moves with the game, so each game plays every command and the games
 * start from different ones.
 *
 * @param game - The game's number, from 1.
 * @returns The choice.
 */
function botChoice_make(game: number): BotChoice {
  const commands: number[] = [];
  for (let i: number = 0; i < 70; i++) commands.push((game * 7 + i) % BOT_COMMANDS.length);
  return { length: LENGTHS[game % LENGTHS.length] as string, skill: SKILLS[game % SKILLS.length] as string, commands };
}

/**
 * Writes a bot's script: the game's length and skill, a password, the commands, then the end.
 *
 * @param choice - The bot's choice.
 * @returns The answers, in order.
 */
function botScript_make(choice: BotChoice): string[] {
  const script: string[] = ['', choice.length, choice.skill, 'pw'];
  for (const index of choice.commands) script.push(...(BOT_COMMANDS[index] as string[]));
  script.push('terminate', 'yes', 'no');
  return script;
}

describe('seeded bot games: each transcript as it was before the routines were split', () => {
  it('the bots between them choose every command, every length and every skill', () => {
    const choices: BotChoice[] = Array.from({ length: 40 }, (_unused: unknown, i: number): BotChoice => botChoice_make(i + 1));
    expect(new Set(choices.flatMap((c: BotChoice): number[] => c.commands)).size).toBe(BOT_COMMANDS.length);
    expect(BOT_COMMANDS).toHaveLength(40);
    expect([...new Set(choices.map((c: BotChoice): string => c.length))].sort()).toEqual([...LENGTHS].sort());
    expect([...new Set(choices.map((c: BotChoice): string => c.skill))].sort()).toEqual([...SKILLS].sort());
    for (const c of choices) expect(new Set(c.commands).size).toBe(BOT_COMMANDS.length);
  });

  for (let seed: number = 1; seed <= 40; seed++) {
    it(`seed ${seed}`, async () => {
      const { terminal, output_get } = terminal_make(botScript_make(botChoice_make(seed)));
      const code: number = await trek_play(terminal, { seed, fast: 1, trace: seed % 5 === 0 ? 1 : 0, styled: false }, { saved: null });
      const text: string = output_get();
      expect({ code, length: text.length, hash: createHash('sha256').update(text).digest('hex'), tail: text.slice(-400) }).toMatchSnapshot();
    }, 30_000);
  }
});

describe('TrekIO.double_scan: the character after a number is the next one read', () => {
  it('after an exponent, a bare e, a signed e, and none', async () => {
    const read: unknown[] = [];
    for (const line of ['1e2!X', '1e!X', '2E+3;Y', '-4.5e-1 Z', '7x', 'e5', '+.', '3.']) {
      const { terminal } = terminal_make([line]);
      const io = new TrekIO(terminal);
      const scanned = await io.double_scan();
      read.push([line, scanned, String.fromCharCode(await io.getchar())]);
    }
    expect(read).toMatchSnapshot();
  });
});

describe('printf: arguments taken in order, lazily', () => {
  it('a * width, then a * precision, then the value; %% takes nothing; a run-out list gives 0', () => {
    expect(sprintf('[%*d|%-*.*f|%%|%.*s|%*%|%5.1e|%#x|%#o|%+d|% d|%05d|%-5d|%c|%c|%.0d|%u|%X|%g|%G|%#g]', 6, 42, -8, 2, 3.14159, 3, 'abcdef', 7, 1234.5, 255, 8, 5, 9, -42, 17, 65, 'zebra', 0, -3, 3054, 0.00001234, 1e20, 2.5)).toMatchSnapshot();
    expect(sprintf('%d %s %*d %.*f', 1)).toMatchSnapshot();
    expect(sprintf('%-08.3d|%08.3f|%-+6d|%+.2e|%e|%.3g|%10.4G', 7, -2.5, 3, -0.000123, 0, 123456, 0.000012345)).toMatchSnapshot();
    expect(sprintf('%hd %ld %lld %Lf %zd tail', 1, 2, 3, 4.5, 6)).toMatchSnapshot();
    expect(sprintf('%f %f %e %g', Infinity, NaN, -Infinity, -0)).toMatchSnapshot();
  });
});

describe('routines laid out by hand', () => {
  it('nova: fails, goes super, and goes nova among a Klingon, a star, a system, a base, the ship and something unknown', async () => {
    const results: unknown[] = [];
    for (let seed: number = 1; seed <= 24; seed++) {
      const { t, output_read } = trek_make([], seed);
      Object.assign(t.s.Quad[2]![2]!, { stars: 3, klings: 1, bases: 1, qsystemname: 0 });
      Object.assign(t.s.Etc, { nkling: 1 });
      Object.assign(t.s.Etc.klingon[0]!, { x: 3, y: 3, power: 300 });
      Object.assign(t.s.Etc.starbase, { x: 4, y: 3 });
      t.s.Now.base[0] = { x: 2, y: 2 };
      t.s.Now.bases = 1;
      t.s.Ship.shldup = seed % 2;
      t.s.Ship.shield = seed % 3 === 0 ? 2500 : 500;
      t.s.Ship.energy = seed % 4 === 0 ? 1000 : 3000;
      t.s.Ship.sectx = 4; t.s.Ship.secty = 5; t.s.Sect[5]![5] = EMPTY; t.s.Sect[4]![5] = ENTERPRISE;
      t.s.Sect[4]![4] = STAR; t.s.Sect[3]![3] = KLINGON; t.s.Sect[3]![4] = STAR; t.s.Sect[3]![5] = INHABIT; t.s.Sect[4]![3] = BASE; t.s.Sect[5]![4] = '?'; t.s.Sect[5]![3] = HOLE;
      const ending: string = await ending_read(() => nova(t, 4, 4));
      results.push({ seed, ending, said: output_read(), sect: t.s.Sect.map((row: string[]): string => row.join('')), ship: { ...t.s.Ship }, quad: { ...t.s.Quad[2]![2]! }, kills: t.s.Game.kills, killb: t.s.Game.killb });
    }
    expect(results).toMatchSnapshot();
  });

  it('nova: no star there, or the quadrant gone supernova, does nothing', async () => {
    const { t, output_read } = trek_make();
    await nova(t, 1, 1);
    t.s.Sect[1]![1] = STAR;
    t.s.Quad[2]![2]!.stars = -1;
    await nova(t, 1, 1);
    expect(output_read()).toBe('');
  });

  it('snova: a random quadrant (ours or another, radio up or out) and one the ship caused, near and far', async () => {
    const results: unknown[] = [];
    for (let seed: number = 1; seed <= 16; seed++) {
      const { t, output_read } = trek_make([], seed);
      for (const row of t.s.Quad) for (const q of row) Object.assign(q, { stars: seed % 3 === 0 ? 0 : 2, klings: 1, bases: 0 });
      Object.assign(t.s.Quad[2]![2]!, { stars: 4, klings: 2, bases: seed % 2 });
      t.s.Now.bases = 1; t.s.Now.base[0] = { x: 2, y: 2 };
      Object.assign(t.s.Etc.starbase, { x: 0, y: 0 });
      t.s.Sect[1]![1] = STAR; t.s.Sect[7]![7] = INHABIT; t.s.Sect[9]![2] = STAR; t.s.Sect[4]![6] = STAR;
      if (seed % 4 === 1) t.s.Event[0]!.evcode = 0;
      t.s.Param.damprob[SSRADIO] = 0;
      if (seed % 4 === 2) Object.assign(t.s.Event[1]!, { evcode: E_FIXDV, systemname: SSRADIO, date: 9999 });
      const x: number = seed % 2 === 0 ? -1 : (seed % 3 === 0 ? 4 : 1);
      const y: number = seed % 3 === 0 ? 6 : 1;
      const ending: string = await ending_read(() => snova(t, x, y));
      results.push({ seed, x, y, ending, said: output_read(), quads: t.s.Quad.map((row) => row.map((q) => `${q.stars}/${q.klings}/${q.scanned}`).join(' ')), now: { klings: t.s.Now.klings, bases: t.s.Now.bases }, game: { kills: t.s.Game.kills, killk: t.s.Game.killk } });
    }
    expect(results).toMatchSnapshot();
  });

  it('help: docked, radio out, no bases, one here, one far, every attempt failing and one surrounded', async () => {
    const results: unknown[] = [];
    for (let seed: number = 1; seed <= 12; seed++) {
      const { t, output_read } = trek_make([], seed);
      t.s.Now.bases = seed === 3 ? 0 : 2;
      t.s.Now.base[0] = { x: 6, y: 1 }; t.s.Now.base[1] = { x: 1, y: 1 };
      if (seed % 4 === 0) t.s.Quad[2]![2]!.bases = 1;
      if (seed === 1) t.s.Ship.cond = DOCKED;
      if (seed === 2) Object.assign(t.s.Event[0]!, { evcode: E_FIXDV, systemname: SSRADIO, date: 9999 });
      Object.assign(t.s.Etc.starbase, { x: 0, y: seed % 3 === 0 ? 9 : 4 });
      if (seed === 7) for (const row of t.s.Sect) row.fill(STAR);
      const ending: string = await ending_read(() => help(t, 0));
      results.push({ seed, ending, said: output_read(), ship: { ...t.s.Ship }, helps: t.s.Game.helps });
    }
    expect(results).toMatchSnapshot();
  });

  it('shield and cloak: every refusal, every answer, already up and down', async () => {
    const results: unknown[] = [];
    const cases: Array<[number, string[], Partial<Trek['s']['Ship']>, number]> = [
      [1, [], { shldup: 1 }, -1], [1, [], {}, -1], [-1, [], { ship: QUEENE }, -1], [0, [], {}, SHIELD], [-1, [], {}, CLOAK], [0, [], { cond: DOCKED }, -1],
      [0, ['up'], {}, -1], [0, ['down'], {}, -1], [0, ['up'], { shldup: 1 }, -1], [-1, ['up'], {}, -1], [-1, ['down'], { cloaked: 1 }, -1],
      [0, ['', 'yes'], {}, -1], [0, ['', 'no'], {}, -1], [0, ['', 'yes'], { shldup: 1 }, -1], [-1, ['', 'yes'], {}, -1], [1, ['yes'], {}, -1], [1, ['no'], {}, -1],
    ];
    for (const [f, script, ship, broken] of cases) {
      const { t, output_read } = trek_make(script);
      Object.assign(t.s.Ship, ship);
      if (broken >= 0) Object.assign(t.s.Event[0]!, { evcode: E_FIXDV, systemname: broken, date: 9999 });
      const ending: string = await ending_read(() => shield(t, f));
      results.push({ f, script, ship, broken, ending, said: output_read(), now: { shldup: t.s.Ship.shldup, cloaked: t.s.Ship.cloaked, energy: t.s.Ship.energy, cloakgood: t.s.Ship.cloakgood, free: t.s.Move.free, shldchg: t.s.Move.shldchg } });
    }
    expect(results).toMatchSnapshot();
  });

  it('lrscan, killb, dock and srscan at the edges: the energy barrier, a far base lost with the radio up and out, no base beside', async () => {
    const { t, output_read } = trek_make(['no']);
    Object.assign(t.s.Game, { length: 1, skill: 2 });
    Object.assign(t.s.Ship, { quadx: 0, quady: 7 });
    t.s.Quad[1]![6]!.stars = -1;
    Object.assign(t.s.Quad[0]![6]!, { klings: 2, bases: 1, stars: 3 });
    await lrscan(t, 0);
    Object.assign(t.s.Quad[5]![5]!, { bases: 1, scanned: 1001 });
    Object.assign(t.s.Quad[5]![6]!, { bases: 1, scanned: 111 });
    t.s.Now.bases = 2; t.s.Now.base[0] = { x: 5, y: 5 }; t.s.Now.base[1] = { x: 5, y: 6 };
    await killb(t, 5, 5);
    Object.assign(t.s.Event[0]!, { evcode: E_FIXDV, systemname: SSRADIO, date: 9999 });
    await killb(t, 5, 6);
    await dock(t, 0);
    t.s.Ship.cond = DOCKED;
    await dock(t, 0);
    t.s.Event[0]!.evcode = 0;
    t.s.Ship.cond = GREEN;
    t.s.Quad[0]![7]!.qsystemname = 0o201;
    await srscan(t, 0);
    await srscan(t, -1);
    Object.assign(t.s.Event[1]!, { evcode: E_FIXDV, systemname: LRSCAN, date: 9999 });
    await lrscan(t, 0);
    expect({ said: output_read(), quads: t.s.Quad.map((row) => row.map((q) => `${q.bases}/${q.scanned}`).join(' ')), events: t.s.Event.slice(0, 4) }).toMatchSnapshot();
  });

  it('attack: docked, resting, cloaked, critical hits that knock the shields down, and the casualties', async () => {
    const results: unknown[] = [];
    for (let seed: number = 1; seed <= 16; seed++) {
      const { t, output_read } = trek_make([], seed);
      Object.assign(t.s.Etc, { nkling: 3 });
      for (let k: number = 0; k < 3; k++) Object.assign(t.s.Etc.klingon[k]!, { x: k, y: 1, power: k === 1 ? 10 : 900 + 100 * seed, avgdist: 1 + k, dist: 1 + k });
      t.s.Sect[0]![1] = KLINGON; t.s.Sect[2]![1] = KLINGON; t.s.Sect[1]![1] = KLINGON;
      Object.assign(t.s.Quad[2]![2]!, { klings: 3, stars: 1 });
      Object.assign(t.s.Param, { hitfac: 0.5 + seed / 4, phasfac: 0.8, moveprob: [0, 0, 0, 0, 0, 0], movefac: [0, 0, 0, 0, 0, 0] });
      Object.assign(t.s.Game, { skill: 1 + (seed % 4) });
      t.s.Ship.shldup = seed % 2;
      t.s.Move.shldchg = seed % 3 === 0 ? 1 : 0;
      t.s.Ship.energy = seed === 9 ? 100 : 3000;
      if (seed === 5) t.s.Ship.cond = DOCKED;
      if (seed === 6) Object.assign(t.s.Ship, { cloaked: 1, cloakgood: 1 });
      if (seed === 7) t.s.Move.free = 1;
      if (seed === 10) t.s.Param.damprob.fill(0, 0, SHIELD).fill(1000, SHIELD, SHIELD + 1);
      const ending: string = await ending_read(() => attack(t, seed === 5 ? 1 : seed % 2));
      results.push({ seed, ending, said: output_read(), ship: { energy: t.s.Ship.energy, shield: t.s.Ship.shield, shldup: t.s.Ship.shldup, crew: t.s.Ship.crew }, deaths: t.s.Game.deaths, powers: t.s.Etc.klingon.slice(0, 3).map((k) => k.power), events: t.s.Event.slice(0, 4).map((e) => e.evcode) });
    }
    expect(results).toMatchSnapshot();
  });

  it('abandon: with the shuttle out, and a crew that beams down to a planet', async () => {
    const results: unknown[] = [];
    for (const [shuttleOut, system] of [[true, 0], [false, 3]] as Array<[boolean, number]>) {
      const { t, output_read } = trek_make();
      Object.assign(t.s.Game, { skill: 1, captives: 40 });
      Object.assign(t.s.Now, { bases: 2 });
      t.s.Now.base[0] = { x: 2, y: 3 }; t.s.Now.base[1] = { x: 6, y: 6 };
      t.s.Quad[2]![2]!.qsystemname = system;
      t.s.Param.damprob.fill(100);
      if (shuttleOut) Object.assign(t.s.Event[0]!, { evcode: E_FIXDV, systemname: SHUTTLE, date: 9999 });
      const ending: string = await ending_read(() => abandon(t, 0));
      results.push({ ending, said: output_read(), ship: { ...t.s.Ship }, damprob: [...t.s.Param.damprob], events: t.s.Event.slice(0, MAXEVENTS).filter((e) => e.evcode !== 0).length });
    }
    expect(results).toMatchSnapshot();
  });
});
