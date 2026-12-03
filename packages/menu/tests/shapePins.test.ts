/**
 * @file The showpieces pinned by what they make: the
 * aquarium stepped on a seeded random, every key tetris answers (and some
 * it does not), and the brain logo over many frames. (menu's DATA graph is
 * pinned beside ARGUS's tests: apps/argus/tests/unit/menuDataGraphPins.test.ts.)
 */
import { describe, it, expect } from '@jest/globals';
import { createHash } from 'node:crypto';
import { tetris_new, tetris_spawn, tetris_key } from '../src/games/arcade';
import { aquarium_make } from '../src/games/shows';
import { logo_frameRender } from '../src/logo/brain';
import type { Grid, Palette } from '../src/games/program';

const PALETTE: Palette = { lit: 'lit', dim: 'dim', warn: 'warn', cool: 'cool' };

/** A seeded random in [0, 1). */
function random_make(seed: number): () => number {
  let state: number = seed;
  return (): number => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
}

/** A grid that writes what was put where into one string. */
function grid_record(cols: number, rows: number): Grid & { cells: string[] } {
  const cells: string[] = [];
  const put = (col: number, row: number, glyph: string, hue: string): void => { cells.push(`${col},${row}:${glyph}:${hue}`); };
  return { cols, rows, cells, put, text: (col, row, words, hue): void => { cells.push(`${col},${row}:${words}:${hue}`); } };
}

describe('the aquarium, stepped', () => {
  it('spawns, swims, culls, blows and bursts the same', () => {
    const out: string[] = [];
    for (const [cols, rows, seed] of [[80, 24, 1], [24, 8, 2], [160, 40, 3]] as Array<[number, number, number]>) {
      const program = aquarium_make();
      const random = random_make(seed);
      for (let tick: number = 0; tick < 400; tick++) {
        program.step({ cols, rows }, random);
        if (tick % 40 === 39) {
          const grid = grid_record(cols, rows);
          program.draw(grid, PALETTE);
          out.push(createHash('sha256').update(grid.cells.join('|')).digest('hex').slice(0, 16));
        }
      }
    }
    expect(out).toMatchSnapshot();
  });
});

describe('tetris keys', () => {
  it('answers each key the same, and none when over or without a piece', () => {
    const keys: string[] = ['ArrowLeft', 'h', 'a', 'ArrowRight', 'l', 'd', 'ArrowUp', 'k', 'w', 'ArrowDown', 'j', 's', ' ', 'x', 'Enter', 'constructor', '__proto__', 'toString'];
    const out: unknown[] = [];
    const random = random_make(7);
    const state = tetris_new();
    out.push(['no piece', tetris_key(state, 'h', random)]);
    tetris_spawn(state, random);
    for (let round: number = 0; round < 6; round++) {
      for (const key of keys) {
        const answered: boolean = tetris_key(state, key, random);
        out.push([key, answered, JSON.stringify(state.piece), state.score, state.lines, state.over]);
        if (state.piece === null && !state.over) tetris_spawn(state, random);
      }
    }
    out.push(['well', createHash('sha256').update(JSON.stringify(state.well)).digest('hex').slice(0, 16)]);
    state.over = true;
    out.push(['over', tetris_key(state, 'h', random)]);
    expect(out).toMatchSnapshot();
  });
});

describe('the brain logo', () => {
  it('renders each frame and the end state the same', () => {
    const frames: string[] = [];
    for (let frame: number = 0; frame < 40; frame += 3) frames.push(createHash('sha256').update(logo_frameRender(frame).join('\n')).digest('hex').slice(0, 16));
    frames.push(createHash('sha256').update(logo_frameRender(5, true).join('\n')).digest('hex').slice(0, 16));
    expect(frames).toMatchSnapshot();
  });
});
