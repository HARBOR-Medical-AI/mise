/**
 * @file What holds a path, proved through the mount that owns it: the same
 * resolution as the act it allows, an error (never an absence) for a path
 * whose proof would read a parent of mounts as a folder, the memory mount's
 * proof from its own map, and mv's naming chosen in the mount alone.
 */
import { VFSDispatcher } from '../src/vfs/dispatcher';
import { MemoryVfsProvider } from '../src/vfs/memory';
import type { HolderProof, VFSItem, VFSProvider } from '../src/vfs/provider';
import { errorStack } from '../src/errorStack';
import { vfs_ok, vfs_unconfirmed, vfsOutcome_isUnconfirmed, vfs_fail, errno_words, type VfsOutcome } from '../src/vfs/outcome';
import { Ok, type Result } from '../src/result';

/** A mount that records the path each request reached it with. */
function recorder(prefix: string, seen: string[], extra: Partial<VFSProvider> = {}): VFSProvider {
  return {
    prefix,
    async list(): Promise<Result<VFSItem[]>> { return Ok([]); },
    async cp(): Promise<VfsOutcome> { return vfs_ok(true); },
    async holder_prove(where: string): Promise<VfsOutcome<HolderProof>> { seen.push(`prove:${where}`); return vfs_ok({ kind: 'held', holder: 'file' }); },
    async rm(where: string): Promise<VfsOutcome> { seen.push(`rm:${where}`); return vfs_ok(true); },
    async rmTree(where: string): Promise<VfsOutcome> { seen.push(`rmTree:${where}`); return vfs_ok(true); },
    async rmdir(where: string): Promise<VfsOutcome> { seen.push(`rmdir:${where}`); return vfs_ok(true); },
    ...extra,
  };
}

beforeEach(() => errorStack.stack_clear());

describe('a proof and the act it allows are about one place', () => {
  it('asks the owning provider with the path every removal is resolved to: the entry, only its folder resolved', async () => {
    const seen: string[] = [];
    const d = new VFSDispatcher(recorder('', seen));
    const asked: string[] = [];
    d.pathResolver_register(async (p: string): Promise<string> => { asked.push(p); return `/store${p}`; });
    expect(await d.holder_prove('/home/ada/x', { entry: true })).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
    await d.rm('/home/ada/x');
    await d.rmTree('/home/ada/x');
    await d.rmdir('/home/ada/x');
    expect(asked).toEqual(['/home/ada', '/home/ada', '/home/ada', '/home/ada']);
    expect(seen).toEqual(['prove:/store/home/ada/x', 'rm:/store/home/ada/x', 'rmTree:/store/home/ada/x', 'rmdir:/store/home/ada/x']);
  });

  it('a proof not of the entry resolves the whole path, as a destination is', async () => {
    const seen: string[] = [];
    const d = new VFSDispatcher(recorder('', seen));
    const asked: string[] = [];
    d.pathResolver_register(async (p: string): Promise<string> => { asked.push(p); return `/store${p}`; });
    await d.holder_prove('/home/ada/x');
    expect(asked).toEqual(['/home/ada/x']);
    expect(seen).toEqual(['prove:/store/home/ada/x']);
  });

  it('fails the proof as the operation fails when the path does not resolve', async () => {
    const seen: string[] = [];
    const d = new VFSDispatcher(recorder('', seen));
    d.pathResolver_register(async (): Promise<string> => { throw new Error('link leads nowhere'); });
    expect(await d.holder_prove('/home/ada/x')).toEqual({ ok: false, errno: 'EIO', reason: 'prove: cannot resolve path /home/ada/x: link leads nowhere' });
    expect(await d.rm('/home/ada/x')).toEqual({ ok: false, errno: 'EIO', reason: 'rm: cannot resolve path /home/ada/x: link leads nowhere' });
    expect(seen).toEqual([]);
  });

  it('asks a mount with the path as given, as its operations are', async () => {
    const seen: string[] = [];
    const d = new VFSDispatcher(recorder('', []));
    d.provider_register(recorder('/mnt/mem', seen));
    d.pathResolver_register(async (p: string): Promise<string> => `/store${p}`);
    await d.holder_prove('/mnt/mem/a');
    await d.rm('/mnt/mem/a');
    expect(seen).toEqual(['prove:/mnt/mem/a', 'rm:/mnt/mem/a']);
  });
});

