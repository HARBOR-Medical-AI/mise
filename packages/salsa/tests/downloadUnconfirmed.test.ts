/**
 * @file A publication fond could not confirm is final: never written a second time, counted failed, and said.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

jest.mock('../src/files/fileLookup', () => ({ fileIds_memoRun: (operation: () => Promise<unknown>) => operation() }));
jest.mock('../src/files/index', () => ({ fileContent_getBinaryStream: jest.fn(), files_path_isDirectory: jest.fn() }));
jest.mock('../src/files/listing', () => ({ files_listRecursiveChecked: jest.fn() }));
jest.mock('@fnndsc/fond', () => {
  const actual = jest.requireActual('@fnndsc/fond');
  return {
    ...actual,
    placedFile_write: jest.fn(async () => {
      const error: Error & { code?: string } = new Error('publication unconfirmed: the name holds another file; it was left as it is');
      error.code = actual.PUBLICATION_UNCONFIRMED;
      throw error;
    }),
  };
});

import { placedFile_write } from '@fnndsc/fond';
import { download_many } from '../src/files/download';
import { fileContent_getBinaryStream, files_path_isDirectory } from '../src/files/index';

it('is written once, counted failed, and said; never retried', async () => {
  const top: string = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'salsa-unconfirmed-'));
  try {
    (files_path_isDirectory as jest.Mock).mockResolvedValue(false);
    (fileContent_getBinaryStream as jest.Mock).mockImplementation(async () => ({ ok: true, value: { stream: Readable.from([Buffer.from('x')]), size: 1 } }));
    const notices: string[] = [];
    const summary = await download_many(['/cube/a.dcm'], top, { force: true, onNotice: (message: string) => { notices.push(message); } });
    expect(placedFile_write).toHaveBeenCalledTimes(1);
    expect(fileContent_getBinaryStream).toHaveBeenCalledTimes(1);
    expect([summary.transferredCount, summary.failedCount]).toEqual([0, 1]);
    expect(notices.some((note: string) => note.includes('publication unconfirmed'))).toBe(true);
  } finally {
    await fs.promises.rm(top, { recursive: true, force: true });
  }
});
