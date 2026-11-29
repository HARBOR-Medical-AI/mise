/**
 * @file Tests for `config write`: the durable layer's write path.
 *
 * The command decodes base64 and hands the bytes, once, to the proved write
 * the edit flow uses: salsa's `file_write`, the stand-in for CUBE. What
 * matters: the decoded bytes reach the write, a fresh document and an
 * existing one go the same way, no upload is asked that could land beside a
 * held name, and a write that fails says the write's own reason.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';

const fileWrite = jest.fn<(target: string, content: Blob) => Promise<boolean>>();
const uploadPath = jest.fn<(local: string, remote: string) => Promise<boolean>>();

const { errorStack: fondErrorStack } = await import('@fnndsc/fond');
cuminMock_install(() => ({
  envelope_ok: (rendered: string, model?: unknown) => ({ status: 'ok', rendered, model }),
  envelope_error: (rendered: string, _model?: unknown, renderedErr?: string) => ({ status: 'error', rendered, renderedErr }),
}));
jest.unstable_mockModule('@fnndsc/salsa', () => ({
  file_write: fileWrite,
  files_uploadPath: uploadPath,
}));
const pathMock_resolve = async (raw: string): Promise<string> => (raw.startsWith('/') ? raw : `/home/tester/${raw.replace(/^~\//, '')}`);
jest.unstable_mockModule('../src/builtins/utils.js', () => ({
  path_resolve: pathMock_resolve,
  storePath_resolve: pathMock_resolve,
}));

const { builtin_config } = await import('../src/builtins/fs/configWrite.js');
const errorStack = fondErrorStack;

const encode = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

/** What the store holds, by path: the stand-in for what `file_write` writes. */
let store: Map<string, string> = new Map();

describe('config write', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    errorStack.stack_clear();
    process.exitCode = 0;
    store = new Map();
    fileWrite.mockImplementation(async (target: string, content: Blob) => { store.set(target, await content.text()); return true; });
    // An upload onto a held name stores a renamed sibling and says it succeeded: what config write must never ask.
    uploadPath.mockImplementation(async (_local: string, remote: string) => { store.set(`${remote}_x7Q2`, 'sibling'); return true; });
  });

  it('writes the decoded document at the resolved CFS path, once', async () => {
    const env = await builtin_config(['write', '~/.config/argus/desktops/trio.desk', encode('view files\n')]);
    expect(env.status).toBe('ok');
    expect(fileWrite).toHaveBeenCalledTimes(1);
    expect(fileWrite.mock.calls[0]?.[0]).toBe('/home/tester/.config/argus/desktops/trio.desk');
    expect(store.get('/home/tester/.config/argus/desktops/trio.desk')).toBe('view files\n');
    expect(uploadPath).not.toHaveBeenCalled();
  });

  it('a document already at the name is replaced, not shadowed by a renamed sibling', async () => {
    store.set('/home/t/x.desk', 'old');
    const env = await builtin_config(['write', '/home/t/x.desk', encode('new')]);
    expect(env.status).toBe('ok');
    expect(store.get('/home/t/x.desk')).toBe('new');
    expect([...store.keys()]).toEqual(['/home/t/x.desk']);
    expect(fileWrite).toHaveBeenCalledTimes(1);
    expect(uploadPath).not.toHaveBeenCalled();
  });

  it('a write that fails says its error as the reason, not a warning left after it, and says the warning too', async () => {
    fileWrite.mockImplementation(async () => {
      errorStack.stack_push('error', 'Could not rewrite /home/t/x.desk: the file there could not be set aside. It is as it was.');
      errorStack.stack_push('warning', 'The new content was left at /home/t/.x.desk.mise-new-1a2b');
      return false;
    });
    const env = await builtin_config(['write', '/home/t/x.desk', encode('new')]);
    const said: string = (env.renderedErr ?? '').replace(/\x1b\[[0-9;]*m/g, '');
    expect(said).toContain('config write: /home/t/x.desk was not written: Could not rewrite /home/t/x.desk: the file there could not be set aside. It is as it was.\n');
    expect(said).toContain('config write: warning: The new content was left at /home/t/.x.desk.mise-new-1a2b');
  });

  it('a write that goes through and leaves the old content behind names it', async () => {
    fileWrite.mockImplementation(async () => {
      errorStack.stack_push('warning', '/home/t/x.desk was rewritten; the old content was left at /home/t/.x.desk.mise-old-1a2b');
      return true;
    });
    const env = await builtin_config(['write', '/home/t/x.desk', encode('new')]);
    expect(env.status).toBe('ok');
    expect((env.rendered ?? '').replace(/\x1b\[[0-9;]*m/g, '')).toContain('config write: warning: /home/t/x.desk was rewritten; the old content was left at /home/t/.x.desk.mise-old-1a2b');
  });

  it('a write that fails says its own reason, the document kept, and is not reported saved', async () => {
    store.set('/home/t/x.desk', 'old');
    fileWrite.mockImplementation(async () => {
      errorStack.stack_push('error', 'Could not rewrite /home/t/x.desk: the new content landed at /home/t/x.desk.mise-new-1 and could not be moved onto the name. The file is as it was.');
      return false;
    });
    const env = await builtin_config(['write', '/home/t/x.desk', encode('new')]);
    expect(env.status).toBe('error');
    expect(env.renderedErr).toBe('config write: /home/t/x.desk was not written: Could not rewrite /home/t/x.desk: the new content landed at /home/t/x.desk.mise-new-1 and could not be moved onto the name. The file is as it was.\n');
    expect(store.get('/home/t/x.desk')).toBe('old');
    expect(process.exitCode).toBe(1);
    expect(uploadPath).not.toHaveBeenCalled();
  });

  it('refuses a document past the note-sized limit', async () => {
    const big: string = encode('x'.repeat(300 * 1024));
    const env = await builtin_config(['write', '/home/t/x', big]);
    expect(env.status).toBe('error');
    expect(fileWrite).not.toHaveBeenCalled();
  });

  it('demands its arguments and knows only write', async () => {
    expect((await builtin_config(['write'])).renderedErr).toContain('config: write: missing operand <path>');
    expect((await builtin_config(['read', 'x'])).renderedErr).toContain("config: unknown subcommand 'read' (write)");
    expect((await builtin_config([])).renderedErr).toContain('config: missing subcommand (write)');
    expect(fileWrite).not.toHaveBeenCalled();
  });
});
