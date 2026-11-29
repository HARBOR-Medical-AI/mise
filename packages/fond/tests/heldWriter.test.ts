/**
 * @file The writer through held folders (Linux, a real procfs): swaps, moves, FIFOs, odd permissions, and the
 * descriptors it leaves behind, on the real filesystem.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';

/** One-shot hook after the writer's rename. */
const mockHooks: { afterRename?: (to: string) => void } = {};

jest.mock('node:fs', () => {
  const real: typeof import('node:fs') = jest.requireActual('node:fs');
  return {
    ...real,
    renameSync: (from: import('node:fs').PathLike, to: import('node:fs').PathLike): void => {
      real.renameSync(from, to);
      const after: ((to: string) => void) | undefined = mockHooks.afterRename;
      delete mockHooks.afterRename;
      after?.(String(to));
    },
  };
});

import { heldFolders_available } from '../src/heldWriter.js';
import { operatorFolder_place, placedFile_write, placedFolder_make, placed_child, type PlacedPath, type Placing } from '../src/placedPath.js';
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
  delete mockHooks.afterRename;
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

maybe('held folders', () => {
  it('are what this Linux uses', () => {
    expect(held).toBe(true);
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
    const open_count = (): number => fs.readdirSync('/proc/self/fd').length;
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
