/**
 * @file The one atomic writer of the engine's own records (jobs, stratus's
 * kept folders): written whole or not at all, owner-only, its temporary in
 * the same folder and renamed over the name.
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as realFs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** When set, the next rename fails as a full or vanished disk would. */
let renameFails: boolean = false;
/** What the temporary was opened with, the last time. */
let opened: { path: string; flag: unknown; mode: unknown } | null = null;
jest.unstable_mockModule('fs', () => ({
  ...realFs,
  default: realFs,
  writeFileSync: (file: string, data: string, options: { mode?: number; flag?: string }): void => {
    opened = { path: file, flag: options.flag, mode: options.mode };
    realFs.writeFileSync(file, data, options);
  },
  renameSync: (from: realFs.PathLike, to: realFs.PathLike): void => {
    if (renameFails) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
    realFs.renameSync(from, to);
  },
}));

/** The temporaries left in a folder. */
const temporaries_list = (folder: string): string[] => realFs.readdirSync(folder).filter((name: string): boolean => name.endsWith('.tmp'));

const { file_writeAtomic } = await import('../src/core/runner.js');

describe('file_writeAtomic', () => {
  let folder: string;

  beforeEach(() => {
    renameFails = false;
    opened = null;
    folder = realFs.mkdtempSync(path.join(os.tmpdir(), 'brasa-atomic-'));
  });

  afterEach(() => {
    realFs.rmSync(folder, { recursive: true, force: true });
  });

  it('writes the whole text, owner-only, and leaves no temporary', () => {
    const file: string = path.join(folder, 'state.json');
    file_writeAtomic(file, '{"a":1}\n');
    expect(realFs.readFileSync(file, 'utf-8')).toBe('{"a":1}\n');
    expect(realFs.statSync(file).mode & 0o777).toBe(0o600);
    expect(realFs.readdirSync(folder)).toEqual(['state.json']);
    expect(temporaries_list(folder)).toEqual([]);
  });

  it('replaces a record whole', () => {
    const file: string = path.join(folder, 'state.json');
    realFs.writeFileSync(file, 'old', { mode: 0o600 });
    file_writeAtomic(file, 'new');
    expect(realFs.readFileSync(file, 'utf-8')).toBe('new');
  });

  it('a write that fails leaves the old file as it was, and its temporary owner-only', () => {
    const file: string = path.join(folder, 'state.json');
    realFs.writeFileSync(file, 'old', { mode: 0o600 });
    renameFails = true;
    expect(() => file_writeAtomic(file, 'new')).toThrow('EIO');
    expect(realFs.readFileSync(file, 'utf-8')).toBe('old');
    const [temporary] = temporaries_list(folder);
    expect(temporary).toBeDefined();
    expect(realFs.readFileSync(path.join(folder, temporary as string), 'utf-8')).toBe('new');
    expect(realFs.statSync(path.join(folder, temporary as string)).mode & 0o777).toBe(0o600);
  });

  it('makes its temporary new, under a name of its own, owner-only from its making', () => {
    const file: string = path.join(folder, 'state.json');
    file_writeAtomic(file, 'a');
    const first: string | undefined = opened?.path;
    file_writeAtomic(file, 'b');
    expect(opened).toMatchObject({ flag: 'wx', mode: 0o600 });
    expect(opened?.path).not.toBe(first);
    expect(path.dirname(opened?.path ?? '')).toBe(folder);
  });

  it('never writes through a name that stands where its temporary would go', () => {
    const file: string = path.join(folder, 'state.json');
    realFs.writeFileSync(file, 'old', { mode: 0o600 });
    // A link planted under the fixed name the writer once used goes untouched.
    const target: string = path.join(folder, 'elsewhere');
    realFs.writeFileSync(target, 'theirs');
    realFs.symlinkSync(target, `${file}.${process.pid}.tmp`);
    file_writeAtomic(file, 'new');
    expect(realFs.readFileSync(target, 'utf-8')).toBe('theirs');
    expect(realFs.readFileSync(file, 'utf-8')).toBe('new');
  });

  it('a write that cannot even begin leaves the old file as it was', () => {
    const file: string = path.join(folder, 'state.json');
    realFs.writeFileSync(file, 'old', { mode: 0o600 });
    realFs.chmodSync(folder, 0o500);
    try {
      expect(() => file_writeAtomic(file, 'new')).toThrow();
    } finally {
      realFs.chmodSync(folder, 0o700);
    }
    expect(realFs.readFileSync(file, 'utf-8')).toBe('old');
  });
});
