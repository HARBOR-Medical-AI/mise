/**
 * @file A PACS answer made screen-safe: what `query --anon` prints and hands
 * a surface.
 *
 * A demo runs against a live hospital PACS, and everything the query itself
 * says lands on a projector: its rows, its model, its progress line, its
 * reasons. Under `--anon` every one of those says no patient. The answer's
 * model is built from what the PACS really said, so its paths and the
 * held-state reconciliation work on the real answer, and only then is it
 * given its display form. A path a surface acts on stays real: `vfsPath`,
 * the `@STD`/`@SER` handle targets and `folderPath`.
 *
 * What this is not: a mask on the line as typed. The operator's own line,
 * and whatever they carry onward from it, is theirs.
 *
 * Key components:
 * - pacsModel_standIn: the model's display form.
 * - expressionShown_build: the question as shown, from its parsed terms.
 * - anonAnswer_run: runs a query line so no reason it leaves names anyone.
 * - QUERY_ANON_PROGRESS, QUERY_ANON_FAILED, QUERY_ANON_REFUSED: the fixed words.
 *
 * Typical usage:
 * ```ts
 * const shown: PacsQueryModel = pacsModel_standIn(model, expressionShown_build(terms, null));
 * ```
 *
 * Dependencies: salsa's stand-ins.
 */
import { errorStack, type StackMessage } from '@fnndsc/fond';
import { modality_isKnown, type CommandEnvelope, type PacsPatient, type PacsProvenance, type PacsQueryModel, type PacsSeries, type PacsStudy } from '@fnndsc/menu';
import { date_isReal, field_standIn, token_derive } from '@fnndsc/salsa';

/** The progress line under `--anon`: it names no question. */
export const QUERY_ANON_PROGRESS: string = 'Querying PACS (anonymised)...';

/** Why a question failed, under `--anon`: a reason from a PACS may name anyone. */
export const QUERY_ANON_FAILED: string = 'query: the question could not be answered; the reason is withheld under --anon';

/** Why a line was refused, under `--anon`: a refusal may quote the line. */
export const QUERY_ANON_REFUSED: string = 'query: the line was refused; the reason is withheld under --anon';

/** What free text (a description) reads as under `--anon`. */
export const TEXT_WITHHELD: string = '‹withheld›';

/** A patient list named by its file, as shown: the file's name may name a patient. */
const PATIENT_LIST_SHOWN: string = '@‹patient list›';

/** A DICOM date, or a range of them, as a query writes one: `D`, `D-D`, `-D`, `D-`. */
const DATE_RANGE: RegExp = /^(?:\d{8}|\d{8}-|-\d{8}|\d{8}-\d{8})$/;

/**
 * A date or a date range, each date coarsened to its month; null for
 * anything else.
 *
 * @param value - The value asked.
 * @returns The range as shown, or null to withhold it.
 */
function dateRange_show(value: string): string | null {
  if (!DATE_RANGE.test(value)) return null;
  const ends: string[] = value.split('-');
  // Every end a real calendar date, or the range says nothing at all.
  if (!ends.every((date: string): boolean => date === '' || date_isReal(date))) return null;
  return ends.map((date: string): string => (date === '' ? '' : field_standIn('StudyDate', date))).join('-');
}

/**
 * A modality list as shown: only when every code in it is a DICOM one.
 *
 * @param value - The value.
 * @returns It, or null to withhold it.
 */
function modality_show(value: string): string | null {
  return modality_isKnown(value) ? value : null;
}

/**
 * A record number as shown: its stand-in.
 *
 * @param value - The record number.
 * @returns The stand-in.
 */
function patientId_show(value: string): string {
  return field_standIn('PatientID', value);
}

/**
 * A name as shown: its stand-in.
 *
 * @param value - The name.
 * @returns The stand-in.
 */
function patientName_show(value: string): string {
  return field_standIn('PatientName', value);
}

