/**
 * @file Each model kind's rows and filter, as the adapters register them: a
 * file listing's paths, a PACS answer's patients, studies and series, a
 * cohort's members, and each kept to the rows a filter named.
 */
import { describe, it, expect } from '@jest/globals';

const { patientAddress_format } = await import('@fnndsc/menu');
const { answerRows_derive, answerFilter_apply } = await import('../src/session/answer.js');
const { answerAdapters_register } = await import('../src/session/answerAdapters.js');
answerAdapters_register();

/** A PACS answer naming no patients: two studies of one patient, one study without a path. */
const pacsAnswer = {
  queryId: 1,
  vfsPath: '/net/pacs/queries/q',
  pacsName: 'PACSDCM',
  expression: 'PatientID:1',
  studies: [
    { description: 'Brain', patientId: '1', patientName: 'DOE^J', date: '20240101', modalities: 'MR', vfsPath: '/q/S1', series: [{ description: 'T1', modality: 'MR', fileCount: 3, vfsPath: '/q/S1/A' }, { description: '', modality: '', vfsPath: '/q/S1/B' }] },
    { description: '', patientId: '1', date: '', modalities: '', vfsPath: '/q/S2', series: [{ description: 'DWI', modality: 'MR' }] },
    { description: 'Hip', patientId: '2', date: '20240202', modalities: 'XR', series: [{ description: 'AP', modality: 'XR', vfsPath: '/q/S3/A' }] },
  ],
};

describe('the rows of each kind', () => {
  it('numbers a file listing across its targets, folders as DIR and the rest as FIL', () => {
    expect(answerRows_derive('fs.listing', [{ path: '/a', items: [{ name: 'd', type: 'dir' }, { name: 'f' }] }, null, { path: '/b' }, { path: '/c', items: [{ name: 'g', type: 'file' }] }])).toEqual([
      { kind: 'DIR', values: ['/a/d'], label: 'd', text: 'd' },
      { kind: 'FIL', values: ['/a/f'], label: 'f', text: 'f' },
      { kind: 'FIL', values: ['/c/g'], label: 'g', text: 'g' },
    ]);
    expect(answerRows_derive('fs.listing', { path: '/a' })).toBeNull();
  });

  it('numbers a PACS answer by patient, study and series, a patient with nothing to hand wearing no number', () => {
    expect(answerRows_derive('pacs.query', pacsAnswer)).toEqual([
      { kind: 'PAT', address: patientAddress_format({ patientId: '1' }), values: ['/q/S1/A', '/q/S1/B'], label: 'DOE^J', text: 'DOE^J (ID: 1)' },
      { kind: 'PAT', address: patientAddress_format({ patientId: '2' }), values: ['/q/S3/A'], label: '2', text: ' (ID: 2)' },
      { kind: 'STD', values: ['/q/S1', '/q/S1/A', '/q/S1/B'], label: 'Brain', text: 'Brain   20240101   MR', parent: `PAT:${patientAddress_format({ patientId: '1' })}` },
      { kind: 'SER', values: ['/q/S1/A'], label: 'T1', text: 'T1 [MR] 3 files', parent: 'STD:/q/S1' },
      { kind: 'SER', values: ['/q/S1/B'], label: 'series', text: '(no description)', parent: 'STD:/q/S1' },
      { kind: 'STD', values: ['/q/S2'], label: 'study', text: '', parent: `PAT:${patientAddress_format({ patientId: '1' })}` },
      { kind: 'SER', values: ['/q/S3/A'], label: 'AP', text: 'AP [XR]' },
    ]);
    expect(answerRows_derive('pacs.query', { studies: 'none' })).toBeNull();
    // Study with no matching patient and non-array series
    const orphanStudy = {
      ...pacsAnswer,
      patients: [{ patientId: '999', status: 'found', studyCount: 1, seriesCount: 0 }],
      studies: [{ description: 'Orphan', patientId: '1', date: '20240101', modalities: 'MR', vfsPath: '/q/Orphan', series: null as unknown as never[] }],
    };
    expect(answerRows_derive('pacs.query', orphanStudy)).toEqual([
      { kind: 'STD', values: ['/q/Orphan'], label: 'Orphan', text: 'Orphan   20240101   MR' },
    ]);
  });

  it('takes an answer that names its patients at its word, a server telling two of one MRN apart', () => {
    const named = {
      ...pacsAnswer,
      studies: [{ ...pacsAnswer.studies[0], server: 'A' }, { ...pacsAnswer.studies[0], vfsPath: '/q/S9', server: 'B', series: [{ description: 'X', modality: 'CT', vfsPath: '/q/S9/A' }] }],
      patients: [{ patientId: '1', server: 'A', status: 'found', studyCount: 1, seriesCount: 2 }, { patientId: '1', server: 'B', status: 'found', studyCount: 1, seriesCount: 1 }, { patientId: '7', status: 'none', studyCount: 0, seriesCount: 0 }],
    };
    const rows = answerRows_derive('pacs.query', named) ?? [];
    expect(rows.filter((row) => row.kind === 'PAT').map((row) => [row.address, row.values])).toEqual([
      [patientAddress_format({ patientId: '1', server: 'A' }), ['/q/S1/A', '/q/S1/B']],
      [patientAddress_format({ patientId: '1', server: 'B' }), ['/q/S9/A']],
    ]);
    expect(rows.filter((row) => row.kind === 'STD').map((row) => row.parent)).toEqual([`PAT:${patientAddress_format({ patientId: '1', server: 'A' })}`, `PAT:${patientAddress_format({ patientId: '1', server: 'B' })}`]);
  });

  it('numbers a cohort by its members, by kind', () => {
    expect(answerRows_derive('gather.cohort', { series: [{ vfsPath: '/x/d', kind: 'dir' }, { vfsPath: '/x/f', kind: 'file', description: 'F' }, { vfsPath: '/x/s', description: 'S' }, { description: 'no path' }] })).toEqual([
      { kind: 'DIR', values: ['/x/d'], label: 'd', text: 'd /x/d' },
      { kind: 'FIL', values: ['/x/f'], label: 'F', text: 'F /x/f' },
      { kind: 'SER', values: ['/x/s'], label: 'S', text: 'S /x/s' },
    ]);
    expect(answerRows_derive('gather.cohort', {})).toBeNull();
  });
});