describe('a link named as the operand is acted on as itself', () => {
  /** A store whose folder `/home/ada/link` is a link to `/home/ada/target`, resolved at any depth. */
  function linked(seen: string[]): VFSDispatcher {
    const d = new VFSDispatcher(recorder('', seen, { rename: async (src: string, dest: string): Promise<VfsOutcome> => { seen.push(`rename:${src}>${dest}`); return vfs_ok(true); } }));
    d.pathResolver_register(async (p: string): Promise<string> => p.replace(/^\/home\/ada\/link(?=\/|$)/, '/home/ada/target'));
    return d;
  }

  it('proves, removes and moves the link itself, never what it points at', async () => {
    const seen: string[] = [];
    const d: VFSDispatcher = linked(seen);
    await d.holder_prove('/home/ada/link', { entry: true });
    await d.rm('/home/ada/link');
    await d.rmTree('/home/ada/link');
    await d.rmdir('/home/ada/link');
    await d.rename('/home/ada/link', '/home/ada/kept');
    expect(seen).toEqual(['prove:/home/ada/link', 'rm:/home/ada/link', 'rmTree:/home/ada/link', 'rmdir:/home/ada/link', 'rename:/home/ada/link>/home/ada/kept']);
  });

  it('takes the root as the root, never as what a resolver says it is: the provider\'s own protection of its root applies', async () => {
    const fallback: MemoryVfsProvider = new MemoryVfsProvider('', { '/scratch/keep': 'k' });
    const d = new VFSDispatcher(fallback);
    d.pathResolver_register(async (p: string): Promise<string> => (p === '/' ? '/scratch' : p));
    expect(await d.rmTree('/')).toEqual(vfs_fail('EPERM'));
    expect(await d.rmdir('/')).toMatchObject({ ok: false });
    expect(await d.holder_prove('/', { entry: true })).toEqual({ ok: true, value: { kind: 'held', holder: 'dir' } });
    expect(await fallback.read('/scratch/keep')).toEqual(vfs_ok('k'));
  });

  it('follows the link on the way to an entry below it, and at the end of a destination or a proof not of the entry', async () => {
    const seen: string[] = [];
    const d: VFSDispatcher = linked(seen);
    await d.holder_prove('/home/ada/link/x', { entry: true });
    await d.rm('/home/ada/link/x');
    await d.holder_prove('/home/ada/link');
    await d.rename('/home/ada/a.txt', '/home/ada/link');
    expect(seen).toEqual(['prove:/home/ada/target/x', 'rm:/home/ada/target/x', 'prove:/home/ada/target', 'rename:/home/ada/a.txt>/home/ada/target']);
  });
});

