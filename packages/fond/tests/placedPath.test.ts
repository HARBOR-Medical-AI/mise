/**
 * @file Places for what arrives, and the one writer: names stay under the operator's folder, links and swapped
 * folders are refused, nothing outside is opened for writing, a cancel leaves the prior file, files are owner-only.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import { namePart_judge } from '../src/hostPlace.js';
import { aclListing_inheritableAllow, localPath_kind, placed_isOwn, operatorFile_place, operatorFolder_place, placedCapabilities_set, placedFile_write, placedFolder_make, placed_child, placed_parent, type PlacedPath, type Placing } from '../src/placedPath.js';
import { UnconfirmedPublication, publication_isUnconfirmed } from '../src/publication.js';
import * as fondIndex from '../src/index.js';

/** The temporary folder each test works in (its own), from the test runner's TMPDIR. */
let top: string;
/** The operator's destination inside it. */
let dest: string;

beforeEach(() => {
  top = mkdtempSync(path.join(process.env['TMPDIR'] ?? '/tmp', 'fond-placed-'));
  dest = path.join(top, 'dest');
  mkdirSync(dest);
});

afterEach(() => {
  rmSync(top, { recursive: true, force: true });
});

/** The token of a placing that must have succeeded. */
function placed_take(placing: Placing): PlacedPath {
  if (!placing.ok) throw new Error(placing.reason);
  return placing.placed;
}

/** A stream of one text. */
function text_stream(text: string): Readable {
  return Readable.from([Buffer.from(text)]);
}

/** Leftover temporary files in a folder. */
function parts_left(folder: string): string[] {
  return readdirSync(folder).filter((name: string): boolean => name.startsWith('.mise-part-'));
}

describe('names that arrive', () => {
  it('land under the operator\'s folder; climbing, absolute, empty and reserved names are refused', () => {
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    expect(placed_take(placed_child(root, 'anat/t1.nii')).place).toBe(path.join(dest, 'anat/t1.nii'));
    for (const name of ['../x', 'a/../../x', '', 'a//b', '.', '.mise-part-0123']) {
      expect(placed_child(root, name).ok).toBe(false);
    }
  });

  it('each refusal of a name says why, in the order the name is judged', () => {
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    const reason = (name: string): string => {
      const placing: Placing = placed_child(root, name);
      return placing.ok ? `placed ${placing.placed.place}` : placing.reason;
    };
    expect(reason('')).toBe('refused: an empty name');
    expect(reason('/etc/passwd')).toBe('refused: "/etc/passwd" is an absolute path, not a name');
    expect(reason('a/../x')).toBe(`refused: "a/../x" ${namePart_judge('..', process.platform) ?? ''}`);
    expect(reason('a/.mise-part-0123')).toBe('refused: "a/.mise-part-0123": a name this machine keeps for its own unfinished files');
    // A `\\` is part of a name on POSIX, and a folder on Windows.
    expect(reason('a\\b')).toBe(`placed ${path.join(dest, 'a\\b')}`);
    const restore: () => void = placedCapabilities_set({ platform: 'win32' });
    try {
      expect(reason('a\\b')).toBe('refused: "a\\\\b" has a \\, which this machine reads as a folder');
    } finally {
      restore();
    }
    // What stands of the way: folders of their own; the last part anything; a missing part ends the look.
    writeFileSync(path.join(dest, 'file'), 'x');
    expect(reason('file/x')).toBe(`refused: "file/x" passes through ${JSON.stringify(path.join(dest, 'file'))}, which is not a folder of its own`);
    expect(reason('file')).toBe(`placed ${path.join(dest, 'file')}`);
    mkdirSync(path.join(dest, 'real'));
    symlinkSync(path.join(dest, 'real'), path.join(dest, 'alias'));
    expect(reason('alias')).toBe(`placed ${path.join(dest, 'alias')}`);
    expect(reason('alias/x')).toContain('which is not a folder of its own');
    expect(reason('gone/file/x')).toBe(`placed ${path.join(dest, 'gone/file/x')}`);
    if (process.getuid?.() === 0) return;
    mkdirSync(path.join(dest, 'shut'));
    chmodSync(path.join(dest, 'shut'), 0o000);
    try {
      expect(reason('shut/x')).toBe('refused: "shut/x" passes through a place that could not be looked at (EACCES)');
    } finally {
      chmodSync(path.join(dest, 'shut'), 0o700);
    }
  });

  it('an ordinary colon is a name on POSIX; Windows device names, streams and trailing dots are not names there', () => {
    expect(namePart_judge('T:map.nii', 'linux')).toBeNull();
    for (const part of ['CON', 'nul.txt', 'a:stream', 'x.', 'x ']) expect(namePart_judge(part, 'win32')).not.toBeNull();
  });

  it('a link standing on the way inside the destination is refused when the name is placed', () => {
    mkdirSync(path.join(top, 'outside'));
    symlinkSync(path.join(top, 'outside'), path.join(dest, 'feed'));
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    expect(placed_child(root, 'feed/pwn').ok).toBe(false);
  });

  it('a missing destination is anchored at its nearest existing folder: nothing is made until it is written', async () => {
    const made: PlacedPath = placed_take(operatorFolder_place(path.join(top, 'new/deeper'), true));
    expect(existsSync(path.join(top, 'new'))).toBe(false);
    placedFolder_make(made);
    expect(statSync(made.place).isDirectory()).toBe(true);
    const file: PlacedPath = placed_take(operatorFile_place(path.join(top, 'other/notes.txt')));
    expect(file.place).toBe(path.join(top, 'other/notes.txt'));
    expect(existsSync(path.join(top, 'other'))).toBe(false);
    const folder: PlacedPath | null = placed_parent(file);
    if (folder !== null) placedFolder_make(folder);
    await placedFile_write(file, text_stream('n'), { mode: 0o600 });
    expect(readFileSync(path.join(top, 'other/notes.txt'), 'utf8')).toBe('n');
  });
});

