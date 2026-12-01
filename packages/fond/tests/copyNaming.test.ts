/**
 * @file Where a copy lands, chosen by the mount alone; what it may write; and a listing of mounts that could not read its store.
 *
 * The memory mount names a copy into a folder by the name asked (one
 * component, directly inside the folder), refuses a destination that must
 * be a folder and is not, and copies create-only, child by child. The
 * dispatcher checks every path a mount is about to write: inside what is
 * copied is `EINVAL`, another mount's is `EXDEV`.
 */
import { errorStack } from '../src/errorStack';
import { VFSDispatcher } from '../src/vfs/dispatcher';
import { MemoryVfsProvider } from '../src/vfs/memory';
import { childPath_join, copyShortfall_say, entryName_check } from '../src/vfs/naming';
import { vfs_fail, vfs_ok, type VfsOutcome } from '../src/vfs/outcome';
import { Err, Ok, type Result } from '../src/result';
import type { VFSItem, VFSProvider } from '../src/vfs/provider';

beforeEach(() => errorStack.stack_clear());

/** Every key a memory mount holds, as its listing of each folder below a root shows it. */
async function tree_list(mount: MemoryVfsProvider, root: string): Promise<string[]> {
  const listed: Result<VFSItem[]> = await mount.list(root);
  if (!listed.ok) return [];
  const below: string[] = [];
  for (const item of listed.value) {
    const at: string = `${root === '/' ? '' : root}/${item.name}`;
    below.push(at, ...(item.type === 'dir' ? await tree_list(mount, at) : []));
  }
  return below;
}

describe('cp -r docs backup, by what backup is', () => {
  const seed = { '/home/docs/a.txt': 'alpha', '/home/docs/sub/b.txt': 'beta' };

  it('absent: backup is the copy', async () => {
    const mount = new MemoryVfsProvider('', seed);
    expect(await mount.cp('/home/docs', '/home/backup', { recursive: true })).toEqual(vfs_ok(true));
    expect(await tree_list(mount, '/home/backup')).toEqual(['/home/backup/a.txt', '/home/backup/sub', '/home/backup/sub/b.txt']);
  });

  it('a folder: the copy is backup/docs', async () => {
    const mount = new MemoryVfsProvider('', { ...seed, '/home/backup': null });
    expect(await mount.cp('/home/docs', '/home/backup', { recursive: true })).toEqual(vfs_ok(true));
    expect(await tree_list(mount, '/home/backup')).toEqual(['/home/backup/docs', '/home/backup/docs/a.txt', '/home/backup/docs/sub', '/home/backup/docs/sub/b.txt']);
  });

  it('holding docs already: its children merge create-only, a held one refused and said, never backup/docs/docs', async () => {
    const mount = new MemoryVfsProvider('', { ...seed, '/home/backup/docs/a.txt': 'kept' });
    const copied: VfsOutcome = await mount.cp('/home/docs', '/home/backup', { recursive: true });
    expect(copied).toEqual(vfs_fail('EEXIST', 'copy to /home/backup/docs: 1 of 3 entries not copied, the first a.txt (already held: nothing is copied onto it); nothing was written over'));
    expect(await mount.read('/home/backup/docs/a.txt')).toEqual(vfs_ok('kept'));
    expect(await tree_list(mount, '/home/backup')).toEqual(['/home/backup/docs', '/home/backup/docs/a.txt', '/home/backup/docs/sub', '/home/backup/docs/sub/b.txt']);
  });
});

