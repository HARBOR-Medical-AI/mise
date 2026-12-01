/**
 * @file ls of several operands takes a file on a mount for a file: `/etc`
 * refuses a listing of `/etc/passwd`, and a job a listing of its `note`, as
 * no folder, so each is named from its parent's row and drawn as that
 * entry, with the files, before the folders.
 *
 * @module
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { Err, MemoryVfsProvider, Ok, VFSDispatcher, type Result, type VFSItem, type VFSProvider } from '@fnndsc/fond';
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

/** The rows a feed lists, as /proc's do: its files, and a folder. */
const FEED_ROWS: VFSItem[] = [row_make('note', 'file'), row_make('title', 'file'), row_make('data', 'dir')];

/** A mount like /proc: a feed's rows for the feed and for its folder, and a listing of one of its files refused, as /proc refuses one. */
const jobs: VFSProvider = {
  prefix: '/jobs',
  list: async (at: string): Promise<Result<VFSItem[]>> => {
    if (at === '/jobs') return Ok([row_make('feed_5', 'dir')]);
    if (at === '/jobs/feed_5' || at === '/jobs/feed_5/data') return Ok(FEED_ROWS);
    return Err();
  },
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

describe('ls of several operands, a mount whose files do not list', () => {
  it('draws /etc/passwd as a file before the folders', async () => {
    const envelope = await builtin_ls(['-1', '/docs', '/etc/passwd']);
    expect(plain_get(envelope.rendered)).toBe('passwd\n\n/docs:\nb.txt\n');
    expect(envelope.status).toBe('ok');
  });

  it('draws a job\'s note and title as files, not as two feed blocks', async () => {
    const envelope = await builtin_ls(['-1', '/jobs/feed_5/note', '/jobs/feed_5/title']);
    expect(plain_get(envelope.rendered)).toBe('note\ntitle\n');
    expect(envelope.status).toBe('ok');
  });

  it('names /etc/passwd alone as a file', async () => {
    const envelope = await builtin_ls(['-1', '/etc/passwd']);
    expect(plain_get(envelope.rendered)).toBe('passwd\n');
    expect(envelope.status).toBe('ok');
  });

  it('still heads a folder its parent names one', async () => {
    const envelope = await builtin_ls(['-1', '/jobs/feed_5/note', '/jobs/feed_5/data']);
    expect(plain_get(envelope.rendered)).toBe('note\n\n/jobs/feed_5/data:\nnote\ntitle\ndata/\n');
  });
});