describe('the writer', () => {
  it('writes only through a place fond made: a lookalike or a copy is refused', async () => {
    const real: PlacedPath = placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'f'));
    await expect(placedFile_write({ place: path.join(top, 'escaped') }, text_stream('x'), { mode: 0o600 })).rejects.toThrow('not a place fond made');
    await expect(placedFile_write({ ...real }, text_stream('x'), { mode: 0o600 })).rejects.toThrow('not a place fond made');
    expect(() => { Object.assign(real, { place: '/' }); }).toThrow();
    expect(existsSync(path.join(top, 'escaped'))).toBe(false);
  });

  it('writes owner-only (0600, or 0400 read-only), replacing a wider file narrower, and leaves no temporary file', async () => {
    writeFileSync(path.join(dest, 'wide'), 'old');
    chmodSync(path.join(dest, 'wide'), 0o644);
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    expect(await placedFile_write(placed_take(placed_child(root, 'wide')), text_stream('new'), { mode: 0o600 })).toBe(3);
    expect(readFileSync(path.join(dest, 'wide'), 'utf8')).toBe('new');
    expect(statSync(path.join(dest, 'wide')).mode & 0o777).toBe(0o600);
    await placedFile_write(placed_take(placed_child(root, 'kept')), text_stream('k'), { mode: 0o400 });
    expect(statSync(path.join(dest, 'kept')).mode & 0o777).toBe(0o400);
    expect(parts_left(dest)).toEqual([]);
  });

  it('a link at the name is replaced, never followed: the file it points at is untouched', async () => {
    writeFileSync(path.join(top, 'secret'), 'ORIGINAL');
    symlinkSync(path.join(top, 'secret'), path.join(dest, 'f'));
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    await placedFile_write(placed_take(placed_child(root, 'f')), text_stream('new'), { mode: 0o600 });
    expect(readFileSync(path.join(top, 'secret'), 'utf8')).toBe('ORIGINAL');
    expect(readFileSync(path.join(dest, 'f'), 'utf8')).toBe('new');
  });

  it('a hard link at the name is replaced: the file it shares stays as it was', async () => {
    writeFileSync(path.join(top, 'secret'), 'ORIGINAL');
    linkSync(path.join(top, 'secret'), path.join(dest, 'f'));
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    await placedFile_write(placed_take(placed_child(root, 'f')), text_stream('new'), { mode: 0o600 });
    expect(readFileSync(path.join(top, 'secret'), 'utf8')).toBe('ORIGINAL');
  });

  it('a folder swapped for a link after it was placed is refused; the outside file is untouched', async () => {
    mkdirSync(path.join(dest, 'sub'));
    mkdirSync(path.join(top, 'outside'));
    writeFileSync(path.join(top, 'outside/f'), 'ORIGINAL');
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    const placed: PlacedPath = placed_take(placed_child(root, 'sub/f'));
    rmSync(path.join(dest, 'sub'), { recursive: true });
    symlinkSync(path.join(top, 'outside'), path.join(dest, 'sub'));
    await expect(placedFile_write(placed, text_stream('PWNED'), { mode: 0o600 })).rejects.toThrow('refused');
    expect(readFileSync(path.join(top, 'outside/f'), 'utf8')).toBe('ORIGINAL');
    expect(parts_left(path.join(top, 'outside'))).toEqual([]);
  });

  it('the destination moved away with a link left at its old name is refused', async () => {
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    const placed: PlacedPath = placed_take(placed_child(root, 'f'));
    renameSync(dest, path.join(top, 'elsewhere'));
    symlinkSync(path.join(top, 'elsewhere'), dest);
    await expect(placedFile_write(placed, text_stream('x'), { mode: 0o600 })).rejects.toThrow('no longer the folder it was');
    expect(existsSync(path.join(top, 'elsewhere/f'))).toBe(false);
  });

  it('a folder, a special file, or a file this account may not write at the name is refused', async () => {
    mkdirSync(path.join(dest, 'dir'));
    writeFileSync(path.join(dest, 'locked'), 'old');
    chmodSync(path.join(dest, 'locked'), 0o444);
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    await expect(placedFile_write(placed_take(placed_child(root, 'dir')), text_stream('x'), { mode: 0o600 })).rejects.toThrow('not a plain file');
    await expect(placedFile_write(placed_take(placed_child(root, 'locked')), text_stream('x'), { mode: 0o600 })).rejects.toThrow('may not be written');
    if (spawnSync('mkfifo', [path.join(dest, 'fifo')]).status === 0) {
      await expect(placedFile_write(placed_take(placed_child(root, 'fifo')), text_stream('x'), { mode: 0o600 })).rejects.toThrow('not a plain file');
    }
    expect(readFileSync(path.join(dest, 'locked'), 'utf8')).toBe('old');
  });

  it('a cancel or a failed stream before publication leaves the prior file and no temporary file', async () => {
    writeFileSync(path.join(dest, 'f'), 'PRIOR');
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    const gone: AbortController = new AbortController();
    const slow: PassThrough = new PassThrough();
    const writing: Promise<number> = placedFile_write(placed_take(placed_child(root, 'f')), slow, { mode: 0o600, signal: gone.signal });
    slow.write('partial');
    setTimeout(() => { gone.abort(); }, 10);
    await expect(writing).rejects.toThrow();
    const failing: PassThrough = new PassThrough();
    const failed: Promise<number> = placedFile_write(placed_take(placed_child(root, 'f')), failing, { mode: 0o600 });
    setTimeout(() => { failing.destroy(new Error('the connection dropped')); }, 10);
    await expect(failed).rejects.toThrow('the connection dropped');
    expect(readFileSync(path.join(dest, 'f'), 'utf8')).toBe('PRIOR');
    expect(parts_left(dest)).toEqual([]);
  });

  it('is refused where the platform cannot refuse a link, and where a folder would give the file inherited access', async () => {
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    const restore: () => void = placedCapabilities_set({ noFollow: false });
    await expect(placedFile_write(placed_take(placed_child(root, 'a')), text_stream('x'), { mode: 0o600 })).rejects.toThrow('cannot refuse a link');
    restore();
    const restoreAcl: () => void = placedCapabilities_set({ inheritableAllow_read: (): boolean => true });
    await expect(placedFile_write(placed_take(placed_child(root, 'b')), text_stream('x'), { mode: 0o600 })).rejects.toThrow('inherited ACL');
    restoreAcl();
    expect(readdirSync(dest)).toEqual([]);
  });

  it('a Linux default ACL granting another user gives that user no effective access to a written file', async () => {
    if (process.platform !== 'linux' || spawnSync('setfacl', ['-m', 'd:u:65534:rwx', dest]).status !== 0) {
      // setfacl absent, or the filesystem has no ACLs: nothing to prove here (said, not hidden).
      console.warn('placedPath: default-ACL case skipped (no setfacl or no ACL support here)');
      return;
    }
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    await placedFile_write(placed_take(placed_child(root, 'f')), text_stream('x'), { mode: 0o600 });
    const acl: string = spawnSync('getfacl', ['-cn', path.join(dest, 'f')], { encoding: 'utf8' }).stdout;
    expect(acl).toMatch(/mask::---/);
  });
});

