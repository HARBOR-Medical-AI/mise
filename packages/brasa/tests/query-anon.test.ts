/**
 * @file `query --anon`: the answer is screen-safe.
 *
 * Everything the query itself prints or hands a surface says no patient:
 * the rows, the model, the CSV, the table, the progress line, every reason
 * and refusal, and the hints. The paths a surface acts on stay real. Every
 * identifier here is obviously fake (`MRN-TEST-…`, `DOE^TEST`, `98765…`);
 * the claim is that none of them appears, one test per place it could.
 *
 * The model's `vfsPath` and `folderPath` fields are left out of the model
 * check on purpose: they are paths a surface acts on, and stay real.
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { errorStack } from '@fnndsc/fond';
import type { OutputSink } from '@fnndsc/menu/surface';
import { chrisHelp_install } from './support/chrisHelp.js';
import { cuminMock_install } from './support/cuminMock.js';

chrisHelp_install();

/** Fake record numbers: nothing here is anybody's. */
const REAL_ONE: string = 'MRN-TEST-0001';
const REAL_TWO: string = 'MRN-TEST-0002';
/** Everything fake an answer here could leak: record numbers, the name, the numeric ids. */
const REAL_ANY: RegExp = /MRN-TEST-|DOE|98765/;

const mockCreate = jest.fn<(server: unknown, payload: { query: string; title: string }) => Promise<unknown>>();
const mockDecode = jest.fn<(queryId: number) => Promise<unknown>>();
const mockHeld = jest.fn<() => Promise<unknown>>(async () => ({ ok: true, value: new Map() }));
const mockSpinnerStart = jest.fn<(message: string, quiet?: boolean) => void>();
const mockSpinnerUpdate = jest.fn<(message: string) => void>();
const mockFileContent = jest.fn<(target: string) => Promise<unknown>>();
const mockIndexFind = jest.fn<() => unknown>(() => null);
const idToMrn: Map<number, string> = new Map();

cuminMock_install(() => ({
  seriesStorage_resolve: jest.fn(async () => ({ ok: false })),
  seriesStorage_resolveMany: mockHeld,
  tag_extractValue: (v: unknown) => (v && typeof v === 'object' && 'value' in v ? String((v as { value?: unknown }).value ?? '') : String(v ?? '')),
  studies_extractFromDecoded: jest.fn(() => []),
  series_extractFromStudy: jest.fn(() => []),
  envelope_ok: (rendered: string, model?: unknown) => ({ status: 'ok', rendered, model }),
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => ({ status: 'error', rendered, renderedErr }),
  Ok: (value: unknown) => ({ ok: true, value }),
  Err: () => ({ ok: false }),
  chrisContext: { current_get: jest.fn(async () => null), ChRISuser_get: jest.fn(async () => 'chris') },
  Context: { PACSserver: 'PACSserver', ChRISuser: 'ChRISuser' },
  pacsQuery_get: jest.fn(async () => ({ ok: true, value: { status: 'succeeded MRN-TEST-0001' } })),
  pacsQuery_resultDecode: mockDecode,
  pacsQueries_create: mockCreate,
  listCache_get: () => ({ cache_invalidate: jest.fn() }),
  queryIndex_get: () => ({ entry_note: jest.fn(), entry_find: mockIndexFind, entry_drop: jest.fn() }),
  pacsServers_list: jest.fn(async () => ({ ok: true, value: [{ id: 1, identifier: 'PACSDCM' }] })),
}));
const actualSalsa: Record<string, unknown> = await import('@fnndsc/salsa');
jest.unstable_mockModule('@fnndsc/salsa', () => ({ ...actualSalsa, fileContent_get: mockFileContent }));
jest.unstable_mockModule('@fnndsc/chili/screen/screen.js', () => ({ screen: { table_output: jest.fn() } }));
jest.unstable_mockModule('../src/lib/spinner.js', () => ({
  spinner: { start: mockSpinnerStart, stop: jest.fn(), updateMessage: mockSpinnerUpdate },
}));
jest.unstable_mockModule('../src/builtins/utils.js', () => ({
  error_stripDebugPrefix: (message: string): string => message,
  path_resolve: async (target: string): Promise<string> => target,
  storePath_resolve: async (target: string): Promise<string> => target,
}));

const { builtin_query } = await import('../src/builtins/net/query.js');
const { QUERY_ANON_FAILED, QUERY_ANON_PROGRESS, TEXT_WITHHELD } = await import('../src/builtins/net/query.anon.js');
const { sinkScope_run } = await import('../src/core/sink.js');
const { token_derive } = await import('@fnndsc/salsa');

