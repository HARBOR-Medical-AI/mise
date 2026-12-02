/**
 * @file Builtin query command.
 *
 * Creates a PACS query, polls until the result is populated, displays the found
 * studies/series, and prints the VFS path for downstream `pull` or `cd` use.
 *
 * Also exports `pacsQuery_createAndWait` for reuse by `builtin_pull`.
 *
 * Key components:
 * - queryCommand, queryLine_run: the verb, and the handler `pacs query` shares.
 * - pacsQuery_createAndWait: one question asked of a PACS, waited on.
 *
 * Typical usage:
 * ```ts
 * await builtin_query(['PatientID:1234', '--table']);
 * ```
 *
 * Dependencies: query.cohort.ts and query.fanout.ts (the questions),
 * query.model.ts and query.held.ts (the answer), query.anon.ts (`--anon`),
 * query.view.ts, query.csv.ts and query.deliver.ts (how it reads).
 *
 * @module
 */

import { screen } from '@fnndsc/chili/screen/screen.js';
import { chrisContext, Context, pacsQuery_get, pacsQuery_resultDecode, pacsQueries_create, pacsServers_list, PACSQueryCreateData, PACSQueryDecodedResult, PACSQueryRecord, listCache_get, queryIndex_get } from '@fnndsc/cumin';
import { errorStack, type Result, type StackMessage } from '@fnndsc/fond';
import { PACS_QUERY_MODEL_KIND, type PacsPatient, type PacsProvenance, type PacsQueryModel, type CommandEnvelope, envelope_ok, envelope_error } from '@fnndsc/menu';
import { queryFolderName_build } from '@fnndsc/salsa';
import chalk from 'chalk';

import { pacsRefusal_hint, pacsRefusal_is } from './pacsAccess.js';
import {
  QUERY_ANON_FAILED,
  QUERY_ANON_PROGRESS,
  QUERY_ANON_REFUSED,
  anonAnswer_run,
  expressionShown_build,
  pacsModel_standIn,
} from './query.anon.js';
import { QUERY_GRAMMAR, type QueryLine } from './query.args.js';
import {
  cohortAsks_build,
  cohortTally_render,
  criteria_format,
  fanoutModel_build,
  inlineAsks_build,
  type QueryAnswer,
  type QueryAsk,
} from './query.cohort.js';
import { pacsAnswer_renderTable, type PacsAnswerLevel } from './query.csv.js';
import { csvAnswer_envelope, csv_deliver } from './query.deliver.js';
import { jsonTerms_parse, queryTerms_parse } from './query.fanout.js';
import { modelPulledState_fill } from './query.held.js';
import { ignoredKeys_hint } from './query.ignored.js';
import { pacsQueryModel_build } from './query.model.js';
import { pacsAnswer_render } from './query.view.js';
import { command_declare } from '../../core/commandDeclaration.js';
import { declaredCommand_run } from '../../core/commandParse.js';
import { exitCode_set } from '../../core/handlerRun.js';
import { sink_get } from '../../core/sink.js';
import { spinner } from '../../lib/spinner.js';

const QUERY_POLL_INTERVAL_MS: number = 2_000;
const QUERY_TIMEOUT_MS: number = 60_000;

/**
 * Result of a successful query-create-and-wait operation.
 */
export interface QueryCreateResult {
  /** ID of the created PACSQuery. */
  queryId: number;
  /** Full `/net/pacs/queries/<id>_<desc>` path. */
  vfsPath: string;
  /** Decoded query result payload. */
  decoded: PACSQueryDecodedResult;
}

/**
 * Parses a comma-separated `Key:Value[,Key:Value]` expression into an object.
 * Falls back to JSON parse if the string starts with `{`.
 *
 * @param expr - Query expression string.
 * @returns Parsed key-value record, or null if invalid.
 */
export function queryExpr_parse(expr: string): Record<string, string> | null {
  if (expr.trimStart().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(expr);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, string>;
      }
    } catch {
      // fall through
    }
    return null;
  }

  const result: Record<string, string> = {};
  for (const part of expr.split(',')) {
    const colonIdx: number = part.indexOf(':');
    if (colonIdx < 1) return null;
    const key: string = part.slice(0, colonIdx).trim();
    const value: string = part.slice(colonIdx + 1).trim();
    if (!key || !value) return null;
    result[key] = value;
  }
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Builds the VFS path for a query via the provider's one naming authority,
 * so the path handed back after `query` is the path `ls` will show once the
 * query has results.
 *
 * @param queryId - The numeric query ID.
 * @param queryObj - The parsed query key-value pairs.
 * @param username - Optional username to embed in the folder name.
 * @returns Absolute VFS path string.
 */
export function queryVfsPath_build(queryId: number, queryObj: Record<string, string>, username?: string): string {
  return `/net/pacs/queries/${queryFolderName_build({ queryId, queryObj, username, hasResult: true })}`;
}

/**
 * Creates a PACS query and blocks until the result is populated or timeout.
 *
 * @param queryExpr - Comma-separated `Key:Value` string or JSON object string.
 * @param title - Title for the new PACSQuery record.
 * @param pacsserver - PACS server ID or identifier string.
 * @param onStatus - Optional callback called each poll tick with a status message.
 * @returns QueryCreateResult on success, or null on failure/timeout.
 */
