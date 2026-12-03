/**
 * @file The engine's answers read by shape at each surface site: a listing
 * block by block and entry by entry (a malformed one left out, the rest
 * kept), a feed's access and tags, never cast; a model of the wrong shape
 * reads as no answer and never throws.
 */
import { describe, it, expect } from '@jest/globals';
import { answerListings_extract } from '../../src/calypso/answerModel.js';
import type { ExecuteOutcome } from '../../src/calypso/client.js';
import { holders_extract } from '../../src/app/access.js';
import { feedTags_extract } from '../../src/app/feedRows.js';
import { tagNames_extract } from '../../src/app/tags.js';
import { cyclerNames_seed } from '../../src/app/cycler.js';

const outcome = (kind: string, data: unknown): ExecuteOutcome => ({ envelopes: [{ status: 'ok', rendered: '', model: { kind, data } } as never], liveChannels: new Set() });

/** An `ls` of two paths, as brasa's ls answers it, with one malformed entry and one malformed block among them. */
const TWO_PATHS: unknown = [
  { path: '/home/me', items: [
    { name: 'feeds', type: 'dir', size: 0, owner: 'me', date: '2026-12-01T00:00:00Z' },
    { name: 42, type: 'file' },
    { name: 'notes.txt', type: 'file', size: 12, owner: 'me', date: '2026-12-01T00:00:00Z', title: 'notes' },
  ] },
  { path: 7, items: [] },
  { path: '/scripts', items: [{ name: 'mine', type: 'dir' }, { name: 'chrisproject', type: 'source', status: 'cloned' }] },
];

describe('a listing read by shape', () => {
  it('keeps every block and entry that reads, beside the ones that do not', () => {
    const blocks = answerListings_extract(outcome('fs.listing', TWO_PATHS));
    expect(blocks.map((block) => block.path)).toEqual(['/home/me', '/scripts']);
    expect(blocks[0]?.items.map((item) => item.name)).toEqual(['feeds', 'notes.txt']);
    expect(blocks[1]?.items.map((item) => `${item.name}:${item.type}:${item.status ?? ''}`)).toEqual(['mine:dir:', 'chrisproject:source:cloned']);
  });

  it('reads no listing from a model that is no list, or of another kind, and never throws', () => {
    expect(answerListings_extract(outcome('fs.listing', { path: '/a', items: [] }))).toEqual([]);
    expect(answerListings_extract(outcome('fs.listing', null))).toEqual([]);
    expect(answerListings_extract(outcome('fs.cwd', TWO_PATHS))).toEqual([]);
  });

  it('carries whether a block was read afresh, what of it went unread, and the entries left out', () => {
    const [block] = answerListings_extract(outcome('fs.listing', [{ path: '/a', fresh: false, unread: 'page 2 refused', items: [{ name: 'x', type: 'dir' }, { name: 3 }] }]));
    expect(block).toMatchObject({ path: '/a', fresh: false, unread: 'page 2 refused' });
    expect(block?.skipped).toHaveLength(1);
  });

  it('passes over a listing of which nothing reads for a later one that does', () => {
    const two: ExecuteOutcome = { envelopes: [
      { status: 'ok', rendered: '', model: { kind: 'fs.listing', data: 'nonsense' } } as never,
      { status: 'ok', rendered: '', model: { kind: 'fs.listing', data: [{ path: '/b', items: [{ name: 'y', type: 'file' }] }] } } as never,
    ], liveChannels: new Set() };
    expect(answerListings_extract(two).map((block) => block.path)).toEqual(['/b']);
  });

  it('the tag names are the first block\'s entries that read', () => {
    expect(tagNames_extract(outcome('fs.listing', [{ path: '/proc/tags', items: [{ name: 'brain', type: 'dir' }, { name: null, type: 'dir' }, { name: 'lung', type: 'dir' }] }]))).toEqual(['brain', 'lung']);
    expect(tagNames_extract(outcome('fs.listing', 'nonsense'))).toEqual([]);
  });
});

describe('a feed\'s access and tags read by shape', () => {
  it('reads the holders, and none from a block of the wrong shape', () => {
    expect(holders_extract(outcome('fs.acl', [{ path: 'feed_12', usernames: ['ann'], groups: [], public: false }]))).toEqual({ users: ['ann'], groups: [], public: false });
    expect(holders_extract(outcome('fs.acl', [{ usernames: 'ann' }]))).toBeNull();
    expect(holders_extract(outcome('fs.acl', { usernames: ['ann'] }))).toBeNull();
  });

  it('reads an ACL block that says nothing of its holders as unread, never as shared with nobody', () => {
    expect(holders_extract(outcome('fs.acl', [{ path: 'feed_12' }]))).toBeNull();
    expect(holders_extract(outcome('fs.acl', [{ path: 'feed_12', usernames: [], groups: [] }]))).toBeNull();
    expect(holders_extract(outcome('fs.acl', [{ path: 'feed_12', usernames: [], groups: [], public: false }, { path: 'feed_12' }]))).toBeNull();
    expect(holders_extract(outcome('fs.acl', [{ path: 'feed_12', usernames: ['ann'], groups: [], public: true }]))).toEqual({ users: ['ann'], groups: [], public: true });
  });

  it('reads the tags, and none from a block of the wrong shape', () => {
    expect(feedTags_extract(outcome('fs.xattr', [{ path: 'feed_12', feedId: 12, tags: ['brain'] }]))).toEqual(['brain']);
    expect(feedTags_extract(outcome('fs.xattr', [{ path: 'feed_12', tags: [3] }]))).toEqual([]);
    expect(feedTags_extract(outcome('fs.xattr', null))).toEqual([]);
  });
});

describe('the cycler\'s pipelines read by shape', () => {
  /** The names the cycler is handed for an `ls /bin` answering this model. */
  const seeded = async (data: unknown): Promise<string[] | null> => {
    let names: string[] | null = null;
    const answered = Promise.resolve(outcome('fs.listing', data));
    cyclerNames_seed({ line_execute: () => answered }, { names_set: (named: string[]): void => { names = named; } });
    await answered;
    await Promise.resolve();
    return names;
  };

  it('names the pipelines that read, leaves a malformed entry out, and reads none from the wrong shape', async () => {
    expect(await seeded([{ path: '/bin', items: [{ name: 'fetal', type: 'pipeline' }, { name: 9, type: 'pipeline' }, { name: 'ls', type: 'builtin' }] }])).toEqual(['fetal']);
    expect(await seeded({ path: '/bin', items: [] })).toEqual([]);
  });
});
