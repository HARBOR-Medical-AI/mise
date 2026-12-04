/**
 * @file `mv` through a link: an entry behind a run's `.chrislink` is moved
 * where the link points, and a destination through it lands in the link's
 * target, whether the path names the link by its feed path or by the
 * graph's own address under `/proc/jobs`. Moving the link itself moves the
 * link, never what it points at. A folder that refuses writes fails the
 * move, and mv says so.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { VFSDispatcher } from '@fnndsc/fond';
import type { CommandEnvelope } from '@fnndsc/menu';
import { words_run } from './support/words.js';

/** The session's working directory, or a refusal to give it (a session that must not be asked). */
const cwd: { get: () => Promise<string> } = { get: async (): Promise<string> => '/home/alice' };
jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: async (): Promise<string> => cwd.get() },
}));
jest.unstable_mockModule('@fnndsc/salsa', () => ({ context_getSingle: jest.fn() }));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));
// The listing cache is watched; the filesystem is the linked store the backend holds.
const mockInvalidate = jest.fn();
const mockInvalidateTree = jest.fn();
const held: { dispatcher_get: () => VFSDispatcher } = { dispatcher_get: (): VFSDispatcher => { throw new Error('no store installed'); } };
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: (): VFSDispatcher => held.dispatcher_get(),
  listingCache_get: () => ({ cache_get: () => null, cache_set: () => undefined, cache_invalidate: mockInvalidate, cache_invalidateTree: mockInvalidateTree }),
  listingCache_holds: (): boolean => true,
}));

const { linkedStore_install, HOME, OUTPUT, VIA_PROC, VIA_FEED, LINKED } = await import('./support/linkedStore.js');
const { backendInstalled_get } = await import('../src/core/backend.js');
const { mvCommand, mv_run } = await import('../src/builtins/fs/mv.js');
const mv_words = words_run(mvCommand);
type LinkedStore = ReturnType<typeof linkedStore_install>;

held.dispatcher_get = (): VFSDispatcher => (backendInstalled_get() as unknown as { vfs: { dispatcher: VFSDispatcher } }).vfs.dispatcher;

let store: LinkedStore;
beforeEach((): void => {
  jest.clearAllMocks();
  process.exitCode = 0;
  cwd.get = async (): Promise<string> => '/home/alice';
  store = linkedStore_install();
});