describe('the writer\'s commit point and mode', () => {
  it('a cancel that lands after the bytes but before the rename publishes nothing: the prior file stays', async () => {
    writeFileSync(path.join(dest, 'f'), 'PRIOR');
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    const gone: AbortController = new AbortController();
    // The whole stream arrives, then the cancel, before the writer reaches the rename.
    const source: Readable = new Readable({ read(): void { this.push(Buffer.from('NEW')); this.push(null); gone.abort(); } });
    await expect(placedFile_write(placed_take(placed_child(root, 'f')), source, { mode: 0o600, signal: gone.signal })).rejects.toThrow('cancelled');
    expect(readFileSync(path.join(dest, 'f'), 'utf8')).toBe('PRIOR');
    expect(parts_left(dest)).toEqual([]);
  });

  it('writes only 0600 or 0400: any other mode a caller passes is refused before anything is written', async () => {
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    await expect(placedFile_write(placed_take(placed_child(root, 'f')), text_stream('x'), { mode: 0o4777 as 0o600 })).rejects.toThrow('0600 or 0400 only');
    expect(readdirSync(dest)).toEqual([]);
  });

  it('reads macOS ACL listings: an inheritable allow entry counts, a deny or a plain allow does not', () => {
    const listing = (ace: string): string => `drwx------+ 3 me  staff  96 Nov 28 10:00 /Users/me/out\n ${ace}\n`;
    expect(aclListing_inheritableAllow(listing('0: user:bob allow read,file_inherit'))).toBe(true);
    expect(aclListing_inheritableAllow(listing('0: group:staff allow list,add_file,directory_inherit'))).toBe(true);
    expect(aclListing_inheritableAllow(listing('0: group:everyone deny delete'))).toBe(false);
    expect(aclListing_inheritableAllow(listing('0: user:bob allow read'))).toBe(false);
    expect(aclListing_inheritableAllow('drwx------  3 me  staff  96 Nov 28 10:00 /Users/me/out\n')).toBe(false);
  });

  it('on macOS, a folder with an inheritable read grant refuses the write (native, macOS only)', async () => {
    if (process.platform !== 'darwin') {
      console.warn('placedPath: native macOS ACL case skipped (this host is not macOS)');
      return;
    }
    expect(spawnSync('chmod', ['+a', 'user:nobody allow read,file_inherit', dest]).status).toBe(0);
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    await expect(placedFile_write(placed_take(placed_child(root, 'f')), text_stream('x'), { mode: 0o600 })).rejects.toThrow('inherited ACL');
  });

  it('keeps its capabilities seam off the package\'s public index', () => {
    expect(Object.keys(fondIndex)).not.toContain('placedCapabilities_set');
    expect(Object.keys(fondIndex)).toContain('placedFile_write');
  });
});