export async function pacsQuery_createAndWait(
  queryExpr: string,
  title: string,
  pacsserver: string,
  onStatus?: (msg: string) => void,
): Promise<QueryCreateResult | null> {
  const queryObj: Record<string, string> | null = queryExpr_parse(queryExpr);
  if (!queryObj) {
    errorStack.stack_push('error', `query: Invalid expression: "${queryExpr}". Use Key:Value or JSON.`);
    return null;
  }

  const payload: PACSQueryCreateData = {
    title,
    query: JSON.stringify(queryObj),
  };

  const createResult = await pacsQueries_create(pacsserver, payload);
  if (!createResult.ok) {
    return null;
  }

  // A new query changes the /net/pacs/queries listing; drop any cached copy
  // so an immediate `ls` shows the query instead of a stale directory.
  listCache_get().cache_invalidate('/net/pacs/queries');

  const queryId: number = createResult.value.id;
  // CUBE does not always name the owner on the create response, and the
  // index is keyed by it — a query filed under nobody is a query the next
  // identical ask cannot find. The session's own identity is the fallback,
  // since it is who just asked.
  const ownerUsername: string | undefined =
    (typeof createResult.value.owner_username === 'string' ? createResult.value.owner_username : undefined)
    ?? (await askingIdentity_get()) ?? undefined;
  const vfsPath: string = queryVfsPath_build(queryId, queryObj, ownerUsername);
  const deadline: number = Date.now() + QUERY_TIMEOUT_MS;

  const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

  let succeededWithoutPayload: number = 0;

  while (Date.now() < deadline) {
    const statusResult = await pacsQuery_get(queryId);
    const status: string = statusResult.ok ? (statusResult.value.status ?? 'pending') : 'pending';
    onStatus?.(`Query ${queryId} — ${status}`);

    const decodeResult = await pacsQuery_resultDecode(queryId);
    if (decodeResult.ok && decodeResult.value.json !== undefined) {
      queryIndex_file(queryId, queryObj, await pacsIdentifier_resolve(pacsserver), ownerUsername, true);
      return { queryId, vfsPath, decoded: decodeResult.value };
    }
    if (!decodeResult.ok) {
      // A missing payload is the expected state while polling; drop the
      // error the probe pushed so the stack doesn't fill with one copy
      // per poll tick.
      errorStack.stack_pop();
    }

    // A succeeded query with no stored payload means the PACS matched
    // nothing; a couple of grace polls cover result-write lag.
    if (status === 'succeeded' && ++succeededWithoutPayload >= 2) {
      // Filed as a no-hit. A replay must know this question was asked and
      // found nothing, so it can decline to serve the emptiness back.
      queryIndex_file(queryId, queryObj, await pacsIdentifier_resolve(pacsserver), ownerUsername, false);
      return { queryId, vfsPath, decoded: { raw: '' } };
    }

    await sleep(QUERY_POLL_INTERVAL_MS);
  }

  errorStack.stack_push('error', `query: Timed out waiting for query ${queryId} result.`);
  return null;
}

/**
 * Files a finished query in the replay index.
 *
 * Every query mise runs indexes itself, so the next identical question is
 * answered without waiting for the background sweep to have walked this far
 * back. The server is recorded because the same criteria asked of a
 * different PACS is a different question.
 *
 * @param queryId - The stored query's id.
 * @param criteria - The criteria as asked.
 * @param server - The PACS identifier it was asked of.
 * @param owner - Who asked, when CUBE said.
 * @param hasResult - Whether it found anything.
 */
function queryIndex_file(
  queryId: number,
  criteria: Record<string, string>,
  server: string,
  owner: string | undefined,
  hasResult: boolean,
): void {
  queryIndex_get().entry_note({
    queryId,
    server,
    criteria,
    owner: owner ?? '',
    answeredAt: new Date().toISOString(),
    hasResult,
  });
}

// The answer's model is built in its own module, so a verb that reads one
// answer (`gather add`) loads the projection without the whole query verb.
export { pacsQueryModel_build };
export { pulledFilters_build } from './query.held.js';

/**
 * Who is asking, as the index keys it.
 *
 * `current_get(ChRISuser)` reads a per-session context snapshot, and a
 * surface attached to a running calypso does not necessarily have one —
 * which silently keyed every lookup under an empty owner and made the
 * whole stored back-catalogue unreachable from argus while chell found it
 * perfectly. `ChRISuser_get` reads the authenticated login instead, which
 * is the same thing the sweep files records under.
 *
 * @returns The CUBE username, or an empty string when nobody is logged in.
 */
async function askingIdentity_get(): Promise<string> {
  return (await chrisContext.ChRISuser_get()) ?? '';
}

/**
 * Resolves whatever names a PACS server into its canonical identifier.
 *
 * The context may hold a numeric id, a `--pacsserver` may be either, and
 * CUBE files a query under the identifier. The index is keyed on what CUBE
 * stores, so both the write and the lookup have to speak that. Asked
 * afresh each time, of the server list cumin keeps for the client asking:
 * what a name resolves to is that CUBE's answer to that identity.
 *
 * @param pacsserver - An id or an identifier.
 * @returns The identifier, or the input unchanged when it cannot be resolved.
 */
export async function pacsIdentifier_resolve(pacsserver: string): Promise<string> {
  const servers = await pacsServers_list();
  // Best effort by design: this only decides what a lookup is filed under,
  // so an unreachable or unhelpful CUBE must never fail the query itself.
  if (!servers?.ok) return pacsserver;
  let resolved: string = pacsserver;
  for (const server of servers.value) {
    if (server.identifier === pacsserver) { resolved = pacsserver; break; }
    if (String(server.id) === pacsserver && server.identifier) { resolved = server.identifier; break; }
  }
  return resolved;
}

/** What a screen-safe answer shows of its question, and the servers it may name. */
interface AnswerShown {
  /** The question, as shown. */
  readonly expression: string;
  /** The servers CUBE lists. */
  readonly servers: ReadonlySet<string>;
}

/**
 * The servers CUBE lists, by identifier: the only server names a
 * screen-safe answer shows. None when CUBE will not say.
 *
 * @returns The identifiers.
 */