/** What a command answered with, as these checks read it. */
interface Answered {
  status: string;
  rendered: string;
  renderedErr?: string;
  model?: { data?: { expression?: string; vfsPath?: string; patients?: Array<Record<string, unknown>>; studies?: Array<Record<string, unknown> & { series: Array<Record<string, unknown>> }> } };
}

/**
 * One study as a PACS answers it, for the patient asked after.
 *
 * @param mrn - The record number the PACS was asked about.
 * @returns A DICOM-shaped study, its descriptions spelling the patient.
 */
function studyAnswer_make(mrn: string): Record<string, unknown> {
  return {
    StudyInstanceUID: '1.2.3',
    StudyDescription: `Brain ${mrn}`,
    PatientName: { value: 'DOE^TEST' },
    PatientID: mrn,
    StudyDate: '20240115',
    series: [{ SeriesInstanceUID: '1.2.3.4', SeriesDescription: 'T1 DOE^TEST', Modality: 'MR' }],
  };
}

/**
 * Serves each created query a distinct id and the study it asked after; the
 * named record number cannot be asked, and its reason quotes the question
 * and its title as CUBE's own refusals do.
 *
 * @param unreachable - A record number whose question fails, or null.
 */
function pacs_stub(unreachable: string | null): void {
  let nextId: number = 100;
  mockCreate.mockImplementation(async (_server: unknown, payload: { query: string; title: string }) => {
    const mrn: string = (JSON.parse(payload.query) as Record<string, string>).PatientID ?? '';
    if (mrn === unreachable) {
      errorStack.stack_push('error', `refused: query ${payload.query} titled ${payload.title}`);
      return { ok: false };
    }
    const id: number = nextId++;
    idToMrn.set(id, mrn);
    return { ok: true, value: { id, owner_username: 'chris' } };
  });
  mockDecode.mockImplementation(async (queryId: number) => ({ ok: true, value: { json: [studyAnswer_make(idToMrn.get(queryId) ?? '')] } }));
}

/**
 * The model as JSON, its actionable paths left out (see the file's header).
 *
 * @param answered - The envelope.
 * @returns The JSON text.
 */
function modelJson_read(answered: Answered): string {
  return JSON.stringify(answered.model, (key: string, value: unknown): unknown => (key === 'vfsPath' || key === 'folderPath' ? undefined : value));
}

/**
 * Everything the answer says in words: rendered text and error text.
 *
 * @param answered - The envelope.
 * @returns The text.
 */
function said_read(answered: Answered): string {
  return `${answered.rendered}${answered.renderedErr ?? ''}`;
}

/**
 * Runs a query line, catching what it says on the err channel.
 *
 * @param words - The words after `query`.
 * @returns The envelope and the err channel's text.
 */
async function query_capture(words: string[]): Promise<{ answered: Answered; err: string }> {
  let err: string = '';
  const sink: OutputSink = {
    data_write: (): void => undefined,
    err_write: (chunk: string | Buffer): void => { err += chunk.toString(); },
    status_write: (): void => undefined,
    progress_write: (): void => undefined,
    event_write: (): void => undefined,
  } as unknown as OutputSink;
  const answered = await sinkScope_run(sink, () => builtin_query(words)) as unknown as Answered;
  return { answered, err };
}

beforeEach(() => {
  jest.clearAllMocks();
  idToMrn.clear();
  errorStack.checkpoint_drain(0);
  process.exitCode = 0;
  mockHeld.mockResolvedValue({ ok: true, value: new Map() });
  mockIndexFind.mockReturnValue(null);
});

afterEach(() => {
  errorStack.checkpoint_drain(0);
  process.exitCode = 0;
});

