import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';

const mockCacheGet = jest.fn();
const mockCacheSet = jest.fn();
const mockGetCWD = jest.fn();
const mockVfsList = jest.fn();
const mockResolveChrisFs = jest.fn();

jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: mockGetCWD },
}));
jest.unstable_mockModule('@fnndsc/salsa', () => ({
  vfsDispatcher: { list: mockVfsList },
  context_getSingle: jest.fn(async () => ({ user: 'testuser' })),
  // CUBE's link walk, which the store-path resolver asks.
  logicalPath_resolve: async (path: string) => ({ ok: true, value: await mockResolveChrisFs(path) }),
}));
cuminMock_install(() => ({
  feedTags_readByFeed: jest.fn(),
  Err: (): { ok: false } => ({ ok: false }),
  Ok: <T>(value: T): { ok: true; value: T } => ({ ok: true, value }),
  errorStack: { stack_push: jest.fn(), checkpoint_mark: (): number => 0, checkpoint_drain: (): never[] => [], stack_getAll: (): never[] => [] },
  listCache_get: (): { cache_get: typeof mockCacheGet; cache_set: typeof mockCacheSet } => ({
    cache_get: mockCacheGet,
    cache_set: mockCacheSet,
  }),
}));

const { shellWords_expand } = await import('../src/lib/wildcard.js');
const { shellWords_tokenize } = await import('../src/lib/parser.js');
await (await import('./support/chrisPieces.js')).chrisPieces_install({ vfs: true });

describe('shellWords_expand()', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCacheGet.mockReturnValue(undefined);
    mockGetCWD.mockResolvedValue('/home/testuser');
    mockResolveChrisFs.mockImplementation(async (value: string): Promise<string> => value);
  });

  it('expands an unquoted CFS/VFS word without a command allow-list', async () => {
    mockVfsList.mockResolvedValue({
      ok: true,
      value: [
        { name: 'scan-one.nii', type: 'file' },
        { name: 'scan-two.nii', type: 'file' },
      ],
    });

    const result = await shellWords_expand(shellWords_tokenize('scan-*.nii'), (): boolean => true);

    expect(result).toEqual({
      ok: true,
      value: [
        expect.objectContaining({ value: 'scan-one.nii', pathnameExpanded: true }),
        expect.objectContaining({ value: 'scan-two.nii', pathnameExpanded: true }),
      ],
    });
  });

  it('normalizes a home-relative pattern before listing', async () => {
    mockVfsList.mockResolvedValue({ ok: true, value: [{ name: 'scan.nii', type: 'file' }] });

    const result = await shellWords_expand(shellWords_tokenize('~/feeds/*.nii'), (): boolean => true);

    expect(mockVfsList).toHaveBeenCalledWith('/home/testuser/feeds');
    expect(result).toEqual({
      ok: true,
      value: [expect.objectContaining({ value: '/home/testuser/feeds/scan.nii' })],
    });
  });

  it('lists through a CFS directory link but retains its logical output path', async () => {
    mockResolveChrisFs.mockResolvedValue('/PUBLIC/shared');
    mockVfsList.mockResolvedValue({ ok: true, value: [{ name: 'scan.nii', type: 'file' }] });

    const result = await shellWords_expand(shellWords_tokenize('~/public/*.nii'), (): boolean => true);

    expect(mockVfsList).toHaveBeenCalledWith('/PUBLIC/shared');
    expect(result).toEqual({
      ok: true,
      value: [expect.objectContaining({ value: '/home/testuser/public/scan.nii' })],
    });
  });

  it('expands a wildcard in a middle component, and in two components, sorted at each level (#1439)', async () => {
    const tree: Record<string, Array<{ name: string; type: string }>> = {
      '/home/testuser/feeds': [{ name: 'feed_2', type: 'dir' }, { name: 'feed_1', type: 'dir' }, { name: 'notes.txt', type: 'file' }],
      '/home/testuser/feeds/feed_1': [{ name: 'pl-dircopy_10', type: 'dir' }],
      '/home/testuser/feeds/feed_2': [{ name: 'pl-dircopy_21', type: 'dir' }, { name: 'pl-dircopy_20', type: 'dir' }, { name: 'pl-other_22', type: 'dir' }],
      '/home/testuser/feeds/feed_1/pl-dircopy_10': [{ name: 'data', type: 'dir' }],
      '/home/testuser/feeds/feed_2/pl-dircopy_20': [{ name: 'data', type: 'dir' }],
      '/home/testuser/feeds/feed_2/pl-dircopy_21': [],
    };
    mockVfsList.mockImplementation(async (dir: string) => (tree[dir] !== undefined ? { ok: true, value: tree[dir] } : { ok: false }));
    const values = async (line: string): Promise<string[]> => {
      const result = await shellWords_expand(shellWords_tokenize(line), (): boolean => true);
      return result.ok ? result.value.map((word: { value: string }): string => word.value) : ['<error>'];
    };

    expect(await values('~/feeds/feed_*/pl-dircopy_10')).toEqual(['/home/testuser/feeds/feed_1/pl-dircopy_10']);
    expect(await values('~/feeds/feed_*/pl-dircopy_*/data')).toEqual([
      '/home/testuser/feeds/feed_1/pl-dircopy_10/data',
      '/home/testuser/feeds/feed_2/pl-dircopy_20/data',
    ]);
    // A file matched on the way is not listed, and a pattern matching nothing stays as typed.
    expect(mockVfsList).not.toHaveBeenCalledWith('/home/testuser/feeds/notes.txt');
    expect(await values('~/feeds/feed_9*/pl-dircopy_*/data')).toEqual(['~/feeds/feed_9*/pl-dircopy_*/data']);
    expect(await values('~/feeds/*/pl-nothing_*')).toEqual(['~/feeds/*/pl-nothing_*']);
  });

  it('keeps quoted wildcard syntax literal', async () => {
    const result = await shellWords_expand(shellWords_tokenize("'scan-*.nii'"), (): boolean => true);

    expect(result).toEqual({
      ok: true,
      value: [expect.objectContaining({ value: 'scan-*.nii', pathnameExpanded: false })],
    });
    expect(mockVfsList).not.toHaveBeenCalled();
  });

  it('expands an unquoted wildcard fragment beside a quoted literal fragment', async () => {
    mockVfsList.mockResolvedValue({
      ok: true,
      value: [
        { name: 'scan*1.nii', type: 'file' },
        { name: 'scan-a.nii', type: 'file' },
      ],
    });

    const result = await shellWords_expand(shellWords_tokenize('scan"*"?.nii'), (): boolean => true);

    expect(result).toEqual({
      ok: true,
      value: [expect.objectContaining({ value: 'scan*1.nii', pathnameExpanded: true })],
    });
  });
});