describe('a parent of mounts is not a folder whose emptiness proves anything', () => {
  it('answers an error, never an absence, for the parent itself and for anything below it the fallback would own', async () => {
    const seen: string[] = [];
    const d = new VFSDispatcher(recorder('', seen, { holder_prove: async (): Promise<VfsOutcome<HolderProof>> => vfs_ok({ kind: 'absent' }) }));
    d.provider_register(recorder('/proc/jobs', []));
    const proc = await d.holder_prove('/proc');
    expect(proc).toEqual({ ok: false, errno: 'EIO', reason: 'cannot prove what holds /proc: /proc is a folder of mounts, and nothing of its own is proved there' });
    const below = await d.holder_prove('/proc/x/y');
    expect(below).toEqual({ ok: false, errno: 'EIO', reason: 'cannot prove what holds /proc/x/y: /proc is a folder of mounts, and nothing of its own is proved there' });
    expect(seen).toEqual([]);
    expect(d.holderProof_offered('/proc/x/y')).toBe(true);
  });

  it('refuses a path that resolves into a parent of mounts, though it was asked elsewhere', async () => {
    const d = new VFSDispatcher(recorder('', []));
    d.provider_register(recorder('/net/pacs', []));
    d.pathResolver_register(async (): Promise<string> => '/net/stray');
    expect(await d.holder_prove('/home/link')).toMatchObject({ ok: false, errno: 'EIO' });
  });

  it('lets a mount prove inside itself, whatever is above its prefix', async () => {
    const seen: string[] = [];
    const d = new VFSDispatcher(recorder('', []));
    d.provider_register(recorder('/net/mem', seen));
    d.provider_register(recorder('/net/pacs', []));
    expect((await d.holder_prove('/net/mem/x')).ok).toBe(true);
    expect(seen).toEqual(['prove:/net/mem/x']);
  });
});

describe('a path that resolves into another mount is that mount\'s, and nothing else answers for it', () => {
  /** Two memory providers: the fallback's own store, and a team mount holding a report; an alias in the fallback resolves to the report. */
  function twoMounts(): { d: VFSDispatcher; team: MemoryVfsProvider; fallback: MemoryVfsProvider } {
    const fallback: MemoryVfsProvider = new MemoryVfsProvider('', { '/home/ada/notes.txt': 'n' });
    const team: MemoryVfsProvider = new MemoryVfsProvider('/mnt/team', { '/mnt/team/report': 'r', '/mnt/team/docs/a': 'a' });
    const d = new VFSDispatcher(fallback);
    d.provider_register(team);
    d.pathResolver_register(async (p: string): Promise<string> => (p === '/home/ada/alias' ? '/mnt/team/report' : p === '/home/ada/docs' ? '/mnt/team/docs' : p));
    return { d, team, fallback };
  }

  it('the report proves held through its own mount; the alias that resolves to it is no absence', async () => {
    const { d } = twoMounts();
    expect(await d.holder_prove('/mnt/team/report')).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
    expect(await d.holder_prove('/home/ada/alias')).toEqual({ ok: false, errno: 'EXDEV', reason: 'prove: /home/ada/alias resolves to /mnt/team/report, which another mount owns' });
  });

  it('the alias named itself is the fallback\'s own entry: proved and removed there, never the report it leads to', async () => {
    const { d, team } = twoMounts();
    expect(await d.holder_prove('/home/ada/alias', { entry: true })).toEqual({ ok: true, value: { kind: 'absent' } });
    expect(await d.rm('/home/ada/alias')).toEqual(vfs_fail('ENOENT'));
    expect(await d.rmTree('/home/ada/docs')).toEqual(vfs_fail('ENOENT'));
    expect(await d.rmdir('/home/ada/docs')).toEqual(vfs_fail('ENOENT'));
    expect(await team.holder_prove('/mnt/team/report')).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
    expect(await team.holder_prove('/mnt/team/docs')).toEqual({ ok: true, value: { kind: 'held', holder: 'dir' } });
  });

  it('rm, rm -r and rmdir below the alias remove nothing, and say so: no success for a file left in place', async () => {
    const { d, team } = twoMounts();
    expect(await d.holder_prove('/home/ada/docs/a', { entry: true })).toEqual({ ok: false, errno: 'EXDEV', reason: 'prove: /home/ada/docs/a resolves to /mnt/team/docs/a, which another mount owns' });
    expect(await d.rm('/home/ada/docs/a')).toEqual({ ok: false, errno: 'EXDEV', reason: 'rm: /home/ada/docs/a resolves to /mnt/team/docs/a, which another mount owns' });
    expect(await d.rmTree('/home/ada/docs/a')).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(await d.rmdir('/home/ada/docs/a')).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(await team.holder_prove('/mnt/team/report')).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
    expect(await team.holder_prove('/mnt/team/docs/a')).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
    // The mount's own path is removed through the mount, as ever.
    expect(await d.rm('/mnt/team/report')).toEqual({ ok: true, value: true });
    expect(await d.holder_prove('/mnt/team/report')).toEqual({ ok: true, value: { kind: 'absent' } });
  });

  it('a removal of a parent of mounts, or below one, as asked or as resolved, removes nothing', async () => {
    const seen: string[] = [];
    const d = new VFSDispatcher(recorder('', seen));
    d.provider_register(recorder('/net/pacs', []));
    expect(await d.rm('/net')).toEqual({ ok: false, errno: 'EXDEV', reason: 'rm: /net is a folder of mounts, and nothing is removed from it' });
    expect(await d.rmTree('/net/stray')).toMatchObject({ ok: false, errno: 'EXDEV' });
    d.pathResolver_register(async (p: string): Promise<string> => (p === '/home/link' ? '/net/stray' : p));
    expect(await d.rmdir('/home/link/sub')).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(seen).toEqual([]);
  });
});