describe('a `\\` in a name', () => {
  it('is part of the name on POSIX, and refused on Windows', () => {
    if (process.platform === 'win32') return;
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    expect(placed_take(placed_child(root, 'June\\report.csv')).place).toBe(path.join(dest, 'June\\report.csv'));
    const restore: () => void = placedCapabilities_set({ platform: 'win32' });
    try {
      expect(placed_child(root, 'June\\report.csv').ok).toBe(false);
    } finally {
      restore();
    }
  });
});

describe('what a writer says, and what a place is', () => {
  it('an unconfirmed publication is known by its class, never by a code another error carries', () => {
    const unconfirmed: UnconfirmedPublication = new UnconfirmedPublication('publication unconfirmed');
    expect(publication_isUnconfirmed(unconfirmed)).toBe(true);
    expect(unconfirmed.code).toBe('PUBLICATION_UNCONFIRMED');
    expect(publication_isUnconfirmed(Object.assign(new Error('x'), { code: 'PUBLICATION_UNCONFIRMED' }))).toBe(false);
    expect(publication_isUnconfirmed('PUBLICATION_UNCONFIRMED')).toBe(false);
  });

  it('a token is fond\'s own only when fond made it', () => {
    const real: PlacedPath = placed_take(operatorFolder_place(dest, false));
    expect(placed_isOwn(real)).toBe(true);
    expect(placed_isOwn({ ...real })).toBe(false);
    expect(placed_isOwn(null)).toBe(false);
    expect(placed_isOwn('x')).toBe(false);
  });

  it('a local path is a file, a folder, something else, or nothing', () => {
    writeFileSync(path.join(dest, 'f'), 'x');
    expect(localPath_kind(path.join(dest, 'f'))).toBe('file');
    expect(localPath_kind(dest)).toBe('folder');
    expect(localPath_kind('/dev/null')).toBe('other');
    expect(localPath_kind(path.join(dest, 'missing'))).toBeNull();
  });
});