describe('shellWords_expand() over typed words', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetCWD.mockResolvedValue('/home/chris');
    mockResolveChrisFs.mockImplementation(async (p: string) => p);
    mockCacheGet.mockReturnValue(null);
  });

  /**
   * Expands a typed line's words, every one eligible, to their values.
   *
   * @param line - The words as typed.
   * @returns Their expansion, or a refusal.
   */
  async function values_expand(line: string): Promise<{ ok: true; value: string[] } | { ok: false }> {
    const result = await shellWords_expand(shellWords_tokenize(line), (): boolean => true);
    return result.ok ? { ok: true, value: result.value.map((word: { value: string }): string => word.value) } : { ok: false };
  }

  it('returns a literal word untouched when it has no wildcard', async () => {
    const r = await values_expand('plain.txt');
    expect(r.ok && r.value).toEqual(['plain.txt']);
    expect(mockVfsList).not.toHaveBeenCalled();
  });

  it('expands a matching pattern to the matched names', async () => {
    mockVfsList.mockResolvedValue({ ok: true, value: [
      { name: 'a.txt', type: 'file' },
      { name: 'b.log', type: 'file' },
      { name: 'c.txt', type: 'file' },
    ] });
    const r = await values_expand('*.txt');
    expect(r.ok && r.value).toEqual(['a.txt', 'c.txt']);
  });

  it('serves matches from the listing cache without hitting the dispatcher', async () => {
    mockCacheGet.mockReturnValue({ data: [{ name: 'hit.txt', type: 'file' }], fresh: true });
    const r = await values_expand('*.txt');
    expect(r.ok && r.value).toEqual(['hit.txt']);
    expect(mockVfsList).not.toHaveBeenCalled();
  });

  it('prefixes matches with their directory for pathed patterns', async () => {
    mockVfsList.mockResolvedValue({ ok: true, value: [{ name: 'x.dcm', type: 'file' }] });
    const r = await values_expand('data/*.dcm');
    expect(r.ok && r.value).toEqual(['/home/chris/data/x.dcm']);
  });

  it('expands wildcard words and passes literals through in order', async () => {
    mockVfsList.mockResolvedValue({ ok: true, value: [
      { name: 'a.txt', type: 'file' },
      { name: 'b.txt', type: 'file' },
    ] });
    const r = await values_expand('keep-me *.txt');
    expect(r.ok && r.value).toEqual(['keep-me', 'a.txt', 'b.txt']);
  });

  it('keeps the word as typed when nothing matches', async () => {
    mockVfsList.mockResolvedValue({ ok: true, value: [] });
    const r = await values_expand('*.nope');
    expect(r.ok && r.value).toEqual(['*.nope']);
  });

  it('propagates the first expansion failure', async () => {
    mockVfsList.mockResolvedValue({ ok: false });
    expect((await values_expand('*.txt literal')).ok).toBe(false);
  });

  it('handles root wildcard patterns, duplicate item names, non-container intermediate entries, and thrown errors', async () => {
    mockVfsList.mockImplementation(async (dir: string) => {
      if (dir === '/') return { ok: true, value: [{ name: 'dup', type: 'link' }, { name: 'dup', type: 'dir' }] };
      return { ok: false };
    });
    const rootWild = await values_expand('/*');
    expect(rootWild.ok && rootWild.value).toEqual(['/dup', '/dup']);

    // Intermediate link that fails to list is skipped (not a container), while container failure returns Err
    const linkSkip = await values_expand('/dup/child*');
    expect(linkSkip.ok).toBe(false);
    mockVfsList.mockImplementation(async (dir: string) => {
      if (dir === '/') return { ok: true, value: [{ name: 'lnk', type: 'link' }] };
      return { ok: false };
    });
    const onlyLink = await values_expand('/*/child*');
    expect(onlyLink.ok && onlyLink.value).toEqual(['/*/child*']);

    // Unclosed bracket word has pathnameExpansion=true in tokenizer but hasMagic()=false in Minimatch
    mockVfsList.mockResolvedValueOnce({ ok: true, value: [{ name: 'review[', type: 'file' }, { name: 'other', type: 'file' }] });
    const unclosedBracket = await values_expand('review[');
    expect(unclosedBracket.ok && unclosedBracket.value).toEqual(['review[']);

    // Thrown Error and non-Error in wildcardMatches_expand
    mockGetCWD.mockRejectedValueOnce(new Error('cwd error'));
    expect((await values_expand('*.txt')).ok).toBe(false);
    mockGetCWD.mockRejectedValueOnce('string cwd error');
    expect((await values_expand('*.txt')).ok).toBe(false);
  });
});