describe('a mount with its own verbs and no proof', () => {
  it('is not offered one: it is asked directly', async () => {
    const d = new VFSDispatcher(recorder('', []));
    const tags: VFSProvider = recorder('/proc/tags', []);
    delete (tags as Partial<VFSProvider>).holder_prove;
    d.provider_register(tags);
    expect(d.holderProof_offered('/proc/tags/qc')).toBe(false);
    expect(d.holderProof_offered('/home/ada')).toBe(true);
    expect(await d.holder_prove('/proc/tags/qc')).toEqual({ ok: false, errno: 'EROFS', reason: 'cannot prove what holds /proc/tags/qc: its mount offers no proof' });
  });

  it('a session with no backend proves nothing: nothing serves the path, which is no absence', async () => {
    const d = new VFSDispatcher();
    expect(d.holderProof_offered('/home/ada/x')).toBe(true);
    expect(await d.holder_prove('/home/ada/x')).toEqual({ ok: false, errno: 'EIO', reason: 'cannot prove what holds /home/ada/x: nothing serves this path' });
  });
});

describe('a rename hands its naming to the mount', () => {
  it('passes the naming through, and nothing when none was given', async () => {
    const calls: unknown[][] = [];
    const d = new VFSDispatcher(recorder('', [], { rename: async (...args: unknown[]): Promise<VfsOutcome> => { calls.push(args); return vfs_ok(true); } }));
    await d.rename('/a', '/b');
    await d.rename('/a', '/b', { mvNaming: true, intoFolder: true });
    expect(calls).toEqual([['/a', '/b'], ['/a', '/b', expect.objectContaining({ mvNaming: true, intoFolder: true })]]);
  });

  it('moves nothing out of or into a parent of mounts, or a path below one, as asked or as resolved', async () => {
    const calls: unknown[][] = [];
    const d = new VFSDispatcher(recorder('', [], { rename: async (...args: unknown[]): Promise<VfsOutcome> => { calls.push(args); return vfs_ok(true); } }));
    d.provider_register(new MemoryVfsProvider('/net/pacs'));
    expect(await d.rename('/home/x', '/net', { mvNaming: true })).toEqual({ ok: false, errno: 'EXDEV', reason: 'mv: /net is a folder of mounts, and nothing is moved out of it or into it' });
    expect(await d.rename('/home/x', '/net/foo')).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(await d.rename('/net/foo', '/home/x')).toMatchObject({ ok: false, errno: 'EXDEV' });
    d.pathResolver_register(async (p: string): Promise<string> => (p === '/home/link' ? '/net/foo' : p));
    expect(await d.rename('/home/x', '/home/link')).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(calls).toEqual([]);
    expect(await d.rename('/home/x', '/home/y')).toEqual({ ok: true, value: true });
    expect(calls).toEqual([['/home/x', '/home/y']]);
  });

  it('owns each operand by its canonical name, as proof and removal do: a spelling through `..` into another mount is EXDEV', async () => {
    const calls: unknown[][] = [];
    const d = new VFSDispatcher(recorder('', [], { rename: async (...args: unknown[]): Promise<VfsOutcome> => { calls.push(args); return vfs_ok(true); } }));
    d.provider_register(new MemoryVfsProvider('/mnt/team', { '/mnt/team/report': 'r' }));
    expect(await d.rename('/work/../mnt/team/report', '/home/ada/report')).toEqual({ ok: false, errno: 'EXDEV', reason: 'mv: /work/../mnt/team/report is /mnt/team/report, which another mount owns' });
    expect(await d.rename('/home/ada/report', '/work/../mnt/team/new')).toMatchObject({ ok: false, errno: 'EXDEV' });
    d.pathResolver_register(async (p: string): Promise<string> => p);
    expect(await d.rename('/work/../mnt/team/report', '/home/ada/report')).toMatchObject({ ok: false, errno: 'EXDEV' });
    expect(calls).toEqual([]);
  });
});

