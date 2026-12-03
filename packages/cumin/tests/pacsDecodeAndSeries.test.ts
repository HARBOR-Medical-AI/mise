/**
 * @file Every way through a PACS query result's decode, and through the
 * paged walk of a patient's series behind pacsSeriesFacts_fetch.
 */

import zlib from 'zlib';

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import { chrisConnection } from '../src/connect/chrisConnection';
import { pacsQuery_resultDecode, pacsSeriesFacts_fetch, pacsSeriesFacts_clear } from '../src/pacs/chrisPACS';
import { errorStack } from '../src/error/errorStack';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;
const FOLDER: string = 'SERVICES/PACS/PACSDCM/1234567-X-19000101/Study-1-20200101/00005-SAG_MPRAGE-abc';
const SERIES_PAGE: number = 300;

let pushSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  pacsSeriesFacts_clear();
  pushSpy = jest.spyOn(errorStack, 'stack_push').mockImplementation(() => undefined);
});
afterEach(() => { pushSpy.mockRestore(); });

/** A client whose one PACS query answers with the given record. */
function queryClient_make(answer: unknown): object {
  return { getPACSQuery: jest.fn(async () => answer) };
}

describe('pacsQuery_resultDecode refusals', () => {
  it('says so when not connected', async () => {
    mockClientGet.mockResolvedValue(null);
    expect((await pacsQuery_resultDecode(9)).ok).toBe(false);
    expect(pushSpy.mock.calls).toEqual([['error', 'Not connected to ChRIS. Please log in.']]);
  });

  it('a query with no data is not found', async () => {
    mockClientGet.mockResolvedValue(queryClient_make({}));
    expect((await pacsQuery_resultDecode(9)).ok).toBe(false);
    expect(pushSpy.mock.calls).toEqual([['error', 'PACS query 9 not found.']]);
  });

  it('an empty result is no payload', async () => {
    mockClientGet.mockResolvedValue(queryClient_make({ data: { result: '' } }));
    expect((await pacsQuery_resultDecode(9)).ok).toBe(false);
    expect(pushSpy.mock.calls).toEqual([['error', 'PACS query 9 has no result payload.']]);
  });

  it('a failure on the way is said with its message, an Error or not', async () => {
    mockClientGet.mockRejectedValueOnce(new Error('boom'));
    expect((await pacsQuery_resultDecode(9)).ok).toBe(false);
    mockClientGet.mockRejectedValueOnce('down');
    expect((await pacsQuery_resultDecode(9)).ok).toBe(false);
    expect(pushSpy.mock.calls).toEqual([
      ['error', 'Failed to decode PACS query result for 9: boom'],
      ['error', 'Failed to decode PACS query result for 9: down'],
    ]);
  });
});

describe('pacsQuery_resultDecode decodes', () => {
  it('an uncompressed base64 JSON payload: text and JSON from the base64 bytes alone', async () => {
    const raw: string = Buffer.from('{"a":1}').toString('base64');
    mockClientGet.mockResolvedValue(queryClient_make({ data: { result: raw } }));
    const decoded = await pacsQuery_resultDecode(9);
    expect(decoded).toEqual({ ok: true, value: { raw, base64Decoded: Buffer.from('{"a":1}'), text: '{"a":1}', json: { a: 1 } } });
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it('a zlib payload: the inflated bytes are the text, the base64 bytes kept beside them', async () => {
    const deflated: Buffer = zlib.deflateSync(Buffer.from('not json'));
    const raw: string = deflated.toString('base64');
    mockClientGet.mockResolvedValue(queryClient_make({ data: { result: raw } }));
    const decoded = await pacsQuery_resultDecode(9);
    expect(decoded).toEqual({ ok: true, value: { raw, base64Decoded: deflated, zlibDecoded: Buffer.from('not json'), text: 'not json' } });
  });

  it('a gzip payload: the gunzipped bytes are the text', async () => {
    const gzipped: Buffer = zlib.gzipSync(Buffer.from('[1]'));
    const raw: string = gzipped.toString('base64');
    mockClientGet.mockResolvedValue(queryClient_make({ data: { result: raw } }));
    const decoded = await pacsQuery_resultDecode(9);
    expect(decoded).toEqual({ ok: true, value: { raw, base64Decoded: gzipped, gzipDecoded: Buffer.from('[1]'), text: '[1]', json: [1] } });
  });
});

/** A page of series records. */
function page_make(rows: unknown[] | null | undefined): object {
  return { getItems: (): unknown[] | null | undefined => rows };
}

/** A full page of series records whose folders match nothing asked. */
function pageFull_make(tag: string): object {
  return page_make(Array.from({ length: SERIES_PAGE }, (_unused: unknown, i: number): object => ({ data: { folder_path: `${FOLDER}-${tag}${i}`, Modality: 'CT' } })));
}

describe('the walk of a patient\'s series', () => {
  it('answers nothing when not connected', async () => {
    mockClientGet.mockResolvedValue(null);
    expect(await pacsSeriesFacts_fetch(`/${FOLDER}/1.dcm`)).toBeNull();
  });

  it('stops at an empty first page, or one with no items at all', async () => {
    const getPACSSeriesList: jest.Mock = jest.fn(async () => page_make([]));
    mockClientGet.mockResolvedValue({ getPACSSeriesList });
    expect(await pacsSeriesFacts_fetch(`/${FOLDER}/1.dcm`)).toBeNull();
    expect(getPACSSeriesList).toHaveBeenCalledTimes(1);
    pacsSeriesFacts_clear();
    getPACSSeriesList.mockImplementation(async () => page_make(null));
    expect(await pacsSeriesFacts_fetch(`/${FOLDER}/1.dcm`)).toBeNull();
    expect(getPACSSeriesList).toHaveBeenCalledTimes(2);
  });

  it('passes over records with no data or no folder, strips leading slashes, and keeps blank facts as none', async () => {
    const getPACSSeriesList: jest.Mock = jest.fn(async () => page_make([
      null,
      { data: null },
      { data: { folder_path: '', Modality: 'MR' } },
      { data: { folder_path: null, Modality: 'MR' } },
      { data: { folder_path: `///${FOLDER}`, Modality: '  ', SeriesDescription: null } },
    ]));
    mockClientGet.mockResolvedValue({ getPACSSeriesList });
    expect(await pacsSeriesFacts_fetch(`/${FOLDER}/1.dcm`)).toEqual({});
  });

  it('walks full pages until a short one, and until an empty one', async () => {
    const getPACSSeriesList: jest.Mock = jest.fn()
      .mockResolvedValueOnce(pageFull_make('a'))
      .mockResolvedValueOnce(page_make([{ data: { folder_path: FOLDER, SeriesDescription: 'last' } }]));
    mockClientGet.mockResolvedValue({ getPACSSeriesList });
    expect(await pacsSeriesFacts_fetch(`/${FOLDER}/1.dcm`)).toEqual({ seriesDescription: 'last' });
    expect(getPACSSeriesList.mock.calls.map((call: unknown[]) => (call[0] as { offset: number }).offset)).toEqual([0, SERIES_PAGE]);
    pacsSeriesFacts_clear();
    getPACSSeriesList.mockReset();
    getPACSSeriesList.mockResolvedValueOnce(pageFull_make('b')).mockResolvedValueOnce(page_make([]));
    expect(await pacsSeriesFacts_fetch(`/${FOLDER}-b7/1.dcm`)).toEqual({ modality: 'CT' });
    expect(getPACSSeriesList).toHaveBeenCalledTimes(2);
  });
});