/**
 * The keys a question may show under `--anon`, each with how its value is
 * shown: a stand-in, or the value once it is validated (null withholds it).
 * A key not here is withheld whole, whatever it is: an allowlist, because
 * a key nobody thought of is exactly the one that leaks.
 */
const TERM_SHOWN: ReadonlyMap<string, (value: string) => string | null> = new Map<string, (value: string) => string | null>([
  ['PatientID', patientId_show],
  ['PatientName', patientName_show],
  ['AccessionNumber', token_derive],
  ['StudyInstanceUID', token_derive],
  ['SeriesInstanceUID', token_derive],
  ['Modality', modality_show],
  ['ModalitiesInStudy', modality_show],
  ['StudyDate', dateRange_show],
  ['SeriesDate', dateRange_show],
]);

/**
 * One term of a question, as shown: its key in DICOM's spelling and each
 * value as that key shows it, or the term withheld whole.
 *
 * @param key - The key, as typed.
 * @param values - Its values.
 * @returns The term as shown.
 */
function term_show(key: string, values: ReadonlyArray<string>): string {
  const plain: string = key.replace(/_/g, '').toLowerCase();
  const field: string | undefined = [...TERM_SHOWN.keys()].find((one: string): boolean => one.toLowerCase() === plain);
  const value_show: ((value: string) => string | null) | undefined = field === undefined ? undefined : TERM_SHOWN.get(field);
  if (field === undefined || value_show === undefined) return TEXT_WITHHELD;
  return `${field}:${values.map((value: string): string => value_show(value) ?? TEXT_WITHHELD).join(',')}`;
}

/**
 * The `--patients` value, as shown: each listed patient's stand-in, or the
 * placeholder for a file.
 *
 * @param patientsArg - The flag's value.
 * @returns The value as shown.
 */
function patientsArg_show(patientsArg: string): string {
  if (patientsArg.startsWith('@')) return PATIENT_LIST_SHOWN;
  return patientsArg.split(',')
    .map((entry: string): string => entry.trim())
    .filter((entry: string): boolean => entry !== '')
    .map((entry: string): string => field_standIn('PatientID', entry))
    .join(',');
}

/**
 * The question as shown under `--anon`, built from its parsed terms and its
 * patient list, never from the typed text: a value spelled with escapes, or
 * a term a `--patients` list replaced, is stood in all the same. Only keys
 * it recognises are shown, each value validated or stood in; any other term
 * is withheld whole. What is asked of the PACS is unchanged.
 *
 * @param terms - The parsed terms, each with its values.
 * @param patientsArg - The `--patients` value, or null.
 * @returns The `Key:Value[,…] [--patients …]` form, every value as shown.
 *
 * @example
 * ```ts
 * expressionShown_build({ PatientID: ['MRN-TEST-0001'], Modality: ['MR'] }, null); // 'PatientID:<token>,Modality:MR'
 * ```
 */
export function expressionShown_build(terms: Readonly<Record<string, ReadonlyArray<string>>>, patientsArg: string | null): string {
  const said: string = Object.entries(terms)
    .map(([key, values]: [string, ReadonlyArray<string>]): string => term_show(key, values))
    .join(',');
  const patients: string = patientsArg === null ? '' : ` --patients ${patientsArg_show(patientsArg)}`;
  return `${said}${patients}`.trim();
}

/**
 * Free text as shown: withheld whole when there is any.
 *
 * @param text - The text.
 * @returns The placeholder, or the empty text.
 */
function text_withhold(text: string): string {
  return text === '' ? '' : TEXT_WITHHELD;
}

/** A DICOM UID: two or more components of digits without a leading zero (a lone 0 is one), dot-joined, at most 64 characters. */
const DICOM_UID: RegExp = /^(?=.{1,64}$)(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))+$/;

/** A server named in an answer that is no server CUBE lists, as shown. */
export const SERVER_WITHHELD: string = '‹server›';

