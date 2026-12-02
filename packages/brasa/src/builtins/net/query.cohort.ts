/**
 * @file The shape of a PACS fan-out: the questions a query line stands for,
 * the answers they come back with, and their union as one model.
 *
 * query.fanout.ts holds the arithmetic (reading a cohort, expanding terms,
 * the limits); this module turns a line into its questions, stands in for
 * what they say about a person when asked to, and unions what came back.
 * The asking itself (create, replay, the PACS round trips) is the query
 * verb's.
 *
 * Key components:
 * - cohortAsks_build, inlineAsks_build: the questions a line stands for.
 * - answer_stoodIn, expression_standIn: stand-ins for what names a person.
 * - fanoutModel_build, cohortTally_render: the answers as one model, and its tally.
 *
 * Typical usage:
 * ```ts
 * const asks: QueryAsk[] | CommandEnvelope = inlineAsks_build({ PatientID: ['1', '2'] }, ['1'], ['PACSDCM']);
 * ```
 *
 * Dependencies: query.fanout.ts (the arithmetic), query.model.ts (one
 * answer's model), salsa's stand-ins.
 *
 * @module
 */
import { errorStack } from '@fnndsc/fond';
import { envelope_error, type CommandEnvelope, type PacsPatient, type PacsQueryModel, type PacsStudy } from '@fnndsc/menu';
import { answer_standIn, criteria_standIn } from '@fnndsc/salsa';
import chalk from 'chalk';

import {
  PATIENT_KEY,
  QUERY_COHORT_MAX,
  QUERY_INLINE_FANOUT_MAX,
  fanout_permit,
  patients_read,
  queryTerms_expand,
} from './query.fanout.js';
import type { QueryCreateResult } from './query.js';
import { pacsQueryModel_build } from './query.model.js';
import { exitCode_set } from '../../core/handlerRun.js';

/**
 * One question in a fan-out: the criteria to ask, and the patient it is
 * about when it is about one.
 *
 * @example
 * ```ts
 * const ask: QueryAsk = { criteria: { PatientID: '1234' }, patientId: '1234', server: '1', identifier: 'PACSDCM' };
 * ```
 */
export interface QueryAsk {
  /** The criteria for this single C-FIND. */
  criteria: Record<string, string>;
  /** The MRN this question asks after, when it names one. */
  patientId?: string;
  /** The server to ask, as CUBE names it in a create. */
  server: string;
  /**
   * That server's canonical identifier — what CUBE files the query under,
   * and therefore what the replay index is keyed by and what a row says it
   * came from.
   */
  identifier: string;
}

/**
 * What one question came back with.
 *
 * @example
 * ```ts
 * const answer: QueryAnswer = { ask, result: null, answeredAt: null, error: 'unreachable' };
 * ```
 */
export interface QueryAnswer {
  /** The question. */
  ask: QueryAsk;
  /** What the PACS answered, or null when it could not be asked. */
  result: QueryCreateResult | null;
  /** When the PACS answered, for a replayed row. */
  answeredAt: string | null;
  /** Why the question could not be asked, when it could not. */
  error?: string;
}

/**
 * Renders criteria back into the expression syntax they were parsed from,
 * so a single question inside a fan-out is asked exactly as one typed by
 * hand — the create path takes an expression, not a record.
 *
 * @param criteria - One question's criteria.
 * @returns The `Key:Value,Key:Value` form.
 *
 * @example
 * ```ts
 * criteria_format({ PatientID: '1234', Modality: 'MR' }); // 'PatientID:1234,Modality:MR'
 * ```
 */
export function criteria_format(criteria: Record<string, string>): string {
  return Object.entries(criteria)
    .map(([key, value]: [string, string]): string => `${key}:${value}`)
    .join(',');
}

/**
 * One answer with a stand-in for everything it says about a person.
 *
 * Substituted in the DECODED payload, which is what the model, the table,
 * the CSV and the console line are all built from — so one substitution
 * reaches every one of them and none of them has to know.
 *
 * @param answer - What came back.
 * @returns The same answer, saying nothing identifying.
 *
 * @example
 * ```ts
 * const shown: QueryAnswer = answer_stoodIn(answer);
 * ```
 */
export function answer_stoodIn(answer: QueryAnswer): QueryAnswer {
  if (answer.result === null) return answer;
  return {
    ...answer,
    result: {
      ...answer.result,
      decoded: { ...answer.result.decoded, json: answer_standIn(answer.result.decoded.json) },
    },
  };
}

