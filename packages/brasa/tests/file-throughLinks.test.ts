/**
 * @file `file`, `xxd`, `strings` and the digests through a link: a file
 * behind a run's `.chrislink` is read where the link points, whether the
 * path names the link by its feed path or by the graph's own address under
 * `/proc/jobs`. `file` names the store path; the others name the path as typed.
 *
 * chili's reads stand in as the store's own, so what is read is what
 * `file` asked for.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { ansi_strip } from '@fnndsc/menu';
import type { CommandEnvelope } from '@fnndsc/menu';
import type { VfsOutcome } from '@fnndsc/fond';
import { words_run } from './support/words.js';

jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: async (): Promise<string> => '/home/alice' },
}));
jest.unstable_mockModule('@fnndsc/chili/commands/fs/cat.js', () => ({
  files_catBinary: async (path: string) => {
    const { vfsDispatcher_get } = await import('../src/core/filesystem.js');
    const read: VfsOutcome<Buffer> = await vfsDispatcher_get().readBinary(path);
    return read.ok ? { ok: true as const, value: read.value } : { ok: false as const };
  },
  files_cat: async (path: string) => {
    const { vfsDispatcher_get } = await import('../src/core/filesystem.js');
    const read: VfsOutcome<string> = await vfsDispatcher_get().read(path);
    return read.ok ? { ok: true as const, value: read.value } : { ok: false as const };
  },
}));

const { linkedStore_install, VIA_PROC, VIA_FEED, LINKED } = await import('./support/linkedStore.js');
const { fileCommand, xxdCommand, stringsCommand, sha256sumCommand } = await import('../src/builtins/games/bytes.js');
const file_words = words_run(fileCommand);
const xxd_words = words_run(xxdCommand);
const strings_words = words_run(stringsCommand);
const sha256sum_words = words_run(sha256sumCommand);
type LinkedStore = ReturnType<typeof linkedStore_install>;


let store: LinkedStore;
beforeEach((): void => {
  process.exitCode = 0;
  store = linkedStore_install();
});

describe('file through a link', () => {
  it.each([['the graph address', VIA_PROC], ['the feed path', VIA_FEED]])('reads the file where the link points, by %s', async (_how: string, link: string) => {
    const envelope: CommandEnvelope = await file_words([`${link}/hello.txt`]);
    expect(envelope.status).toBe('ok');
    expect(ansi_strip(envelope.rendered)).toBe(`${link}/hello.txt: ASCII text  (12 bytes)\n`);
    expect(store.calls).toContain(`readBinary ${LINKED}/hello.txt`);
    expect(envelope.model).toEqual({ kind: 'games.file', data: { files: [{ path: `${LINKED}/hello.txt`, kind: 'ASCII text', bytes: 12 }] } });
  });
});

describe('the byte readers through a link', () => {
  it.each([['the graph address', VIA_PROC], ['the feed path', VIA_FEED]])('xxd reads where the link points, by %s, and names the path as typed', async (_how: string, link: string) => {
    const envelope: CommandEnvelope = await xxd_words([`${link}/hello.txt`]);
    expect(envelope.status).toBe('ok');
    expect(store.calls).toContain(`readBinary ${LINKED}/hello.txt`);
    expect(envelope.model).toEqual({ kind: 'games.xxd', data: { path: `${link}/hello.txt`, offset: 0, shown: 12, total: 12 } });
  });

  it.each([['the graph address', VIA_PROC], ['the feed path', VIA_FEED]])('strings and sha256sum read where the link points, by %s', async (_how: string, link: string) => {
    const found: CommandEnvelope = await strings_words([`${link}/hello.txt`]);
    expect(ansi_strip(found.rendered)).toBe('hello\nworld\n');
    const digest: CommandEnvelope = await sha256sum_words([`${link}/hello.txt`]);
    expect(digest.status).toBe('ok');
    expect(ansi_strip(digest.rendered)).toContain(`${link}/hello.txt`);
    expect(store.calls.filter((call: string): boolean => call === `readBinary ${LINKED}/hello.txt`)).toHaveLength(2);
  });
});
