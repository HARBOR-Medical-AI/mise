/**
 * Branch pins for `dicomSlice_gray`: dcmjs is stood in for, so each dataset
 * the decode can meet is handed over as it would arrive naturalised — every
 * transfer syntax verdict, grid size, pixel layout, bit depth, rescale,
 * window and photometric interpretation — and each grid is pinned value by
 * value.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

const mockReadFile = jest.fn<(buffer: ArrayBuffer, options: unknown) => { meta: unknown; dict: unknown }>();
jest.mock('dcmjs', () => ({
  __esModule: true,
  default: { data: { DicomMessage: { readFile: (buffer: ArrayBuffer, options: unknown) => mockReadFile(buffer, options) }, DicomMetaDictionary: { naturalizeDataset: (dataset: unknown): unknown => dataset } } },
}));
jest.mock('../src/files/index');

import type { Result } from '@fnndsc/cumin';
import { fileContent_getBinary } from '../src/files/index';
import { dicomSlice_gray, type DicomGrayOutcome } from '../src/dicom/pixels';
import type { DicomFolderIO } from '../src/dicom/series';

const io: DicomFolderIO = {
  list: async () => ({ ok: false } as Result<never>),
  readBinary: async () => ({ ok: true, value: Buffer.from([1, 2, 3]) }),
};

/** Stands in a dataset for the next read. */
function dataset_serve(ds: Record<string, unknown>, meta: Record<string, unknown> = { TransferSyntaxUID: '1.2.840.10008.1.2.1' }): void {
  mockReadFile.mockReturnValue({ meta, dict: ds });
}

/** The grid read, as plain numbers, or the outcome when it is no grid. */
async function gray_read(): Promise<number[] | Result<DicomGrayOutcome>> {
  const result: Result<DicomGrayOutcome> = await dicomSlice_gray('/s/1.dcm', io);
  if (!result.ok || result.value.kind !== 'gray') return result;
  return Array.from(result.value.gray);
}

const u8 = (values: number[]): ArrayBuffer => new Uint8Array(values).buffer;
// A 16-bit array's own buffer is not an ArrayBuffer of this realm under jest: copied through bytes.
const u16 = (values: number[]): ArrayBuffer => new Uint8Array(new Uint16Array(values).buffer).slice().buffer;
const i16 = (values: number[]): ArrayBuffer => new Uint8Array(new Int16Array(values).buffer).slice().buffer;

beforeEach(() => {
  mockReadFile.mockReset();
});