async function serverIdentifiers_list(): Promise<ReadonlySet<string>> {
  const servers = await pacsServers_list();
  if (!servers.ok) return new Set<string>();
  return new Set(servers.value.flatMap((server): string[] => (server.identifier ? [server.identifier] : [])));
}

/**
 * What a screen-safe answer shows of its question, and the servers it may name.
 *
 * @param terms - The question's parsed terms.
 * @param patientsArg - The `--patients` value, or null.
 * @returns The question as shown, and the servers CUBE lists.
 */
async function answerShown_build(terms: Record<string, string[]>, patientsArg: string | null): Promise<AnswerShown> {
  return { expression: expressionShown_build(terms, patientsArg), servers: await serverIdentifiers_list() };
}

/**
 * Says how long ago something was answered, in the coarsest true unit.
 *
 * A replay states its age because mise refuses to decide staleness on the
 * operator's behalf: an accession names a study that will not change, an
 * MRN can gain one tomorrow, and no heuristic tells those apart reliably.
 *
 * @param at - An ISO timestamp.
 * @returns A phrase like `3 months ago`, or null when the stamp is unusable.
 */
export function age_describe(at: string): string | null {
  const then: number = Date.parse(at);
  if (Number.isNaN(then)) return null;
  const seconds: number = Math.max(0, Math.round((Date.now() - then) / 1000));
  const units: ReadonlyArray<{ limit: number; size: number; name: string }> = [
    { limit: 60, size: 1, name: 'second' },
    { limit: 3600, size: 60, name: 'minute' },
    { limit: 86400, size: 3600, name: 'hour' },
    { limit: 2592000, size: 86400, name: 'day' },
    { limit: 31536000, size: 2592000, name: 'month' },
    { limit: Infinity, size: 31536000, name: 'year' },
  ];
  for (const unit of units) {
    if (seconds >= unit.limit) continue;
    const count: number = Math.max(1, Math.floor(seconds / unit.size));
    return `${count} ${unit.name}${count === 1 ? '' : 's'} ago`;
  }
  return null;
}

/**
 * Serves a stored answer when this exact question already has one.
 *
 * The rules were settled in #379 and each earns its place:
 *
 * - the criteria, the server AND the asking identity must match, because
 *   another identity's answer is not an answer to this question;
 * - a query that found NOTHING is never replayed. A hit is evidence that
 *   persists — the study existed and still does — while an absence decays,
 *   and "no imaging found" is the answer a clinician acts on;
 * - the index is advisory, so a hit is confirmed by actually decoding the
 *   stored result. Anything that fails — the query deleted, the payload
 *   unreadable — drops the entry and falls through to a fresh query.
 *
 * @param criteria - The criteria as asked.
 * @param identifier - The PACS being asked.
 * @param owner - The identity asking.
 * @returns The stored answer and its age, or null to ask the PACS.
 */
async function replay_attempt(
  criteria: Record<string, string>,
  identifier: string,
  owner: string,
): Promise<{ result: QueryCreateResult; answeredAt: string } | null> {
  const entry = queryIndex_get().entry_find(criteria, identifier, owner);
  if (entry === null || !entry.hasResult) return null;

  const decoded = await pacsQuery_resultDecode(entry.queryId);
  if (!decoded.ok || decoded.value.json === undefined) {
    // The index promised something CUBE no longer has. Forget it and ask.
    errorStack.stack_pop();
    queryIndex_get().entry_drop(criteria, identifier, owner);
    return null;
  }
  return {
    result: {
      queryId: entry.queryId,
      vfsPath: queryVfsPath_build(entry.queryId, entry.criteria, entry.owner || undefined),
      decoded: decoded.value,
    },
    answeredAt: entry.answeredAt,
  };
}

/** How many patient queries are in flight at once. */
const QUERY_FANOUT_CONCURRENCY: number = 4;

/**
 * Asks one question, replaying it when the same question has been asked
 * before.
 *
 * @param ask - The question.
 * @param title - Title for the PACSQuery record this may create.
 * @param pacsserver - The server to ask.
 * @param identifier - That server as the replay index keys it.
 * @param owner - The identity asking.
 * @param fresh - True to skip the stored answer and trouble the PACS.
 * @returns What came back, including the reason when nothing did.
 */
async function ask_run(
  ask: QueryAsk,
  title: string,
  owner: string,
  fresh: boolean,
): Promise<QueryAnswer> {
  if (!fresh) {
    const replayed = await replay_attempt(ask.criteria, ask.identifier, owner);
    if (replayed !== null) {
      return { ask, result: replayed.result, answeredAt: replayed.answeredAt };
    }
  }
  const checkpoint: number = errorStack.checkpoint_mark();
  const expression: string = criteria_format(ask.criteria);
  // Each question gets its own title. CUBE refuses a second PACSQuery with
  // a title it already holds for that server — measured live, where a
  // fan-out under one title had every question after the first come back
  // "You have already registered a PACS query with title=..." — so a
  // cohort sharing one title would report a room full of unasked patients.
  const result: QueryCreateResult | null = await pacsQuery_createAndWait(
    expression,
    `${title} · ${expression}`,
    ask.server,
  );
  if (result !== null) return { ask, result, answeredAt: null };
  // A question that could not be asked has told us nothing. Its reason is
  // carried onto the row rather than left on the stack, where a later
  // question's success would bury it.
  const reasons: StackMessage[] = errorStack.checkpoint_drain(checkpoint);
  const reason: string | undefined = reasons[reasons.length - 1]?.message;
  // Stripped where the reason becomes data: this message is read in a
  // table and on a graphical surface, and `[pacsServer_resolve ] |` is a
  // debugging artefact in both. Imported here rather than at the top so
  // this module keeps its narrow graph.
  const { error_stripDebugPrefix } = await import('../utils.js');
  return {
    ask,
    result: null,
    answeredAt: null,
    error: reason === undefined ? 'the query could not be completed' : error_stripDebugPrefix(reason),
  };
}

