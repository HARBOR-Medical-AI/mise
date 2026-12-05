/**
 * @file Unit tests for the extracted `cd` path helpers.
 *
 * Covers the pure path-classification logic carved out of `builtin_cd`.
 * Session/cross-package deps are mocked so the module loads in isolation.
 *
 * @module
 */
import { jest, describe, it, expect } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';

const folderByPath = jest.fn<(path: string) => Promise<unknown>>();
const directoryChange = jest.fn<(path: string) => Promise<void>>();
let mockPhysicalMode: boolean = true;
let mockCurrentCwd: string = '/home/u';
let mockDebug: boolean = false;
let mockClient: unknown = { getFileBrowserFolderByPath: folderByPath };
jest.unstable_mockModule('../src/session/index.js', () => ({
  session: {
    physicalMode_get: (): boolean => mockPhysicalMode,
    getCWD: async (): Promise<string> => mockCurrentCwd,
    directory_change: directoryChange,
    previousCWD_get: (): string | undefined => undefined,
    connection: { get config() { return { debug: mockDebug }; }, client_get: async (): Promise<unknown> => mockClient },
  },
}));
cuminMock_install(() => ({
  Ok: (value: unknown) => ({ ok: true, value }),
  Err: () => ({ ok: false }),
  // A listing cache that never holds anything: every parent read misses.
  listCache_get: () => ({ cache_get: () => null }),
  feedTags_readByFeed: jest.fn(),
  envelope_ok: (rendered: string, model?: unknown) =>
    model === undefined ? { status: 'ok', rendered } : { status: 'ok', rendered, model },
  envelope_error: (rendered: string, errors?: unknown, renderedErr?: string) => {
    const envelope: Record<string, unknown> = { status: 'error', rendered };
    if (errors !== undefined) envelope.errors = errors;
    if (renderedErr !== undefined) envelope.renderedErr = renderedErr;
    return envelope;
  },
}));
jest.unstable_mockModule('../src/builtins/utils.js', () => ({
  path_resolve: jest.fn(async (p: string): Promise<string> => p),
  // The one store-path resolver, over one link: the run's output holds a link to ~/uploads/x.
  storePath_resolve: jest.fn(async (p: string, options: { entry?: boolean } = {}): Promise<string> => {
    const link: string = '/home/u/feeds/feed_1/pl-dircopy_2/data/home_u_uploads_x';
    const follow = (at: string): string => (at === link || at.startsWith(`${link}/`) ? `/home/u/uploads/x${at.slice(link.length)}` : at);
    if (options.entry === true) {
      const slash: number = p.lastIndexOf('/');
      return `${follow(p.slice(0, slash) || '/')}${p.slice(slash)}`.replace(/^\/\//, '/');
    }
    return follow(p);
  }),
  error_stripDebugPrefix: jest.fn((m: string): string => m),
}));
const vfsList = jest.fn<(path: string) => Promise<{ ok: boolean; value?: unknown[] }>>();
// cd lists a parent through the brasa façade (S3/S4); the façade is
// answered by the same dispatcher stub the cases drive.
jest.unstable_mockModule('../src/lib/vfs/vfs.js', () => ({
  vfs: {
    listing_get: async (target: string) => {
      const listed = await vfsList(target);
      return listed.ok ? { ok: true, value: { path: target, items: listed.value, fresh: true } } : { ok: false };
    },
  },
}));
const vfsLinkResolve = jest.fn<(path: string) => Promise<{ ok: boolean; value?: string }>>();
jest.unstable_mockModule('@fnndsc/salsa', () => ({
  vfsDispatcher: {
    list: vfsList,
    linkTarget_resolve: vfsLinkResolve,
    path_isVirtual: (p: string): boolean => p.startsWith('/proc') || p.startsWith('/net'),
    providers_get: (): Array<{ prefix: string }> => [{ prefix: '/proc' }],
    provider_get: (p: string): { prefix: string } => ({ prefix: p.startsWith('/proc') ? '/proc' : '' }),
  },
}));

const { vfsPath_normalize, vfsPath_isStructural, cfsLink_target, cd_run } = await import('../src/builtins/fs/cd.js');
const { folder_verifyPathMatch } = await import('../src/chris/navigation.js');
// cd enters a CUBE folder through the ChRIS backend's filesystem, over the mocks above.
await (await import('./support/chrisPieces.js')).chrisPieces_install({ vfs: true });

describe('cd through a CFS link', () => {
  const link: string = '/home/u/feeds/feed_1/pl-dircopy_2/data/home_u_uploads_x';
  beforeEach(() => {
    vfsList.mockResolvedValue({ ok: true, value: [
      { name: 'home_u_uploads_x', type: 'link', size: 48, owner: 'u', date: '', target: '/home/u/uploads/x' },
    ] });
    folderByPath.mockReset();
    directoryChange.mockReset();
  });
  it('follows the link to its target', async () => {
    folderByPath.mockResolvedValue({ data: { path: '/home/u/uploads/x' } });
    const result = await cd_run({ path: link });
    expect(result.status).toBe('ok');
    expect(directoryChange).toHaveBeenCalledWith('/home/u/uploads/x');
  });
  it('names the target when the link dangles', async () => {
    folderByPath.mockResolvedValue(null);
    const result = await cd_run({ path: link });
    expect(result.status).toBe('error');
    expect(result.renderedErr).toContain('link target /home/u/uploads/x');
    expect(directoryChange).not.toHaveBeenCalled();
  });

  it('handles structural paths, virtual links without inline targets, failed parent listings, and failed child listings', async () => {
    const structRes = await cd_run({ path: '/proc' });
    expect(structRes.status).toBe('ok');
    expect(directoryChange).toHaveBeenCalledWith('/proc');

    // Parent listing fails, child listing succeeds
    vfsList.mockImplementation(async (target: string) => {
      if (target === '/proc/jobs') return { ok: false };
      return { ok: true, value: [] };
    });
    const childOk = await cd_run({ path: '/proc/jobs/feed_5' });
    expect(childOk.status).toBe('ok');

    // Virtual link without inline target: linkTarget_resolve fails -> No such file or directory
    vfsList.mockImplementation(async (target: string) => {
      if (target === '/proc/tags/urgent') return { ok: true, value: [{ name: 'feed_1', type: 'link', size: 0, owner: 'u', date: '' }] };
      return { ok: true, value: [] };
    });
    vfsLinkResolve.mockResolvedValueOnce({ ok: false });
    const brokenVirtLink = await cd_run({ path: '/proc/tags/urgent/feed_1' });
    expect(brokenVirtLink.status).toBe('error');
    expect(brokenVirtLink.renderedErr).toContain('No such file or directory');

    // Virtual link without inline target: linkTarget_resolve succeeds -> enters virtual target
    vfsLinkResolve.mockResolvedValueOnce({ ok: true, value: '/proc/jobs' });
    const resolvedVirtLink = await cd_run({ path: '/proc/tags/urgent/feed_1' });
    expect(resolvedVirtLink.status).toBe('ok');

    // Child listing fails, with and without an errorStack message
    vfsList.mockResolvedValue({ ok: false });
    const { errorStack } = await import('@fnndsc/fond');
    errorStack.stack_push('error', 'custom vfs error');
    const failedWithMsg = await cd_run({ path: '/proc/jobs/missing' });
    expect(failedWithMsg.renderedErr).toContain('custom vfs error');
    const failedNoMsg = await cd_run({ path: '/proc/jobs/missing' });
    expect(failedNoMsg.renderedErr).toContain('No such file or directory');
  });
});

describe('cfsLink_target', () => {
  it('names the target of a link as the store-path resolver gives it, and nothing for a folder', async () => {
    expect(await cfsLink_target('/home/u/feeds/feed_1/pl-dircopy_2/data/home_u_uploads_x')).toBe('/home/u/uploads/x');
    expect(await cfsLink_target('/home/u/feeds/feed_1/pl-dircopy_2/data/data')).toBeNull();
    // A folder behind the link is no link itself: its entry and its store path are one.
    expect(await cfsLink_target('/home/u/feeds/feed_1/pl-dircopy_2/data/home_u_uploads_x/sub')).toBeNull();
    expect(await cfsLink_target('/home/u/feeds/feed_1/pl-dircopy_2/data/absent')).toBeNull();
  });
  it('is nothing for the root or a relative path', async () => {
    expect(await cfsLink_target('/')).toBeNull();
    expect(await cfsLink_target('relative/x')).toBeNull();
  });
});

describe('vfsPath_normalize', () => {
  it('strips a single trailing slash', () => {
    expect(vfsPath_normalize('/a/b/')).toBe('/a/b');
  });
  it('leaves the root path intact', () => {
    expect(vfsPath_normalize('/')).toBe('/');
  });
  it('leaves slash-less paths intact', () => {
    expect(vfsPath_normalize('/a/b')).toBe('/a/b');
  });
});

describe('vfsPath_isStructural', () => {
  it('accepts known structural containers', () => {
    for (const p of ['/', '/net', '/net/pacs', '/net/pacs/queries', '/proc', '/proc/jobs']) {
      expect(vfsPath_isStructural(p)).toBe(true);
    }
  });
  it('rejects arbitrary paths', () => {
    expect(vfsPath_isStructural('/proc/jobs/5')).toBe(false);
    expect(vfsPath_isStructural('/home/user')).toBe(false);
  });
});

describe('folder_verifyPathMatch', () => {
  it('is false for null/undefined folder', () => {
    expect(folder_verifyPathMatch(null, '/a')).toBe(false);
    expect(folder_verifyPathMatch(undefined, '/a')).toBe(false);
  });
  it('matches ignoring leading/trailing slashes', () => {
    expect(folder_verifyPathMatch({ path: 'home/user/' }, '/home/user')).toBe(true);
    expect(folder_verifyPathMatch({ data: { path: '/home/user' } }, 'home/user')).toBe(true);
  });
  it('rejects mismatched paths', () => {
    expect(folder_verifyPathMatch({ path: '/home/other' }, '/home/user')).toBe(false);
  });
});

describe('chrisFolder_enter debug and edge branches', () => {
  it('traces debug output, skips validation when already in target, and reports mismatched or thrown folder lookups', async () => {
    const { chrisFolder_enter } = await import('../src/chris/navigation.js');
    mockClient = null;
    expect((await chrisFolder_enter('/home/u', '/home/u')).renderedErr).toContain('Not connected');
    mockClient = { getFileBrowserFolderByPath: folderByPath };

    mockDebug = true;
    mockPhysicalMode = false;
    mockCurrentCwd = '/home/u';
    const same = await chrisFolder_enter('/home/u', '~');
    expect(same.cwd).toBe('/home/u');
    expect(same.rendered).toContain('Already in target directory');

    mockDebug = false;
    const sameQuiet = await chrisFolder_enter('/home/u', '~');
    expect(sameQuiet.cwd).toBe('/home/u');
    expect(sameQuiet.rendered).toBe('');

    mockDebug = true;
    folderByPath.mockResolvedValueOnce(null);
    const nullFolder = await chrisFolder_enter('/home/u/other', 'other');
    expect(nullFolder.renderedErr).toContain('API returned null');

    folderByPath.mockResolvedValueOnce({ data: { path: '/wrong/a' } });
    expect((await chrisFolder_enter('/home/u/other', 'other')).renderedErr).toContain('mismatched folder path: /wrong/a');

    folderByPath.mockResolvedValueOnce({ path: '/wrong/b' });
    expect((await chrisFolder_enter('/home/u/other', 'other')).renderedErr).toContain('mismatched folder path: /wrong/b');

    folderByPath.mockRejectedValueOnce(new Error('boom'));
    expect((await chrisFolder_enter('/home/u/other', 'other')).renderedErr).toContain('API error: boom');

    folderByPath.mockRejectedValueOnce('raw-err');
    expect((await chrisFolder_enter('/home/u/other', 'other')).renderedErr).toContain('API error: raw-err');

    mockDebug = false;
    folderByPath.mockRejectedValueOnce(new Error('quiet-boom'));
    expect((await chrisFolder_enter('/home/u/other', 'other')).renderedErr).not.toContain('API error');
    mockPhysicalMode = true;
  });
});
