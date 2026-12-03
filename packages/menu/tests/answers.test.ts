/**
 * @file The common answers read by shape: a list element by element, a
 * listing block by block and entry by entry, each left-out one named; an
 * always-empty reader would fail here.
 */
import { describe, it, expect } from '@jest/globals';
import { elements_read, fsAclBlockSchema, fsListings_read, gamesChimeSchema, gamesShowSchema, gamesTrekSchema, pluginInstanceRowSchema, runScheduledSchema } from '../src/answers.js';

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
    expect(gamesShowSchema.safeParse({ program: 'sl', pane: true }).data?.pane).toBe(true);
    expect(gamesShowSchema.safeParse(undefined).success).toBe(false);
  });

  it('a showpiece reads only with its program, and a pane of the wrong type does not read', () => {
    expect(gamesShowSchema.safeParse({ pane: true }).success).toBe(false);
    expect(gamesShowSchema.safeParse({ program: 'sl', pane: 'yes' }).success).toBe(false);
  });

  it('an ACL block reads only when it says its users, its groups and whether it is public', () => {
    expect(fsAclBlockSchema.safeParse({ path: 'feed_1', usernames: [], groups: [], public: false }).success).toBe(true);
    expect(fsAclBlockSchema.safeParse({ path: 'feed_1' }).success).toBe(false);
    expect(fsAclBlockSchema.safeParse({ path: 'feed_1', usernames: [], groups: [] }).success).toBe(false);
  });
});

describe('a listing as ls answers it', () => {
  it('keeps whether it was read afresh, what went unread, and the entries left out, on its block', () => {
    const read = fsListings_read([{ path: '/a', items: [{ name: 'x', type: 'dir' }, { name: 2 }], fresh: true, unread: 'page 2 refused' }]);
    expect(read.blocks[0]).toMatchObject({ path: '/a', fresh: true, unread: 'page 2 refused' });
    expect(read.blocks[0]?.skipped?.map((why: string): string => why.split(':')[0] ?? '')).toEqual(['#2']);
  });

  it('names every entry left out of a listing too long to spread into one call', () => {
    const items: unknown[] = [{ name: 'kept', type: 'file' }];
    for (let index = 0; index < 140_000; index++) items.push({ name: index });
    const read = fsListings_read([{ path: '/many', items }]);
    expect(read.blocks[0]?.items).toEqual([{ name: 'kept', type: 'file' }]);
    expect(read.skipped).toHaveLength(140_000);
  });
});
