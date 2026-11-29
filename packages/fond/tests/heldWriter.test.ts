/**
 * @file The writer through held folders (Linux, a real procfs): swaps, moves, FIFOs, odd permissions, and the
 * descriptors it leaves behind, on the real filesystem.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';

/** Hooks: one-shot after the writer's rename; closes that fail after closing; the n-th fstat that fails. */
const mockHooks: { beforeRename?: (from: string, to: string) => void; renameFails?: boolean; renameThen?: (from: string, to: string) => void; afterMkdir?: (at: string) => void; afterRename?: (to: string) => void; beforeMkdir?: (at: string) => void; closeFails?: boolean; fstatFailsAt?: number; fstatSeen?: number } = {};

jest.mock('node:fs', () => {
  const real: typeof import('node:fs') = jest.requireActual('node:fs');
  return {
    ...real,
    mkdirSync: (at: import('node:fs').PathLike, options?: object): unknown => {
      mockHooks.beforeMkdir?.(String(at));
      const made: unknown = real.mkdirSync(at, options as never);
      mockHooks.afterMkdir?.(String(at));
      return made;
    },
    closeSync: (fd: number): void => {
      real.closeSync(fd);
      if (mockHooks.closeFails === true) throw Object.assign(new Error('EIO: i/o error, close'), { code: 'EIO' });
    },
    fstatSync: (fd: number, options?: object): unknown => {
      mockHooks.fstatSeen = (mockHooks.fstatSeen ?? 0) + 1;
      if (mockHooks.fstatFailsAt === mockHooks.fstatSeen) throw Object.assign(new Error('EIO: i/o error, fstat'), { code: 'EIO' });
      return real.fstatSync(fd, options as never);
    },
    renameSync: (from: import('node:fs').PathLike, to: import('node:fs').PathLike): void => {
      mockHooks.beforeRename?.(String(from), String(to));
      if (mockHooks.renameFails === true) throw Object.assign(new Error('EXDEV: cross-device link not permitted, rename'), { code: 'EXDEV' });
      if (mockHooks.renameThen !== undefined) {
        const then: (from: string, to: string) => void = mockHooks.renameThen;
        delete mockHooks.renameThen;
        then(String(from), String(to));
        throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      }
      real.renameSync(from, to);
      const after: ((to: string) => void) | undefined = mockHooks.afterRename;
      delete mockHooks.afterRename;
      after?.(String(to));
    },
  };
});

import { heldFolders_available, heldProbe_judge } from '../src/heldWriter.js';
import { operatorFile_place, operatorFolder_place, placedCapabilities_set, placedFile_write, placedFolder_make, placed_child, type PlacedPath, type Placing } from '../src/placedPath.js';
import { publication_isUnconfirmed } from '../src/publication.js';

const fs: typeof import('node:fs') = jest.requireActual('node:fs');
const held: boolean = heldFolders_available();
const maybe: typeof describe.skip = held ? describe : describe.skip;

/** The temporary folder each test works in. */
let top: string;
/** The operator's destination inside it. */
let dest: string;
/** A folder beside it that nothing may reach. */
let outside: string;

beforeEach(() => {
  top = fs.mkdtempSync(path.join(process.env['TMPDIR'] ?? '/tmp', 'fond-held-'));
  dest = path.join(top, 'dest');
  outside = path.join(top, 'outside');
  fs.mkdirSync(dest);
  fs.mkdirSync(outside);
});

afterEach(() => {
  for (const key of Object.keys(mockHooks)) delete mockHooks[key as keyof typeof mockHooks];
  for (const at of [dest, path.join(outside, 'sub')]) if (fs.existsSync(at)) fs.chmodSync(at, 0o700);
  fs.rmSync(top, { recursive: true, force: true });
});

/** The token of a placing that must have succeeded. */
function placed_take(placing: Placing): PlacedPath {
  if (!placing.ok) throw new Error(placing.reason);
  return placing.placed;
}

/** A file's token under the destination. */
function file_place(name: string): PlacedPath {
  return placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), name));
}