describe('the memory mount copies create-only', () => {
  it('a held child folder is refused with what is below it, which is counted apart and kept as it was', async () => {
    const mount = new MemoryVfsProvider('', { '/src/sub/x.txt': 'x', '/src/sub/y.txt': 'y', '/src/z.txt': 'z', '/dst/src/sub/old.txt': 'old' });
    const copied: VfsOutcome = await mount.cp('/src', '/dst', { recursive: true });
    expect(copied).toMatchObject({ ok: false, errno: 'EEXIST' });
    expect(!copied.ok && copied.reason).toBe('copy to /dst/src: 1 of 4 entries not copied, the first sub (already held: nothing is copied onto it); 2 entries below a refused folder not tried; nothing was written over');
    expect(await tree_list(mount, '/dst/src')).toEqual(['/dst/src/sub', '/dst/src/sub/old.txt', '/dst/src/z.txt']);
  });

  it('a file never replaces a folder or a file, and a folder never a file', async () => {
    const mount = new MemoryVfsProvider('', { '/home/a.txt': 'a', '/home/docs/a.txt': null, '/home/b.txt': 'b', '/home/d/x': 'x' });
    expect(await mount.cp('/home/a.txt', '/home/docs', {})).toEqual(vfs_fail('EISDIR'));
    expect(await mount.cp('/home/a.txt', '/home/b.txt', {})).toEqual(vfs_fail('EEXIST', 'Destination exists: /home/b.txt'));
    expect(await mount.read('/home/b.txt')).toEqual(vfs_ok('b'));
    expect(await mount.cp('/home/d', '/home/b.txt', { recursive: true })).toEqual(vfs_fail('ENOTDIR'));
  });

  it('two sources of one name into one folder: the second is refused, the first kept', async () => {
    const mount = new MemoryVfsProvider('', { '/x/a.txt': 'from x', '/y/a.txt': 'from y', '/dest': null });
    expect(await mount.cp('/x/a.txt', '/dest', { intoFolder: true })).toEqual(vfs_ok(true));
    expect(await mount.cp('/y/a.txt', '/dest', { intoFolder: true })).toEqual(vfs_fail('EEXIST', 'Destination exists: /dest/a.txt'));
    expect(await mount.read('/dest/a.txt')).toEqual(vfs_ok('from x'));
  });

  it('a destination that must be one folder and is not is refused, and nothing is written', async () => {
    const mount = new MemoryVfsProvider('', { '/home/a.txt': 'a', '/home/f.txt': 'f' });
    expect(await mount.cp('/home/a.txt', '/home/nowhere', { intoFolder: true })).toEqual(vfs_fail('ENOENT'));
    expect(await mount.cp('/home/a.txt', '/home/f.txt', { intoFolder: true })).toEqual(vfs_fail('ENOTDIR'));
    expect(await tree_list(mount, '/home')).toEqual(['/home/a.txt', '/home/f.txt']);
  });

  it('is never made inside what is copied', async () => {
    const mount = new MemoryVfsProvider('', { '/a/x.txt': 'x', '/a/b': null });
    expect(await mount.cp('/a', '/a/b', { recursive: true })).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(await mount.cp('/a', '/', { recursive: true, name: 'a' })).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(await tree_list(mount, '/a')).toEqual(['/a/b', '/a/x.txt']);
  });

  it('the root is never copied below itself, under any name', async () => {
    const mount = new MemoryVfsProvider('', { '/a/x.txt': 'x', '/backup': null });
    expect(await mount.cp('/', '/backup', { recursive: true, name: 'root' })).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(await mount.cp('/', '/fresh', { recursive: true })).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(await tree_list(mount, '/')).toEqual(['/a', '/a/x.txt', '/backup']);
  });
});