/**
 * The typed line, with stand-ins for the values in it.
 *
 * The line an operator typed is the first identifying thing on a screen,
 * and it is echoed above the answer. Rewriting the VALUES rather than
 * starring them out keeps the line honest — a PACS reads `*` as a wildcard,
 * so a starred line is one an onlooker could run to mean something else
 * entirely — and ties the line to the rows below it, which carry the same
 * tokens.
 *
 * @param expression - The line as typed.
 * @param asks - The questions it lowered to, holding the real values.
 * @returns The line with each value stood in for.
 *
 * @example
 * ```ts
 * const shown: string = expression_standIn('PatientID:1234,4532', asks);
 * ```
 */
export function expression_standIn(expression: string, asks: ReadonlyArray<QueryAsk>): string {
  let out: string = expression;
  const seen: Array<[string, string]> = [];
  for (const ask of asks) {
    for (const [field, value] of Object.entries(ask.criteria)) seen.push([field, value]);
  }
  // Longest first: a short value that is a substring of a longer one must
  // not be replaced inside it.
  seen.sort((a: [string, string], b: [string, string]): number => b[1].length - a[1].length);
  for (const [field, value] of seen) {
    if (value === '') continue;
    const stoodIn: string = criteria_standIn({ [field]: value })[field] ?? value;
    out = out.split(value).join(stoodIn);
  }
  return out;
}

/**
 * Unions a fan-out's answers into one model.
 *
 * The studies keep their own identities and paths, each already built
 * against the query that found it. The patient level records what was
 * ASKED — including the questions that found nothing and the ones that
 * could not be asked at all, which is the half of a cohort answer that
 * cannot be derived from studies nobody has.
 *
 * @param answers - What every question came back with.
 * @param facts - The command's identity facts.
 * @param facts.pacsName - The server the model names.
 * @param facts.expression - The question as shown.
 * @returns The union model.
 *
 * @example
 * ```ts
 * const model: PacsQueryModel = fanoutModel_build(answers, { pacsName: 'PACSDCM', expression: 'PatientID:1,2' });
 * ```
 */
export function fanoutModel_build(
  answers: QueryAnswer[],
  facts: { pacsName: string; expression: string },
): PacsQueryModel {
  // A row says which PACS answered only when more than one could have. On
  // a single-server query the column would repeat one value down the page
  // and tell an operator nothing.
  const manyServers: boolean = new Set(
    answers.map((answer: QueryAnswer): string => answer.ask.identifier),
  ).size > 1;
  const studies: PacsStudy[] = [];
  const patients: PacsPatient[] = [];
  let anchor: QueryCreateResult | null = null;
  let oldest: string | null = null;
  let allReplayed: boolean = true;

  for (const answer of answers) {
    const found: PacsStudy[] = answer.result === null ? [] : pacsQueryModel_build(answer.result.decoded, {
      queryId: answer.result.queryId,
      vfsPath: answer.result.vfsPath,
      pacsName: answer.ask.server,
      expression: criteria_format(answer.ask.criteria),
    }).studies.map((study: PacsStudy): PacsStudy => (
      manyServers ? { ...study, server: answer.ask.identifier } : study
    ));
    studies.push(...found);
    if (answer.result !== null && (anchor === null || found.length > 0)) {
      if (anchor === null || anchor.decoded.json === undefined) anchor = answer.result;
    }

    const answeredAt: string = answer.answeredAt ?? new Date().toISOString();
    if (answer.answeredAt === null) allReplayed = false;
    if (answer.result !== null && (oldest === null || answeredAt < oldest)) oldest = answeredAt;

    if (answer.ask.patientId === undefined) continue;
    const seriesCount: number = found.reduce(
      (total: number, study: PacsStudy): number => total + study.series.length, 0,
    );
    patients.push({
      patientId: answer.ask.patientId,
      ...(manyServers ? { server: answer.ask.identifier } : {}),
      ...(found[0]?.patientName ? { patientName: found[0].patientName } : {}),
      status: answer.result === null ? 'unasked' : (found.length > 0 ? 'found' : 'none'),
      studyCount: found.length,
      seriesCount,
      ...(answer.result === null ? {} : { queryId: answer.result.queryId }),
      ...(answer.result === null ? {} : {
        provenance: { replayed: answer.answeredAt !== null, answeredAt },
      }),
      ...(answer.error === undefined ? {} : { error: answer.error }),
    });
  }

  return {
    queryId: anchor?.queryId ?? 0,
    vfsPath: anchor?.vfsPath ?? '',
    pacsName: facts.pacsName,
    expression: facts.expression,
    studies,
    // The set's provenance is its OLDEST row: the worst row is what decides
    // whether an audit table can be trusted, and a set is only "replayed"
    // when nothing in it troubled the PACS.
    ...(oldest === null ? {} : { provenance: { replayed: allReplayed, answeredAt: oldest } }),
    ...(patients.length > 0 ? { patients } : {}),
  };
}

