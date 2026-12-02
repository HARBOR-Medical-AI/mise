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
jest.unstable_mockModule('fs', () => ({
  ...realFs,
  default: realFs,
  renameSync: (from: realFs.PathLike, to: realFs.PathLike): void => {
    if (renameFails) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
    realFs.renameSync(from, to);
  },
}));

const { file_writeAtomic } = await import('../src/core/runner.js');

describe('file_writeAtomic', () => {
  let folder: string;

  beforeEach(() => {
    renameFails = false;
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
    const temporary: string = `${file}.${process.pid}.tmp`;
    expect(realFs.readFileSync(temporary, 'utf-8')).toBe('new');
    expect(realFs.statSync(temporary).mode & 0o777).toBe(0o600);
  });

  it('a write that cannot even begin leaves the old file as it was', () => {
    const file: string = path.join(folder, 'state.json');
    realFs.writeFileSync(file, 'old', { mode: 0o600 });
    realFs.mkdirSync(`${file}.${process.pid}.tmp`);
    expect(() => file_writeAtomic(file, 'new')).toThrow();
    expect(realFs.readFileSync(file, 'utf-8')).toBe('old');
  });
});