/** A stream that writes a chunk, lets something happen to the destination, then ends (or fails). */
function stream_then(meddle: () => void, fail: boolean = false): PassThrough {
  const stream: PassThrough = new PassThrough();
  stream.write('first ');
  setTimeout((): void => {
    meddle();
    if (fail) stream.destroy(new Error('the source failed'));
    else stream.end('last');
  }, 30);
  return stream;
}

/** Every file under a folder, by relative path. */
function files_under(folder: string): string[] {
  return (fs.readdirSync(folder, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[]).filter((entry) => !entry.isDirectory()).map((entry) => entry.name).sort();
}

describe('the probe', () => {
  it('holds folders on a Linux with a real procfs (the held suite never skips there unnoticed)', () => {
    const procfs: boolean = process.platform === 'linux' && fs.existsSync('/proc/self/fd') && Number(fs.statfsSync('/proc/self/fd').type) === 0x9fa0;
    expect(held).toBe(procfs);
  });

  it('refuses a probe whose /proc is not procfs, reads back otherwise, or names another folder', () => {
    const root: import('node:fs').BigIntStats = fs.statSync('/', { bigint: true });
    const other: import('node:fs').BigIntStats = fs.statSync(top, { bigint: true });
    expect(heldProbe_judge(0x9fa0, '/', root, root)).toBe(true);
    expect(heldProbe_judge(0x1021994, '/', root, root)).toBe(false);
    expect(heldProbe_judge(0x9fa0, '/somewhere', root, root)).toBe(false);
    expect(heldProbe_judge(0x9fa0, '/', root, other)).toBe(false);
  });
});

maybe('held folders', () => {
  /** This process's open descriptors. */
  const open_count = (): number => fs.readdirSync('/proc/self/fd').length;

  it('a close error on its own read-only descriptors never changes a confirmed publication, and none leaks', async () => {
    const before: number = open_count();
    mockHooks.closeFails = true;
    let written: unknown;
    try {
      written = await placedFile_write(file_place('f'), Readable.from([Buffer.from('once')]), { mode: 0o600 });
    } finally {
      mockHooks.closeFails = false;
    }
    expect(written).toBe(4);
    expect(fs.readFileSync(path.join(dest, 'f'), 'utf8')).toBe('once');
    expect(open_count()).toBeLessThanOrEqual(before);
  });

  it('nor masks an unconfirmed one', async () => {
    const placed: PlacedPath = file_place('f');
    mockHooks.afterRename = (to: string): void => {
      fs.rmSync(to);
      fs.writeFileSync(path.join(dest, 'f'), 'someone else');
      mockHooks.closeFails = true;
    };
    const written: unknown = await placedFile_write(placed, Readable.from([Buffer.from('mine')]), { mode: 0o600 }).catch((error: unknown) => error);
    mockHooks.closeFails = false;
    expect(publication_isUnconfirmed(written)).toBe(true);
  });

  it('a pin whose look fails is closed, and the write refused with that error', async () => {
    const placed: PlacedPath = file_place('f');
    const before: number = open_count();
    // The walk's root fstat is the first; the pin's is the second.
    mockHooks.fstatSeen = 0;
    mockHooks.fstatFailsAt = 2;
    await expect(placedFile_write(placed, Readable.from([Buffer.from('x')]), { mode: 0o600 })).rejects.toThrow('EIO: i/o error, fstat');
    expect(open_count()).toBeLessThanOrEqual(before);
    expect(fs.readdirSync(dest)).toEqual([]);
  });

  it('a folder moved out while folders are made: refused, and the folders it made are named, never removed', () => {
    fs.mkdirSync(path.join(dest, 'a'));
    const placed: PlacedPath = placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'a/b/c'));
    mockHooks.beforeMkdir = (at: string): void => {
      if (!at.endsWith('/c')) return;
      delete mockHooks.beforeMkdir;
      fs.renameSync(path.join(dest, 'a'), path.join(outside, 'a'));
    };
    // c is made inside b after the move (between the check and the mkdir): a racer's window, named, never hidden.
    let said: string = '';
    try { placedFolder_make(placed); } catch (error: unknown) { said = String(error); }
    expect(said).toContain(`were left as they are: ${JSON.stringify(path.join(dest, 'a', 'b'))}, ${JSON.stringify(path.join(dest, 'a', 'b', 'c'))}`);
    expect(said).not.toMatch(/nothing was (made|written)/);
  });

  it('a folder made, then replaced before it is held: refused, and named as left', () => {
    const placed: PlacedPath = placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'x/y'));
    mockHooks.afterMkdir = (at: string): void => {
      if (!at.endsWith('/x')) return;
      delete mockHooks.afterMkdir;
      fs.renameSync(path.join(dest, 'x'), path.join(top, 'x-aside'));
      fs.symlinkSync(outside, path.join(dest, 'x'));
    };
    expect(() => { placedFolder_make(placed); }).toThrow(`were left as they are: ${JSON.stringify(path.join(dest, 'x'))}`);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('a fresh deep tree is made holding at most two folders at a time', () => {
    const parts: string[] = Array.from({ length: 55 }, (_, n: number) => `d${n}`);
    const placed: PlacedPath = placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), parts.join('/')));
    const open_count = (): number => fs.readdirSync('/proc/self/fd').length;
    const before: number = open_count();
    let peak: number = before;
    mockHooks.beforeMkdir = (): void => { peak = Math.max(peak, open_count()); };
    placedFolder_make(placed);
    delete mockHooks.beforeMkdir;
    // readdir itself holds one while it reads.
    expect(peak - before).toBeLessThanOrEqual(3);
    expect(fs.statSync(path.join(dest, ...parts)).isDirectory()).toBe(true);
  });

  it('a rename that reports an error after renaming is a publication, once', async () => {
    mockHooks.renameThen = (from: string, to: string): void => { fs.renameSync(from, to); };
    expect(await placedFile_write(file_place('f'), Readable.from([Buffer.from('done')]), { mode: 0o600 })).toBe(4);
    expect(fs.readFileSync(path.join(dest, 'f'), 'utf8')).toBe('done');
  });

  it('an operator\'s own filename shaped like the writer\'s temporary files is refused, so it can never be unlinked as one', async () => {
    const placed: PlacedPath = placed_take(operatorFile_place(path.join(dest, '.mise-part-0123456789abcdef')));
    await expect(placedFile_write(placed, Readable.from([Buffer.from('x')]), { mode: 0o600 })).rejects.toThrow('a name this machine keeps for its own unfinished files');
    expect(fs.readdirSync(dest)).toEqual([]);
  });

  it('a temporary name hard-linked to the name before the rename is removed after it', async () => {
    mockHooks.renameThen = undefined;
    const placed: PlacedPath = file_place('f');
    let linked: boolean = false;
    mockHooks.beforeRename = (from: string, to: string): void => {
      if (linked) return;
      linked = true;
      fs.linkSync(from, to);
    };
    expect(await placedFile_write(placed, Readable.from([Buffer.from('one')]), { mode: 0o600 })).toBe(3);
    expect(fs.readdirSync(dest)).toEqual(['f']);
  });

  it('a rename refused before renaming (EXDEV) publishes nothing, keeps the prior file, and leaves no temporary file', async () => {
    fs.writeFileSync(path.join(dest, 'f'), 'prior');
    mockHooks.renameFails = true;
    const said: unknown = await placedFile_write(file_place('f'), Readable.from([Buffer.from('new')]), { mode: 0o600 }).catch((error: unknown) => error);
    mockHooks.renameFails = false;
    expect(String(said)).toContain(`${JSON.stringify(path.join(dest, 'f'))} could not be published (EXDEV); nothing was published`);
    expect(publication_isUnconfirmed(said)).toBe(false);
    expect(fs.readFileSync(path.join(dest, 'f'), 'utf8')).toBe('prior');
    expect(fs.readdirSync(dest)).toEqual(['f']);
  });

  it('an I/O error from a rename whose name cannot be looked at is unconfirmed, however the temporary name looks', async () => {
    const placed: PlacedPath = file_place('f');
    // The rename is not done, and the error is not one that says so: the outcome cannot be told.
    mockHooks.renameThen = (): void => undefined;
    const written: unknown = await placedFile_write(placed, Readable.from([Buffer.from('x')]), { mode: 0o600 }).catch((error: unknown) => error);
    expect(publication_isUnconfirmed(written)).toBe(true);
    expect(String(written)).toContain('the rename reported EIO');
  });

  it('a rename whose outcome cannot be told is unconfirmed, never retried as a failure', async () => {
    mockHooks.renameThen = (from: string): void => { fs.renameSync(from, path.join(top, 'gone')); };
    const written: unknown = await placedFile_write(file_place('f'), Readable.from([Buffer.from('lost')]), { mode: 0o600 }).catch((error: unknown) => error);
    expect(publication_isUnconfirmed(written)).toBe(true);
  });

  it('says places as the operator knows them, never through /proc, and refusals as refusals', async () => {
    fs.mkdirSync(path.join(dest, 'taken'));
    const said: unknown = await placedFile_write(file_place('taken'), Readable.from([Buffer.from('x')]), { mode: 0o600 }).catch((error: unknown) => error);
    expect(String(said)).toContain(JSON.stringify(path.join(dest, 'taken')));
    expect(String(said)).not.toContain('/proc/self/fd');
    fs.mkdirSync(path.join(dest, 'sub'));
    const moved: unknown = await placedFile_write(file_place('sub/f'), stream_then((): void => { fs.renameSync(path.join(dest, 'sub'), path.join(outside, 'sub')); }), { mode: 0o600 }).catch((error: unknown) => error);
    expect(String(moved)).toMatch(/refused: .*no longer where it was.*nothing was published/);
  });

  it('the path writer is used when folders are not held, and writes as before', async () => {
    const restore: () => void = placedCapabilities_set({ held: false });
    try {
      await placedFile_write(file_place('p'), Readable.from([Buffer.from('path')]), { mode: 0o600 });
    } finally {
      restore();
    }
    expect(fs.readFileSync(path.join(dest, 'p'), 'utf8')).toBe('path');
  });

  it('a walk whose closes fail still holds one descriptor at a time, and leaks none', () => {
    const before: number = open_count();
    mockHooks.closeFails = true;
    try {
      placedFolder_make(placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'a/b/c/d')));
    } finally {
      mockHooks.closeFails = false;
    }
    expect(fs.statSync(path.join(dest, 'a', 'b', 'c', 'd')).isDirectory()).toBe(true);
    expect(open_count()).toBeLessThanOrEqual(before);
  });

  it('a folder swapped for a link to outside after placing: refused, nothing outside', async () => {
    fs.mkdirSync(path.join(dest, 'sub'));
    const placed: PlacedPath = file_place('sub/f');
    fs.renameSync(path.join(dest, 'sub'), path.join(top, 'sub-aside'));
    fs.symlinkSync(outside, path.join(dest, 'sub'));
    await expect(placedFile_write(placed, Readable.from([Buffer.from('x')]), { mode: 0o600 })).rejects.toThrow('refused');
    expect(files_under(outside)).toEqual([]);
  });

  it('a folder moved outside while the file is written: refused before the commit, nothing left there', async () => {
    fs.mkdirSync(path.join(dest, 'sub'));
    const placed: PlacedPath = file_place('sub/f');
    const moved: string = path.join(outside, 'sub');
    await expect(placedFile_write(placed, stream_then((): void => { fs.renameSync(path.join(dest, 'sub'), moved); }), { mode: 0o600 })).rejects.toThrow('no longer where it was');
    expect(files_under(moved)).toEqual([]);
  });

  it('a folder moved outside right after the rename: unconfirmed, never success', async () => {
    fs.mkdirSync(path.join(dest, 'sub'));
    const placed: PlacedPath = file_place('sub/f');
    mockHooks.afterRename = (): void => { fs.renameSync(path.join(dest, 'sub'), path.join(outside, 'sub')); };
    const written: unknown = await placedFile_write(placed, Readable.from([Buffer.from('x')]), { mode: 0o600 }).catch((error: unknown) => error);
    expect(publication_isUnconfirmed(written)).toBe(true);
  });

  it('the name replaced right after the rename: a different inode while the pin lives, so unconfirmed', async () => {
    const placed: PlacedPath = file_place('f');
    mockHooks.afterRename = (to: string): void => {
      fs.rmSync(to);
      fs.writeFileSync(path.join(dest, 'f'), 'someone else');
    };
    const written: unknown = await placedFile_write(placed, Readable.from([Buffer.from('mine')]), { mode: 0o600 }).catch((error: unknown) => error);
    expect(publication_isUnconfirmed(written)).toBe(true);
    expect(fs.readFileSync(path.join(dest, 'f'), 'utf8')).toBe('someone else');
  });

  it('a FIFO swapped in at the temporary name: refused, no hang, nothing published', async () => {
    const placed: PlacedPath = file_place('f');
    const meddle = (): void => {
      const [temporary] = fs.readdirSync(dest).filter((name: string) => name.startsWith('.mise-part-'));
      if (temporary === undefined) return;
      fs.renameSync(path.join(dest, temporary), path.join(top, 'temp-aside'));
      expect(spawnSync('mkfifo', [path.join(dest, temporary)]).status).toBe(0);
    };
    await expect(placedFile_write(placed, stream_then(meddle), { mode: 0o600 })).rejects.toThrow('not where it was made');
    expect(fs.existsSync(path.join(dest, 'f'))).toBe(false);
  }, 10_000);

  it('a destination that can be written and searched but not read (0300) is written', async () => {
    if (process.getuid?.() === 0) return;
    const placed: PlacedPath = file_place('f');
    fs.chmodSync(dest, 0o300);
    await placedFile_write(placed, Readable.from([Buffer.from('ok')]), { mode: 0o600 });
    fs.chmodSync(dest, 0o700);
    expect(fs.readFileSync(path.join(dest, 'f'), 'utf8')).toBe('ok');
  });

  it('an umask that strips the owner\'s read still writes, 0600 and 0400', async () => {
    const before: number = process.umask(0o477);
    try {
      await placedFile_write(file_place('a'), Readable.from([Buffer.from('a')]), { mode: 0o600 });
      await placedFile_write(file_place('b'), Readable.from([Buffer.from('b')]), { mode: 0o400 });
    } finally {
      process.umask(before);
    }
    expect(fs.statSync(path.join(dest, 'a')).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(dest, 'b')).mode & 0o777).toBe(0o400);
  });

  it('a failed source leaves the prior file and no temporary file', async () => {
    fs.writeFileSync(path.join(dest, 'f'), 'prior');
    await expect(placedFile_write(file_place('f'), stream_then((): void => undefined, true), { mode: 0o600 })).rejects.toThrow('the source failed');
    expect(fs.readFileSync(path.join(dest, 'f'), 'utf8')).toBe('prior');
    expect(fs.readdirSync(dest)).toEqual(['f']);
  });

  it('folders are made owner-only through held folders, and a link part is refused', () => {
    placedFolder_make(placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'a/b/c')));
    expect(fs.statSync(path.join(dest, 'a', 'b', 'c')).mode & 0o777).toBe(0o700);
    // Placed while x does not stand; x is a link to outside by the time the folder is made.
    const throughLink: Placing = placed_child(placed_take(operatorFolder_place(dest, false)), 'x');
    fs.symlinkSync(outside, path.join(dest, 'x'));
    expect(() => { placedFolder_make(placed_take(placed_child(placed_take(throughLink), 'y'))); }).toThrow('refused');
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('concurrent writes each land in their own place, and every descriptor is closed after', async () => {
    const before: number = open_count();
    const writes: Promise<unknown>[] = [];
    for (let n: number = 0; n < 60; n++) {
      const placed: PlacedPath = file_place(`f${n}`);
      const cancelled: AbortController = new AbortController();
      if (n % 5 === 0) cancelled.abort();
      writes.push(placedFile_write(placed, Readable.from([Buffer.from(`body ${n}`)]), { mode: 0o600, signal: cancelled.signal }).catch((error: unknown) => error));
    }
    await Promise.all(writes);
    for (let n: number = 0; n < 60; n++) {
      if (n % 5 === 0) expect(fs.existsSync(path.join(dest, `f${n}`))).toBe(false);
      else expect(fs.readFileSync(path.join(dest, `f${n}`), 'utf8')).toBe(`body ${n}`);
    }
    expect(fs.readdirSync(dest).filter((name: string) => name.startsWith('.mise-part-'))).toEqual([]);
    expect(open_count()).toBe(before);
  });
});