describe('a cohort asked with --anon', () => {
  it('says no record number in the audit table, and says the stand-in instead', async () => {
    pacs_stub(REAL_TWO);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`, '--anon']) as unknown as Answered;
    expect(said_read(answered)).not.toMatch(REAL_ANY);
    expect(answered.rendered).toContain(token_derive(REAL_ONE));
    expect(answered.rendered).toContain(token_derive(REAL_TWO));
  });

  it('carries the stand-ins in the model, and a fixed reason for a question another patient\'s refusal stopped', async () => {
    pacs_stub(REAL_TWO);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`, '--anon']) as unknown as Answered;
    expect(modelJson_read(answered)).not.toMatch(REAL_ANY);
    const patients = answered.model?.data?.patients ?? [];
    expect(patients.map((patient) => patient.patientId)).toEqual([token_derive(REAL_ONE), token_derive(REAL_TWO)]);
    expect(patients[1]?.error).toBe(QUERY_ANON_FAILED);
    // One person, one token: the patient's row and their studies agree.
    expect(answered.model?.data?.studies?.[0]?.patientId).toBe(token_derive(REAL_ONE));
  });

  it('writes no record number into the CSV, and keeps each patient\'s studies on their row', async () => {
    pacs_stub(null);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`, '--anon', '--csv']) as unknown as Answered;
    expect(answered.rendered).not.toMatch(REAL_ANY);
    expect(answered.rendered).toContain(`"${token_derive(REAL_ONE)}","`);
    expect(answered.rendered).toContain(`"${TEXT_WITHHELD}"`);
  });

  it('shows no record number in the cohort\'s table either', async () => {
    pacs_stub(null);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`, '--anon', '--table']) as unknown as Answered;
    expect(answered.rendered).not.toMatch(REAL_ANY);
    expect(answered.rendered).toContain(token_derive(REAL_TWO));
  });

  it('still shows the record numbers when nobody asked for stand-ins', async () => {
    pacs_stub(null);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`]) as unknown as Answered;
    expect(answered.rendered).toContain(REAL_ONE);
    expect((answered.model?.data?.patients ?? []).map((patient) => patient.patientId)).toEqual([REAL_ONE, REAL_TWO]);
  });

  it('says the question from what was parsed: a positional patient a list replaced, and an escaped value', async () => {
    pacs_stub(null);
    const replaced = await builtin_query([`PatientID:${REAL_ONE}`, '--patients', `${REAL_TWO},MRN-TEST-0003`, '--anon']) as unknown as Answered;
    expect(replaced.model?.data?.expression).toBe(`PatientID:${token_derive(REAL_ONE)} --patients ${token_derive(REAL_TWO)},${token_derive('MRN-TEST-0003')}`);
    const escaped = await builtin_query(['{"PatientID": "MRN\\u002dTEST-0001"}', '--pacsserver', 'PACSDCM,ORTHANC', '--anon']) as unknown as Answered;
    expect(escaped.model?.data?.expression).toBe(`PatientID:${token_derive(REAL_ONE)}`);
  });

  it('names a patient list by what it is, never by its file\'s name', async () => {
    pacs_stub(null);
    mockFileContent.mockResolvedValue({ ok: true, value: `${REAL_ONE}\n${REAL_TWO}\n` });
    const answered = await builtin_query(['--patients', `@/home/chris/${REAL_ONE}.txt`, '--anon']) as unknown as Answered;
    expect(answered.model?.data?.expression).toBe('--patients @‹patient list›');
    expect(modelJson_read(answered)).not.toMatch(REAL_ANY);
  });
});

describe('one patient asked with --anon', () => {
  it('says no record number in the answer or the model, and a fixed progress line', async () => {
    pacs_stub(null);
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon']) as unknown as Answered;
    expect(said_read(answered)).not.toMatch(REAL_ANY);
    expect(modelJson_read(answered)).not.toMatch(REAL_ANY);
    expect(answered.rendered).toContain(token_derive(REAL_ONE));
    expect(mockSpinnerStart.mock.calls.map((call) => call[0])).toEqual([QUERY_ANON_PROGRESS]);
    // The backend's own status words carry the question too, and are not passed on.
    expect(mockSpinnerUpdate).not.toHaveBeenCalled();
  });

  it('withholds descriptions as free text, and never offers the line that would ask again', async () => {
    pacs_stub(null);
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon']) as unknown as Answered;
    const study = answered.model?.data?.studies?.[0];
    expect(study?.description).toBe(TEXT_WITHHELD);
    expect(study?.series[0]?.description).toBe(TEXT_WITHHELD);
    expect(answered.rendered).not.toContain('--fresh');
  });

  it('keeps the paths a surface acts on real', async () => {
    pacs_stub(null);
    const folder: string = `SERVICES/PACS/PACSDCM/${REAL_ONE}-TEST/Brain/T1`;
    mockHeld.mockResolvedValue({ ok: true, value: new Map([['1.2.3.4', { folderPath: folder, fileCount: 3 }]]) });
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon']) as unknown as Answered;
    const study = answered.model?.data?.studies?.[0];
    expect(String(study?.vfsPath)).toContain(`Study_1.2.3_Brain_${REAL_ONE}`);
    expect(study?.series[0]?.folderPath).toBe(folder);
  });

  it('stands in for a value in any shape a PACS sends: other key spellings, numbers, lists, wrapped values', async () => {
    mockCreate.mockResolvedValue({ ok: true, value: { id: 7, owner_username: 'chris' } });
    mockDecode.mockResolvedValue({ ok: true, value: { json: [
      { StudyInstanceUID: '1.2.3', patient_id: REAL_ONE, patient_name: 'DOE^TEST', series: [] },
      { StudyInstanceUID: '1.2.5', PatientID: 987650001, PatientName: ['DOE^TEST'], AccessionNumber: { value: 987650002 }, series: [] },
    ] } });
    for (const format of [[], ['--table'], ['--csv']]) {
      const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon', ...format]) as unknown as Answered;
      expect(said_read(answered)).not.toMatch(REAL_ANY);
      expect(modelJson_read(answered)).not.toMatch(REAL_ANY);
    }
  });

  it('says a failed question\'s reason in fixed words, its title and question withheld', async () => {
    pacs_stub(REAL_ONE);
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--title', `audit ${REAL_ONE}`, '--anon']) as unknown as Answered;
    expect(said_read(answered)).not.toMatch(REAL_ANY);
    expect(answered.renderedErr).toContain(QUERY_ANON_FAILED);
  });

  it('leaves the session only fixed words on the error stack, which is what a surface reads as the line\'s errors', async () => {
    pacs_stub(REAL_ONE);
    await builtin_query([`PatientID:${REAL_ONE}`, '--anon']);
    const left: string[] = errorStack.stack_getAll().map((message) => message.message);
    expect(left).toEqual([QUERY_ANON_FAILED]);
  });

  it('still says the reason as it was given without --anon', async () => {
    pacs_stub(REAL_ONE);
    const answered = await builtin_query([`PatientID:${REAL_ONE}`]) as unknown as Answered;
    expect(answered.renderedErr).toContain(REAL_ONE);
  });
});

