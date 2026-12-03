/**
 * Branch pins for `dicomSeries_summarize`: a header is stood in for, so a
 * series can be summarised without a series UID, a study UID or a transfer
 * syntax, with a transfer syntax the dictionary does or does not name, and
 * through the default options and reader. Each summary's fields are pinned
 * in order.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Result } from '@fnndsc/cumin';
import type { DicomTag, DicomTagSet } from '../src/dicom/tags';

const mockTagsRead = jest.fn<(bytes: Buffer) => Result<DicomTagSet>>();
jest.mock('../src/dicom/tags', () => {
  const actual = jest.requireActual<typeof import('../src/dicom/tags')>('../src/dicom/tags');
  return { ...actual, dicomTags_read: (bytes: Buffer) => mockTagsRead(bytes) };
});
const mockDispatcherList = jest.fn<(path: string) => Promise<Result<unknown[]>>>();
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: { list: (path: string) => mockDispatcherList(path), path_isVirtual: (): boolean => false } }));

import { dicomSeries_summarize, dicomHeaderCache_clear, type DicomFolderIO } from '../src/dicom/series';
import type { VFSItem } from '../src/vfs/provider';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });

/** A tag as the header reader gives it. */
const tag = (name: string, value: string): DicomTag => ({ tag: '(0000,0000)', name, vr: 'LO', value, group: 'other', phi: false } as DicomTag);

/** A reader over one folder of two DICOM files, recording every list. */
function io_make(): DicomFolderIO & { lists: string[] } {
  const lists: string[] = [];
  return {
    lists,
    list: async (path: string): Promise<Result<VFSItem[]>> => {
      lists.push(path);
      if (path !== '/s') return { ok: false };
      return ok([
        { name: '0002-b.dcm', type: 'file', size: 20, owner: 'o', date: '' },
        { name: '0001-a.dcm', type: 'file', size: 10, owner: 'o', date: '' },
      ] as VFSItem[]);
    },
    readBinary: async (): Promise<Result<Buffer>> => ok(Buffer.from('x')),
  };
}

beforeEach(() => {
  dicomHeaderCache_clear();
  mockTagsRead.mockReset();
  mockDispatcherList.mockReset();
});

describe('dicomSeries_summarize pins', () => {
  it('leaves out what the header does not say, and asks for no annotations without a series UID', async () => {
    mockTagsRead.mockReturnValue(ok({ tags: [tag('Modality', 'CT')] }));
    const io = io_make();
    const result = await dicomSeries_summarize('/s', { annotationRoot: '/ann' }, io);
    if (!result.ok) throw new Error('expected a summary');
    expect(Object.keys(result.value)).toEqual(['path', 'modality', 'seriesDescription', 'instances', 'frames', 'order', 'bytes', 'header', 'files', 'annotations']);
    expect(result.value).toEqual({
      path: '/s', modality: 'CT', seriesDescription: '', instances: 2, frames: 1, order: 'filename', bytes: 30,
      header: '/s/0001-a.dcm', files: ['/s/0001-a.dcm', '/s/0002-b.dcm'], annotations: [],
    });
    expect(io.lists).toEqual(['/s']);
  });

  it('names a transfer syntax the dictionary knows, and gives only the UID of one it does not', async () => {
    const io = io_make();
    mockTagsRead.mockReturnValueOnce(ok({ tags: [tag('SeriesInstanceUID', '1.2.3'), tag('StudyInstanceUID', '1.2'), tag('SeriesNumber', '7'), tag('Rows', '4'), tag('Columns', '4')], transferSyntaxUID: '1.2.840.10008.1.2.1' }));
    const named = await dicomSeries_summarize('/s', {}, io);
    if (!named.ok) throw new Error('expected a summary');
    expect(Object.keys(named.value)).toEqual(['path', 'seriesInstanceUID', 'studyInstanceUID', 'modality', 'seriesDescription', 'seriesNumber', 'instances', 'frames', 'order', 'geometry', 'transferSyntax', 'bytes', 'header', 'files', 'annotations']);
    expect(named.value.transferSyntax).toEqual({ uid: '1.2.840.10008.1.2.1', name: 'Explicit VR Little Endian' });
    dicomHeaderCache_clear();
    mockTagsRead.mockReturnValueOnce(ok({ tags: [], transferSyntaxUID: '1.9.9.9' }));
    const unnamed = await dicomSeries_summarize('/s', undefined, io);
    if (!unnamed.ok) throw new Error('expected a summary');
    expect(unnamed.value.transferSyntax).toEqual({ uid: '1.9.9.9' });
    expect(Object.keys(unnamed.value.transferSyntax ?? {})).toEqual(['uid']);
  });

  it('lists annotations by series UID under a root given with a trailing slash, files only, sorted', async () => {
    mockTagsRead.mockReturnValue(ok({ tags: [tag('SeriesInstanceUID', '1.2.3')] }));
    const io = io_make();
    io.list = async (path: string): Promise<Result<VFSItem[]>> => {
      io.lists.push(path);
      if (path === '/ann/1.2.3') return ok([{ name: 'z.json', type: 'file' }, { name: 'sub', type: 'dir' }, { name: 'a.json', type: 'file' }] as VFSItem[]);
      return ok([{ name: '0001-a.dcm', type: 'file', size: 10, owner: 'o', date: '' }] as VFSItem[]);
    };
    const result = await dicomSeries_summarize('/s', { annotationRoot: '/ann/' }, io);
    expect(result.ok && result.value.annotations).toEqual(['/ann/1.2.3/a.json', '/ann/1.2.3/z.json']);
    expect(io.lists).toEqual(['/s', '/ann/1.2.3']);
  });

  it('reads through the default reader when none is given', async () => {
    mockDispatcherList.mockResolvedValue({ ok: false });
    expect(await dicomSeries_summarize('/d')).toEqual({ ok: false });
    expect(mockDispatcherList).toHaveBeenCalledWith('/d');
  });
});