describe('mv through a link', () => {
  it.each([['the graph address', VIA_PROC], ['the feed path', VIA_FEED]])('moves an entry from the folder the link points at, by %s', async (_how: string, link: string) => {
    const envelope: CommandEnvelope = await mv_words([`${link}/hello.txt`, `${HOME}/moved.txt`]);
    expect(envelope.status).toBe('ok');
    expect(store.calls).toContain(`rename ${LINKED}/hello.txt ${HOME}/moved.txt`);
    expect(store.entries.get(`${HOME}/moved.txt`)?.content).toBe('hello\nworld\n');
    expect(store.entries.has(`${LINKED}/hello.txt`)).toBe(false);
    // Said as it was asked.
    expect(envelope.rendered).toContain(`Moving ${link}/hello.txt to ${HOME}/moved.txt`);
  });

  it.each([['the graph address', VIA_PROC], ['the feed path', VIA_FEED]])('moves into the folder the link points at, by %s', async (_how: string, link: string) => {
    const into: CommandEnvelope = await mv_words([`${LINKED}/hello.txt`, `${link}/inner`]);
    expect(into.status).toBe('ok');
    expect(store.entries.get(`${LINKED}/inner/hello.txt`)?.content).toBe('hello\nworld\n');
    const named: CommandEnvelope = await mv_words([`${LINKED}/inner/deep.txt`, `${link}/renamed.txt`]);
    expect(named.status).toBe('ok');
    expect(store.entries.get(`${LINKED}/renamed.txt`)?.content).toBe('deep\n');
    // Nothing was written at the link's own address.
    expect([...store.entries.keys()].some((key: string): boolean => key.startsWith(`${VIA_FEED}/`))).toBe(false);
  });

  it.each([['the graph address', VIA_PROC], ['the feed path', VIA_FEED]])('moves the link itself, not what it points at, by %s', async (_how: string, link: string) => {
    const envelope: CommandEnvelope = await mv_words([link, `${HOME}/kept`]);
    expect(envelope.status).toBe('ok');
    expect(store.calls).toContain(`rename ${VIA_FEED} ${HOME}/kept`);
    expect(store.entries.get(`${HOME}/kept`)).toEqual({ type: 'link', target: LINKED });
    expect(store.entries.has(VIA_FEED)).toBe(false);
    expect(store.entries.get(LINKED)?.type).toBe('dir');
    expect(store.entries.has(`${LINKED}/hello.txt`)).toBe(true);
  });

  it.each([[`${VIA_FEED}/.`], [`${VIA_PROC}/..`]])('refuses to move %s as written, and nothing is renamed', async (operand: string) => {
    const envelope: CommandEnvelope = await mv_words([operand, `${HOME}/kept`]);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain(`mv: ${operand}: its last part`);
    expect(store.calls.filter((call: string): boolean => call.startsWith('rename'))).toEqual([]);
    expect(store.entries.get(VIA_FEED)?.type).toBe('link');
    expect(store.entries.get(LINKED)?.type).toBe('dir');
  });

  it('refuses a source ending in . before the destination is looked at', async () => {
    const envelope: CommandEnvelope = await mv_words(['scratch/.', '/missing-target/']);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain("mv: scratch/.: its last part '.' names no entry of its own");
    expect(envelope.renderedErr).not.toContain('missing-target');
    expect(store.walks).toEqual([]);
    expect(store.calls).toEqual([]);
  });

  it('refuses sources all ending in . or .. without asking the session anything: the destination stands as written', async () => {
    const refuse = async (): Promise<never> => { throw new Error('the session was asked'); };
    cwd.get = refuse;
    (backendInstalled_get() as unknown as { session: { home_get: () => Promise<string>; cwd_load: () => Promise<string | null> } }).session = { home_get: refuse, cwd_load: refuse };
    const envelope: CommandEnvelope = await mv_run({ sources: ['scratch/.', 'other/..'], dest: 'somewhere' });
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain("mv: scratch/.: its last part '.' names no entry of its own");
    expect(envelope.renderedErr).toContain("mv: other/..: its last part '..' names no entry of its own");
    expect(envelope.model?.data).toEqual({ dest: 'somewhere', outcomes: [{ source: 'scratch/.', moved: false }, { source: 'other/..', moved: false }], moved: 0, failed: 2 });
    expect(store.walks).toEqual([]);
  });

  it('keeps one outcome per source, in the order asked, whether the destination takes them or refuses them', async () => {
    store.entries.set(`${HOME}/dest`, { type: 'dir' });
    store.entries.set(`${HOME}/a.txt`, { type: 'file', content: 'a\n' });
    const taken: CommandEnvelope = await mv_run({ sources: [`${HOME}/a.txt`, '/refused/.'], dest: `${HOME}/dest` });
    expect(taken.model?.data).toMatchObject({ outcomes: [{ source: `${HOME}/a.txt`, moved: true }, { source: '/refused/.', moved: false }], moved: 1, failed: 1 });
    expect(store.entries.get(`${HOME}/dest/a.txt`)?.content).toBe('a\n');
    const refused: CommandEnvelope = await mv_run({ sources: ['/refused/.', `${HOME}/dest/a.txt`, '/other/..'], dest: `${HOME}/absent` });
    expect(refused.model?.data).toMatchObject({ outcomes: [{ source: '/refused/.', moved: false }, { source: `${HOME}/dest/a.txt`, moved: false }, { source: '/other/..', moved: false }], moved: 0, failed: 3 });
  });

  it('reports a very long list of sources not moved, refused by an absent destination', async () => {
    const sources: string[] = Array.from({ length: 150_000 }, (_unused: unknown, index: number): string => `${HOME}/f${String(index)}`);
    const envelope: CommandEnvelope = await mv_run({ sources, dest: `${HOME}/absent` });
    expect(envelope.status).toBe('error');
    const data = envelope.model?.data as { outcomes: unknown[]; failed: number };
    expect(data.outcomes).toHaveLength(150_000);
    expect(data.failed).toBe(150_000);
    expect(store.calls.filter((call: string): boolean => call.startsWith('rename'))).toEqual([]);
  });

  it('moves the sources it was given, though the caller changes its list while the move runs', async () => {
    store.entries.set(`${HOME}/dest`, { type: 'dir' });
    store.entries.set(`${HOME}/first.txt`, { type: 'file', content: 'first\n' });
    store.entries.set(`${HOME}/second.txt`, { type: 'file', content: 'second\n' });
    const sources: string[] = [`${HOME}/first.txt`];
    const running: Promise<CommandEnvelope> = mv_run({ sources, dest: `${HOME}/dest` });
    sources[0] = `${HOME}/second.txt`;
    const envelope: CommandEnvelope = await running;
    expect(envelope.status).toBe('ok');
    expect(store.entries.get(`${HOME}/dest/first.txt`)?.content).toBe('first\n');
    expect(store.entries.get(`${HOME}/second.txt`)?.content).toBe('second\n');
  });

  it('moves into the folder a destination of . names: only a source so written is refused', async () => {
    const envelope: CommandEnvelope = await mv_words([`${LINKED}/hello.txt`, '.']);
    expect(envelope.status).toBe('ok');
    expect(store.entries.get(`${HOME}/hello.txt`)?.content).toBe('hello\nworld\n');
  });

  it('moves the link, then finds nothing below where it was: what it pointed at stays', async () => {
    store.entries.set(`${HOME}/dest`, { type: 'dir' });
    const envelope: CommandEnvelope = await mv_words([VIA_FEED, `${VIA_FEED}/hello.txt`, `${HOME}/dest`]);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain(`Source not found: ${VIA_FEED}/hello.txt`);
    expect(store.entries.get(`${HOME}/dest/home_alice_uploads_set`)).toEqual({ type: 'link', target: LINKED });
    expect(store.entries.get(`${LINKED}/hello.txt`)?.content).toBe('hello\nworld\n');
  });

  it('refuses a source ending in . before the question a lone source asks', async () => {
    const envelope: CommandEnvelope = await mv_words([`${VIA_FEED}/.`]);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain(`mv: ${VIA_FEED}/.: its last part names no entry of its own, and nothing is moved`);
    expect(store.calls).toEqual([]);
  });

  it('moves into a folder through a link to a link, several sources or a trailing slash: the destination is followed to its folder', async () => {
    const chained: string = `${HOME}/l1`;
    store.entries.set(chained, { type: 'link', target: VIA_FEED });
    store.entries.set(`${HOME}/a.txt`, { type: 'file', content: 'a\n' });
    store.entries.set(`${HOME}/b.txt`, { type: 'file', content: 'b\n' });
    store.entries.set(`${HOME}/c.txt`, { type: 'file', content: 'c\n' });
    expect((await mv_words([`${HOME}/a.txt`, `${HOME}/b.txt`, chained])).status).toBe('ok');
    expect((await mv_words([`${HOME}/c.txt`, `${chained}/`])).status).toBe('ok');
    for (const name of ['a.txt', 'b.txt', 'c.txt']) expect(store.entries.get(`${LINKED}/${name}`)?.type).toBe('file');
    expect(store.entries.get(chained)).toEqual({ type: 'link', target: VIA_FEED });
    expect(store.entries.get(VIA_FEED)).toEqual({ type: 'link', target: LINKED });
  });

  it('forgets the listings of source and destination by both their names', async () => {
    await mv_words([`${VIA_PROC}/hello.txt`, `${VIA_PROC}/inner`]);
    expect(mockInvalidate).toHaveBeenCalledWith(VIA_PROC);
    expect(mockInvalidate).toHaveBeenCalledWith(LINKED);
    expect(mockInvalidateTree).toHaveBeenCalledWith(`${VIA_PROC}/hello.txt`);
    expect(mockInvalidateTree).toHaveBeenCalledWith(`${LINKED}/hello.txt`);
    expect(mockInvalidateTree).toHaveBeenCalledWith(`${VIA_PROC}/inner`);
    expect(mockInvalidateTree).toHaveBeenCalledWith(`${LINKED}/inner`);
    // The link itself, moved: its folder is the run's output.
    jest.clearAllMocks();
    await mv_words([VIA_PROC, `${HOME}/kept`]);
    expect(mockInvalidate).toHaveBeenCalledWith(OUTPUT);
  });

  it.each([['the graph address', VIA_PROC], ['the feed path', VIA_FEED]])('fails, and says so, when the folder refuses the write, by %s', async (_how: string, link: string) => {
    store.refusing.add(LINKED);
    const from: CommandEnvelope = await mv_words([`${link}/hello.txt`, `${HOME}/moved.txt`]);
    expect(from.status).toBe('error');
    expect(from.renderedErr).toContain('mv: ');
    expect(from.renderedErr).toContain('ermission denied');
    expect(store.entries.has(`${LINKED}/hello.txt`)).toBe(true);
    store.entries.set(`${HOME}/new.txt`, { type: 'file', content: 'new\n' });
    const into: CommandEnvelope = await mv_words([`${HOME}/new.txt`, `${link}/new.txt`]);
    expect(into.status).toBe('error');
    expect(into.renderedErr).toContain('ermission denied');
    expect(store.entries.has(`${HOME}/new.txt`)).toBe(true);
  });
});