describe('dicomSlice_gray pins', () => {
  it('says a compressed transfer syntax, reading no pixels', async () => {
    dataset_serve({ Rows: 0 }, { TransferSyntaxUID: '1.2.840.10008.1.2.4.50' });
    expect(await dicomSlice_gray('/s/1.dcm', io)).toEqual({ ok: true, value: { kind: 'compressed', transferSyntax: '1.2.840.10008.1.2.4.50' } });
    dataset_serve({ Rows: 0 }, { TransferSyntaxUID: '1.2.840.10008.1.2.5' });
    expect(await dicomSlice_gray('/s/1.dcm', io)).toEqual({ ok: true, value: { kind: 'compressed', transferSyntax: '1.2.840.10008.1.2.5' } });
  });

  it('reads a file with no transfer syntax as uncompressed', async () => {
    dataset_serve({ Rows: 1, Columns: 2, BitsAllocated: 8, PixelData: u8([0, 255]), WindowCenter: 127.5, WindowWidth: 255 }, {});
    expect(await gray_read()).toEqual([0, 255]);
  });

  it('errors on a grid with no rows or columns, read as numbers or as text', async () => {
    for (const size of [{ Rows: 0, Columns: 2 }, { Rows: 2 }, { Rows: 'x', Columns: 2 }, { Rows: 2, Columns: '0' }, { Rows: null, Columns: 2 }]) {
      dataset_serve({ ...size, BitsAllocated: 8, PixelData: u8([0, 0, 0, 0]) });
      expect(await gray_read()).toEqual({ ok: false });
    }
    dataset_serve({ Rows: '2', Columns: '1', BitsAllocated: '8', PixelData: u8([0, 255]), WindowCenter: 127.5, WindowWidth: 255 });
    expect(await gray_read()).toEqual([0, 255]);
  });

  it('takes pixels as one buffer or the first of several, and errors on anything else', async () => {
    dataset_serve({ Rows: 1, Columns: 2, BitsAllocated: 8, PixelData: [u8([255, 0]), u8([0, 0])], WindowCenter: 127.5, WindowWidth: 255 });
    expect(await gray_read()).toEqual([255, 0]);
    dataset_serve({ Rows: 1, Columns: 2, BitsAllocated: 8, PixelData: new Uint8Array([1, 2]) });
    expect(await gray_read()).toEqual({ ok: false });
    dataset_serve({ Rows: 1, Columns: 2, BitsAllocated: 8 });
    expect(await gray_read()).toEqual({ ok: false });
  });

  it('reads 16 bits unsigned by default and signed when the representation says so; any other depth errors', async () => {
    dataset_serve({ Rows: 1, Columns: 3, PixelData: u16([0, 1000, 2000]), WindowCenter: 1000, WindowWidth: 2000 });
    expect(await gray_read()).toEqual([0, 127, 255]);
    dataset_serve({ Rows: 1, Columns: 3, BitsAllocated: 16, PixelRepresentation: 1, PixelData: i16([-1000, 0, 1000]), WindowCenter: 0, WindowWidth: 2000 });
    expect(await gray_read()).toEqual([0, 127, 255]);
    dataset_serve({ Rows: 1, Columns: 1, BitsAllocated: 32, PixelData: u8([0, 0, 0, 0]) });
    expect(await gray_read()).toEqual({ ok: false });
  });

  it('applies the modality rescale when there is one, slope or intercept alone', async () => {
    dataset_serve({ Rows: 1, Columns: 2, BitsAllocated: 8, PixelData: u8([10, 20]), RescaleSlope: 2, WindowCenter: 30, WindowWidth: 20 });
    expect(await gray_read()).toEqual([0, 255]);
    dataset_serve({ Rows: 1, Columns: 2, BitsAllocated: 8, PixelData: u8([10, 20]), RescaleIntercept: '-10', WindowCenter: 5, WindowWidth: 10 });
    expect(await gray_read()).toEqual([0, 255]);
    dataset_serve({ Rows: 1, Columns: 2, BitsAllocated: 8, PixelData: u8([10, 20]), RescaleSlope: 1, RescaleIntercept: 0, WindowCenter: 15, WindowWidth: 10 });
    expect(await gray_read()).toEqual([0, 255]);
  });

  it('takes the file\'s window as numbers, text or lists, and an auto window when it declares none usable', async () => {
    const pixels: ArrayBuffer = u8([0, 50, 100, 150, 200]);
    const windows: Array<Record<string, unknown>> = [
      { WindowCenter: 50, WindowWidth: 100 },
      { WindowCenter: ['50', '40'], WindowWidth: ['100', '80'] },
      { WindowCenter: '50', WindowWidth: 100 },
      { WindowWidth: 100 },
      { WindowCenter: 50 },
      { WindowCenter: 50, WindowWidth: 0 },
      { WindowCenter: 50, WindowWidth: -5 },
      { WindowCenter: Number.NaN, WindowWidth: 100 },
      { WindowCenter: 'abc', WindowWidth: 100 },
      { WindowCenter: { not: 'a number' }, WindowWidth: 100 },
    ];
    const grids: Array<number[] | Result<DicomGrayOutcome>> = [];
    for (const window of windows) {
      dataset_serve({ Rows: 1, Columns: 5, BitsAllocated: 8, PixelData: pixels, ...window });
      grids.push(await gray_read());
    }
    expect(grids).toEqual([
      [0, 127, 255, 255, 255],
      [0, 127, 255, 255, 255],
      [0, 127, 255, 255, 255],
      [0, 63, 127, 191, 255],
      [0, 63, 127, 191, 255],
      [0, 63, 127, 191, 255],
      [0, 63, 127, 191, 255],
      [0, 63, 127, 191, 255],
      [0, 63, 127, 191, 255],
      [0, 63, 127, 191, 255],
    ]);
  });

  it('clamps outside the window, and inverts MONOCHROME1', async () => {
    dataset_serve({ Rows: 1, Columns: 4, BitsAllocated: 8, PixelData: u8([0, 100, 150, 250]), WindowCenter: 125, WindowWidth: 50 });
    expect(await gray_read()).toEqual([0, 0, 255, 255]);
    dataset_serve({ Rows: 1, Columns: 4, BitsAllocated: 8, PixelData: u8([0, 100, 150, 250]), WindowCenter: 125, WindowWidth: 50, PhotometricInterpretation: 'MONOCHROME1' });
    expect(await gray_read()).toEqual([255, 255, 0, 0]);
  });

  it('errors when the decode throws', async () => {
    mockReadFile.mockImplementation(() => { throw new Error('bad'); });
    expect(await gray_read()).toEqual({ ok: false });
  });

  it('reads through the default reader when none is given', async () => {
    (fileContent_getBinary as jest.MockedFunction<typeof fileContent_getBinary>).mockResolvedValue({ ok: false } as Result<never>);
    expect(await dicomSlice_gray('/s/default.dcm')).toEqual({ ok: false });
    expect(fileContent_getBinary).toHaveBeenCalledWith('/s/default.dcm');
    expect(mockReadFile).not.toHaveBeenCalled();
  });
});
