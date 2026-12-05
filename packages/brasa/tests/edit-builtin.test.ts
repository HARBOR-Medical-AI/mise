import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { ansi_strip } from '@fnndsc/menu';
import { cuminMock_install } from './support/cuminMock.js';

const mockVfsRead = jest.fn(async (_p: string): Promise<{ ok: boolean; value?: string; errno?: string }> => ({ ok: true, value: 'the note' }));
const mockVfsWrite = jest.fn(async (_p: string, _c: string, _o?: unknown) => ({ ok: true as const, value: true as const }));
// salsa's proved write: the store a saved edit lands in.
const mockWrite = jest.fn<(target: string, content: Blob, bound?: unknown) => Promise<boolean>>();
/** The client a save is bound to when the file is read. */
const mockBound = { client: 'the read\'s' };
const mockBind = jest.fn(async (): Promise<unknown> => mockBound);
jest.unstable_mockModule('@fnndsc/salsa', () => ({
  file_write: mockWrite,
  fileWrite_bind: mockBind,
  context_getSingle: jest.fn(async () => ({ user: 'chris', folder: '/home/chris' })),
  vfsDispatcher: {
    path_isVirtual: (p: string): boolean => p.startsWith('/proc/'),
    read: mockVfsRead,
    write: mockVfsWrite,
  },
}));
const mockStackPop = jest.fn(() => undefined as { message: string } | undefined);
/** What a save left on the error stack, oldest first: what the save's mark drains. */
const mockLeft: Array<{ type: 'error' | 'warning'; message: string }> = [];
const mockInvalidate = jest.fn();
cuminMock_install(() => ({
  envelope_ok: (rendered: string) => ({ status: 'ok', rendered }),
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => (renderedErr !== undefined ? { status: 'error', rendered, renderedErr } : { status: 'error', rendered }),
  errorStack: { stack_pop: mockStackPop, stack_search: () => [], checkpoint_mark: () => 0, checkpoint_drain: () => mockLeft.splice(0) },
  listCache_get: jest.fn(() => ({ cache_invalidate: mockInvalidate })),
}));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));
jest.unstable_mockModule('../src/session/index.js', () => ({ session: { getCWD: jest.fn(async () => '/home/chris') } }));

const mockCat = jest.fn();
jest.unstable_mockModule('@fnndsc/chili/commands/fs/cat.js', () => ({ files_cat: mockCat }));
/** A save salsa refuses, with its reason on the error stack. */
const write_refuse = (reason: string) => async (): Promise<boolean> => { mockLeft.push({ type: 'error', message: reason }); return false; };
/** A save salsa makes, or refuses, leaving these messages behind it. */
const write_leave = (written: boolean, ...left: Array<{ type: 'error' | 'warning'; message: string }>) => async (): Promise<boolean> => { mockLeft.push(...left); return written; };

const ok = <T>(value: T) => ({ ok: true as const, value });
const err = () => ({ ok: false as const });

const { builtin_edit } = await import('../src/builtins/fs/edit.js');
const { surface_set } = await import('../src/core/surface.js');
import type { Surface, SurfaceCapabilities, LocalEditRequest, LocalEditResult } from '../src/core/surface.js';

// The surface's editor is a mock the tests drive.
const mockLocalEdit = jest.fn(async (_r: LocalEditRequest): Promise<LocalEditResult> => ({ content: '', changed: false }));

/** Installs a surface with the given capabilities and the mock editor. */
function surface_install(capabilities: SurfaceCapabilities): void {
  const surface: Surface = {
    capabilities,
    prompt: async (): Promise<string> => '',
    pipeSegment: async (_c: string, i: Buffer): Promise<Buffer> => i,
    localEdit: mockLocalEdit,
  };
  surface_set(surface);
}

