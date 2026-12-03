/**
 * Branch pins for `PacsVfsProvider.list`: a path above the queries folder,
 * one deeper than a series, a fetch that throws (an Error or anything
 * else), and the words each refusal stacks. Stubbed cumin client and
 * context, salsa pacs/index, the retrieve engine and the content reader.
 */
const mockPacs = {
  pacsServers_list: jest.fn(),
  pacsQueries_list: jest.fn(),
  pacsQueries_create: jest.fn(),
  pacsRetrieve_create: jest.fn(),
  pacsRetrieve_statusForQuery: jest.fn(),
  pacsQuery_resultDecode: jest.fn(),
};

jest.mock('../src/pacs/index', () => mockPacs);
jest.mock('../src/retrieve/watch', () => ({ retrieveTask_make: jest.fn(), retrieveTasks_skipComplete: jest.fn(), retrieve_fireAndWatch: jest.fn() }));
jest.mock('../src/files/index', () => ({}));
jest.mock('../src/vfs/providers/pacs_content', () => ({ pacsVfs_read: jest.fn(), pacsVfs_readBinary: jest.fn() }));

import { Ok, errorStack, queryIndex_get } from '@fnndsc/cumin';
import { PacsVfsProvider } from '../src/vfs/providers/pacs';

let provider: PacsVfsProvider;

const DECODED = {
  json: { studies: [{ StudyInstanceUID: 'S1', StudyDescription: 'Head', series: [{ SeriesInstanceUID: 'SE1', SeriesDescription: 'Axial' }] }] },
};

/** Every message on the error stack, in order, without the pushing function's name. */
function stacked(): string[] {
  return errorStack.stack_getAll().map((message: { message: string }): string => message.message.replace(/^\[[^\]]*\]\s*\|\s*/, ''));
}

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
  provider = new PacsVfsProvider();
  queryIndex_get().reset();
});

describe('PacsVfsProvider.list pins', () => {
  it('lists nothing at a path above the queries folder, asking nothing', async () => {
    expect(await provider.list('/net')).toEqual({ ok: true, value: [] });
    expect(await provider.list('net/x')).toEqual({ ok: true, value: [] });
    expect(mockPacs.pacsQuery_resultDecode).not.toHaveBeenCalled();
    expect(stacked()).toEqual([]);
  });

  it('lists nothing below a series folder, once the series is found', async () => {
    mockPacs.pacsQuery_resultDecode.mockResolvedValue(Ok(DECODED));
    expect(await provider.list('/net/pacs/queries/q_qid:5/Study_S1_Head/Series_SE1_Axial/metadata.json')).toEqual({ ok: true, value: [] });
    expect(await provider.list('/net/pacs/queries/q_qid:5/Study_S1_Head/Series_SE1_Axial/a/b/')).toEqual({ ok: true, value: [] });
    expect(stacked()).toEqual([]);
  });

  it('says a missing study and a missing series as no such directory', async () => {
    mockPacs.pacsQuery_resultDecode.mockResolvedValue(Ok(DECODED));
    expect(await provider.list('/net/pacs/queries/q_qid:5/Study_S9_X')).toEqual({ ok: false });
    expect(await provider.list('/net/pacs/queries/q_qid:5/Study_S1_Head/Series_SE9_Y')).toEqual({ ok: false });
    expect(stacked()).toEqual([
      '\'/net/pacs/queries/q_qid:5/Study_S9_X\': No such study in query 5. Use \'ls\' on the query directory to see available studies.',
      '\'/net/pacs/queries/q_qid:5/Study_S1_Head/Series_SE9_Y\': No such series in study S1.',
    ]);
  });

  it('says a fetch that throws, an Error or anything else, as the listing failing', async () => {
    mockPacs.pacsQuery_resultDecode.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce('gone');
    expect(await provider.list('/net/pacs/queries/q_qid:5')).toEqual({ ok: false });
    expect(await provider.list('/net/pacs/queries/q_qid:6')).toEqual({ ok: false });
    expect(stacked()).toEqual(['PACS VFS list failed: down', 'PACS VFS list failed: gone']);
  });

  it('says an unknown top folder, a folder with no query id, and a query with no payload, in order', async () => {
    mockPacs.pacsQuery_resultDecode.mockResolvedValue(Ok({ json: null }));
    expect(await provider.list('/net/pacs/other')).toEqual({ ok: false });
    expect(await provider.list('/net/pacs/queries/badfolder')).toEqual({ ok: false });
    expect(await provider.list('/net/pacs/queries/q_qid:7')).toEqual({ ok: false });
    expect(stacked()).toEqual([
      '\'/net/pacs/other\': No such virtual directory. Valid paths under /net/pacs: /net/pacs/queries',
      '\'/net/pacs/queries/badfolder\': No such virtual directory. Use \'ls /net/pacs/queries\' to see available queries.',
      'PACS query 7 has no structured study/series result payload.',
    ]);
  });
});
