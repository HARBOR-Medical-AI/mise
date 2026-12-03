/**
 * @file Branch pins for `pacsVfs_read`: a path written without its leading
 * slash, the root alone, each malformed shape said as not found, and a
 * fetch that throws something not an Error — each with the words it
 * stacks.
 */
import { pacsVfs_read } from '../src/vfs/providers/pacs_content';
import { errorStack, type PACSQueryDecodedResult } from '@fnndsc/cumin';

const SERIES_PATH: string = 'net/pacs/queries/AccessionNumber:87654321_qid:12_radstar/Study_1.2_Brain/Series_1.2.3_T1/metadata.json';

const payload: PACSQueryDecodedResult = {
  raw: 'r',
  json: { studies: [{ StudyInstanceUID: { value: '1.2' }, series: [{ SeriesInstanceUID: '1.2.3', SeriesDescription: 'T1' }] }] },
};

let pushSpy: jest.SpyInstance;
beforeEach(() => {
  pushSpy = jest.spyOn(errorStack, 'stack_push').mockImplementation(() => undefined);
});
afterEach(() => {
  pushSpy.mockRestore();
});

/** The words stacked since the last case began. */
function said(): string[] {
  return pushSpy.mock.calls.map((call: unknown[]): string => String(call[1]));
}

describe('pacsVfs_read pins', () => {
  it('reads a path written without its leading slash, and with a trailing one', async () => {
    const fetch = jest.fn(async () => payload);
    expect(await pacsVfs_read(SERIES_PATH, fetch)).toEqual({ ok: true, value: JSON.stringify({ SeriesInstanceUID: '1.2.3', SeriesDescription: 'T1' }, null, 2) });
    expect(await pacsVfs_read(`${SERIES_PATH}/`, fetch)).toMatchObject({ ok: true });
    expect(fetch.mock.calls).toEqual([[12], [12]]);
  });

  it('says each malformed path is not found, in the words it was asked by, asking nothing', async () => {
    const fetch = jest.fn(async () => payload);
    const asked: string[] = ['/', '', '/net/pacs/queries/a/b/c', '/nett/pacs/queries/q_qid:1/s/r/metadata.json', '/net/pac/queries/q_qid:1/s/r/metadata.json', '/net/pacs/query/q_qid:1/s/r/metadata.json', '/net/pacs/queries/q_qid:1/s/r/x/metadata.json'];
    for (const path of asked) expect(await pacsVfs_read(path, fetch)).toEqual({ ok: false });
    expect(said()).toEqual(asked.map((path: string): string => `File not found: ${path}`));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says a fetch that throws something not an Error in its own words', async () => {
    expect(await pacsVfs_read(SERIES_PATH, jest.fn(async () => { throw 'cache down'; }))).toEqual({ ok: false });
    expect(said()).toEqual(['PACS VFS read failed: cache down']);
  });

  it('says what is missing, in order: the query id, the payload, the study, the series', async () => {
    expect(await pacsVfs_read('/net/pacs/queries/noid/s/r/metadata.json', jest.fn(async () => payload))).toEqual({ ok: false });
    expect(await pacsVfs_read(SERIES_PATH, jest.fn(async () => ({ raw: 'r', json: null }) as unknown as PACSQueryDecodedResult))).toEqual({ ok: false });
    expect(await pacsVfs_read(SERIES_PATH.replace('Study_1.2_', 'Study_7.7_'), jest.fn(async () => payload))).toEqual({ ok: false });
    expect(await pacsVfs_read(SERIES_PATH.replace('Series_1.2.3_', 'Series_7.7.7_'), jest.fn(async () => payload))).toEqual({ ok: false });
    expect(said()).toEqual([
      'Invalid query ID in path \'/net/pacs/queries/noid/s/r/metadata.json\'',
      'PACS query 12 has no result payload.',
      'Study with UID 7.7 not found in query results.',
      'Series with UID 7.7.7 not found in study results.',
    ]);
  });
});