describe('places that went away', () => {
  it('a destination removed after placing: refused, nothing written', async () => {
    const placed: PlacedPath = placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'f'));
    rmSync(dest, { recursive: true, force: true });
    await expect(placedFile_write(placed, text_stream('x'), { mode: 0o600 })).rejects.toThrow('could not be looked at');
    expect(existsSync(dest)).toBe(false);
  });

  it('a folder removed after placing: refused, nothing written', async () => {
    mkdirSync(path.join(dest, 'sub'));
    const placed: PlacedPath = placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'sub/f'));
    rmSync(path.join(dest, 'sub'), { recursive: true, force: true });
    await expect(placedFile_write(placed, text_stream('x'), { mode: 0o600 })).rejects.toThrow('could not be looked at');
    expect(readdirSync(dest)).toEqual([]);
  });

  it('a folder that cannot be looked into: a child through it is refused', () => {
    if (process.getuid?.() === 0) return;
    mkdirSync(path.join(dest, 'locked'));
    chmodSync(path.join(dest, 'locked'), 0o000);
    try {
      const placing: Placing = placed_child(placed_take(operatorFolder_place(dest, false)), 'locked/x');
      expect(placing.ok).toBe(false);
      expect(placing.ok ? '' : placing.reason).toContain('could not be looked at');
    } finally {
      chmodSync(path.join(dest, 'locked'), 0o700);
    }
  });

  it('an operator folder that is not a folder, or cannot be looked at, is refused', () => {
    writeFileSync(path.join(dest, 'plain'), 'x');
    expect(operatorFolder_place(path.join(dest, 'plain'), false).ok).toBe(false);
  });
});

describe('a temporary file someone else touched', () => {
  /** A stream that, once a chunk is written, does something to the writer's temporary file, then fails. */
  function stream_meddling(meddle: (temporary: string) => void): PassThrough {
    const stream: PassThrough = new PassThrough();
    stream.write('first');
    setTimeout((): void => {
      const [temporary] = parts_left(dest);
      if (temporary !== undefined) meddle(path.join(dest, temporary));
      stream.destroy(new Error('the source failed'));
    }, 50);
    return stream;
  }

  it('gone already: the failure is said as it was, nothing left', async () => {
    const placed: PlacedPath = placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'f'));
    await expect(placedFile_write(placed, stream_meddling((temporary: string): void => { rmSync(temporary); }), { mode: 0o600 })).rejects.toThrow(/^the source failed$/);
    expect(readdirSync(dest)).toEqual([]);
  });

  it('replaced by another file: left as it is, and said', async () => {
    const placed: PlacedPath = placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'f'));
    const meddle = (temporary: string): void => {
      renameSync(temporary, path.join(top, 'moved'));
      writeFileSync(temporary, 'someone else');
    };
    await expect(placedFile_write(placed, stream_meddling(meddle), { mode: 0o600 })).rejects.toThrow('could not be confirmed as this write\'s');
    expect(parts_left(dest)).toHaveLength(1);
    expect(existsSync(path.join(dest, 'f'))).toBe(false);
  });
});

describe('folders', () => {
  it('are made owner-only part by part, and a part that turns out to be a link is refused', () => {
    const root: PlacedPath = placed_take(operatorFolder_place(dest, false));
    placedFolder_make(placed_take(placed_child(root, 'a/b')));
    expect(statSync(path.join(dest, 'a/b')).mode & 0o777).toBe(0o700);
    mkdirSync(path.join(top, 'outside'));
    const placed: PlacedPath = placed_take(placed_child(root, 'c/d'));
    symlinkSync(path.join(top, 'outside'), path.join(dest, 'c'));
    expect(() => { placedFolder_make(placed); }).toThrow('refused');
    expect(existsSync(path.join(top, 'outside/d'))).toBe(false);
  });
});