/** A timestamp as mise writes one: ISO 8601, to the second, with its zone. */
const TIMESTAMP: RegExp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * A UID as a row shows it: only when it is one. One that is not reads as a
 * withheld mark with its own stand-in, so two rows whose UIDs are both
 * withheld are still two rows to a surface that keys on them.
 *
 * @param uid - The UID the PACS sent.
 * @returns It, or its withheld mark.
 */
function uid_show(uid: string): string {
  return DICOM_UID.test(uid) ? uid : `‹withheld ${token_derive(uid)}›`;
}

/**
 * A server as an answer shows it: only one CUBE lists.
 *
 * @param server - The server the answer names.
 * @param servers - The servers CUBE lists.
 * @returns It, or the fixed label.
 */
function server_show(server: string, servers: ReadonlySet<string>): string {
  return servers.has(server) ? server : SERVER_WITHHELD;
}

/**
 * A count of files as a row shows it: only a whole, nonnegative number.
 *
 * @param count - The count, when there is one.
 * @returns It, or undefined to withhold it.
 */
function count_show(count: number | undefined): number | undefined {
  return count !== undefined && Number.isInteger(count) && count >= 0 ? count : undefined;
}

/**
 * When an answer was answered, as shown: only a timestamp that reads as one.
 *
 * @param provenance - The provenance, when there is one.
 * @returns It, its time withheld when it is not a timestamp.
 */
function provenance_show(provenance: PacsProvenance | undefined): PacsProvenance | undefined {
  if (provenance === undefined) return undefined;
  const at: string = provenance.answeredAt;
  // A timestamp whose date is not a calendar date (2025-02-30) is no timestamp.
  const readable: boolean = TIMESTAMP.test(at) && date_isReal(at.slice(0, 10).replace(/-/g, '')) && !Number.isNaN(Date.parse(at));
  return readable ? provenance : { ...provenance, answeredAt: '' };
}

/**
 * One series as shown: its UID and counts validated, its description and
 * a modality that is no DICOM code withheld. Its paths stay as they are.
 *
 * @param series - The series, as the PACS answered.
 * @returns The series, saying nothing it does not recognise.
 */
function series_standIn(series: PacsSeries): PacsSeries {
  const { fileCount, pulledFiles, ...rest } = series;
  const files: number | undefined = count_show(fileCount);
  const held: number | undefined = count_show(pulledFiles);
  return {
    ...rest,
    seriesUID: uid_show(series.seriesUID),
    modality: modalityRow_show(series.modality),
    description: text_withhold(series.description),
    ...(files === undefined ? {} : { fileCount: files }),
    ...(held === undefined ? {} : { pulledFiles: held }),
  };
}

/**
 * A modality as a row shows it: withheld unless every code is a DICOM one.
 *
 * @param value - The value the PACS sent.
 * @returns It, nothing for nothing, or the placeholder.
 */
function modalityRow_show(value: string): string {
  return value === '' ? '' : (modality_show(value) ?? TEXT_WITHHELD);
}

/**
 * One study as shown. Its paths and held state stay as they are; a date
 * that is not a real date, a UID that is not one, and a server CUBE does
 * not list are withheld.
 *
 * @param study - The study, as the PACS answered.
 * @param servers - The servers CUBE lists.
 * @returns The study, saying no patient.
 */
function study_standIn(study: PacsStudy, servers: ReadonlySet<string>): PacsStudy {
  return {
    ...study,
    ...(study.server === undefined ? {} : { server: server_show(study.server, servers) }),
    ...(study.studyUID === undefined ? {} : { studyUID: uid_show(study.studyUID) }),
    patientId: field_standIn('PatientID', study.patientId),
    patientName: field_standIn('PatientName', study.patientName),
    accession: field_standIn('AccessionNumber', study.accession),
    date: field_standIn('StudyDate', study.date),
    modalities: modalityRow_show(study.modalities),
    description: text_withhold(study.description),
    series: study.series.map(series_standIn),
  };
}