describe('the name a copy takes in a folder is one component', () => {
  it('the name asked, not the source\'s own; left out, the source\'s own', async () => {
    const mount = new MemoryVfsProvider('', { '/store/target/a.txt': 'a', '/backup': null });
    expect(await mount.cp('/store/target', '/backup', { recursive: true, name: 'mylink' })).toEqual(vfs_ok(true));
    expect(await mount.read('/backup/mylink/a.txt')).toEqual(vfs_ok('a'));
    expect(await mount.cp('/store/target', '/backup', { recursive: true })).toEqual(vfs_ok(true));
    expect(await mount.read('/backup/target/a.txt')).toEqual(vfs_ok('a'));
  });

  it.each([['..'], ['.'], [''], ['a/b'], ['nul\0here']])('refuses %j, and nothing is written', async (name: string) => {
    const mount = new MemoryVfsProvider('', { '/x/a.txt': 'a', '/dest': null });
    expect(await mount.cp('/x/a.txt', '/dest', { name })).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(await tree_list(mount, '/')).toEqual(['/dest', '/x', '/x/a.txt']);
  });

  it('checks a name, a join, and says a shortfall', () => {
    expect(entryName_check('ok.txt')).toEqual(vfs_ok('ok.txt'));
    expect(childPath_join('/home/', 'b')).toEqual(vfs_ok('/home/b'));
    expect(childPath_join('/', 'b')).toEqual(vfs_ok('/b'));
    expect(childPath_join('/home', '..')).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(copyShortfall_say('/d', { total: 2, failed: 1, untried: 1, first: null })).toBe('copy to /d: 1 of 2 entries not copied; 1 entry below a refused folder not tried; nothing was written over');
  });
});

describe('every path a mount is about to write is checked', () => {
  it('a copy into / with /etc mounted never writes a hidden /etc: EXDEV, and nothing is written', async () => {
    const store = new MemoryVfsProvider('', { '/home/etc/passwd': 'p' });
    const d = new VFSDispatcher(store);
    d.provider_register(new MemoryVfsProvider('/etc', {}));
    expect(await d.cp('/home/etc', '/', { recursive: true })).toEqual(vfs_fail('EXDEV', 'cp: /etc is another mount\'s, and nothing is written there'));
    expect(await store.holder_prove('/etc')).toEqual(vfs_ok({ kind: 'absent' }));
  });

  it('a copy into what is copied is EINVAL, judged on resolved paths, an alias included', async () => {
    const store = new MemoryVfsProvider('', { '/x/a/f.txt': 'f', '/x/b': null });
    const d = new VFSDispatcher(store);
    expect(await d.cp('/x/a', '/x', { recursive: true })).toMatchObject({ ok: false, errno: 'EINVAL' });
    d.pathResolver_register(async (p: string): Promise<string> => (p === '/alias' ? '/x/a' : p));
    expect(await d.cp('/x/a', '/alias', { recursive: true })).toMatchObject({ ok: false, errno: 'EINVAL' });
    expect(await tree_list(store, '/x')).toEqual(['/x/a', '/x/a/f.txt', '/x/b']);
  });

  it('each entry below a copy\'s root is checked: a refused one is said, what is below it untried and untouched', async () => {
    const store = new MemoryVfsProvider('', { '/src/keep.txt': 'k', '/src/mnt/x.txt': 'x' });
    const refusing = (final: string): VfsOutcome => (final.startsWith('/dst/mnt') ? vfs_fail('EXDEV', 'another mount\'s') : vfs_ok(true));
    const copied: VfsOutcome = await store.cp('/src', '/dst', { recursive: true, finalPath_check: refusing });
    expect(copied).toEqual(vfs_fail('EXDEV', 'copy to /dst: 1 of 3 entries not copied, the first mnt (another mount\'s); 1 entry below a refused folder not tried; nothing was written over'));
    expect(await tree_list(store, '/dst')).toEqual(['/dst/keep.txt']);
  });

  it('a mount that copies out is asked a copy within itself, and decides; it copies into the store; never into a third mount', async () => {
    const d = new VFSDispatcher(new MemoryVfsProvider('', { '/home/results': null }));
    const pull = jest.fn(async (): Promise<VfsOutcome> => vfs_fail('EXDEV', 'a series is copied only into a folder of the store'));
    d.provider_register({ prefix: '/net/pacs', copiesOut: true, list: async (): Promise<Result<VFSItem[]>> => Ok([]), cp: pull });
    const tools = new MemoryVfsProvider('/tools', { '/tools/a.txt': 'a' });
    d.provider_register(tools);
    expect(await d.cp('/net/pacs/q/Study_S1', '/net/pacs/other', { recursive: true })).toEqual(vfs_fail('EXDEV', 'a series is copied only into a folder of the store'));
    expect(pull).toHaveBeenCalledWith('/net/pacs/q/Study_S1', '/net/pacs/other', expect.anything());
    expect(await d.cp('/net/pacs/q/Study_S1', '/tools/x', { recursive: true })).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(pull).toHaveBeenCalledTimes(1);
    expect(await d.cp('/tools/a.txt', '/tools/b.txt', {})).toEqual(vfs_ok(true));
    expect(await tools.read('/tools/b.txt')).toEqual(vfs_ok('a'));
  });

  it('a memory mount that copies out still copies within itself', async () => {
    const d = new VFSDispatcher(new MemoryVfsProvider('', {}));
    const two = new MemoryVfsProvider('/two', { '/two/a': 'alpha' });
    Object.defineProperty(two, 'copiesOut', { value: true });
    d.provider_register(two);
    expect(await d.cp('/two/a', '/two/b', {})).toEqual(vfs_ok(true));
    expect(await two.read('/two/b')).toEqual(vfs_ok('alpha'));
  });

  it('a move\'s derived path another mount owns is EXDEV, and nothing moves', async () => {
    const store = new MemoryVfsProvider('', { '/home/etc/passwd': 'p' });
    const d = new VFSDispatcher(store);
    d.provider_register(new MemoryVfsProvider('/etc', {}));
    expect(await d.rename('/home/etc', '/', { mvNaming: true })).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(await store.read('/home/etc/passwd')).toEqual(vfs_ok('p'));
  });

  it('says which mounts take entries into a folder', () => {
    const d = new VFSDispatcher(new MemoryVfsProvider('', {}));
    const tags: VFSProvider = { prefix: '/proc/tags', list: async (): Promise<Result<VFSItem[]>> => Ok([]), cp: async (): Promise<VfsOutcome> => vfs_fail('EROFS') };
    d.provider_register(tags);
    d.provider_register(new MemoryVfsProvider('/net/pacs', {}));
    expect(d.intoFolder_offered('/home/x')).toBe(true);
    expect(d.intoFolder_offered('/proc/tags/a')).toBe(false);
    expect(d.intoFolder_offered('/net')).toBe(false);
  });
});

