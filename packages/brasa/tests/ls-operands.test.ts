/**
 * @file ls of several operands reads as a shell gives it: files first, then
 * each folder under its own header.
 *
 * @module
 */
import { jest, describe, it, expect } from '@jest/globals';
import { MemoryVfsProvider, VFSDispatcher } from '@fnndsc/fond';
import { words_run } from './support/words.js';

jest.unstable_mockModule('@fnndsc/salsa', () => ({
  context_getSingle: jest.fn(async () => ({ user: 'chris', URL: 'x', folder: '/home/chris' })),
}));
jest.unstable_mockModule('../src/session/index.js', () => ({ session: { getCWD: jest.fn(async () => '/home/chris') } }));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));
const dispatcher: VFSDispatcher = new VFSDispatcher(new MemoryVfsProvider('', {
  '/home/chris/a.txt': 'alpha', '/home/chris/docs/b.txt': 'beta', '/home/chris/data/c.txt': 'gamma',
}));
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: () => dispatcher,
  listingCache_get: () => ({ cache_invalidate: jest.fn() }),
}));
// Each listing renders as the names it holds (a file renders as itself), and hands its entries back as vfs.list does when it listed.
jest.unstable_mockModule('../src/lib/vfs/vfs.js', () => ({
  vfs: {
    list: async (target: string = '/home/chris', _options: unknown, kept?: { listing?: unknown }) => {
      const listed = await dispatcher.list(target);
      const names: string = listed.ok ? listed.value.map((item) => item.name).join(' ') : target.split('/').pop() ?? '';
      if (target.endsWith('missing')) return { status: 'error', rendered: '', renderedErr: `Cannot list ${target}\n` };
      // A folder under one that cannot be read lists directly, in part: one row and a refused page.
      if (target.endsWith('secret/shared')) {
        if (kept !== undefined) kept.listing = { path: target, items: [{ name: 'x' }], fresh: true, unread: 'page 2 refused' };
        return { status: 'error', rendered: 'x\n', renderedErr: 'page 2 refused\n' };
      }
      if (kept !== undefined) kept.listing = listed.ok ? { path: target, items: listed.value, fresh: true } : { path: target, items: [{ name: names }], fresh: true, entry: true };
      return { status: 'ok', rendered: `${names}\n` };
    },
    listing_get: async (target: string) => ({ ok: true, value: { path: target, items: [], fresh: true } }),
  },
}));

const { lsCommand, ls_run } = await import('../src/builtins/fs/ls.js');
const ls_words = words_run(lsCommand);

describe('ls of several operands', () => {
  it('lists files first, then each folder under its name as typed, a blank line between', async () => {
    const envelope = await ls_words(['docs', 'a.txt', '/home/chris/data']);
    expect(envelope.rendered).toBe('a.txt\n\ndocs:\nb.txt\n\n/home/chris/data:\nc.txt\n');
  });

  it('gives one operand no header, and -d none either', async () => {
    expect((await ls_words(['docs'])).rendered).toBe('b.txt\n');
    expect((await ls_words(['-d', 'docs', 'data'])).rendered).not.toContain('docs:');
  });

  it('heads a folder that lists directly though its parent cannot be read', async () => {
    const envelope = await ls_words(['secret/shared', 'docs']);
    expect(envelope.rendered).toBe('secret/shared:\nx\n\ndocs:\nb.txt\n');
    expect(envelope.renderedErr).toContain('ls: secret/shared: page 2 refused');
    expect(envelope.status).toBe('error');
  });

  it('heads no folder that could not be listed', async () => {
    const envelope = await ls_words(['docs', 'missing']);
    expect(envelope.rendered).toBe('docs:\nb.txt\n');
    expect(envelope.status).toBe('error');
  });

  it('defaults all optional flags when ls_run is called with an empty options bag', async () => {
    const envelope = await ls_run({});
    expect(envelope.status).toBe('ok');
  });
});