/**
 * One patient asked, as shown: the stand-ins its studies carry, and a fixed
 * reason for a question that could not be asked.
 *
 * @param patient - The patient row.
 * @param servers - The servers CUBE lists.
 * @returns The row, saying no patient.
 */
function patient_standIn(patient: PacsPatient, servers: ReadonlySet<string>): PacsPatient {
  return {
    ...patient,
    ...(patient.server === undefined ? {} : { server: server_show(patient.server, servers) }),
    patientId: field_standIn('PatientID', patient.patientId),
    ...(patient.patientName === undefined ? {} : { patientName: field_standIn('PatientName', patient.patientName) }),
    ...(patient.error === undefined ? {} : { error: QUERY_ANON_FAILED }),
    ...(patient.provenance === undefined ? {} : { provenance: provenance_show(patient.provenance) }),
  };
}

/**
 * An answer's display form: what the table, the CSV, the terminal view and
 * a surface's pane all read under `--anon`.
 *
 * Made on the typed model, after it is built and reconciled, so the value
 * a PACS sent in whatever shape (a number, a list, a wrapped value, a key
 * spelled `patient_id`) is already a string here, and the paths the model
 * carries were built from the real answer.
 *
 * @param model - The answer, as the PACS gave it.
 * @param expression - The question, as shown.
 * @param servers - The servers CUBE lists: a server the answer names that is
 *   not one of them is whatever the operator typed, and is not shown.
 * @returns A copy saying no patient.
 *
 * @example
 * ```ts
 * const shown: PacsQueryModel = pacsModel_standIn(model, 'PatientID:<token>', new Set(['PACSDCM']));
 * ```
 */
export function pacsModel_standIn(model: PacsQueryModel, expression: string, servers: ReadonlySet<string>): PacsQueryModel {
  return {
    ...model,
    expression,
    pacsName: server_show(model.pacsName, servers),
    ...(model.provenance === undefined ? {} : { provenance: provenance_show(model.provenance) }),
    studies: model.studies.map((study: PacsStudy): PacsStudy => study_standIn(study, servers)),
    ...(model.patients === undefined ? {} : { patients: model.patients.map((patient: PacsPatient): PacsPatient => patient_standIn(patient, servers)) }),
  };
}

/**
 * Replaces what a line left on the error stack with one fixed reason of
 * each kind, so the structured errors a surface reads say no patient.
 *
 * @param checkpoint - Where the line's own messages begin.
 */
function stack_withhold(checkpoint: number): void {
  const left: StackMessage[] = errorStack.checkpoint_drain(checkpoint);
  const withheld: StackMessage[] = [];
  if (left.some((message: StackMessage): boolean => message.type === 'error')) withheld.push({ type: 'error', message: QUERY_ANON_FAILED });
  if (left.some((message: StackMessage): boolean => message.type === 'warning')) withheld.push({ type: 'warning', message: QUERY_ANON_FAILED });
  if (withheld.length > 0) errorStack.stack_restore(withheld);
}

/**
 * Runs a query line under `--anon`: whatever it leaves on the error stack,
 * or throws, reaches nobody in its own words.
 *
 * @param run - The line's work.
 * @returns What the work answered.
 * @throws {Error} The work's failure, in fixed words.
 *
 * @example
 * ```ts
 * return anonAnswer_run((): Promise<CommandEnvelope> => queryLine_answer(args));
 * ```
 */
export async function anonAnswer_run(run: () => Promise<CommandEnvelope>): Promise<CommandEnvelope> {
  const checkpoint: number = errorStack.checkpoint_mark();
  try {
    return await run();
  } catch (error: unknown) {
    const withheld: Error = new Error(QUERY_ANON_FAILED);
    if (error instanceof Error) withheld.name = error.name;
    throw withheld;
  } finally {
    stack_withhold(checkpoint);
  }
}