let logSpy: jest.SpiedFunction<typeof console.log>;
let errSpy: jest.SpiedFunction<typeof console.error>;
beforeEach(() => {
  jest.clearAllMocks();
  process.exitCode = 0;
  mockWrite.mockReset();
  mockLocalEdit.mockResolvedValue({ content: '', changed: false });
  // The CLI host can edit locally; install a surface that says so.
  surface_install({ hiddenInput: true, localEdit: true, tty: true, pipeSegments: true });
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

// A refused edit sets the process's exit status, as the shell would; the test run's own status is not the edit's.
afterEach(() => {
  process.exitCode = undefined;
});

describe('builtin_edit', () => {
  it('reports usage with no file', async () => {
    const env = await builtin_edit([]);
    expect(env.renderedErr).toContain('edit: missing operand <file>');
    expect(process.exitCode).toBe(1);
  });

  it('fails clearly when the surface cannot edit locally', async () => {
    surface_install({ hiddenInput: false, localEdit: false, tty: false, pipeSegments: false });
    const env = await builtin_edit(['notes.txt']);
    expect(env.renderedErr).toContain('cannot open a local editor');
    expect(process.exitCode).toBe(1);
    expect(mockCat).not.toHaveBeenCalled();
  });

  it('refuses to edit a binary file', async () => {
    const env = await builtin_edit(['image.png']);
    expect(env.renderedErr).toContain('binary file');
    expect(process.exitCode).toBe(1);
  });

  it('reports a read failure', async () => {
    mockCat.mockResolvedValue(err());
    mockStackPop.mockReturnValue({ message: 'no such file' });
    const env = await builtin_edit(['notes.txt']);
    expect(env.renderedErr).toContain('no such file');
    expect(process.exitCode).toBe(1);
  });

  it('hands the file content to the surface editor', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'original', changed: false });
    await builtin_edit(['notes.txt']);
    expect(mockLocalEdit).toHaveBeenCalledWith(expect.objectContaining({ content: 'original' }));
  });

  it('does nothing when the content is unchanged', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'original', changed: false });
    const env = await builtin_edit(['notes.txt']);
    expect(env.rendered).toContain('no changes');
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('names the file to the editor, and saves nothing when a pane took it', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'original', changed: false, opened: true });
    const env = await builtin_edit(['notes.txt']);
    expect(mockLocalEdit).toHaveBeenCalledWith({ content: 'original', extension: '.txt', path: '/home/chris/notes.txt', named: 'notes.txt' });
    expect(env.rendered).toContain('(opened in the editor)');
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('reports an editor failure', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockRejectedValue(new Error("failed to launch 'vi'"));
    const env = await builtin_edit(['notes.txt']);
    expect(env.renderedErr).toContain('failed to launch');
    expect(process.exitCode).toBe(1);
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('re-uploads edited content and invalidates the cache', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    mockWrite.mockResolvedValue(true);
    const env = await builtin_edit(['notes.txt']);
    expect(mockWrite).toHaveBeenCalledTimes(1);
    expect(mockWrite.mock.calls[0]?.[0]).toBe('/home/chris/notes.txt');
    expect(await mockWrite.mock.calls[0]?.[1].text()).toBe('EDITED CONTENT');
    expect(mockInvalidate).toHaveBeenCalled();
    expect(env.rendered).toContain('Saved');
  });

  it('binds the save\'s client before the file is read, and saves through that client', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    mockWrite.mockResolvedValue(true);
    await builtin_edit(['notes.txt']);
    expect(mockBind.mock.invocationCallOrder[0]).toBeLessThan(mockCat.mock.invocationCallOrder[0] ?? 0);
    expect(mockWrite.mock.calls[0]?.[2]).toBe(mockBound);
  });

  it('a bind that failed at the read is handed on as failed (null), never as "bind now"', async () => {
    mockBind.mockResolvedValueOnce(null);
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    mockWrite.mockImplementation(write_refuse('[file_write] | Could not write /home/chris/notes.txt: there was no connection to CUBE when the file was read. Nothing was written.'));
    const env = await builtin_edit(['notes.txt']);
    expect(mockWrite.mock.calls[0]?.[2]).toBeNull();
    expect(ansi_strip(env.renderedErr ?? '')).toContain('Your edits are preserved at: ');
  });

  it('a connection changed while the editor was open refuses the save, and the edit is kept', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    mockWrite.mockImplementation(write_refuse('[file_write] | Could not write /home/chris/notes.txt: the connection to CUBE changed after the file was read. Nothing was written.'));
    const env = await builtin_edit(['notes.txt']);
    const said: string = ansi_strip(env.renderedErr ?? '');
    expect(said).toContain('the connection to CUBE changed after the file was read');
    expect(said).toContain('Your edits are preserved at: ');
    expect(process.exitCode).toBe(1);
  });

  it('preserves the edited content when the save fails', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    mockWrite.mockImplementation(write_refuse('[file_write] | server rejected'));
    const env = await builtin_edit(['notes.txt']);
    expect(env.renderedErr).toContain('Save failed — server rejected');
    expect(env.renderedErr).toContain('preserved at');
    expect(process.exitCode).toBe(1);
    // The preserved copy is the edit itself, 0600, in a folder of its own that only this account can open.
    const kept: string = /preserved at: (.+)$/m.exec(ansi_strip(env.renderedErr ?? ''))?.[1] ?? '';
    const { readFileSync, statSync } = await import('node:fs');
    const { dirname } = await import('node:path');
    expect(readFileSync(kept, 'utf8')).toBe('EDITED CONTENT');
    expect(statSync(kept).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(kept)).mode & 0o777).toBe(0o700);
  });

  it('says the save\'s error as the reason, not a warning left after it, and says the warning too', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    mockWrite.mockImplementation(write_leave(false,
      { type: 'error', message: '[file_replace] | Could not rewrite /home/chris/notes.txt: the file there could not be set aside. It is as it was.' },
      { type: 'warning', message: '[leftover_remove] | The new content was left at /home/chris/.notes.txt.mise-new-1a2b' }));
    const env = await builtin_edit(['notes.txt']);
    const said: string = ansi_strip(env.renderedErr ?? '');
    expect(said).toContain('edit: Save failed — Could not rewrite /home/chris/notes.txt: the file there could not be set aside. It is as it was.');
    expect(said).toContain('edit: warning: The new content was left at /home/chris/.notes.txt.mise-new-1a2b');
    expect(said).toContain('preserved at');
  });

  it('a save that goes through and leaves the old content behind names it', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    mockWrite.mockImplementation(write_leave(true, { type: 'warning', message: '[leftover_remove] | /home/chris/notes.txt was rewritten; the old content was left at /home/chris/.notes.txt.mise-old-1a2b' }));
    const env = await builtin_edit(['notes.txt']);
    const said: string = ansi_strip(env.rendered ?? '');
    expect(said).toContain('Saved: notes.txt');
    expect(said).toContain('edit: warning: /home/chris/notes.txt was rewritten; the old content was left at /home/chris/.notes.txt.mise-old-1a2b');
  });

  it('keeps and reports its private copy when the save throws, as when it is refused', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    mockWrite.mockRejectedValue(new Error('the store is away'));
    const env = await builtin_edit(['notes.txt']);
    const kept: string = /preserved at: (.+)$/m.exec(ansi_strip(env.renderedErr ?? ''))?.[1] ?? '';
    const { readFileSync } = await import('node:fs');
    expect(env.renderedErr).toContain('the store is away');
    expect(readFileSync(kept, 'utf8')).toBe('EDITED CONTENT');
    expect(process.exitCode).toBe(1);
  });

  it('a replacement that failed part way drops both listings and keeps the edit', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    mockWrite.mockImplementation(write_refuse('Could not rewrite /home/chris/notes.txt: the new content could not be stored. The file is as it was.'));
    mockInvalidate.mockClear();
    const env = await builtin_edit(['notes.txt']);
    expect(mockInvalidate).toHaveBeenCalledTimes(2);
    const kept: string = /preserved at: (.+)$/m.exec(ansi_strip(env.renderedErr ?? ''))?.[1] ?? '';
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(kept, 'utf8')).toBe('EDITED CONTENT');
    // A listing that cannot be refreshed does not hide where the edit is kept.
    mockInvalidate.mockImplementationOnce(() => { throw new Error('cache away'); });
    const again = await builtin_edit(['notes.txt']);
    expect(again.renderedErr).toContain('preserved at');
  });

  it('saves the edited content itself, and removes its private copy once the save goes through', async () => {
    mockCat.mockResolvedValue(ok('original'));
    mockLocalEdit.mockResolvedValue({ content: 'EDITED CONTENT', changed: true });
    const { existsSync, readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    // Other files' edits may be under way at once: a copy is this edit's when it holds this edit's content.
    const copies = (): string[] => readdirSync(tmpdir()).filter((name: string): boolean => {
      if (!/^chell-edit-.{6}$/.test(name)) return false;
      try {
        return readdirSync(join(tmpdir(), name)).some((file: string): boolean => readFileSync(join(tmpdir(), name, file), 'utf8') === 'EDITED CONTENT');
      } catch {
        return false;
      }
    });
    const before: Set<string> = new Set(copies());
    let during: string[] = [];
    let saved: string = '';
    mockWrite.mockImplementation(async (_target: string, content: Blob): Promise<boolean> => {
      during = copies().filter((name: string): boolean => !before.has(name));
      saved = await content.text();
      return true;
    });
    await builtin_edit(['notes.txt']);
    expect(saved).toBe('EDITED CONTENT');
    // A private copy was held while the save ran, and none is left after.
    expect(during).toHaveLength(1);
    expect(existsSync(join(tmpdir(), during[0] ?? 'none'))).toBe(false);
  });

  it('covers extensionless files, missing errorStack on read failure, and non-Error rejections from localEdit and file_write', async () => {
    mockCat.mockResolvedValueOnce(err());
    mockStackPop.mockReturnValueOnce(undefined);
    const readFail = await builtin_edit(['Makefile']);
    expect(readFail.renderedErr).toContain('Failed to read file');

    mockCat.mockResolvedValueOnce(ok('all:\n'));
    mockLocalEdit.mockRejectedValueOnce('editor process vanished');
    const editThrow = await builtin_edit(['Makefile']);
    expect(editThrow.renderedErr).toContain('editor process vanished');
    expect(mockLocalEdit).toHaveBeenCalledWith(expect.objectContaining({ extension: '.txt' }));

    mockCat.mockResolvedValueOnce(ok('all:\n'));
    mockLocalEdit.mockResolvedValueOnce({ content: 'clean:\n', changed: true });
    mockWrite.mockRejectedValueOnce('store hung');
    const writeThrow = await builtin_edit(['Makefile']);
    expect(writeThrow.renderedErr).toContain('store hung');

    surface_set({
      get capabilities(): SurfaceCapabilities {
        throw 'raw capability error';
      },
      prompt: async () => '',
      pipeSegment: async (_c: string, i: Buffer) => i,
    } as unknown as Surface);
    const capThrow = await builtin_edit(['Makefile']);
    expect(capThrow.renderedErr).toContain('raw capability error');
  });
});