/**
 * Runs a fan-out, at most four questions in flight.
 *
 * Not operator-settable: nobody inside mise knows the right number for a
 * given hospital, and a flag that can hurt a shared clinical system will
 * eventually be set to fifty.
 *
 * @param asks - Every question to ask, each naming its own server.
 * @param title - Title for the PACSQuery records created.
 * @param owner - The identity asking.
 * @param fresh - True to skip stored answers.
 * @returns The answers, in the order the questions were given.
 */
async function fanout_run(
  asks: QueryAsk[],
  title: string,
  owner: string,
  fresh: boolean,
): Promise<QueryAnswer[]> {
  const answers: QueryAnswer[] = new Array<QueryAnswer>(asks.length);
  let done: number = 0;
  // What is being counted: patients when every question names one, plain
  // questions otherwise — a fan-out over servers or dates is not MRNs.
  const label: string = asks.every((ask: QueryAsk): boolean => ask.patientId !== undefined)
    ? 'MRNS QUERIED'
    : 'QUERIES';
  const progress_say = (phase: 'working' | 'complete'): void => {
    sink_get().progress_write({
      operation: 'task',
      kind: 'inspection',
      phase,
      label,
      current: done,
      total: asks.length,
      percent: asks.length > 0 ? Math.min(100, (done / asks.length) * 100) : undefined,
      status: phase === 'complete' ? 'done' : 'running',
    });
  };

  progress_say('working');
  let next: number = 0;
  const worker = async (): Promise<void> => {
    while (next < asks.length) {
      const index: number = next++;
      answers[index] = await ask_run(asks[index], title, owner, fresh);
      done++;
      progress_say('working');
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(QUERY_FANOUT_CONCURRENCY, asks.length) }, worker),
  );
  progress_say('complete');
  return answers;
}

/**
 * Renders a cohort as the audit table it is: one row per patient asked.
 *
 * A miss reads as a zero and a failure reads as a dash in an error hue,
 * because a server that timed out has told us nothing while a PACS that
 * answered with nothing has told us something, and a clinician acts on the
 * difference.
 *
 * @param patients - Every patient asked.
 * @returns The rendered table.
 */
function cohort_render(patients: ReadonlyArray<PacsPatient>): string {
  const server_extract = (patient: PacsPatient): string => patient.server ?? '';
  const manyServers: boolean = new Set(patients.map(server_extract)).size > 1;
  const serverWidth: number = 14;
  const lines: string[] = [''];
  const serverCap: string = manyServers ? chalk.bold.white('SERVER'.padEnd(serverWidth)) : '';
  lines.push(`  ${chalk.bold.white('MRN'.padEnd(18))}${serverCap}${chalk.bold.white('STUDIES'.padEnd(10))}${chalk.bold.white('SERIES'.padEnd(9))}${chalk.bold.white('ANSWERED')}`);
  lines.push(`  ${chalk.gray('─'.repeat(manyServers ? 74 : 60))}`);
  for (const patient of patients) {
    const answered: string | null = patient.provenance === undefined
      ? null
      : age_describe(patient.provenance.answeredAt);
    const counts: [string, string] = patient.status === 'unasked'
      ? ['—', '—']
      : [String(patient.studyCount), String(patient.seriesCount)];
    const hue = patient.status === 'unasked'
      ? chalk.red
      : (patient.status === 'none' ? chalk.gray : chalk.white);
    const note: string = patient.status === 'unasked'
      ? chalk.red(patient.error ?? 'unasked')
      : chalk.gray(answered ?? 'just now');
    const server: string = manyServers ? server_extract(patient).padEnd(serverWidth) : '';
    lines.push(`  ${hue(patient.patientId.padEnd(18))}${server}${counts[0].padEnd(10)}${counts[1].padEnd(9)}${note}`);
  }
  return `${lines.join('\n')}\n${cohortTally_render(patients)}`;
}

/**
 * Answers a cohort: many questions, one model, one table.
 *
 * @param asks - The questions.
 * @param facts - Title, server, identity and how the answer should read.
 * @returns One envelope carrying every answer.
 */