describe('a line refused under --anon', () => {
  it('does not echo an expression it could not read', async () => {
    const answered = await builtin_query([`PatientID:${REAL_ONE},nocolon:`, '--anon']) as unknown as Answered;
    expect(answered.renderedErr).toContain('Invalid expression');
    expect(said_read(answered)).not.toMatch(REAL_ANY);
  });

  it('does not quote a word the parser could not place', async () => {
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon', `--note-${REAL_ONE}`]) as unknown as Answered;
    expect(answered.renderedErr).toContain('withheld under --anon');
    expect(said_read(answered)).not.toMatch(REAL_ANY);
  });

  it('withholds the line\'s words when --anon is given with a value, as --anon=true', async () => {
    for (const words of [[`--${REAL_ONE}`, '--anon=true'], [REAL_ONE, '--anon=true']]) {
      const answered = await builtin_query(words) as unknown as Answered;
      expect(answered.renderedErr).toContain('withheld under --anon');
      expect(said_read(answered)).not.toMatch(REAL_ANY);
    }
  });

  it('does not name a patient list it could not read', async () => {
    mockFileContent.mockResolvedValue({ ok: false });
    const answered = await builtin_query(['--patients', `@/home/chris/${REAL_ONE}.txt`, '--anon']) as unknown as Answered;
    expect(said_read(answered)).not.toMatch(REAL_ANY);
    expect(errorStack.stack_getAll().map((message) => message.message).join('\n')).not.toMatch(REAL_ANY);
  });

  it('refuses a record number that is not a string, before any question goes out, quoting none of it', async () => {
    for (const value of ['987650001', '["MRN-TEST-0001"]', '{"id": "MRN-TEST-0001"}']) {
      const answered = await builtin_query([`{"PatientID": ${value}}`, '--anon']) as unknown as Answered;
      expect(answered.status).toBe('error');
      expect(said_read(answered)).not.toMatch(REAL_ANY);
    }
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('asks a number for a key that names nobody as its decimal, as it always did', async () => {
    pacs_stub(null);
    const answered = await builtin_query(['{"SeriesNumber": 7}']) as unknown as Answered;
    expect(answered.status).toBe('ok');
    expect(JSON.parse(mockCreate.mock.calls[0]?.[1].query ?? '{}')).toEqual({ SeriesNumber: '7' });
  });

  it('refuses every identifier that is not a string, an accession and a name among them', async () => {
    for (const json of ['{"AccessionNumber": 987650002}', '{"PatientName": ["DOE^TEST"]}', '{"OtherPatientIDs": 987650003}']) {
      const answered = await builtin_query([json, '--anon']) as unknown as Answered;
      expect(answered.status).toBe('error');
      expect(said_read(answered)).not.toMatch(REAL_ANY);
    }
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe('the question as shown under --anon', () => {
  /** A question that names a patient every way a key can, and asks two servers so the model carries it. */
  const QUESTION: string = [
    'PatientBirthName:DOE^TEST', 'PatientComments:MRN-TEST-0001', '00100020:MRN-TEST-0002', 'Unheard:MRN-TEST-0003',
    'PatientBirthDate:19900101-19901231', 'Modality:MR', 'SeriesDate:MRN-TEST-0004', 'StudyDate:20240115-20240220', 'AccessionNumber:ACC-TEST-01',
  ].join(',');

  it('shows only the keys it knows, each value validated or stood in; every other term withheld whole', async () => {
    pacs_stub(null);
    const answered = await builtin_query([QUESTION, '--pacsserver', 'PACSDCM,ORTHANC', '--anon']) as unknown as Answered;
    const withheld: string = `${TEXT_WITHHELD},`.repeat(5);
    expect(answered.model?.data?.expression).toBe(`${withheld}Modality:MR,SeriesDate:${TEXT_WITHHELD},StudyDate:20240101-20240201,AccessionNumber:${token_derive('ACC-TEST-01')}`);
    expect(modelJson_read(answered)).not.toMatch(/MRN-TEST-|DOE|1990|ACC-TEST/);
  });

  it('withholds a date range that is not one, and a key it does not know, whatever it names', async () => {
    pacs_stub(null);
    for (const term of [`StudyDate:20240101-${REAL_ONE}`, `StudyID:${REAL_ONE}`, 'PatientComments:DOE^TEST', 'RequestingPhysician:DOE^TEST']) {
      const answered = await builtin_query([`${term},Modality:MR`, '--pacsserver', 'PACSDCM,ORTHANC', '--anon']) as unknown as Answered;
      expect(answered.model?.data?.expression).toMatch(new RegExp(`^(StudyDate:)?${TEXT_WITHHELD},Modality:MR$`));
      expect(said_read(answered)).not.toMatch(REAL_ANY);
    }
  });

  it('asks the PACS exactly what was typed', async () => {
    pacs_stub(null);
    await builtin_query([QUESTION, '--pacsserver', 'PACSDCM,ORTHANC', '--anon']);
    const asked: Record<string, string> = JSON.parse(mockCreate.mock.calls[0]?.[1].query ?? '{}') as Record<string, string>;
    expect(asked['PatientComments']).toBe(REAL_ONE);
    expect(asked['00100020']).toBe(REAL_TWO);
  });
});

describe('dates and modalities an answer carries, under --anon', () => {
  it('withholds a date that is not a date and a modality that is not a DICOM code, on every display', async () => {
    mockCreate.mockResolvedValue({ ok: true, value: { id: 9, owner_username: 'chris' } });
    mockDecode.mockResolvedValue({ ok: true, value: { json: [{
      StudyInstanceUID: '1.2.3', PatientID: REAL_ONE, StudyDate: REAL_TWO, ModalitiesInStudy: 'DOE^TEST',
      series: [{ SeriesInstanceUID: '1.2.3.4', SeriesDescription: 'T1', Modality: 'MRN-TEST-0003' }],
    }] } });
    for (const format of [[], ['--table'], ['--csv'], ['--series']]) {
      const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon', ...format]) as unknown as Answered;
      expect(said_read(answered)).not.toMatch(REAL_ANY);
      expect(modelJson_read(answered)).not.toMatch(REAL_ANY);
    }
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon']) as unknown as Answered;
    const study = answered.model?.data?.studies?.[0];
    expect(study?.date).toBe('');
    expect(study?.modalities).toBe(TEXT_WITHHELD);
    expect(study?.series[0]?.modality).toBe(TEXT_WITHHELD);
  });

  it('withholds an answer\'s date written any other way, record number and all', async () => {
    mockCreate.mockResolvedValue({ ok: true, value: { id: 9, owner_username: 'chris' } });
    mockDecode.mockResolvedValue({ ok: true, value: { json: [{ StudyInstanceUID: '1.2.3', PatientID: REAL_ONE, StudyDate: `2024-01-15 ${REAL_ONE}`, series: [] }] } });
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon', '--csv']) as unknown as Answered;
    expect(said_read(answered)).not.toMatch(REAL_ANY);
    expect(modelJson_read(answered)).not.toMatch(REAL_ANY);
  });

  it('keeps a real date (to its month) and a real modality list', async () => {
    mockCreate.mockResolvedValue({ ok: true, value: { id: 9, owner_username: 'chris' } });
    mockDecode.mockResolvedValue({ ok: true, value: { json: [{ StudyInstanceUID: '1.2.3', PatientID: REAL_ONE, StudyDate: '20240115', ModalitiesInStudy: 'MR\\CT', series: [] }] } });
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon']) as unknown as Answered;
    const study = answered.model?.data?.studies?.[0];
    expect(study?.date).toBe('20240101');
    expect(study?.modalities).toBe('MR\\CT');
  });
});

describe('values an answer shows under --anon, each validated', () => {
  beforeEach(() => {
    mockCreate.mockResolvedValue({ ok: true, value: { id: 9, owner_username: 'chris' } });
  });

  it('withholds a date or a range end that is no calendar date', async () => {
    mockDecode.mockResolvedValue({ ok: true, value: { json: [{ StudyInstanceUID: '1.2.3', PatientID: REAL_ONE, StudyDate: '98769901', series: [] }] } });
    const answered = await builtin_query(['StudyDate:98769901-20240101', '--pacsserver', 'PACSDCM,ORTHANC', '--anon']) as unknown as Answered;
    expect(answered.model?.data?.expression).toBe(`StudyDate:${TEXT_WITHHELD}`);
    expect(answered.model?.data?.studies?.[0]?.date).toBe('');
    expect(said_read(answered)).not.toContain('98769901');
  });

  it('withholds a UID that is not one, a count that is not a whole number, and keeps the path that acts', async () => {
    const study: string = `${REAL_ONE}.9`;
    mockDecode.mockResolvedValue({ ok: true, value: { json: [{
      StudyInstanceUID: study, PatientID: REAL_ONE,
      series: [{ SeriesInstanceUID: 'DOE^TEST', NumberOfSeriesRelatedInstances: '-3', Modality: 'MR' }, { SeriesInstanceUID: '1.2.3.4', NumberOfSeriesRelatedInstances: '12', Modality: 'MR' }],
    }] } });
    mockHeld.mockResolvedValue({ ok: true, value: new Map([['1.2.3.4', { folderPath: 'SERVICES/PACS/x', fileCount: 2.5 }]]) });
    for (const format of [[], ['--series'], ['--csv', '--series']]) {
      const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon', ...format]) as unknown as Answered;
      expect(said_read(answered)).not.toMatch(REAL_ANY);
      expect(modelJson_read(answered)).not.toMatch(REAL_ANY);
      const shown = answered.model?.data?.studies?.[0];
      expect(shown?.studyUID).toMatch(/^‹uid [0-9a-f]+›$/);
      expect(shown?.series[0]?.seriesUID).toMatch(/^‹uid [0-9a-f]+›$/);
      expect(shown?.series[0]?.fileCount).toBeUndefined();
      expect(shown?.series[1]?.fileCount).toBe(12);
      expect(shown?.series[1]?.pulledFiles).toBeUndefined();
      expect(String(shown?.vfsPath)).toContain(study);
    }
  });

  it('withholds a replay\'s answered time that does not read as a timestamp', async () => {
    mockIndexFind.mockReturnValueOnce({ queryId: 9, server: 'PACSDCM', criteria: { PatientID: REAL_ONE }, owner: 'chris', answeredAt: `${REAL_TWO} DOE^TEST`, hasResult: true });
    mockDecode.mockResolvedValue({ ok: true, value: { json: [studyAnswer_make(REAL_ONE)] } });
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon', '--csv']) as unknown as Answered;
    expect(said_read(answered)).not.toMatch(REAL_ANY);
    expect(modelJson_read(answered)).not.toMatch(REAL_ANY);
  });
});

describe('values an answer shows under --anon, read whole and strictly', () => {
  beforeEach(() => {
    mockCreate.mockResolvedValue({ ok: true, value: { id: 9, owner_username: 'chris' } });
  });

  it('reads a count only from a value that is digits and nothing else', async () => {
    mockDecode.mockResolvedValue({ ok: true, value: { json: [{ StudyInstanceUID: '1.2.3', PatientID: REAL_ONE, series: [{ SeriesInstanceUID: '1.2.3.4', NumberOfSeriesRelatedInstances: '987650001 (record number)', Modality: 'MR' }] }] } });
    for (const format of [[], ['--series'], ['--csv', '--series']]) {
      const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon', ...format]) as unknown as Answered;
      expect(said_read(answered)).not.toContain('987650001');
      expect(answered.model?.data?.studies?.[0]?.series[0]?.fileCount).toBeUndefined();
    }
  });

  it('shows every UID as its stand-in, whatever its shape, two UIDs two stand-ins, the real one only in the path', async () => {
    mockDecode.mockResolvedValue({ ok: true, value: { json: [{ StudyInstanceUID: '987654321', PatientID: REAL_ONE, series: [
      { SeriesInstanceUID: '1.02.3', Modality: 'MR' }, { SeriesInstanceUID: '1.2.840.10008.1', Modality: 'MR' }, { SeriesInstanceUID: '1.0.3', Modality: 'MR' },
    ] }] } });
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon']) as unknown as Answered;
    const study = answered.model?.data?.studies?.[0];
    expect(study?.studyUID).toMatch(/^‹uid [0-9a-f]+›$/);
    const uids: unknown[] = (study?.series ?? []).map((series) => series.seriesUID);
    for (const uid of uids) expect(uid).toMatch(/^‹uid [0-9a-f]+›$/);
    expect(new Set(uids).size).toBe(3);
    expect(modelJson_read(answered)).not.toContain('1.2.840.10008.1');
    expect(String(study?.series[1]?.vfsPath)).toContain('1.2.840.10008.1');
  });

  it('reads a count as a DICOM IS: a sign allowed, no more than an IS holds', async () => {
    mockDecode.mockResolvedValue({ ok: true, value: { json: [{ StudyInstanceUID: '1.2.3', PatientID: REAL_ONE, series: [
      { SeriesInstanceUID: '1.2.3.4', NumberOfSeriesRelatedInstances: '+12', Modality: 'MR' },
      { SeriesInstanceUID: '1.2.3.5', NumberOfSeriesRelatedInstances: '987654321001', Modality: 'MR' },
    ] }] } });
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon', '--series']) as unknown as Answered;
    const series = answered.model?.data?.studies?.[0]?.series ?? [];
    expect(series[0]?.fileCount).toBe(12);
    expect(series[1]?.fileCount).toBeUndefined();
    expect(said_read(answered)).not.toContain('987654321001');
  });

  it('keeps two servers CUBE does not list apart, so each patient row joins only its own studies', async () => {
    pacs_stub(null);
    const plain = await builtin_query(['--patients', REAL_ONE, '--pacsserver', 'ORTHANC,OTHER', '--csv']) as unknown as Answered;
    const answered = await builtin_query(['--patients', REAL_ONE, '--pacsserver', 'ORTHANC,OTHER', '--anon', '--csv']) as unknown as Answered;
    const rows = (text: string): number => text.trim().split('\n').length;
    expect(rows(answered.rendered)).toBe(rows(plain.rendered));
    const servers: unknown[] = (answered.model?.data?.patients ?? []).map((patient) => patient.server);
    expect(new Set(servers).size).toBe(2);
    expect(said_read(answered)).not.toMatch(/ORTHANC|OTHER/);
  });

  it('names no server CUBE does not list, on the model, its rows or the CSV', async () => {
    pacs_stub(null);
    for (const words of [[`PatientID:${REAL_ONE}`, '--pacsserver', REAL_TWO], ['--patients', `${REAL_ONE},MRN-TEST-0003`, '--pacsserver', `PACSDCM,${REAL_TWO}`, '--csv']]) {
      const answered = await builtin_query([...words, '--anon']) as unknown as Answered;
      expect(said_read(answered)).not.toContain(REAL_TWO);
      expect(JSON.stringify(answered.model)).not.toContain(REAL_TWO);
    }
    const listed = await builtin_query([`PatientID:${REAL_ONE}`, '--pacsserver', 'PACSDCM', '--anon']) as unknown as Answered;
    expect((listed.model?.data as { pacsName?: string } | undefined)?.pacsName).toBe('PACSDCM');
  });

  it('withholds an answered time whose date is no calendar date, or whose fraction runs long', async () => {
    for (const at of ['2025-02-30T12:00:00Z', '2024-01-15T12:00:00.987654321Z']) {
      mockIndexFind.mockReturnValueOnce({ queryId: 9, server: 'PACSDCM', criteria: { PatientID: REAL_ONE }, owner: 'chris', answeredAt: at, hasResult: true });
      mockDecode.mockResolvedValue({ ok: true, value: { json: [studyAnswer_make(REAL_ONE)] } });
      const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon', '--csv']) as unknown as Answered;
      expect(said_read(answered)).not.toContain(at);
      expect(modelJson_read(answered)).not.toContain(at);
    }
  });
});

describe('what a JSON question may ask, apart from what an answer shows', () => {
  it('reads a key as the DICOM dictionary does: any UI tag is a string, any other number its decimal', async () => {
    for (const json of ['{"0040A171": 1}', '{"(0008,0058)": 2}']) {
      const answered = await builtin_query([json, '--anon']) as unknown as Answered;
      expect(answered.status).toBe('error');
    }
    expect(mockCreate).not.toHaveBeenCalled();
    pacs_stub(null);
    const answered = await builtin_query(['{"00200011": 7}']) as unknown as Answered;
    expect(answered.status).toBe('ok');
    expect(JSON.parse(mockCreate.mock.calls[0]?.[1].query ?? '{}')).toEqual({ '00200011': '7' });
  });

  it('decodes a double-quoted word exactly as the kernel reads it, so the pane builds what the kernel asks', async () => {
    const { shellWords_tokenize } = await import('../src/lib/parser.js');
    const { line_split, word_write } = await import('@fnndsc/menu');
    const typed: string = 'pacs query "PatientID:TEST\\$12" "a\\qb\\`c"';
    const kernel: string[] = shellWords_tokenize(typed).map((word: { value: string }): string => word.value);
    expect(line_split(typed)).toEqual(kernel);
    const operand: string = kernel[2] as string;
    expect(operand).toBe('PatientID:TEST$12');
    expect(shellWords_tokenize(`pacs query ${word_write(operand)}`).map((word: { value: string }): string => word.value)[2]).toBe(operand);
  });

  it('refuses a number for any UID, by a keyword ending in UID or by its tag', async () => {
    for (const json of ['{"FrameOfReferenceUID": 1.2}', '{"referencedsopinstanceuid": 5}', '{"00200052": 1}', '{"(0020,0052)": 1}']) {
      const answered = await builtin_query([json, '--anon']) as unknown as Answered;
      expect(answered.status).toBe('error');
    }
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('refuses a number for an identifier written as its DICOM tag, and for a UID', async () => {
    for (const json of ['{"00100020": 987650001}', '{"(0010,0020)": 987650001}', '{"StudyInstanceUID": 1.2}']) {
      const answered = await builtin_query([json, '--anon']) as unknown as Answered;
      expect(answered.status).toBe('error');
    }
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('asks a date written as a number as its decimal, as it always did', async () => {
    pacs_stub(null);
    const answered = await builtin_query(['{"StudyDate": 20260101}']) as unknown as Answered;
    expect(answered.status).toBe('ok');
    expect(JSON.parse(mockCreate.mock.calls[0]?.[1].query ?? '{}')).toEqual({ StudyDate: '20260101' });
  });
});

describe('the grammar a surface reads and writes a query line with', () => {
  it('is the kernel\'s own: every option, whether it takes a value, and whether a missing value is asked', async () => {
    const { PACS_QUERY_OPTIONS } = await import('@fnndsc/menu');
    const { QUERY_GRAMMAR } = await import('../src/builtins/net/query.args.js');
    const kernel = Object.values(QUERY_GRAMMAR.options).map((option: { long: string; value?: unknown; asks?: boolean }) => ({ long: option.long, value: option.value !== undefined, asks: option.asks === true }));
    const byName = (a: { long: string }, b: { long: string }): number => a.long.localeCompare(b.long);
    expect([...PACS_QUERY_OPTIONS].sort(byName)).toEqual(kernel.sort(byName));
  });
});

describe('the hint for a key a PACS ignores, under --anon', () => {
  let home: string;
  const env: string | undefined = process.env['XDG_CONFIG_HOME'];

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'query-anon-'));
    fs.mkdirSync(path.join(home, 'mise'));
    fs.writeFileSync(path.join(home, 'mise', 'pacs.json'), JSON.stringify({ ignoredKeys: { PACSDCM: ['PatientID'] } }));
    process.env['XDG_CONFIG_HOME'] = home;
  });

  afterEach(() => {
    if (env === undefined) delete process.env['XDG_CONFIG_HOME'];
    else process.env['XDG_CONFIG_HOME'] = env;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('names no server it was asked of, whatever the selector said', async () => {
    fs.writeFileSync(path.join(home, 'mise', 'pacs.json'), JSON.stringify({ ignoredKeys: { [REAL_TWO]: ['StudyDescription'] } }));
    pacs_stub(null);
    const { err } = await query_capture([`PatientID:${REAL_ONE},StudyDescription:x`, '--pacsserver', REAL_TWO, '--anon']);
    expect(err).toContain('the PACS ignores StudyDescription');
    expect(err).not.toMatch(REAL_ANY);
  });

  it('names the key and not what was asked of it', async () => {
    pacs_stub(null);
    const { err } = await query_capture([`PatientID:${REAL_ONE}`, '--anon']);
    expect(err).toContain('ignores PatientID');
    expect(err).not.toMatch(REAL_ANY);
  });
});
