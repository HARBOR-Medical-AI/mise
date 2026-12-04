/**
 * @file ChrisIO.file_downloadStream's reading of CUBE's answer (size,
 * stream watch, filename), and file_upload's reading of what CUBE stored:
 * the name it answers with, and each way a rename back can go. The
 * connection is mocked at the client boundary and the upload request at
 * the adapter seam.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));
jest.mock('../src/chrisapi/adapter', () => ({
  ...jest.requireActual('../src/chrisapi/adapter'),
  client_userFileUpload: jest.fn(),
  // The file's own answer is what these read; the guarded lookup and read of its bytes are fileGuard.test.ts's.
  fileById_read: async (client: { getUserFile: (id: number) => Promise<unknown> }, collection: string, id: number): Promise<unknown> =>
    collection === 'userfiles' ? client.getUserFile(id) : null,
}));

import { PassThrough } from 'node:stream';

import { chrisConnection } from '../src/connect/chrisConnection';
import { client_userFileUpload } from '../src/chrisapi/adapter';
import { ChrisIO } from '../src/io/chrisIO';
import { errorStack } from '../src/error/errorStack';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;
const mockUpload: jest.Mock = client_userFileUpload as unknown as jest.Mock;

let pushSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  pushSpy = jest.spyOn(errorStack, 'stack_push').mockImplementation(() => undefined);
});
afterEach(() => { pushSpy.mockRestore(); });

/** A client whose one user file answers a stream request with the given response. */
function streamClient_make(response: unknown, data: unknown = { fname: 'home/chris/a.txt' }): object {
  return { getUserFile: jest.fn(async () => ({ data, getFileStream: jest.fn(async () => response) })) };
}

describe('file_downloadStream reads the answer', () => {
  it('takes the size from a capitalised header, and none from a number or no header', async () => {
    mockClientGet.mockResolvedValue(streamClient_make({ data: 'S', headers: { 'Content-Length': '7' } }));
    expect(await new ChrisIO().file_downloadStream(1)).toEqual({ ok: true, value: { stream: 'S', size: 7, filename: 'home/chris/a.txt' } });
    mockClientGet.mockResolvedValue(streamClient_make({ data: 'S', headers: { 'content-length': 7 } }));
    expect(await new ChrisIO().file_downloadStream(1)).toEqual({ ok: true, value: { stream: 'S', size: undefined, filename: 'home/chris/a.txt' } });
    mockClientGet.mockResolvedValue(streamClient_make({ data: 'S' }));
    expect(await new ChrisIO().file_downloadStream(1)).toEqual({ ok: true, value: { stream: 'S', size: undefined, filename: 'home/chris/a.txt' } });
  });

  it('gives no size for a header that is not a number, and no filename for one that is not text', async () => {
    mockClientGet.mockResolvedValue(streamClient_make({ data: 'S', headers: { 'content-length': 'many' } }, { fname: 9 }));
    expect(await new ChrisIO().file_downloadStream(1)).toEqual({ ok: true, value: { stream: 'S', size: undefined, filename: undefined } });
    // The guard always hands on an object of fields, empty when CUBE named none.
    mockClientGet.mockResolvedValue(streamClient_make({ data: 'S' }, {}));
    expect(await new ChrisIO().file_downloadStream(1)).toEqual({ ok: true, value: { stream: 'S', size: undefined, filename: undefined } });
  });

  it('watches a body that pipes, and hands any other body through as it is', async () => {
    const body: PassThrough = new PassThrough();
    mockClientGet.mockResolvedValue(streamClient_make({ data: body, headers: {} }));
    const piped = await new ChrisIO().file_downloadStream(1);
    expect(piped.ok && piped.value.stream).not.toBe(body);
    expect(piped.ok && typeof (piped.value.stream as PassThrough).pipe).toBe('function');
    body.end();
    (piped.ok ? (piped.value.stream as PassThrough) : body).resume();
    for (const other of [null, { pipe: 'no' }, 5]) {
      mockClientGet.mockResolvedValue(streamClient_make({ data: other }));
      const handed = await new ChrisIO().file_downloadStream(1);
      expect(handed.ok && handed.value.stream).toBe(other);
    }
  });

  it('says a failure that is not an Error', async () => {
    mockClientGet.mockResolvedValue({ getUserFile: jest.fn(async () => ({ getFileStream: jest.fn(async () => { throw 'reset'; }) })) });
    expect((await new ChrisIO().file_downloadStream(1)).ok).toBe(false);
    expect(pushSpy.mock.calls).toEqual([['error', 'Download stream failed for file 1: reset']]);
  });
});