async function cohort_answer(
  asks: QueryAsk[],
  facts: {
    title: string;
    /** The server named on the model when one answered; the first otherwise. */
    pacsserver: string;
    owner: string;
    fresh: boolean;
    expression: string;
    /** Render the answer as CSV instead of as a table. */
    csv: boolean;
    /** A CFS path to write that CSV to, when one was named. */
    csvTo: string | null;
    /** True when `--csv-to` was given no value and the destination is asked for. */
    csvToAsk: boolean;
    /** True when the operator said to overwrite an existing table. */
    force: boolean;
    /** Under `--anon`, the question as shown and the servers CUBE lists; null otherwise. */
    shown: AnswerShown | null;
    /** One row per study, or per series. */
    level: PacsAnswerLevel;
    /** True to show the answer's rows as an aligned table. */
    table: boolean;
  },
): Promise<CommandEnvelope> {
  const anon: boolean = facts.shown !== null;
  spinner.start(anon ? QUERY_ANON_PROGRESS : `Querying PACS for ${asks.length} questions...`, true);
  const answers: QueryAnswer[] = await fanout_run(asks, facts.title, facts.owner, facts.fresh);
  spinner.stop();

  const built: PacsQueryModel = fanoutModel_build(answers, { pacsName: facts.pacsserver, expression: facts.expression });
  await modelPulledState_fill(built);
  // Built and reconciled on the real answers; shown, under --anon, saying no patient.
  const model: PacsQueryModel = facts.shown === null ? built : pacsModel_standIn(built, facts.shown.expression, facts.shown.servers);

  const patients: ReadonlyArray<PacsPatient> = model.patients ?? [];
  const unasked: number = patients.filter(
    (patient: PacsPatient): boolean => patient.status === 'unasked',
  ).length;

  if (facts.csv || facts.csvTo !== null || facts.csvToAsk) {
    return csvAnswer_envelope(await csv_deliver(model, facts.csvTo, facts.csvToAsk, facts.force, facts.level, facts.table, anon), model);
  }
  // A fan-out over something other than patients has no audit table to
  // show; its studies are the answer, and they are already in the model.
  // Asked for the table, the cohort shows its rows — the audit's own
  // facts (a patient with none, a question unasked) ride them as rows with
  // their STATUS, and the tally still closes it.
  const rendered: string = facts.table
    ? `\n${pacsAnswer_renderTable(model, facts.level)}${cohortTally_render(patients)}`
    : patients.length > 0
      ? cohort_render(patients)
      : `${chalk.green(`✓ ${asks.length} queries complete — ${model.studies.length} studies`)}\n`;

  // Every question failing is a failure of the command; some failing is an
  // answer with holes in it, which the table states and the operator reads.
  if (unasked > 0 && unasked === patients.length) {
    exitCode_set(1);
    // The model still crosses. A surface showing which MRNs went unasked,
    // and why, is more use than an empty pane beside a red line.
    const reasons: string[] = answers.flatMap((answer: QueryAnswer): string[] => (answer.error !== undefined ? [answer.error] : []));
    const hint: string = pacsRefusal_is(reasons) ? pacsRefusal_hint() : '';
    return {
      ...envelope_error(rendered, undefined, `${chalk.red(`query: none of the ${unasked} questions could be asked.`)}\n${hint}`),
      model: { kind: PACS_QUERY_MODEL_KIND, data: model },
    };
  }
  return envelope_ok(rendered, { kind: PACS_QUERY_MODEL_KIND, data: model });
}

/**
 * `query <Key:Value…> [options]`: the declaration. `pacs query` takes the
 * same line (`QUERY_GRAMMAR`) and runs the same handler.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [queryCommand] }, 'backend');
 * ```
 */
export const queryCommand = command_declare({
  name: 'query',
  grammar: QUERY_GRAMMAR,
  help: {
    summary: 'Create a PACS query, wait for results, and print the VFS path',
    description: 'Create a PACS query, wait for its answer, show it, and print the VFS path a pull or a cd takes. '
      + 'A question already answered is replayed from the index, its age said; --fresh asks again. '
      + 'A PACS matches one patient at a time, so several MRNs (PatientID:1,2,3 or --patients) is several queries, one table. '
      + 'Some PACS ignore keys: PACSDCM answers SeriesDescription and StudyDescription as if they were not asked (query says so); '
      + 'narrow the answer with grep. The keys each server ignores are in ~/.config/mise/pacs.json, as '
      + '{"ignoredKeys": {"PACSDCM": ["SeriesDescription", "StudyDescription"]}}. '
      + '--anon makes what the query itself prints or hands a surface screen-safe: names, record and accession numbers are stand-ins, '
      + 'dates fall to the month, descriptions, reasons and the progress line say no patient, and anything it does not recognise is withheld. '
      + 'It does not mask the line you typed, '
      + 'nor what you carry onward from it (history, variables, the next command). Paths stay real, because a surface acts on them: '
      + 'vfsPath, the @STD/@SER handle targets, studies[].series[].folderPath and the --csv-to destination.',
    category: 'PACS',
    examples: [
      'query PatientID:1234',
      'query PatientID:1234 --fresh           # ignore the stored answer',
      'query AccessionNumber:12345678 --title "Hip DDH workup"',
      'query PatientID:1234,StudyDate:20240101',
      'query PatientID:1234567,Modality:MR | grep -i t1 | grep -vi gadavist',
      '',
      '# A PACS matches one patient at a time, so several MRNs is several queries',
      'query PatientID:1234,4532,6654         # three questions, one table',
      'query --patients @~/cohorts/ddh.txt    # a cohort from a file in ChRIS',
      'query StudyDate:20240101 --patients 1234,4532   # narrowed, per patient',
      'query PatientID:1234 --pacsserver PACSDCM,ORTHANC   # ask both, one listing',
      '',
      '# A cohort audit, as a table a spreadsheet reads',
      'query --patients @~/cohorts/ddh.txt --csv > audit.csv    # a local terminal',
      'query --patients @~/cohorts/ddh.txt --csv-to ~/audits/ddh.csv   # any surface',
      'query PatientID:1234 --csv-to ~/audit.csv --table --series',
      '',
      '# Use output path directly with pull',
      'pull $(query PatientID:1234 | grep "VFS path" | awk \'{print $3}\')',
    ],
  },
  handler: queryLine_run,
});

/**
 * `query` over words already split: the declaration's parse and handler.
 *
 * @param args - The words after `query`.
 * @returns The answer, or the refusal of a bad line.
 *
 * @example
 * ```ts
 * await builtin_query(['PatientID:1234', '--table']);
 * ```
 */
export async function builtin_query(args: string[]): Promise<CommandEnvelope> {
  return declaredCommand_run(queryCommand, args);
}

