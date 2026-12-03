/**
 * @file A local walk for an upload over files that cannot all be read: a
 * file with no content, a store that refuses, a folder that cannot be
 * listed. Each is said, and none stops its siblings.
 */

import * as path from 'path';

import { localPath_upload, type LocalFileStore } from '../src/io/localUpload';
import { errorStack } from '../src/error/errorStack';
import type { IStorageProvider } from '../src/io/io';

/** A machine's files: a folder by its entries, a file by its text; null is a file with no content. */
const TREE: Record<string, string[] | string | null> = {
  '/study': ['empty.bin', 'scan.txt', 'refused.txt', 'locked'],
  '/study/empty.bin': null,
  '/study/scan.txt': 'scan',
  '/study/refused.txt': 'no',
  '/study/locked': [],
};

/** The machine's files as a disk answers; `/study/locked` cannot be listed. */
const disk: IStorageProvider = {
  isDirectory: async (where: string): Promise<boolean> => Array.isArray(TREE[where]),
  readdir: async (where: string): Promise<string[]> => {
    if (where === '/study/locked') throw new Error('EACCES');
    const entries: string[] | string | null | undefined = TREE[where];
    return Array.isArray(entries) ? entries : [];
  },
  readBinary: async (where: string): Promise<ArrayBuffer | null> => {
    const text: string[] | string | null | undefined = TREE[where];
    return typeof text === 'string' ? new TextEncoder().encode(text).buffer as ArrayBuffer : null;
  },
  join: (left: string, right: string): string => path.posix.join(left, right),
  basename: (where: string): string => path.posix.basename(where),
} as unknown as IStorageProvider;

/** Where each file was handed to the store. */
let landed: string[] = [];

/** The caller's store: refuses `refused.txt`, takes the rest. */
const store: LocalFileStore = async (_content: Blob, target: string): Promise<boolean> => {
  landed.push(target);
  return !target.endsWith('refused.txt');
};

beforeEach(() => {
  landed = [];
  errorStack.stack_clear();
});

describe('a walk over files that cannot all be read', () => {
  it('says each file it could not read and each folder it could not list, and stores the rest', async () => {
    expect(await localPath_upload(disk, '/study', '/home/ada', store)).toBe(false);
    expect(landed).toEqual(['/home/ada/study/scan.txt', '/home/ada/study/refused.txt']);
    const said: string[] = [];
    for (let popped = errorStack.stack_pop(); popped !== undefined; popped = errorStack.stack_pop()) said.unshift(popped.message);
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('Failed to read local file: /study/empty.bin');
    expect(said[1]).toContain('Recursive upload failed for /study/locked: EACCES');
  });

  it('a single file with no content is not stored, and is said', async () => {
    expect(await localPath_upload(disk, '/study/empty.bin', '/home/ada/x.bin', store)).toBe(false);
    expect(landed).toEqual([]);
    expect(errorStack.stack_pop()?.message).toContain('Failed to read local file: /study/empty.bin');
  });
});
