/**
 * @file `rmdir` through a link: an empty folder past a `.chrislink`, by the
 * feed path or by the graph's own address, is removed from the link's
 * target; the link itself, named as the operand, is asked of as the entry
 * it is (not a folder), and the folder it points at stays.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { words_run } from './support/words.js';

jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: async (): Promise<string> => '/home/alice' },
}));

const { linkedStore_install, OUTPUT, VIA_PROC, VIA_FEED, LINKED } = await import('./support/linkedStore.js');
const { rmdirCommand } = await import('../src/builtins/fs/rmdir.js');
const rmdir_words = words_run(rmdirCommand);

type LinkedStore = ReturnType<typeof linkedStore_install>;

let store: LinkedStore;

beforeEach((): void => {
  process.exitCode = 0;
  store = linkedStore_install();
  store.entries.set(`${LINKED}/empty`, { type: 'dir' });
});

describe('rmdir through a link', () => {
  it.each([[VIA_PROC], [VIA_FEED]])('removes the empty folder in the link\'s target (%s)', async (via: string) => {
    const envelope = await rmdir_words([`${via}/empty`]);
    expect(envelope.status).toBe('ok');
    expect(store.entries.has(`${LINKED}/empty`)).toBe(false);
    expect(store.calls).toContain(`rmdir ${LINKED}/empty`);
  });

  it.each([[VIA_PROC], [VIA_FEED]])('fails, and says so, when the target folder refuses (%s)', async (via: string) => {
    store.refusing.add(LINKED);
    const envelope = await rmdir_words([`${via}/empty`]);
    expect(envelope.status).toBe('error');
    expect(envelope.renderedErr).toContain(`rmdir: failed to remove '${via}/empty': Permission denied`);
    expect(store.entries.has(`${LINKED}/empty`)).toBe(true);
    expect(process.exitCode).toBe(1);
  });

  it.each([[VIA_PROC], [VIA_FEED]])('asks of the link itself, never of the folder it points at (%s)', async (via: string) => {
    const envelope = await rmdir_words([via]);
    expect(envelope.status).toBe('error');
    // The link is proved a link, not a folder: refused before the store is asked to remove anything.
    expect(envelope.renderedErr).toContain(`rmdir: failed to remove '${via}': Not a directory`);
    expect(store.calls).not.toContain(`rmdir ${LINKED}`);
    expect(store.calls).not.toContain(`rmdir ${VIA_FEED}`);
    expect(store.entries.has(LINKED)).toBe(true);
    expect(store.entries.get(VIA_FEED)?.type).toBe('link');
  });

  it('asks of a link to an empty folder as the link: not a folder, and the empty folder stays', async () => {
    const toEmpty: string = `${OUTPUT}/to_empty`;
    store.entries.set(toEmpty, { type: 'link', target: `${LINKED}/empty` });
    const envelope = await rmdir_words([toEmpty]);
    expect(envelope.renderedErr).toContain(`rmdir: failed to remove '${toEmpty}': Not a directory`);
    expect(store.calls.filter((call: string): boolean => call.startsWith('rmdir'))).toEqual([]);
    expect(store.entries.get(`${LINKED}/empty`)?.type).toBe('dir');
    expect(store.entries.get(toEmpty)?.type).toBe('link');
  });

  it('refuses an operand ending in . before any path is resolved', async () => {
    const envelope = await rmdir_words(['/home/alice/scratch/.', 'scratch/..']);
    expect(envelope.renderedErr).toContain("rmdir: failed to remove '/home/alice/scratch/.': its last part '.' names no entry of its own");
    expect(envelope.renderedErr).toContain("rmdir: failed to remove 'scratch/..': its last part '..' names no entry of its own");
    expect(store.walks).toEqual([]);
    expect(store.calls).toEqual([]);
  });

  it.each([[`${VIA_FEED}/empty/.`], [`${VIA_PROC}/empty/..`]])('refuses %s as written, and nothing is removed', async (operand: string) => {
    const envelope = await rmdir_words([operand]);
    expect(envelope.renderedErr).toContain(`rmdir: failed to remove '${operand}': its last part`);
    expect(store.calls.filter((call: string): boolean => call.startsWith('rmdir'))).toEqual([]);
    expect(store.entries.get(`${LINKED}/empty`)?.type).toBe('dir');
    expect(process.exitCode).toBe(1);
  });
});