/** What a query line asks for, read from its options and operands. */
interface QueryRequest {
  /** Title for the PACSQuery records created. */
  readonly title: string;
  /** The servers named by `--pacsserver`, as typed; null when none. */
  readonly pacsserverOverride: string | null;
  /** True to show the answer's rows as an aligned table. */
  readonly tableMode: boolean;
  /** True to skip the stored answer and trouble the PACS. */
  readonly fresh: boolean;
  /** The cohort (`--patients`), when one was given. */
  readonly patientsArg: string | null;
  /** True to render the answer as CSV. */
  readonly csv: boolean;
  /** A CFS path to write the CSV to. */
  readonly csvTo: string | null;
  /** True when `--csv-to` was given no value: the destination is asked for. */
  readonly csvToAsk: boolean;
  /** True to overwrite an existing table. */
  readonly force: boolean;
  /** True to stand in for what the answer says about a person. */
  readonly anon: boolean;
  /** One row per study, or per series. */
  readonly level: PacsAnswerLevel;
  /** The expression as typed. */
  readonly queryExpr: string;
}

/**
 * Refuses a query line: non-zero, the reason in red.
 *
 * @param message - Why.
 * @returns The error envelope.
 */
function queryLine_refuse(message: string): CommandEnvelope {
  exitCode_set(1);
  return envelope_error('', undefined, `${chalk.red(message)}\n`);
}

/**
 * Reads what a query line asks for, refusing a line that asks for two
 * formats for one screen or for nothing at all.
 *
 * @param args - The line, parsed.
 * @returns The request, or the refusal.
 */
function queryRequest_read(args: QueryLine): QueryRequest | CommandEnvelope {
  const { options } = args;
  const title: string = options.title ?? `Query ${Date.now()}`;
  const csv: boolean = options.csv;
  const level: PacsAnswerLevel = options.series ? 'series' : 'study';
  const patientsArg: string | null = options.patients ?? null;
  const positional: string[] = args.operands.expression;

  // Two renderings for one screen: CSV is the answer's text, the table is
  // its rows aligned. Asked for both, neither is guessed; writing the CSV
  // to a file (`--csv-to`) leaves the screen free for the table.
  if (csv && options.table) {
    return queryLine_refuse('query: --csv and --table are two formats for one screen; pick one (or --csv-to <cfs-path> --table: the file gets the CSV, the screen the table)');
  }
  if (positional.length === 0 && patientsArg === null) {
    return queryLine_refuse('query: Missing query expression. Usage: query <Key:Value[,...]> [--patients <list|@file>] [--title <title>]');
  }
  return {
    title,
    pacsserverOverride: options.pacsserver ?? null,
    // A level is a property of rows: asked for series with no format named,
    // the answer is the series table.
    tableMode: options.table || (level === 'series' && !csv),
    fresh: options.fresh,
    patientsArg,
    csv,
    // A value-taking flag given no value is an ASK: `--csv-to` with nothing
    // after it means "ask me where", which is how a graphical surface opens
    // its errand and how a terminal gets a prompt.
    csvTo: options.csvTo ?? null,
    csvToAsk: options.csvTo === null,
    force: options.force,
    // Standing in for what the answer says about a person is for
    // demonstrating against a live hospital PACS, where every answer carries
    // somebody's name and record number onto the screen.
    anon: options.anon,
    level,
    queryExpr: positional.join(' '),
  };
}

/** A question's terms, read. */
interface TermsRead {
  /** Each key with its values. */
  readonly terms: Record<string, string[]>;
}

/**
 * Reads the expression's terms, or refuses a line whose expression does not
 * read: under --anon without echoing it. A cohort may narrow with terms or
 * with none at all: `--patients @mrns.txt` is a complete question.
 *
 * @param queryExpr - The expression as typed.
 * @param anon - True when the line must not be echoed.
 * @returns The terms, or the refusal.
 */
function queryTerms_read(queryExpr: string, anon: boolean): TermsRead | CommandEnvelope {
  if (queryExpr === '') return { terms: {} };
  const terms: Record<string, string[]> | 'unquoted' | null = queryExpr.trimStart().startsWith('{') ? jsonTerms_parse(queryExpr) : queryTerms_parse(queryExpr);
  if (terms === 'unquoted') return queryLine_refuse('query: a JSON question\'s identifiers must be strings, its other values strings or numbers (quote it: {"PatientID": "…"})');
  if (terms === null) return queryLine_refuse(`query: Invalid expression${anon ? '' : `: "${queryExpr}"`}. Use Key:Value pairs (e.g. PatientID:1234) or JSON.`);
  return { terms };
}

/**
 * The servers `--pacsserver` names. Several is a QUERY across them; one is
 * the ordinary case. There is no sweep-everything: a fan-out is always
 * something the operator named, because thirteen registrations of unknown
 * liveness is thousands of C-FINDs mostly into the void.
 *
 * @param override - The flag's value, or null.
 * @returns The servers named, possibly none.
 */
function serverList_parse(override: string | null): string[] {
  return (override ?? '')
    .split(',')
    .map((entry: string): string => entry.trim())
    .filter((entry: string): boolean => entry !== '');
}

/**
 * The server asked when none is named: the session's, else the first
 * registered.
 *
 * @returns The one server, or the refusal when there is none.
 */
async function queryServerDefault_resolve(): Promise<string[] | CommandEnvelope> {
  const inContext: string | null = await chrisContext.current_get(Context.PACSserver);
  if (inContext) return [inContext];
  const serversResult = await pacsServers_list();
  if (serversResult.ok && serversResult.value.length > 0) return [String(serversResult.value[0].id)];
  return queryLine_refuse('query: No PACS server available. Set one with: pacs connect <id>');
}

/**
 * Says, once, on the err channel and before the question goes out, each key
 * a server ignores: it narrows nothing, and the query runs as asked (#1105).
 *
 * @param terms - The terms asked.
 * @param identifiers - The servers asked.
 * @param anon - True for the screen-safe hint: no server, nothing asked.
 */