describe('a folder of mounts whose store could not be read', () => {
  /** A store that cannot be read, and whose proof says nothing. */
  const broken: VFSProvider = {
    prefix: '',
    async list(): Promise<Result<VFSItem[]>> { errorStack.stack_push('error', 'Cannot list /: CUBE answered 500'); return Err(); },
    async cp(): Promise<VfsOutcome> { return vfs_fail('EIO'); },
    async holder_prove(): Promise<VfsOutcome<never>> { return vfs_fail('EIO'); },
  };

  it('lists the mounts and keeps the store\'s failure as the listing\'s diagnostic', async () => {
    const d = new VFSDispatcher(broken);
    d.provider_register(new MemoryVfsProvider('/net/pacs', {}));
    const listed: Result<VFSItem[]> = await d.list('/');
    expect(listed.ok && listed.value.map((item: VFSItem) => item.name)).toEqual(['net']);
    expect(errorStack.stack_getAll().map((message) => message.message).join('\n')).toContain('Cannot list /: CUBE answered 500');
  });

  it('a session with no store lists its mounts with nothing to say', async () => {
    const d = new VFSDispatcher();
    d.provider_register(new MemoryVfsProvider('/net/pacs', {}));
    const listed: Result<VFSItem[]> = await d.list('/net');
    expect(listed.ok && listed.value.map((item: VFSItem) => item.name)).toEqual(['pacs']);
    expect(errorStack.stack_getAll()).toEqual([]);
  });
});
