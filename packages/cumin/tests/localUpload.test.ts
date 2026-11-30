/**
 * @file A local walk for an upload places nothing outside its destination.
 *
 * cumin's own walk runs over a machine's files held in memory, read as a
 * disk reads them (a path with `..` in it means the folder it resolves
 * to, and `.` and `..` are the working folder's); the store is the
 * caller's, and records where each file would land.
 */

import * as path from 'path';

import { localPath_upload, type LocalFileStore } from '../src/io/localUpload';
import { errorStack } from '../src/error/errorStack';
import type { IStorageProvider } from '../src/io/io';

/** A machine's files: a folder by its entries, a file by its text. */
const TREE: Record<string, string[] | string> = {
  '/': ['fixture'],
  '/fixture': ['study'],
  '/fixture/study': ['old', 'scan.txt'],
  '/fixture/study/old': [],
  '/fixture/study/scan.txt': 'scan',
  [path.resolve('.')]: ['scan.txt'],
  [path.resolve('..')]: ['scan.txt'],
};

/**
 * The machine's files as a disk answers: every path read resolved.
 *
 * @param tree - The files.
 * @returns The local storage.
 */
function disk_make(tree: Record<string, string[] | string>): IStorageProvider {
  const at = (where: string): string[] | string | undefined => tree[path.posix.resolve(where)];
  return {
    isDirectory: async (where: string): Promise<boolean> => Array.isArray(at(where)),
    readdir: async (where: string): Promise<string[]> => {
      const entries: string[] | string | undefined = at(where);
      return Array.isArray(entries) ? entries : [];
    },
    readBinary: async (where: string): Promise<ArrayBuffer> => new TextEncoder().encode(String(at(where))).buffer as ArrayBuffer,
    join: (left: string, right: string): string => path.posix.join(left, right),
    basename: (where: string): string => path.posix.basename(where),
  } as unknown as IStorageProvider;
}

/** Where each file was handed to the store. */
let landed: string[] = [];

/** The caller's store: records where each file lands. */
const store: LocalFileStore = async (_content: Blob, target: string): Promise<boolean> => {
  landed.push(target);
  return true;
};

beforeEach(() => {
  landed = [];
  errorStack.stack_clear();
});

describe('nothing is placed anywhere but below the destination', () => {
  it.each([['/'], ['/fixture/study/old/..'], ['..'], ['.']])('a folder with no name of its own below the destination (%s, not resolved) is refused, and nothing is stored', async (written: string) => {
    expect(await localPath_upload(disk_make(TREE), written, '/home/ada/inbox', store)).toBe(false);
    expect(landed).toEqual([]);
    expect(errorStack.stack_getAll().map((message: { message: string }) => message.message).join('\n')).toContain(`Not uploaded: ${written} has no name that lands below /home/ada/inbox`);
  });

  it('a folder handed by its path resolved lands under its own name', async () => {
    expect(await localPath_upload(disk_make(TREE), '/fixture/study', '/home/ada/inbox', store)).toBe(true);
    expect(landed).toEqual(['/home/ada/inbox/study/scan.txt']);
  });

  it('a folder written through a link is read where it was listed: each child joined to the path as written, never folded', async () => {
    const spelled: Record<string, string> = { '/fixture/link/../scan.txt': 'where the link leads' };
    const disk: IStorageProvider = {
      isDirectory: async (where: string): Promise<boolean> => where === '/fixture/link/..',
      readdir: async (): Promise<string[]> => ['scan.txt'],
      readBinary: async (where: string): Promise<ArrayBuffer | null> => (where in spelled ? new TextEncoder().encode(spelled[where]).buffer as ArrayBuffer : null),
      join: (left: string, right: string): string => path.posix.join(left, right),
      basename: (where: string): string => path.posix.basename(where),
    } as unknown as IStorageProvider;
    const read: string[] = [];
    const reading: LocalFileStore = async (content: Blob, target: string): Promise<boolean> => {
      read.push(`${target} ${await content.text()}`);
      return true;
    };
    expect(await localPath_upload(disk, '/fixture/link/..', '/home/ada/inbox', reading, 'fixture')).toBe(true);
    expect(read).toEqual(['/home/ada/inbox/fixture/scan.txt where the link leads']);
  });

  it('an entry named .. or holding a slash is refused, and its siblings are stored', async () => {
    const odd: Record<string, string[] | string> = { '/fixture/study': ['..', 'a/b', 'scan.txt'], '/fixture/study/scan.txt': 'scan' };
    expect(await localPath_upload(disk_make(odd), '/fixture/study', '/home/ada/inbox', store)).toBe(false);
    expect(landed).toEqual(['/home/ada/inbox/study/scan.txt']);
  });
});