function ignoredKeys_say(terms: Record<string, string[]>, identifiers: readonly string[], anon: boolean): void {
  // Under --anon the hint names no server and nothing asked, so one hint
  // said for two servers is the same words: it is said once.
  const said: Set<string> = new Set();
  for (const server of [...new Set(identifiers)]) {
    const hint: string | null = ignoredKeys_hint(terms, server, undefined, anon);
    if (hint !== null && !said.has(hint)) sink_get().err_write(`${chalk.yellow(hint)}\n`);
    if (hint !== null) said.add(hint);
  }
}

/**
 * The failure of a single question, as the error stack says it, carried
 * directly: in -c/-f mode nothing else will. A refusal says what to do about
 * it: PACS is a group CUBE grants. Under --anon the reason is withheld: a
 * PACS's own words may name anyone.
 *
 * @param anon - True when the answer must be screen-safe.
 * @returns The error envelope.
 */
function queryFailure_answer(anon: boolean): CommandEnvelope {
  const errs = errorStack.stack_getAll?.() ?? [];
  const said: string[] = errs.map((err: unknown): string => (typeof err === 'string' ? err : (err as Partial<StackMessage>).message ?? String(err)));
  const reasons: string[] = anon ? [QUERY_ANON_FAILED] : said;
  let errOut: string = reasons.length > 0
    ? reasons.map((reason: string): string => `${chalk.red(reason)}\n`).join('')
    : `${chalk.red('query: Failed — check connection and PACS server context.')}\n`;
  if (pacsRefusal_is(said)) errOut += pacsRefusal_hint();
  exitCode_set(1);
  return envelope_error('', undefined, errOut);
}

/** The server a single question goes to, and who asks it. */
interface QueryTarget {
  /** The server as the replay index and the model name it. */
  readonly identifier: string;
  /** The server as CUBE takes it in a create. */
  readonly pacsserver: string;
  /** The identity asking. */
  readonly owner: string;
}

/**
 * The text of a single answer: complete, or answered how long ago; the
 * rows; and the path to `cd` into or `pull`, held back when standing in.
 * Rendered FROM the model's provenance, not from a second copy of the same
 * fact: one timestamp, one claim, however many surfaces say it.
 *
 * @param model - The answer's model.
 * @param queryId - The query that answered.
 * @param vfsPath - Where it lives.
 * @param renderedResult - The rows, rendered.
 * @param shownExpr - The question as shown.
 * @param anon - True when standing in.
 * @returns The text.
 */
function singleAnswer_text(model: PacsQueryModel, queryId: number, vfsPath: string, renderedResult: string, shownExpr: string, anon: boolean): string {
  const replayed: PacsProvenance | undefined =
    model.provenance?.replayed === true ? model.provenance : undefined;
  const age: string | null = replayed === undefined ? null : age_describe(replayed.answeredAt);
  let rendered: string = replayed === undefined
    ? `${chalk.green(`✓ Query ${queryId} complete`)}\n`
    : `${chalk.green(`✓ Query ${queryId} — answered ${age ?? 'earlier'}`)}\n`;
  rendered += `${renderedResult}\n`;
  if (anon) {
    // The path spells the question, record number and all, and these three
    // lines exist to be read off a screen — which is the one thing that
    // must not happen here. The row's own controls still act on the real
    // path, which the surface holds and never shows. The line that would
    // ask again is held back with it: run, it would say the question.
    return `${rendered}${chalk.gray('  the path is held back while standing in for this answer')}\n`;
  }
  rendered += `${chalk.bold(`  VFS path: ${chalk.cyan(vfsPath)}`)}\n`;
  rendered += `${chalk.gray(`  cd ${vfsPath}`)}\n`;
  rendered += `${chalk.gray(`  pull ${vfsPath}`)}\n`;
  // Said, never decided: mise states the age and leaves the judgement with
  // the operator, who knows whether this question can gain an answer since.
  if (replayed !== undefined) rendered += `${chalk.gray(`  query ${shownExpr} --fresh   # ask the PACS again`)}\n`;
  return rendered;
}

/** What one question came back with. */
interface QuestionFetched {
  /** The answer; null when the question failed. */
  readonly result: QueryCreateResult | null;
  /** When it was answered, for a replay; null for a fresh answer. */
  readonly answeredAt: string | null;
}

/**
 * Fetches one question's answer: replayed when it was asked before, else
 * asked of the PACS while the progress line says so. Under --anon that line
 * names no question, and the backend's own status words are not passed on.
 *
 * @param request - What the line asked for.
 * @param criteria - The one question.
 * @param target - Where it goes, and who asks.
 * @returns The answer (null when the question failed), and when it was answered for a replay.
 */
async function question_fetch(request: QueryRequest, criteria: Record<string, string>, target: QueryTarget): Promise<QuestionFetched> {
  if (!request.fresh) {
    const replayed = await replay_attempt(criteria, target.identifier, target.owner);
    if (replayed !== null) return replayed;
  }
  const askExpr: string = criteria_format(criteria);
  const status_say: ((msg: string) => void) | undefined = request.anon ? undefined : (msg: string): void => spinner.updateMessage(msg);
  spinner.start(request.anon ? QUERY_ANON_PROGRESS : `Querying PACS for ${askExpr}...`, true);
  const result: QueryCreateResult | null = await pacsQuery_createAndWait(askExpr, request.title, target.pacsserver, status_say);
  spinner.stop();
  return { result, answeredAt: null };
}

/**
 * Answers one question: replayed when it was asked before, else asked of
 * the PACS; the answer modelled, marked with what CUBE already holds, and
 * shown, written as CSV, or said to be empty.
 *
 * @param request - What the line asked for.
 * @param criteria - The one question.
 * @param target - Where it goes, and who asks.
 * @param shown - Under --anon, the question as shown and the servers CUBE lists; null otherwise.
 * @returns The answer, its model beside it.
 */