/** A connected client as the upload uses it, with what a rename back reads. */
function uploadClient_make(extra: Record<string, unknown>): object {
  return { url: 'https://cube/api/v1/', auth: { token: 'T' }, getUserFiles: jest.fn(async () => ({ getItems: () => [] })), ...extra };
}

describe('file_upload reads what CUBE stored', () => {
  it('leaves alone an answer with no name, or one that is the wanted path with a leading slash', async () => {
    const getUserFile: jest.Mock = jest.fn();
    mockClientGet.mockResolvedValue(uploadClient_make({ getUserFile }));
    mockUpload.mockResolvedValueOnce({ id: 1, fname: 3 });
    expect(await new ChrisIO().file_upload(new Blob(['x']), 'up', 'a.txt')).toBe(true);
    mockUpload.mockResolvedValueOnce({ id: 1, fname: '/up/a.txt' });
    expect(await new ChrisIO().file_upload(new Blob(['x']), '/up/', 'a.txt')).toBe(true);
    expect(mockUpload.mock.calls.map((call: unknown[]) => (call[1] as { uploadPath: string }).uploadPath)).toEqual(['up/a.txt', 'up/a.txt']);
    expect(getUserFile).not.toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it('renames back a suffixed name given with a leading slash', async () => {
    const put: jest.Mock = jest.fn(async () => ({}));
    const getUserFile: jest.Mock = jest.fn(async () => ({ put }));
    mockClientGet.mockResolvedValue(uploadClient_make({ getUserFile }));
    mockUpload.mockResolvedValueOnce({ id: 8, fname: '/up/a_X.txt' });
    expect(await new ChrisIO().file_upload(new Blob(['x']), 'up', 'a.txt')).toBe(true);
    expect(getUserFile).toHaveBeenCalledWith(8);
    expect(put).toHaveBeenCalledWith({ upload_path: 'up/a.txt' });
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it('keeps the upload when CUBE named no file to rename, or the rename fails with a non-Error', async () => {
    const getUserFile: jest.Mock = jest.fn(async () => ({ put: jest.fn(async () => { throw 'locked'; }) }));
    mockClientGet.mockResolvedValue(uploadClient_make({ getUserFile }));
    mockUpload.mockResolvedValueOnce({ id: 'eight', fname: 'up/a_X.txt' });
    expect(await new ChrisIO().file_upload(new Blob(['x']), 'up', 'a.txt')).toBe(true);
    mockUpload.mockResolvedValueOnce({ id: 8, fname: 'up/a_Y.txt' });
    expect(await new ChrisIO().file_upload(new Blob(['x']), 'up', 'a.txt')).toBe(true);
    expect(getUserFile.mock.calls).toEqual([[8]]);
    expect(pushSpy.mock.calls).toEqual([
      ['warning', 'Uploaded as \'up/a_X.txt\' — rename to \'up/a.txt\' failed: CUBE did not name the uploaded file'],
      ['warning', 'Uploaded as \'up/a_Y.txt\' — rename to \'up/a.txt\' failed: locked'],
    ]);
  });

  it('says an upload failure that is not an Error', async () => {
    mockClientGet.mockResolvedValue(uploadClient_make({}));
    mockUpload.mockRejectedValueOnce('refused');
    expect(await new ChrisIO().file_upload(new Blob(['x']), 'up', 'a.txt')).toBe(false);
    expect(pushSpy.mock.calls).toEqual([['error', 'Failed to upload file a.txt to up: refused']]);
  });
});