describe('builtin_edit on a projected file', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    surface_install({ localEdit: true } as SurfaceCapabilities);
    mockStackPop.mockReset().mockReturnValue(undefined);
    mockVfsRead.mockResolvedValue({ ok: true, value: 'the note' });
    mockVfsWrite.mockResolvedValue({ ok: true as const, value: true as const });
  });

  it("reads a feed's note through the projection, edits it, writes it back there", async () => {
    mockLocalEdit.mockResolvedValueOnce({ content: 'edited', changed: true });
    const env = await builtin_edit(['/proc/jobs/feed_12/note']);
    expect(mockVfsRead).toHaveBeenCalledWith('/proc/jobs/feed_12/note');
    expect(mockLocalEdit).toHaveBeenCalledWith({ content: 'the note', extension: '.txt', path: '/proc/jobs/feed_12/note', named: '/proc/jobs/feed_12/note' });
    expect(mockVfsWrite).toHaveBeenCalledWith('/proc/jobs/feed_12/note', 'edited', { identity: mockBound });
    expect(env.status).toBe('ok');
    expect(mockCat).not.toHaveBeenCalled();
  });

  it('a save of a note read with no connection is handed an identity a CUBE projection refuses, and the edit is kept', async () => {
    mockBind.mockResolvedValueOnce(null);
    mockLocalEdit.mockResolvedValueOnce({ content: 'edited', changed: true });
    mockVfsWrite.mockResolvedValueOnce({ ok: false as const, errno: 'EROFS' as const } as never);
    const env = await builtin_edit(['/proc/jobs/feed_12/note']);
    const handed = mockVfsWrite.mock.calls[0]?.[2] as { identity: { current_is: () => Promise<boolean> } } | undefined;
    expect(handed?.identity).toBeDefined();
    expect(await handed?.identity.current_is()).toBe(false);
    expect(env.status).toBe('error');
  });

  it('writes nothing back when a pane opened the note', async () => {
    mockLocalEdit.mockResolvedValueOnce({ content: 'the note', changed: false, opened: true });
    const env = await builtin_edit(['/proc/jobs/feed_12/note']);
    expect(env.rendered).toContain('(opened in the editor)');
    expect(mockVfsWrite).not.toHaveBeenCalled();
  });

  it('writes nothing when the editor changed nothing', async () => {
    mockLocalEdit.mockResolvedValueOnce({ content: 'the note', changed: false });
    const env = await builtin_edit(['/proc/jobs/feed_12/note']);
    expect(env.rendered).toContain('(no changes)');
    expect(mockVfsWrite).not.toHaveBeenCalled();
  });

  it("says the projection's refusal, in its words, when it will not take the write or the read", async () => {
    mockLocalEdit.mockResolvedValueOnce({ content: 'x', changed: true });
    mockVfsWrite.mockResolvedValueOnce({ ok: false as const, errno: 'EIO' as const });
    mockStackPop.mockReturnValueOnce({ message: '/proc/jobs/feed_12/title: Read-only file system' });
    const refused = await builtin_edit(['/proc/jobs/feed_12/title']);
    expect(refused.renderedErr).toContain('Read-only file system');
    mockVfsRead.mockResolvedValueOnce({ ok: false });
    const unread = await builtin_edit(['/proc/jobs/feed_12/note']);
    expect(unread.renderedErr).toContain('could not read');
    mockLocalEdit.mockRejectedValueOnce(new Error('editor crashed'));
    const crashed = await builtin_edit(['/proc/jobs/feed_12/note']);
    expect(crashed.renderedErr).toContain('editor crashed');
  });
});