async function singleQuestion_answer(request: QueryRequest, criteria: Record<string, string>, target: QueryTarget, shown: AnswerShown | null): Promise<CommandEnvelope> {
  const { tableMode, anon, level } = request;
  // One question, spelled as the create path wants it — which is not
  // necessarily what was typed: `--patients 1234` names a patient without
  // an expression to carry it.
  const askExpr: string = criteria_format(criteria);
  const { result, answeredAt } = await question_fetch(request, criteria, target);
  if (!result) return queryFailure_answer(anon);

  const built: PacsQueryModel = pacsQueryModel_build(result.decoded, {
    queryId: result.queryId,
    vfsPath: result.vfsPath,
    pacsName: target.identifier,
    expression: askExpr,
    provenance: { replayed: answeredAt !== null, answeredAt: answeredAt ?? new Date().toISOString() },
  });
  // Mark what CUBE already holds: a surface then offers gather instead of
  // pull for series that are already home. One bounded sweep, no retries.
  await modelPulledState_fill(built);
  // Built and reconciled on the real answer; everything below (the table,
  // the view, the CSV, the model a surface renders) reads its display form.
  const model: PacsQueryModel = shown === null ? built : pacsModel_standIn(built, shown.expression, shown.servers);
  // The table and the default view read the model, pulled state and all, so
  // the handles the view prints are the ones an index expands to (#1099).
  let renderedResult: string | null = null;
  if (tableMode && model.studies.length > 0) renderedResult = `\n${pacsAnswer_renderTable(model, level)}`;
  if (!tableMode) renderedResult = pacsAnswer_render(model);

  if (request.csv || request.csvTo !== null || request.csvToAsk) {
    return csvAnswer_envelope(await csv_deliver(model, request.csvTo, request.csvToAsk, request.force, level, tableMode, anon), model);
  }
  if (!renderedResult) {
    // Nothing matched: browsing or pulling the empty query would be
    // meaningless, so no hints. The empty model still crosses, so a
    // graphical surface can say "no studies" in its own voice.
    return envelope_ok(
      `${chalk.yellow(`⚠ Query ${result.queryId} complete — no studies found.`)}\n`,
      { kind: PACS_QUERY_MODEL_KIND, data: model },
    );
  }
  return envelope_ok(singleAnswer_text(model, result.queryId, result.vfsPath, renderedResult, askExpr, anon), { kind: PACS_QUERY_MODEL_KIND, data: model });
}

/**
 * Creates a PACS query, waits for results, displays findings, and prints the
 * VFS path: the handler of `query` and of `pacs query`. Under --anon the
 * answer is screen-safe, and so is every reason it leaves behind.
 *
 * @param args - The line, parsed.
 * @returns The answer, its model beside it.
 *
 * @example
 * ```ts
 * await queryLine_run({ operands: { expression: ['PatientID:1234'] }, options: { …, table: true } });
 * ```
 */
export async function queryLine_run(args: QueryLine): Promise<CommandEnvelope> {
  if (!args.options.anon) return queryLine_answer(args);
  return anonAnswer_run((): Promise<CommandEnvelope> => queryLine_answer(args));
}

/**
 * Answers a query line: its questions read, asked, and answered.
 *
 * @param args - The line, parsed.
 * @returns The answer, its model beside it.
 */
async function queryLine_answer(args: QueryLine): Promise<CommandEnvelope> {
  const request: QueryRequest | CommandEnvelope = queryRequest_read(args);
  if ('status' in request) return request;
  const { queryExpr, patientsArg, anon } = request;

  // Validate expression early.
  const read: TermsRead | CommandEnvelope = queryTerms_read(queryExpr, anon);
  if (!('terms' in read)) return read;
  const terms: Record<string, string[]> = read.terms;

  const named: string[] = serverList_parse(request.pacsserverOverride);
  const servers: string[] | CommandEnvelope = named.length > 0 ? named : await queryServerDefault_resolve();
  if (!Array.isArray(servers)) return servers;

  // The index is keyed on what CUBE stores, which is the identifier.
  const identifiers: string[] = await Promise.all(
    servers.map((server: string): Promise<string> => pacsIdentifier_resolve(server)),
  );
  const target: QueryTarget = { identifier: identifiers[0], pacsserver: servers[0], owner: await askingIdentity_get() };
  ignoredKeys_say(terms, identifiers, anon);

  // What the operator asked for, as the questions it stands for.
  const asks: QueryAsk[] | CommandEnvelope = patientsArg !== null
    ? await cohortAsks_build(patientsArg, terms, servers, identifiers)
    : inlineAsks_build(terms, servers, identifiers);
  if (!Array.isArray(asks)) return anon ? queryLine_refuse(QUERY_ANON_REFUSED) : asks;

  // The question as shown under --anon: built from what was parsed, never searched for in what was typed.
  const shown: AnswerShown | null = anon ? await answerShown_build(terms, patientsArg) : null;
  if (asks.length > 1) {
    const asked: string = patientsArg === null ? queryExpr : `${queryExpr} --patients ${patientsArg}`.trim();
    return await cohort_answer(asks, {
      // The model names the server the way CUBE does. `--pacsserver 1` and
      // `--pacsserver PACSDCM` are the same server, and a table that says
      // "1" tells an operator nothing about which PACS answered.
      title: request.title, pacsserver: target.identifier, owner: target.owner, fresh: request.fresh, csv: request.csv, csvTo: request.csvTo, csvToAsk: request.csvToAsk, force: request.force, shown, level: request.level, table: request.tableMode,
      expression: asked,
    });
  }
  return singleQuestion_answer(request, asks[0]?.criteria ?? {}, target, shown);
}
