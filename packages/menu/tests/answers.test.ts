/**
 * @file The common answers read by shape: a list element by element, a
 * listing block by block and entry by entry, each left-out one named; an
 * always-empty reader would fail here.
 */
import { describe, it, expect } from '@jest/globals';
import { elements_read, fsListings_read, gamesChimeSchema, gamesShowSchema, gamesTrekSchema, pluginInstanceRowSchema, runScheduledSchema } from '../src/answers.js';

describe('a list read element by element', () => {
  it('keeps what reads and names what does not, by position', () => {
    const read = elements_read([{ feedId: 3 }, 'x', { feedId: '4' }, { feedId: 5, newFeed: true }], runScheduledSchema);
    expect(read.kept).toEqual([{ feedId: 3 }, { feedId: 5, newFeed: true }]);
    expect(read.skipped.map((why: string): string => why.split(':')[0] ?? '')).toEqual(['#2', '#3']);
    expect(elements_read({ feedId: 3 }, runScheduledSchema)).toEqual({ kept: [], skipped: ['not a list'] });
  });
});

describe('a listing', () => {
  it('keeps the blocks and entries that read across several paths, and names the rest', () => {
    const read = fsListings_read([
      { path: '/a', items: [{ name: 'x', type: 'dir', size: 0 }, { name: 1, type: 'file' }, { name: 'y', type: 'file' }] },
      { items: [] },
      { path: '/b', items: [{ name: 'z', type: 'plugin', version: '1.0' }] },
    ]);
    expect(read.blocks.map((block) => [block.path, block.items.map((item) => item.name)])).toEqual([['/a', ['x', 'y']], ['/b', ['z']]]);
    expect(read.blocks[1]?.items[0]).toMatchObject({ version: '1.0' });
    expect(read.skipped.map((why: string): string => why.split(':')[0] ?? '')).toEqual(['#2', '/a#2']);
  });
});

describe('the other shapes', () => {
  it('read what a surface reads and refuse the wrong type', () => {
    expect(pluginInstanceRowSchema.safeParse({ pluginName: 'pl-x', pluginVersion: '1.0', id: 3 }).success).toBe(true);
    expect(pluginInstanceRowSchema.safeParse({ pluginName: 'pl-x' }).success).toBe(false);
    expect(gamesTrekSchema.safeParse({ seed: 1, exit: 2 }).data?.exit).toBe(2);
    expect(gamesTrekSchema.safeParse({ exit: '2' }).success).toBe(false);
    expect(gamesChimeSchema.safeParse({ text: 7 }).success).toBe(false);
    expect(gamesShowSchema.safeParse({ pane: true }).data?.pane).toBe(true);
    expect(gamesShowSchema.safeParse(undefined).success).toBe(false);
  });
});
