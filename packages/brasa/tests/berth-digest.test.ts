/**
 * @file berth's hash of one outgoing file: a file whose open descriptor
 * cannot be stat'ed (an I/O error) is a file that cannot be read, never an
 * error that escapes the read.
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The real fs module, behind the double. */
const realFs: typeof import('node:fs') = createRequire(import.meta.url)('node:fs') as typeof import('node:fs');

/** Whether fstat answers an I/O error. */
const fstatFault: { on: boolean } = { on: false };

jest.unstable_mockModule('node:fs', () => ({
  ...realFs,
  default: realFs,
  fstatSync: (...args: Parameters<typeof realFs.fstatSync>): ReturnType<typeof realFs.fstatSync> => {
    if (fstatFault.on) throw Object.assign(new Error('EIO: i/o error, fstat'), { code: 'EIO' });
    return realFs.fstatSync(...args);
  },
}));

const { fileDigest_read } = await import('../src/builtins/berth/berthClose.js');

let root: string;

beforeEach(() => {
  fstatFault.on = false;
  root = mkdtempSync(join(tmpdir(), 'berth-digest-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('fileDigest_read', () => {
  it('hashes a regular file', async () => {
    writeFileSync(join(root, 'notes.md'), 'notes');
    expect(await fileDigest_read(Buffer.from(join(root, 'notes.md')))).toEqual({ size: 5, sha256: createHash('sha256').update('notes').digest('hex') });
  });

  it('counts a file whose open descriptor cannot be stat\'ed (EIO) as unreadable, never throwing', async () => {
    writeFileSync(join(root, 'scan.nii'), 'SCAN');
    fstatFault.on = true;
    expect(await fileDigest_read(Buffer.from(join(root, 'scan.nii')))).toBeNull();
  });
});