/**
 * The cohort's closing tally: found, none, unasked.
 *
 * @param patients - Every patient asked.
 * @returns The tally line with a blank line either side, or '' when no patient was asked.
 *
 * @example
 * ```ts
 * const tally: string = cohortTally_render(model.patients ?? []);
 * ```
 */
export function cohortTally_render(patients: ReadonlyArray<PacsPatient>): string {
  if (patients.length === 0) return '';
  const status_count = (state: PacsPatient['status']): string =>
    String(patients.filter((patient: PacsPatient): boolean => patient.status === state).length);
  return `  ${chalk.green(`FOUND ${status_count('found')}`)} ${chalk.gray('·')} ${chalk.gray(`NONE ${status_count('none')}`)} ${chalk.gray('·')} ${chalk.red(`UNASKED ${status_count('unasked')}`)}\n\n`;
}

/**
 * Refuses a fan-out the arithmetic would not allow, with the reason the
 * arithmetic left on the error stack.
 *
 * @param fallback - What to say when the stack holds nothing.
 * @returns The error envelope.
 */
function fanoutRefusal_answer(fallback: string): CommandEnvelope {
  const problem: string | undefined = errorStack.stack_pop()?.message;
  exitCode_set(1);
  return envelope_error('', undefined, `${chalk.red(problem ?? fallback)}\n`);
}

/**
 * The questions a cohort (`--patients`) stands for: one per MRN per server,
 * each narrowed by the terms given alongside it. A PACS will not match a
 * list, so several patients is several C-FINDs.
 *
 * @param patientsArg - The cohort as given: a list, or `@file`.
 * @param terms - The terms narrowing every question.
 * @param servers - The servers asked, as named.
 * @param identifiers - Each server's identifier, in the same order.
 * @returns The questions, or the refusal of a cohort that cannot be read or is too large.
 *
 * @example
 * ```ts
 * const asks: QueryAsk[] | CommandEnvelope = await cohortAsks_build('1234,4532', {}, ['1'], ['PACSDCM']);
 * ```
 */
export async function cohortAsks_build(
  patientsArg: string,
  terms: Record<string, string[]>,
  servers: readonly string[],
  identifiers: readonly string[],
): Promise<QueryAsk[] | CommandEnvelope> {
  const cohort = await patients_read(patientsArg);
  if (!cohort.ok) return fanoutRefusal_answer('query: --patients could not be read.');
  if (!fanout_permit(cohort.value.length, QUERY_COHORT_MAX)) return fanoutRefusal_answer('query: too many patients.');
  const base: Record<string, string> = Object.fromEntries(
    Object.entries(terms).map(([key, values]: [string, string[]]): [string, string] => [key, values[0]]),
  );
  if (!fanout_permit(cohort.value.length * servers.length, QUERY_COHORT_MAX)) return fanoutRefusal_answer('query: too many questions.');
  const asks: QueryAsk[] = [];
  for (const mrn of cohort.value) {
    for (let index: number = 0; index < servers.length; index++) {
      asks.push({
        criteria: { ...base, [PATIENT_KEY]: mrn },
        patientId: mrn,
        server: servers[index],
        identifier: identifiers[index],
      });
    }
  }
  return asks;
}

/**
 * The questions an inline expression stands for: every combination of its
 * multi-valued terms, put to every server named.
 *
 * @param terms - The terms, each with its values.
 * @param servers - The servers asked, as named.
 * @param identifiers - Each server's identifier, in the same order.
 * @returns The questions, or the refusal of a cross-product too large.
 *
 * @example
 * ```ts
 * const asks: QueryAsk[] | CommandEnvelope = inlineAsks_build({ PatientID: ['1', '2'] }, ['1'], ['PACSDCM']);
 * ```
 */
export function inlineAsks_build(
  terms: Record<string, string[]>,
  servers: readonly string[],
  identifiers: readonly string[],
): QueryAsk[] | CommandEnvelope {
  const expanded: Array<Record<string, string>> = queryTerms_expand(terms);
  if (!fanout_permit(expanded.length * servers.length, QUERY_INLINE_FANOUT_MAX)) return fanoutRefusal_answer('query: too many queries.');
  const asksPerServer: number = expanded.length * servers.length;
  const asks: QueryAsk[] = [];
  for (const one of expanded) {
    for (let index: number = 0; index < servers.length; index++) {
      asks.push({
        criteria: one,
        // A single question put to a single server is not a cohort: it
        // needs no patient level, and inventing one would put an audit
        // table where a study list belongs.
        ...(one[PATIENT_KEY] === undefined || asksPerServer === 1
          ? {}
          : { patientId: one[PATIENT_KEY] }),
        server: servers[index],
        identifier: identifiers[index],
      });
    }
  }
  return asks;
}