describe('the filter of each kind', () => {
  it('keeps a file listing\'s kept entries, target by target', () => {
    expect(answerFilter_apply('fs.listing', [{ path: '/a', items: [{ name: 'd', type: 'dir' }, { name: 'f' }] }], new Set(['DIR:/a/d']))).toEqual([{ path: '/a', items: [{ name: 'd', type: 'dir' }] }]);
    expect(answerFilter_apply('fs.listing', 'not a listing', new Set())).toEqual([]);
  });

  it('keeps a PACS answer\'s kept studies, their kept series, and its kept patients', () => {
    const kept = answerFilter_apply('pacs.query', { ...pacsAnswer, patients: [{ patientId: '1' }, { patientId: '2' }] }, new Set(['STD:/q/S1', 'SER:/q/S1/B', `PAT:${patientAddress_format({ patientId: '2' })}`])) as { studies: Array<{ vfsPath: string; series: Array<{ vfsPath?: string }> }>; patients: Array<{ patientId: string }> };
    expect(kept.studies.map((study) => [study.vfsPath, study.series.map((one) => one.vfsPath)])).toEqual([['/q/S1', ['/q/S1/B']]]);
    expect(kept.patients).toEqual([{ patientId: '2' }]);
    expect('patients' in (answerFilter_apply('pacs.query', pacsAnswer, new Set()) as object)).toBe(false);
  });

  it('keeps a cohort\'s kept members, the rest of its state as it was', () => {
    expect(answerFilter_apply('gather.cohort', { name: 'c', series: [{ vfsPath: '/x/d', kind: 'dir' }, { vfsPath: '/x/s' }] }, new Set(['SER:/x/s']))).toEqual({ name: 'c', series: [{ vfsPath: '/x/s' }] });
    expect(answerFilter_apply('gather.cohort', { name: 'c' }, new Set())).toEqual({ name: 'c', series: [] });
  });
});