describe('the memory mount proves from its own map', () => {
  const store = (): MemoryVfsProvider => new MemoryVfsProvider('', { '/home/a.txt': 'a', '/home/docs/b.txt': 'b' });

  it('answers what is there, absence below a parent that is absent, and ENOTDIR beneath a file', async () => {
    const mem: MemoryVfsProvider = store();
    expect(await mem.holder_prove('/home/docs')).toEqual({ ok: true, value: { kind: 'held', holder: 'dir' } });
    expect(await mem.holder_prove('/home/a.txt')).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
    expect(await mem.holder_prove('/home/gone')).toEqual({ ok: true, value: { kind: 'absent' } });
    expect(await mem.holder_prove('/home/gone/deeper/still')).toEqual({ ok: true, value: { kind: 'absent' } });
    expect(await mem.holder_prove('/home/a.txt/under')).toEqual({ ok: false, errno: 'ENOTDIR' });
    expect(await mem.holder_prove('/')).toEqual({ ok: true, value: { kind: 'held', holder: 'dir' } });
  });

  it('names a move as mv does only when asked to: into a folder there, or one written with a slash', async () => {
    const mem: MemoryVfsProvider = store();
    expect(await mem.rename('/home/a.txt', '/home/docs', { mvNaming: true })).toEqual({ ok: true, value: true });
    expect(await mem.holder_prove('/home/docs/a.txt')).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
    expect(await mem.rename('/home/docs/a.txt', '/home/new.txt', { mvNaming: true })).toEqual({ ok: true, value: true });
    expect(await mem.holder_prove('/home/new.txt')).toEqual({ ok: true, value: { kind: 'held', holder: 'file' } });
    expect(await mem.rename('/home/new.txt', '/home/nowhere', { mvNaming: true, intoFolder: true })).toEqual({ ok: false, errno: 'ENOENT' });
    expect(await mem.rename('/home/new.txt', '/home/docs/b.txt', { mvNaming: true, intoFolder: true })).toEqual({ ok: false, errno: 'ENOTDIR' });
  });
});

describe('an operation accepted and not seen to finish', () => {
  it('is a failure of its own errno, with its words', () => {
    const outcome: VfsOutcome = vfs_unconfirmed('CUBE accepted the removal of /x and did not confirm it');
    expect(outcome).toEqual({ ok: false, errno: 'EINPROGRESS', reason: 'CUBE accepted the removal of /x and did not confirm it' });
    expect(vfsOutcome_isUnconfirmed(outcome)).toBe(true);
    expect(vfsOutcome_isUnconfirmed(vfs_fail('EIO'))).toBe(false);
    expect(vfsOutcome_isUnconfirmed(vfs_ok(true))).toBe(false);
    expect(errno_words('EINPROGRESS')).toBe('Operation now in progress');
  });
});
