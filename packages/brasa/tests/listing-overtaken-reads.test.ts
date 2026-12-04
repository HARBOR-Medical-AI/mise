/**
 * @file Every reader that keeps a listing keeps it only when no change overtook its read.
 *
 * A completion, a wildcard expansion, `ls -d` and `ls FILE` each read a
 * folder and keep it. One begun before an upload landed comes back with the
 * folder as it was; kept as current, `cp /in/* /backup` then copied what the
 * stale rows named and silently left the new file behind.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: async (): Promise<string> => '/home/u' },
}));

/**
 * A listing cache with the stamp rule cumin's keeps: a listing fetched
 * before its folder was invalidated is not kept.
 */
function cache_make() {
  const kept: Map<string, unknown> = new Map();
  const invalidatedAt: Map<string, number> = new Map();
  let invalidations: number = 0;
  return {
    cache_get: <T>(path: string): { data: T; fresh: boolean } | null => (kept.has(path) ? { data: kept.get(path) as T, fresh: true } : null),
    cache_set: (path: string, data: unknown, options?: { since?: number }): void => {
      if (options?.since !== undefined && (invalidatedAt.get(path) ?? 0) > options.since) return;
      kept.set(path, data);
    },
    cache_invalidate: (path?: string): void => { invalidations += 1; if (path === undefined) kept.clear(); else { kept.delete(path); invalidatedAt.set(path, invalidations); } },
    stamp_take: (): number => invalidations,
  };
}
const cache = cache_make();

const { backend_install } = await import('../src/core/backend.js');
const { VFS } = await import('../src/lib/vfs/vfs.js');
const { cfsPaths_complete } = await import('../src/lib/completer/cfsPaths.js');
const { shellWord_expand } = await import('../src/lib/wildcard.js');
const { shellWord_unquoted } = await import('../src/lib/parser.js');

/**
 * Expands one typed word as the shell does, to the words' values.
 *
 * @param typed - The word as typed.
 * @returns Its expansion, or a refusal.
 */
async function word_expand(typed: string): Promise<{ ok: true; value: string[] } | { ok: false }> {
  const result = await shellWord_expand(shellWord_unquoted(typed));
  return result.ok ? { ok: true, value: result.value.map((word: { value: string }): string => word.value) } : { ok: false };
}

/** What /in holds now. */
let held: string[] = [];
/** Lets the read of /in in flight come back; set while one is out. */
let release: (() => void) | null = null;

backend_install({
  id: 'test',
  session: { home_get: async (): Promise<string> => '/home/u' } as never,
  vfs: {
    dispatcher: {
      list: async (path: string): Promise<{ ok: boolean; value?: Array<{ name: string; type: string; size: number; owner: string; date: string }> }> => {
        // A file does not list as a folder; only /in is read, and held.
        if (path !== '/in') return { ok: false };
        const asked: string[] = [...held];
        await new Promise<void>((resolve: () => void): void => { release = resolve; });
        return { ok: true, value: asked.map((name: string) => ({ name, type: 'file', size: 1, owner: 'u', date: '' })) };
      },
    } as never,
    cache,
  },
} as never);

beforeEach((): void => {
  cache.cache_invalidate();
  held = ['a'];
  release = null;
});

/**
 * Runs one read of /in to its hold, lands an upload of /in/b, then lets the
 * read come back with the folder as it was.
 *
 * @param read - The read to overtake.
 */
async function read_overtake(read: () => Promise<unknown>): Promise<void> {
  await read_run(read, (): void => { held = ['a', 'b']; cache.cache_invalidate('/in'); });
}

/**
 * Runs one read of /in to its hold, does what lands meanwhile, then lets it come back.
 *
 * @param read - The read.
 * @param meanwhile - What lands while it is out.
 * @returns What the read gave.
 */
async function read_run<T>(read: () => Promise<T>, meanwhile: () => void = (): void => undefined): Promise<T> {
  release = null;
  const reading: Promise<T> = read();
  for (let i: number = 0; i < 5 && release === null; i += 1) await new Promise((r) => setTimeout(r, 0));
  expect(release).not.toBeNull();
  meanwhile();
  release?.();
  return reading;
}

describe('a folder read overtaken by an upload', () => {
  it('is not kept by a completion, and a later wildcard sees the new file', async () => {
    await read_overtake(() => cfsPaths_complete('/in/x'));
    expect(cache.cache_get('/in')).toBeNull();
    const words = await read_run(() => word_expand('/in/*'));
    expect(words.ok && words.value).toEqual(['/in/a', '/in/b']);
  });

  it('is not kept by a wildcard expansion', async () => {
    await read_overtake(() => word_expand('/in/*'));
    expect(cache.cache_get('/in')).toBeNull();
  });

  it('is not kept by ls -d reading the parent', async () => {
    await read_overtake(() => new VFS().data_get('/in/a', { directory: true }));
    expect(cache.cache_get('/in')).toBeNull();
  });

  it('is not kept by ls FILE reading the parent', async () => {
    await read_overtake(() => new VFS().data_get('/in/a'));
    expect(cache.cache_get('/in')).toBeNull();
  });

  it('is kept when nothing overtook it', async () => {
    await read_run(() => word_expand('/in/*'));
    expect(cache.cache_get<Array<{ name: string }>>('/in')?.data.map((item) => item.name)).toEqual(['a']);
  });
});
