/**
 * @file `query --anon`: no real record number reaches anything a person or
 * a surface reads.
 *
 * A cohort's patient rows are built from what was ASKED, not from what came
 * back, so standing in for the decoded payload alone leaves every MRN the
 * operator typed in the audit table, the model's patients and the CSV. The
 * record numbers here are obviously fake; the claim is that none of them
 * appears, and that the stand-in the rows carry is the one the studies do.
 *
 * The model's `vfsPath` fields are left out of the model check on purpose:
 * the path spells the question, and the single-patient path holds it in the
 * model by design so a surface's controls act on the real query without
 * showing it.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { chrisHelp_install } from './support/chrisHelp.js';
import { cuminMock_install } from './support/cuminMock.js';

chrisHelp_install();

/** Fake record numbers: nothing here is anybody's. */
const REAL_ONE: string = 'MRN-TEST-0001';
const REAL_TWO: string = 'MRN-TEST-0002';
/** What every fake record number has in common, for a blanket check. */
const REAL_STEM: RegExp = /MRN-TEST-/;

const mockCreate = jest.fn<(server: unknown, payload: { query: string }) => Promise<unknown>>();
const mockDrain = jest.fn((): Array<{ message: string }> => []);
const mockGetAll = jest.fn((): unknown[] => []);
const mockSpinnerStart = jest.fn<(message: string, quiet?: boolean) => void>();
const idToMrn: Map<number, string> = new Map();

cuminMock_install(() => ({
  seriesStorage_resolve: jest.fn(async () => ({ ok: false })),
  seriesStorage_resolveMany: jest.fn(async () => ({ ok: true, value: new Map() })),
  tag_extractValue: (v: unknown) => (v && typeof v === 'object' && 'value' in v ? String((v as { value?: unknown }).value ?? '') : String(v ?? '')),
  studies_extractFromDecoded: jest.fn(() => []),
  series_extractFromStudy: jest.fn(() => []),
  envelope_ok: (rendered: string, model?: unknown) => ({ status: 'ok', rendered, model }),
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => ({ status: 'error', rendered, renderedErr }),
  errorStack: { stack_push: jest.fn(), stack_pop: jest.fn(), stack_getAll: mockGetAll, checkpoint_mark: jest.fn(() => 1), checkpoint_drain: mockDrain },
  Ok: (value: unknown) => ({ ok: true, value }),
  Err: () => ({ ok: false }),
  chrisContext: { current_get: jest.fn(async () => null), ChRISuser_get: jest.fn(async () => 'chris') },
  Context: { PACSserver: 'PACSserver', ChRISuser: 'ChRISuser' },
  pacsQuery_get: jest.fn(async () => ({ ok: true, value: { status: 'succeeded' } })),
  pacsQuery_resultDecode: jest.fn(async (queryId: number) => ({ ok: true, value: { json: [studyAnswer_make(idToMrn.get(queryId) ?? '')] } })),
  pacsQueries_create: mockCreate,
  listCache_get: () => ({ cache_invalidate: jest.fn() }),
  queryIndex_get: () => ({ entry_note: jest.fn(), entry_find: jest.fn(() => null), entry_drop: jest.fn() }),
  pacsServers_list: jest.fn(async () => ({ ok: true, value: [{ id: 1, identifier: 'PACSDCM' }] })),
}));
jest.unstable_mockModule('@fnndsc/chili/screen/screen.js', () => ({ screen: { table_output: jest.fn() } }));
jest.unstable_mockModule('../src/lib/spinner.js', () => ({
  spinner: { start: mockSpinnerStart, stop: jest.fn(), updateMessage: jest.fn() },
}));
jest.unstable_mockModule('../src/builtins/utils.js', () => ({
  error_stripDebugPrefix: (message: string): string => message,
  path_resolve: async (path: string): Promise<string> => path,
}));

const { builtin_query } = await import('../src/builtins/net/query.js');
const { token_derive } = await import('@fnndsc/salsa');

/** What a command answered with, as these checks read it. */
interface Answered {
  status: string;
  rendered: string;
  renderedErr?: string;
  model?: { data?: { patients?: Array<Record<string, unknown>>; studies?: Array<Record<string, unknown>> } };
}

/**
 * One study as a PACS answers it, for the patient asked after.
 *
 * @param mrn - The record number the PACS was asked about.
 * @returns A DICOM-shaped study.
 */
function studyAnswer_make(mrn: string): Record<string, unknown> {
  return {
    StudyInstanceUID: '1.2.3',
    StudyDescription: 'Brain Study',
    PatientName: { value: 'TEST^PATIENT' },
    PatientID: mrn,
    StudyDate: '20240101',
    series: [{ SeriesInstanceUID: '1.2.3.4', SeriesDescription: 'T1', Modality: 'MR' }],
  };
}

/**
 * Serves each created query a distinct id; the named record number cannot
 * be asked, and its reason quotes the question as CUBE's own refusals do.
 *
 * @param unreachable - A record number whose question fails, or null.
 */
