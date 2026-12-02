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
import type { CommandEnvelope, PacsPatient, PacsQueryModel, PacsSeries, PacsStudy } from '@fnndsc/menu';
import { field_standIn, identifyingField_find } from '@fnndsc/salsa';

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

/** Keys whose values are free text, withheld whole rather than searched. */
const FREE_TEXT_KEY: RegExp = /description$/i;

/**
 * One value of a question, as shown.
 *
 * @param key - The key, as typed.
 * @param value - The value.
 * @returns The stand-in for an identifying key, the placeholder for free text, else the value.
 */
function termValue_show(key: string, value: string): string {
  const field: string | null = identifyingField_find(key);
  if (field !== null) return field_standIn(field, value);
  return FREE_TEXT_KEY.test(key) ? TEXT_WITHHELD : value;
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
 * a term a `--patients` list replaced, is stood in all the same.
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
    .map(([key, values]: [string, ReadonlyArray<string>]): string => `${key}:${values.map((value: string): string => termValue_show(key, value)).join(',')}`)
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

/**
 * One study as shown. Its paths, UIDs and held state stay as they are.
 *
 * @param study - The study, as the PACS answered.
 * @returns The study, saying no patient.
 */
function study_standIn(study: PacsStudy): PacsStudy {
  return {
    ...study,
    patientId: field_standIn('PatientID', study.patientId),
    patientName: field_standIn('PatientName', study.patientName),
    accession: field_standIn('AccessionNumber', study.accession),
    date: field_standIn('StudyDate', study.date),
    description: text_withhold(study.description),
    series: study.series.map((series: PacsSeries): PacsSeries => ({ ...series, description: text_withhold(series.description) })),
  };
}

/**
 * One patient asked, as shown: the stand-ins its studies carry, and a fixed
 * reason for a question that could not be asked.
 *
 * @param patient - The patient row.
 * @returns The row, saying no patient.
 */
function patient_standIn(patient: PacsPatient): PacsPatient {
  return {
    ...patient,
    patientId: field_standIn('PatientID', patient.patientId),
    ...(patient.patientName === undefined ? {} : { patientName: field_standIn('PatientName', patient.patientName) }),
    ...(patient.error === undefined ? {} : { error: QUERY_ANON_FAILED }),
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
 * @returns A copy saying no patient.
 *
 * @example
 * ```ts
 * const shown: PacsQueryModel = pacsModel_standIn(model, 'PatientID:<token>');
 * ```
 */
export function pacsModel_standIn(model: PacsQueryModel, expression: string): PacsQueryModel {
  return {
    ...model,
    expression,
    studies: model.studies.map(study_standIn),
    ...(model.patients === undefined ? {} : { patients: model.patients.map(patient_standIn) }),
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
