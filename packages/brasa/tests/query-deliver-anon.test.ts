/**
 * @file A table written under `query --anon` says nothing of itself but
 * where it went.
 *
 * What a write says when it fails, or leaves a table at a recovery name,
 * may spell the question that was asked; under `--anon` those words are
 * fixed. The destination the operator chose stays shown: it is where the
 * file is found. Every identifier here is fake.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { PacsQueryModel } from '@fnndsc/menu';

/** Everything fake a write here could leak. */
const REAL_ANY: RegExp = /MRN-TEST-|DOE/;

/** Where the operator sent the table. */
const DESTINATION: string = '/home/chris/audits/ddh.csv';

const mockWrite = jest.fn<(csv: string, destination: string) => Promise<unknown>>();
jest.unstable_mockModule('../src/builtins/net/query.csv.js', () => ({
  pacsAnswer_renderCsv: (): string => '"MRN"\n"a1b2c3d4"\n',
  pacsAnswer_renderTable: (): string => 'TABLE\n',
  csvFile_write: mockWrite,
}));

const { csvAnswer_envelope, csv_deliver } = await import('../src/builtins/net/query.deliver.js');

/** An answer already stood in for. */
const MODEL: PacsQueryModel = { queryId: 1, vfsPath: '/net/pacs/queries/q', pacsName: 'PACSDCM', expression: 'PatientID:a1b2c3d4', studies: [] };

/**
 * Everything a delivery says.
 *
 * @param delivered - The delivery.
 * @returns Its words.
 */
function said_read(delivered: { ok: boolean; message?: string; rendered?: string }): string {
  return `${delivered.message ?? ''}${delivered.rendered ?? ''}`;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('a table written under --anon', () => {
  it('says a failed write in fixed words, its destination still shown', async () => {
    mockWrite.mockResolvedValue({ ok: false, message: `could not write ${DESTINATION}: DOE^TEST holds it`, warnings: ['kept the old table as MRN-TEST-0001.csv'] });
    const delivered = await csv_deliver(MODEL, DESTINATION, false, false, 'study', false, true);
    expect(delivered.ok).toBe(false);
    expect(said_read(delivered)).toContain(DESTINATION);
    expect(said_read(delivered)).toContain('withheld under --anon');
    expect(said_read(delivered)).not.toMatch(REAL_ANY);
  });

  it('says a write that left a note in fixed words, and where it wrote', async () => {
    mockWrite.mockResolvedValue({ ok: true, path: DESTINATION, warnings: ['kept the old table as MRN-TEST-0001.csv'] });
    const delivered = await csv_deliver(MODEL, DESTINATION, false, false, 'study', false, true);
    expect(delivered.ok).toBe(true);
    expect(said_read(delivered)).toContain(`wrote ${DESTINATION}`);
    expect(said_read(delivered)).toContain('withheld under --anon');
    expect(said_read(delivered)).not.toMatch(REAL_ANY);
  });

  it('carries a write that landed and was not seen to reach its name onto the answer, apart from a failure', async () => {
    mockWrite.mockResolvedValue({ ok: false, message: `could not write ${DESTINATION}: the content landed at /home/chris/audits/MRN-TEST-0001.csv`, warnings: [], unconfirmed: true });
    const delivered = await csv_deliver(MODEL, DESTINATION, false, false, 'study', false, true);
    expect(said_read(delivered)).not.toMatch(REAL_ANY);
    const envelope = csvAnswer_envelope(delivered, MODEL) as { model?: { data?: { writeUnconfirmed?: string; written?: string } } };
    expect(envelope.model?.data?.writeUnconfirmed).toBe(DESTINATION);
    expect(envelope.model?.data?.written).toBeUndefined();
  });

  it('still says the write\'s own words without --anon', async () => {
    mockWrite.mockResolvedValue({ ok: false, message: `could not write ${DESTINATION}: DOE^TEST holds it`, warnings: [] });
    const delivered = await csv_deliver(MODEL, DESTINATION, false, false, 'study', false, false);
    expect(said_read(delivered)).toContain('DOE^TEST');
  });
});
