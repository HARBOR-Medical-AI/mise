/**
 * @file A declaration's two files stay a pair: a redeclaration whose state or
 * spec cannot be written leaves the spec and the state it found.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

/** The file a write is refused for, by name. */
let refused: string | null = null;
jest.unstable_mockModule('@fnndsc/brasa/core', () => ({
  file_writeAtomic: (file: string, text: string): void => {
    if (basename(file) === refused) throw new Error(`EIO: i/o error, write ${file}`);
    writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  },
}));

const { SpecStore } = await import('../src/kept/specStore.js');
type Spec = { size: number };

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'stratus-redeclare-')); refused = null; });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** A store whose spec is its size, written as YAML. */
const store_make = () => new SpecStore<Spec, { name: string; created: string; region: string; declared?: string }>(join(root, 'things'), {
  noun: 'thing',
  render: (_name: string, spec: Spec): string => `size: ${String(spec.size)}\n`,
  parse: (text: string): { spec: Spec } => ({ spec: { size: Number(/size: (\d+)/.exec(text)?.[1]) } }),
});

describe('a redeclaration', () => {
  it('whose state cannot be written leaves the spec and the state it found', () => {
    const store = store_make();
    store.declare('t', { size: 1 }, 'r');
    const folder: string = join(root, 'things', 't');
    const before = { spec: readFileSync(join(folder, 'spec.yaml'), 'utf-8'), state: readFileSync(join(folder, 'state.json'), 'utf-8') };
    refused = 'state.json';
    expect(() => store.declare('t', { size: 2 }, 'r')).toThrow('EIO');
    expect(readFileSync(join(folder, 'spec.yaml'), 'utf-8')).toBe(before.spec);
    expect(readFileSync(join(folder, 'state.json'), 'utf-8')).toBe(before.state);
  });

  it('whose spec cannot be written puts the state it found back', () => {
    const store = store_make();
    store.declare('t', { size: 1 }, 'r');
    const folder: string = join(root, 'things', 't');
    const before = { spec: readFileSync(join(folder, 'spec.yaml'), 'utf-8'), state: readFileSync(join(folder, 'state.json'), 'utf-8') };
    refused = 'spec.yaml';
    expect(() => store.declare('t', { size: 2 }, 'r')).toThrow('EIO');
    expect(readFileSync(join(folder, 'spec.yaml'), 'utf-8')).toBe(before.spec);
    expect(readFileSync(join(folder, 'state.json'), 'utf-8')).toBe(before.state);
  });

  it('that writes both changes both', () => {
    const store = store_make();
    store.declare('t', { size: 1 }, 'r');
    store.declare('t', { size: 2 }, 'r');
    expect(store.spec_read('t')).toEqual({ spec: { size: 2 } });
  });
});
