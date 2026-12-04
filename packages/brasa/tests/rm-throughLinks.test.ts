/**
 * @file `rm` through a link: a path past a `.chrislink`, by the feed path or
 * by the graph's own address, removes what the link points at; the link
 * itself, named as the operand (with a trailing slash too), is removed as
 * the entry it is, and what it points at stays. The dispatcher resolves
 * through the session's own resolver, as a ChRIS session's does. An operand
 * ending in `.` or `..` is refused as written.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { words_run } from './support/words.js';

jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: async (): Promise<string> => '/home/alice' },
}));

const { linkedStore_install, VIA_PROC, VIA_FEED, LINKED } = await import('./support/linkedStore.js');
const { rmCommand } = await import('../src/builtins/fs/rm.js');
const rm_words = words_run(rmCommand);

type LinkedStore = ReturnType<typeof linkedStore_install>;

let store: LinkedStore;

beforeEach((): void => {
  store = linkedStore_install();
});

describe('rm through a link', () => {
  it.each([[VIA_PROC], [VIA_FEED]])('removes the file in the link\'s target (%s)', async (via: string) => {
    const envelope = await rm_words([`${via}/hello.txt`]);
    expect(envelope.status).toBe('ok');
    expect(store.entries.has(`${LINKED}/hello.txt`)).toBe(false);
    expect(store.calls).toContain(`rm ${LINKED}/hello.txt`);
  });

  it.each([[VIA_PROC], [VIA_FEED]])('removes a folder in the link\'s target with -r (%s)', async (via: string) => {
    const envelope = await rm_words(['-r', `${via}/inner`]);
    expect(envelope.status).toBe('ok');
    expect(store.entries.has(`${LINKED}/inner`)).toBe(false);
    expect(store.entries.has(`${LINKED}/inner/deep.txt`)).toBe(false);
  });

  it.each([[VIA_PROC], [VIA_FEED]])('fails, and says so, when the target folder refuses (%s)', async (via: string) => {
    store.refusing.add(LINKED);
    const envelope = await rm_words([`${via}/hello.txt`]);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain(`rm: cannot remove '${via}/hello.txt': Permission denied`);
    expect(store.entries.has(`${LINKED}/hello.txt`)).toBe(true);
  });

  it.each([[VIA_PROC], [VIA_FEED]])('removes the link itself, never what it points at, with -r (%s)', async (via: string) => {
    const envelope = await rm_words(['-r', via]);
    expect(envelope.status).toBe('ok');
    expect(store.entries.has(VIA_FEED)).toBe(false);
    expect(store.calls).toContain(`rm ${VIA_FEED}`);
    expect(store.entries.has(LINKED)).toBe(true);
    expect(store.entries.has(`${LINKED}/hello.txt`)).toBe(true);
  });

  it.each([[VIA_PROC], [VIA_FEED]])('removes the link without -r, a link being no folder, and what it points at stays (%s)', async (via: string) => {
    const envelope = await rm_words([via]);
    expect(envelope.status).toBe('ok');
    expect(store.calls).toEqual([`rm ${VIA_FEED}`]);
    expect(store.entries.has(VIA_FEED)).toBe(false);
    expect(store.entries.get(`${LINKED}/inner/deep.txt`)?.content).toBe('deep\n');
  });

  it.each([[VIA_PROC], [VIA_FEED]])('removes the link only when written with a trailing slash, with -r (%s)', async (via: string) => {
    const envelope = await rm_words(['-r', `${via}/`]);
    expect(envelope.status).toBe('ok');
    expect(store.calls).toEqual([`rm ${VIA_FEED}`]);
    expect(store.entries.get(LINKED)?.type).toBe('dir');
    expect(store.entries.has(`${LINKED}/hello.txt`)).toBe(true);
  });

  it.each([[VIA_PROC], [VIA_FEED]])('takes the link, then finds nothing below where it was: what it pointed at stays (%s)', async (via: string) => {
    const envelope = await rm_words(['-r', via, `${via}/hello.txt`]);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain(`rm: cannot remove '${via}/hello.txt': No such file or directory`);
    expect(store.entries.has(VIA_FEED)).toBe(false);
    expect(store.entries.get(`${LINKED}/hello.txt`)?.content).toBe('hello\nworld\n');
    expect(store.calls).toEqual([`rm ${VIA_FEED}`]);
  });

  it.each([[`${VIA_FEED}/.`], [`${VIA_FEED}/..`], [`${VIA_PROC}/./`], ['.']])('refuses %s as written, and nothing is asked or removed', async (operand: string) => {
    const before: string[] = [...store.entries.keys()];
    const envelope = await rm_words(['-r', operand]);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain(`rm: cannot remove '${operand}': its last part '${operand.replace(/\/$/, '').split('/').pop() ?? ''}' names no entry of its own, and is refused`);
    expect(store.calls).toEqual([]);
    expect([...store.entries.keys()]).toEqual(before);
  });
});
