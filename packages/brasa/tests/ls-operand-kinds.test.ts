/**
 * @file ls of several operands takes a file for a file where its mount
 * answers a listing of that file with a folder's rows: `/etc` lists all of
 * itself for `/etc/passwd`, and a job lists the whole feed for its `note`.
 * The parent's row names the operand; it is drawn as that entry, with the
 * files, before the folders.
 *
 * @module
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { MemoryVfsProvider, Ok, VFSDispatcher, type Result, type VFSItem, type VFSProvider } from '@fnndsc/fond';
import { EtcVfsProvider } from '@fnndsc/salsa';

jest.unstable_mockModule('../src/session/index.js', () => ({ session: { getCWD: jest.fn(async () => '/home/chris') } }));

/** A listing cache that starts cold and keeps what it is given. */
const kept: Map<string, unknown> = new Map();
const cache = {
  cache_get: <T>(at: string): { data: T; fresh: boolean } | null => (kept.has(at) ? { data: kept.get(at) as T, fresh: true } : null),
  cache_set: (at: string, data: unknown): void => { kept.set(at, data); },
  cache_invalidate: (at?: string): void => { if (at === undefined) kept.clear(); else kept.delete(at); },
};

/** One row of a stand-in listing. */
function row_make(name: string, type: string): VFSItem {
  return { name, type, size: 0, owner: 'chris', date: '' } as VFSItem;
}

/** A mount like /proc: a feed's rows for the feed, and for any path under it, its files included. */
const jobs: VFSProvider = {
  prefix: '/jobs',
  list: async (at: string): Promise<Result<VFSItem[]>> =>
    Ok(at === '/jobs' ? [row_make('feed_5', 'dir')] : [row_make('note', 'file'), row_make('title', 'file'), row_make('data', 'dir')]),
} as unknown as VFSProvider;

const dispatcher: VFSDispatcher = new VFSDispatcher(new MemoryVfsProvider('', { '/docs/b.txt': 'beta' }));
dispatcher.provider_register(new EtcVfsProvider() as unknown as VFSProvider);
dispatcher.provider_register(jobs);

const { backend_install } = await import('../src/core/backend.js');
backend_install({ id: 'test', session: { home_get: async (): Promise<string> => '/home/chris' }, vfs: { dispatcher, cache } } as never);
const { builtin_ls } = await import('../src/builtins/fs/ls.js');

/** The text without its colours. */
function plain_get(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

beforeEach((): void => {
  cache.cache_invalidate();
});

describe('ls of several operands, a mount that lists any path', () => {
  it('draws /etc/passwd as a file before the folders, though /etc lists itself for it', async () => {
    const envelope = await builtin_ls(['-1', '/docs', '/etc/passwd']);
    expect(plain_get(envelope.rendered)).toBe('passwd\n\n/docs:\nb.txt\n');
    expect(envelope.status).toBe('ok');
  });

  it('draws a job\'s note and title as files, not as two feed blocks', async () => {
    const envelope = await builtin_ls(['-1', '/jobs/feed_5/note', '/jobs/feed_5/title']);
    expect(plain_get(envelope.rendered)).toBe('note\ntitle\n');
    expect(envelope.status).toBe('ok');
  });

  it('still heads a folder its parent names one', async () => {
    const envelope = await builtin_ls(['-1', '/jobs/feed_5/note', '/jobs/feed_5/data']);
    expect(plain_get(envelope.rendered)).toBe('note\n\n/jobs/feed_5/data:\nnote\ntitle\ndata/\n');
  });
});