function pacs_stub(unreachable: string | null): void {
  let nextId: number = 100;
  mockCreate.mockImplementation(async (_server: unknown, payload: { query: string }) => {
    const mrn: string = (JSON.parse(payload.query) as Record<string, string>).PatientID ?? '';
    if (mrn === unreachable) return { ok: false };
    const id: number = nextId++;
    idToMrn.set(id, mrn);
    return { ok: true, value: { id, owner_username: 'chris' } };
  });
  mockDrain.mockReturnValue(unreachable === null ? [] : [{ message: `refused: query {"PatientID":"${unreachable}"}` }]);
}

/**
 * The model as JSON, its query paths left out (see the file's header).
 *
 * @param answered - The envelope.
 * @returns The JSON text.
 */
function modelJson_read(answered: Answered): string {
  return JSON.stringify(answered.model, (key: string, value: unknown): unknown => (key === 'vfsPath' ? undefined : value));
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

beforeEach(() => {
  jest.clearAllMocks();
  idToMrn.clear();
  process.exitCode = 0;
  mockGetAll.mockReturnValue([]);
});

describe('a cohort asked with --anon', () => {
  it('says no record number in the audit table, and says the stand-in instead', async () => {
    pacs_stub(REAL_TWO);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`, '--anon']) as unknown as Answered;
    expect(said_read(answered)).not.toMatch(REAL_STEM);
    expect(answered.rendered).toContain(token_derive(REAL_ONE));
    expect(answered.rendered).toContain(token_derive(REAL_TWO));
  });

  it('carries the stand-ins, not the record numbers, in the model', async () => {
    pacs_stub(REAL_TWO);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`, '--anon']) as unknown as Answered;
    expect(modelJson_read(answered)).not.toMatch(REAL_STEM);
    const patients = answered.model?.data?.patients ?? [];
    expect(patients.map((patient) => patient.patientId)).toEqual([token_derive(REAL_ONE), token_derive(REAL_TWO)]);
    // The reason a question went unasked is said in the same token.
    expect(String(patients[1]?.error)).toContain(token_derive(REAL_TWO));
    // One person, one token: the patient's row and their studies agree.
    expect(answered.model?.data?.studies?.[0]?.patientId).toBe(token_derive(REAL_ONE));
  });

  it('writes no record number into the CSV, and keeps each patient\'s studies on their row', async () => {
    pacs_stub(null);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`, '--anon', '--csv']) as unknown as Answered;
    expect(answered.rendered).not.toMatch(REAL_STEM);
    expect(answered.rendered).toContain(`"${token_derive(REAL_ONE)}","`);
    expect(answered.rendered).toContain('"Brain Study"');
  });

  it('shows no record number in the cohort\'s table either', async () => {
    pacs_stub(null);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`, '--anon', '--table']) as unknown as Answered;
    expect(answered.rendered).not.toMatch(REAL_STEM);
    expect(answered.rendered).toContain(token_derive(REAL_TWO));
  });

  it('still shows the record numbers when nobody asked for stand-ins', async () => {
    pacs_stub(null);
    const answered = await builtin_query(['--patients', `${REAL_ONE},${REAL_TWO}`]) as unknown as Answered;
    expect(answered.rendered).toContain(REAL_ONE);
    expect((answered.model?.data?.patients ?? []).map((patient) => patient.patientId)).toEqual([REAL_ONE, REAL_TWO]);
  });
});

describe('one patient asked with --anon', () => {
  it('says no record number in the answer, the model or the spinner', async () => {
    pacs_stub(null);
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon']) as unknown as Answered;
    expect(said_read(answered)).not.toMatch(REAL_STEM);
    expect(modelJson_read(answered)).not.toMatch(REAL_STEM);
    expect(mockSpinnerStart.mock.calls.map((call) => call[0]).join('\n')).not.toMatch(REAL_STEM);
    expect(answered.rendered).toContain(token_derive(REAL_ONE));
  });

  it('says the reason a question failed in the stand-in\'s terms', async () => {
    pacs_stub(REAL_ONE);
    mockGetAll.mockReturnValue([{ message: `refused: query {"PatientID":"${REAL_ONE}"}` }]);
    const answered = await builtin_query([`PatientID:${REAL_ONE}`, '--anon']) as unknown as Answered;
    expect(said_read(answered)).not.toMatch(REAL_STEM);
    expect(answered.renderedErr).toContain(token_derive(REAL_ONE));
  });

  it('does not echo a line it could not read', async () => {
    const answered = await builtin_query([`PatientID:${REAL_ONE},nocolon:`, '--anon']) as unknown as Answered;
    expect(answered.renderedErr).toContain('Invalid expression');
    expect(said_read(answered)).not.toMatch(REAL_STEM);
  });

  it('still says the reason as it was given without --anon', async () => {
    pacs_stub(REAL_ONE);
    mockGetAll.mockReturnValue([{ message: `refused: query {"PatientID":"${REAL_ONE}"}` }]);
    const answered = await builtin_query([`PatientID:${REAL_ONE}`]) as unknown as Answered;
    expect(answered.renderedErr).toContain(REAL_ONE);
  });
});
