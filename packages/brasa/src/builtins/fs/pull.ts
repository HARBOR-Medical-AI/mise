/**
 * @file Builtin pull command.
 *
 * Blocking PACS series retrieve with parallel execution and per-series structured progress.
 * Accepts one or more `/net/pacs/queries/...` VFS paths (query, study, or series level)
 * and materialises the matching DICOM series into ChRIS storage.
 *
 * Progress is driven by LONK WebSocket push notifications (api/v1/pacs/ws/).
 * Use `--retry N` to automatically re-fire retrieves for series that received no LONK activity.
 *
 * @module
 */

import chalk from 'chalk';
import { Client, seriesStorage_resolve } from '@fnndsc/cumin';
import {
  feed_create,
  retrieveTask_make,
  retrieveTasks_fire,
  retrieveTasks_skipComplete,
  retrieve_fireAndWatch,
  retrieve_confirmLoop,
  retrieveProgress_classify,
  type FeedCreationResult,
  type RetrieveTask,
  type RetrieveWatchEvents,
  type RetrieveProgressStatus,
} from '@fnndsc/salsa';
import { session } from '../../session/index.js';
import { pacsQuery_createAndWait, queryExpr_parse } from '../net/query.js';
import { spinner } from '../../lib/spinner.js';
import { path_resolve } from '../utils.js';
import {
  PACSSeriesInfo,
  pacs_seriesCollect,
  pacsServer_resolve,
} from '../net/pacsUtils.js';
import { builtin_cubepath } from '../net/cubepath.js';
import { PULL_GRAMMAR, type PullLine } from './pull.args.js';
import { command_declare } from '../../core/commandDeclaration.js';
import { declaredCommand_run } from '../../core/commandParse.js';
import { sink_get, sink_dataLine, sink_errLine } from '../../core/sink.js';
import { repl_confirm } from '../../core/question.js';
import { jobletCurrent_get } from '../../core/jobletScope.js';
import type { ProgressStatus } from '../../core/progress.js';
import { newFeed_cacheAdd, run_follow } from '../feedCreation.js';
import { cohort_read, cohortFolders_note, cohortModel_wrap } from '../res/gather.store.js';
import { ambient_publish } from '../../core/ambient.js';
import { type CommandEnvelope, envelope_ok, envelope_error } from '@fnndsc/menu';
import { exitCode_set } from '../../core/handlerRun.js';

interface PullPathResolution {
  paths: string[];
  complete: boolean;
}

interface PulledFeedResult {
  feedID: number;
  rootInstanceID: number;
  owner: string;
}

function pullProgress_emit(task: RetrieveTask, status?: ProgressStatus, phase: 'watching' | 'retrying' = 'watching'): void {
  const current: number = task.actualFiles;
  const total: number = task.expectedFiles > 0 ? Math.max(task.expectedFiles, current, 1) : Math.max(current, 1);
  sink_get().progress_write({
    operation: 'pull',
    kind: 'retrieve',
    phase,
    itemId: task.seriesUID,
    label: task.label,
    current,
    total,
    percent: total > 0 ? Math.min(100, (current / total) * 100) : undefined,
    unit: 'files',
    status: status ?? retrieveProgress_classify(task),
    ...(task.cubePathDir !== null ? { path: task.cubePathDir } : {}),
    ...(task.reason !== undefined ? { reason: task.reason } : {}),
  });
}

/**
 * Says where each landed series was filed.
 *
 * LONK confirms a retrieve by count, and CUBE registers the folder a beat
 * later, so the watch ends knowing that a series is home but not where. A
 * surface offering IMAGE on the row needs the folder, and only the kernel
 * can name it: it is resolved here, once per series that landed, and said
 * on the same channel the retrieve reported on. A folder CUBE cannot yet
 * name is left for the next query to fill in.
 *
 * @param allTasks - Every task this pull covered.
 */
async function pulledFolders_announce(allTasks: RetrieveTask[]): Promise<void> {
  const landed: RetrieveTask[] = allTasks.filter(
    (t: RetrieveTask) => t.status === 'pulled' && t.lonkConfirmed,
  );
  await Promise.all(landed.map(async (task: RetrieveTask): Promise<void> => {
    if (task.cubePathDir === null) {
      const stateResult = await seriesStorage_resolve(task.seriesUID, { attempts: 4, delayMs: 2_000 });
      if (!stateResult.ok || stateResult.value.folderPath === null) return;
      task.cubePathDir = stateResult.value.folderPath;
      if (stateResult.value.fileCount > task.actualFiles) task.actualFiles = stateResult.value.fileCount;
    }
    pullProgress_emit(task, 'done');
  }));
}

/**
 * Notes on the cohort where each series this pull holds landed, so a cohort
 * pulled from a script reads as home (`expect gather unpulled`, `gather
 * process`) without a surface to tell it.
 *
 * @param allTasks - Every task this pull covered.
 * @returns How many members changed.
 */
async function cohortFolders_noteFromTasks(allTasks: RetrieveTask[]): Promise<number> {
  const landed: Map<string, string> = new Map();
  for (const task of allTasks) {
    if (task.status === 'pulled' && task.cubePathDir !== null) landed.set(task.seriesUID, task.cubePathDir);
  }
  return await cohortFolders_note(landed);
}

/** How long a pull with nobody to ask waits on a silent PACS, in seconds. */
const UNASKED_WAIT_S: number = 60;

/**
 * Asks whether to keep waiting on a silent PACS.
 *
 * A silent PACS is the operator's call, not a timer's: CUBE has been
 * checked already, and the question says what it found.
 *
 * @param waiting - The series still waiting on a first file.
 * @param waitedS - How long the PACS has been silent, in seconds.
 * @returns True to keep waiting.
 */
async function stillWaiting_ask(waiting: RetrieveTask[], waitedS: number): Promise<boolean> {
  const which: string = waiting.length === 1 ? (waiting[0] as RetrieveTask).label : `${waiting.length} series`;
  try {
    return await repl_confirm(`No files from the PACS yet for ${which} after ${waitedS}s, and none in CUBE. Keep waiting? (y/n)`);
  } catch {
    // Nobody to ask (a script, a pipe): wait the longer window, then stop.
    return waitedS < UNASKED_WAIT_S;
  }
}

/**
 * Engine progress events rendered onto this surface's structured sink, plus
 * the retry-round banner line.
 *
 * @param detached - Whether the pull runs in the background (a joblet). A
 *   question asked there waits for an `fg` nobody knows to type while every
 *   silent series goes on reading as in flight, so a detached pull asks
 *   nothing: the engine waits its long window and ends the silent series.
 * @returns Event callbacks for the retrieve engine.
 */
function pullEvents_make(detached: boolean): RetrieveWatchEvents {
  return {
    ...(detached ? {} : { stillWaiting: stillWaiting_ask }),
    task: (task: RetrieveTask, status: RetrieveProgressStatus, phase: 'watching' | 'retrying'): void =>
      pullProgress_emit(task, status, phase),
    retryRound: (attempt: number, retryMax: number, count: number): void =>
      sink_dataLine(chalk.yellow(`\nRetry ${attempt}/${retryMax} for ${count} unconfirmed series...`)),
    // Said out loud: a silent reconnection during a long pull is
    // indistinguishable from a stall, and this one takes seconds.
    reconnect: (attempt: number, maxAttempts: number, watching: number): void =>
      sink_dataLine(chalk.gray(
        `  Retrieve watch reconnecting (${attempt}/${maxAttempts}) — ${watching} series still in flight; ` +
        'the retrieves themselves are unaffected.',
      )),
  };
}

/**
 * Closes the pull's progress channel with an honest terminal state.
 *
 * A pull that lost its watch is neither a success nor a failure: the surface
 * should stop showing work in flight without claiming an outcome nobody
 * observed.
 *
 * @param allTasks - Every task this pull covered.
 * @param failed - Whether any series genuinely failed or was never fired.
 * @param unconfirmed - How many series the watch stopped following.
 */
function pullProgress_complete(allTasks: RetrieveTask[], failed: boolean, unconfirmed: number): void {
  const done: number = allTasks.filter((t: RetrieveTask) => t.status === 'pulled').length;
  const label: string = failed
    ? 'Pull incomplete'
    : (unconfirmed > 0 ? `Pull ended — ${unconfirmed} series unconfirmed` : 'Pull complete');
  sink_get().progress_write({
    operation: 'pull',
    kind: 'retrieve',
    phase: failed ? 'failed' : 'complete',
    label,
    current: done,
    total: allTasks.length,
    percent: allTasks.length > 0 ? (done / allTasks.length) * 100 : 100,
    unit: 'series',
    status: failed ? 'error' : (unconfirmed > 0 ? 'unconfirmed' : 'done'),
  });
}

/**
 * Walks a VFS path and returns RetrieveTask array, delegating collection to pacsUtils.
 *
 * @param pathStr - Absolute VFS path to a query, study, or series directory.
 * @param fallbackPacsName - PACS identifier used when RetrieveAETitle is absent.
 * @returns Array of RetrieveTask ready for firing.
 */
async function path_seriesCollect(pathStr: string, fallbackPacsName: string): Promise<RetrieveTask[]> {
  const infos: PACSSeriesInfo[] = await pacs_seriesCollect(pathStr, fallbackPacsName, 'pull');
  return infos.map((info: PACSSeriesInfo): RetrieveTask => retrieveTask_make({
    label: info.label,
    seriesUID: info.seriesUID,
    studyUID: info.studyUID,
    pacsName: info.pacsName,
    expectedFiles: info.expectedFiles,
  }));
}

/**
 * Resolves raw path/query arguments to concrete `/net/pacs` VFS paths,
 * running PACS queries for query expressions.
 *
 * @param paths - Raw path or query-expression operands.
 * @param pacsserver - The resolved PACS server identifier.
 * @returns Resolved VFS paths and whether every operand resolved.
 */
async function paths_resolveToVfs(
  paths: string[],
  pacsserver: string,
): Promise<PullPathResolution> {
  const resolvedPaths: string[] = [];
  let complete: boolean = true;
  for (const rawPath of paths) {
    const p: string = rawPath.startsWith('/') ? rawPath : await path_resolve(rawPath);
    if (p.startsWith('/net/pacs')) {
      resolvedPaths.push(p);
    } else if (queryExpr_parse(rawPath)) {
      // Query with the RAW expression: path resolution prefixes the CWD,
      // which would corrupt the first DICOM key (e.g. '/AccessionNumber').
      spinner.start(`Querying PACS for ${rawPath}...`, true);
      const qResult: Awaited<ReturnType<typeof pacsQuery_createAndWait>> = await pacsQuery_createAndWait(
        rawPath,
        `pull_${rawPath}`,
        pacsserver,
        (msg: string) => spinner.updateMessage(msg),
      );
      spinner.stop();
      if (qResult) {
        sink_dataLine(chalk.gray(`  → ${qResult.vfsPath}`));
        resolvedPaths.push(qResult.vfsPath);
      } else {
        sink_errLine(chalk.red(`pull: Query failed for: ${rawPath}`));
        complete = false;
      }
    } else {
      sink_errLine(chalk.red(`pull: Not a PACS VFS path or valid query expression: ${rawPath}`));
      complete = false;
    }
  }
  return { paths: resolvedPaths, complete };
}

/**
 * Says what became of the series a pull ended without confirming, by why
 * each ended: a line per series, its reason under it, then one line for all
 * of a cause with the next step.
 *
 * The two causes call for different words and different next steps. A
 * series the PACS sent nothing of, while CUBE has none of it, reads
 * `NOT RECEIVED`, as its row in ARGUS does: nothing was seen to come, and
 * the way on is to ask again. A series whose watch on CUBE's progress
 * dropped reads `WATCH ENDED`: its files may still be landing, and
 * `pacs status` says whether they did.
 *
 * @param unconfirmed - The series that ended unconfirmed.
 */
function unconfirmedLines_print(unconfirmed: RetrieveTask[]): void {
  const silent: RetrieveTask[] = unconfirmed.filter((t: RetrieveTask): boolean => t.endCause === 'pacsSilent');
  const lost: RetrieveTask[] = unconfirmed.filter((t: RetrieveTask): boolean => t.endCause !== 'pacsSilent');
  const line_print = (t: RetrieveTask, words: string): void => {
    sink_dataLine(chalk.gray(`  ? ${t.label} [${words}]`));
    if (t.reason !== undefined) sink_dataLine(chalk.gray(`      ${t.reason}`));
  };
  for (const t of silent) line_print(t, 'NOT RECEIVED — re-run pull, or check with: pacs status');
  for (const t of lost) line_print(t, 'WATCH ENDED — may still be arriving; check with: pacs status');
  if (silent.length > 0) {
    const them: string = silent.length === 1 ? 'it' : 'them';
    sink_dataLine(chalk.gray(
      `  The PACS sent nothing of ${silent.length} series, and CUBE has none of ${them}. ` +
      `Re-run pull to ask for ${them} again, or check with: pacs status.`,
    ));
  }
  if (lost.length > 0) {
    sink_dataLine(chalk.gray(
      `  The watch on CUBE's progress dropped before ${lost.length} series finished; ` +
      `${lost.length === 1 ? 'its' : 'their'} files may still arrive. Check with: pacs status.`,
    ));
  }
}

/**
 * Prints one failed retrieve task's status line and optional reason.
 *
 * @param f - The failed retrieve task.
 */
function failureLine_print(f: RetrieveTask): void {
  if (f.status === 'unfired') {
    sink_dataLine(chalk.red(`  ✗ ${f.label} [FAILED TO FIRE — will not arrive; re-run pull]`));
    return;
  }
  sink_dataLine(chalk.yellow(`  ✗ ${f.label} [${f.status.toUpperCase()} — verify with: pacs status]`));
  if (f.reason !== undefined) sink_dataLine(chalk.yellow(`      ${f.reason}`));
}

/**
 * Prints the pull summary and sets a non-zero exit code on any failure.
 *
 * @param allTasks - All pull tasks.
 * @param totalFiringErrors - Count of retrieve-firing errors across all attempts.
 */
function pullSummary_print(allTasks: RetrieveTask[], totalFiringErrors: number): void {
  const pulled: number = allTasks.filter((t: RetrieveTask) => t.status === 'pulled').length;
  const totalCount: number = allTasks.length;
  // Not seeing the end of a retrieve is not the same as it failing. The PACS
  // keeps pushing and CUBE keeps registering after a watch drops, so a series
  // the client lost sight of is reported as unknown rather than lost — and it
  // does not fail the command, because nothing here knows that it failed.
  const unconfirmed: RetrieveTask[] = allTasks.filter((t: RetrieveTask) => t.status === 'unconfirmed');
  const failures: RetrieveTask[] = allTasks.filter(
    (t: RetrieveTask) => t.status !== 'pulled' && t.status !== 'unconfirmed',
  );

  if (failures.length === 0 && unconfirmed.length === 0) {
    sink_dataLine(chalk.green(`\n✓ ${pulled}/${totalCount} series pulled successfully.`));
  } else {
    sink_dataLine(chalk.yellow(`\n⚠ ${pulled}/${totalCount} series confirmed.`));
    // An unfired series is permanent loss for this run: no retrieve exists, so
    // nothing will ever arrive for it.
    for (const f of failures) {
      failureLine_print(f);
    }
    unconfirmedLines_print(unconfirmed);
    // Only a real failure fails the command.
    if (failures.length > 0) {
      exitCode_set(1);
    }
  }

  if (totalFiringErrors > 0) {
    sink_dataLine(chalk.red(`  ${totalFiringErrors} retrieve(s) were never fired — re-run pull to fetch them.`));
    exitCode_set(1);
  }

  pullProgress_complete(allTasks, failures.length > 0 || totalFiringErrors > 0, unconfirmed.length);
}

/**
 * Resolves the exact CUBE directories materialised by a completed pull.
 *
 * @param allTasks - Successfully pulled series tasks.
 * @param client - Authenticated ChRIS API client.
 * @returns De-duplicated CUBE directories, or null if any series is unresolved.
 */
async function feedInputDirs_resolve(
  allTasks: RetrieveTask[],
  client: Client,
): Promise<string[] | null> {
  const resolved: Array<{ task: RetrieveTask; folderPath: string | null }> = await Promise.all(
    allTasks.map(async (task: RetrieveTask) => {
      if (task.cubePathDir !== null) return { task, folderPath: task.cubePathDir };
      const stateResult = await seriesStorage_resolve(task.seriesUID, { attempts: 4, delayMs: 2_000 });
      return { task, folderPath: stateResult.ok ? stateResult.value.folderPath : null };
    }),
  );

  const missing = resolved.find(({ folderPath }) => folderPath === null);
  if (missing) {
    sink_errLine(chalk.red(
      `pull: Could not resolve CUBE storage for series ${missing.task.seriesUID}; new feed not created.`,
    ));
    return null;
  }

  return [...new Set(resolved.map(({ folderPath }) => folderPath as string))];
}

/**
 * Creates a feed whose pl-dircopy root contains exactly the pulled series.
 *
 * @param title - Requested feed title.
 * @param allTasks - Successfully pulled series tasks.
 * @param client - Authenticated ChRIS API client.
 * @returns True when a valid feed and root instance were created.
 */
async function pulledFeed_create(
  title: string,
  allTasks: RetrieveTask[],
  client: Client,
): Promise<PulledFeedResult | null> {
  const dirs: string[] | null = await feedInputDirs_resolve(allTasks, client);
  if (dirs === null) return null;

  const feed: FeedCreationResult | null = await feed_create(dirs, { title });
  const feedID: number = Number(feed?.id);
  const rootInstanceID: number = Number(feed?.pluginInstance?.data?.id);
  const owner: string = typeof feed?.owner_username === 'string'
    ? feed.owner_username.trim()
    : '';
  if (!feed || !Number.isInteger(feedID) || feedID <= 0 ||
      !Number.isInteger(rootInstanceID) || rootInstanceID <= 0 || owner.length === 0) {
    sink_errLine(chalk.red(`pull: Failed to create feed '${title}'.`));
    return null;
  }

  newFeed_cacheAdd({
    feedID,
    title,
    ownerUsername: owner,
    rootInstanceID,
  });
  // A pull's feed is a run like any other: followed until it settles, so
  // the header's pulse counts it while it works and stops when it is done.
  run_follow(feedID);

  sink_dataLine(chalk.green(`Feed created: ${feedID}`));
  sink_dataLine(chalk.green(`Root job: pl-dircopy (ID: ${rootInstanceID})`));
  sink_dataLine(`Input: ${allTasks.length} PACS series`);
  sink_dataLine(chalk.cyan(
    `Feed path: /home/${owner}/feeds/feed_${feedID}/pl-dircopy_${rootInstanceID}/data/`,
  ));
  return { feedID, rootInstanceID, owner };
}


/**
 * Pulls one or more `/net/pacs/queries/...` VFS paths into ChRIS storage.
 *
 * Blocking by default: emits per-series structured progress via LONK WebSocket,
 * exits non-zero on partial failure.
 * With `--nowait`: fires retrieves and prints `<seriesUID> <retrieveId>` per line, then returns.
 * With `--retry N`: re-fires retrieves for [NO LONK] series up to N additional times.
 * With `--new-feed TITLE`: creates one feed from the exact successfully retrieved set.
 *
 * The declaration's parse and handler, over words already split.
 *
 * @param args - Command arguments (VFS paths, optional flags).
 * @returns The outcome, or the refusal of a bad line.
 * @example
 * pull /net/pacs/queries/42_AccessionNumber:12345678
 * pull --retry 3 /net/pacs/queries/42_AccessionNumber:12345678/Study_1.2.3_US-Hips
 */
export async function builtin_pull(args: string[]): Promise<CommandEnvelope> {
  return declaredCommand_run(pullCommand, args);
}

/**
 * Refuses a pull line on the error channel, before anything is fired.
 *
 * @param reason - What is wrong, as a sentence.
 * @returns The error envelope.
 */
function pullLine_refuse(reason: string): CommandEnvelope {
  sink_errLine(chalk.red(`pull: ${reason}`));
  exitCode_set(1);
  return envelope_error('');
}

/**
 * `pull [options] <target>…`: the declaration. `pacs pull` takes the same
 * line (`PULL_GRAMMAR`) and runs the same handler.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [pullCommand] }, 'backend');
 * ```
 */
export const pullCommand = command_declare({
  name: 'pull',
  grammar: PULL_GRAMMAR,
  help: {
    summary: 'Pull PACS series into ChRIS storage; accepts VFS paths or query expressions (blocking)',
    description: 'Pull PACS series into ChRIS storage, blocking, with LONK progress per series: every series under a '
      + '/net/pacs/queries/… path (a query, a study or a series), or under the answer to a Key:Value question, '
      + 'which is asked first. A series already in CUBE is skipped. --detach fires the retrieves and returns '
      + 'their handles at once; --new-feed makes one feed of the complete retrieved selection.',
    category: 'PACS',
    examples: [
      '# Pull all series in a query (blocking)',
      'pull /net/pacs/queries/42_AccessionNumber:12345678',
      '',
      '# Pull a single study',
      'pull /net/pacs/queries/42_AccessionNumber:12345678/Study_1.2.3_US-Hips_DDH',
      '',
      '# Pull a specific series',
      'pull /net/pacs/queries/42_AccessionNumber:12345678/Study_1.2.3_US-Hips_DDH/Series_1.2.3.4_XR',
      '',
      '# Pull multiple paths in one blocking call',
      'pull /net/pacs/queries/42_AccessionNumber:12345678 /net/pacs/queries/43_PatientID:P001',
      '',
      '# Pull directly from a query expression (creates query, waits, then pulls)',
      'pull PatientID:1234',
      'pull AccessionNumber:12345678',
      'pull AccessionNumber:12345678 --new-feed "Brain MRI"',
      '',
      '# Detached: take the handles and carry on',
      'pull --detach /net/pacs/queries/42_AccessionNumber:12345678',
      '# Output: <seriesUID> <retrieveId>  (one per series, in tree-walk order)',
    ],
  },
  handler: pullLine_run,
});

/** The series a line's paths hold, and whether every path held some. */
interface PullTasks {
  /** One retrieve task per series, in tree-walk order. */
  readonly tasks: RetrieveTask[];
  /** False when a path held no series, or the selection was incomplete already. */
  readonly complete: boolean;
}

/**
 * Collects the series under every path, saying each path that holds none.
 *
 * @param paths - The VFS paths, resolved.
 * @param pacsIdentifier - The PACS asked.
 * @param complete - Whether the selection was complete before collecting.
 * @returns The tasks, and whether the selection is still complete.
 */
async function pullTasks_collect(paths: readonly string[], pacsIdentifier: string, complete: boolean): Promise<PullTasks> {
  let selectionComplete: boolean = complete;
  const allTasks: RetrieveTask[] = [];
  for (const p of paths) {
    const tasks: RetrieveTask[] = await path_seriesCollect(p, pacsIdentifier);
    if (tasks.length === 0) {
      sink_errLine(chalk.yellow(`pull: No series found under: ${p}`));
      selectionComplete = false;
    }
    allTasks.push(...tasks);
  }
  return { tasks: allTasks, complete: selectionComplete };
}

/**
 * `pull --detach`: fires the retrieves and prints `<seriesUID> <retrieveId>`
 * per series without watching; a series that could not be fired says ERROR.
 *
 * @param toFetch - The series to fetch.
 * @param pacsserver - The PACS asked.
 * @returns An ok envelope; the status is non-zero when any series failed to fire.
 */
async function pullDetached_fire(toFetch: RetrieveTask[], pacsserver: string): Promise<CommandEnvelope> {
  await retrieveTasks_fire(toFetch, pacsserver);
  for (const t of toFetch) {
    if (t.retrieveId !== null) {
      sink_dataLine(`${t.seriesUID} ${t.retrieveId}`);
    } else {
      sink_dataLine(`${t.seriesUID} ERROR`);
      exitCode_set(1);
    }
  }
  return envelope_ok('');
}

/**
 * A pull's answer with no new feed: a pull that moved the cohort says so in
 * data, so a surface showing the cohort redraws from the kernel's copy
 * rather than waiting for the next gather verb to learn its members are home.
 *
 * @param cohortChanged - How many cohort members the pull brought home.
 * @returns The envelope, carrying the cohort when it changed.
 */
async function pullCohort_answer(cohortChanged: number): Promise<CommandEnvelope> {
  sink_dataLine(chalk.gray('Detached — use `pacsretrieve report <queryId>` to verify.'));
  if (cohortChanged > 0) return envelope_ok('', cohortModel_wrap(await cohort_read()));
  return envelope_ok('');
}

/** What a pull with `--new-feed` brought home, for the feed made of it. */
interface PulledSelection {
  /** The feed's title. */
  readonly title: string;
  /** Whether every path named held series. */
  readonly selectionComplete: boolean;
  /** Retrieves that could not be fired. */
  readonly firingErrors: number;
  /** Every series of the selection. */
  readonly tasks: RetrieveTask[];
  /** How many cohort members the pull brought home. */
  readonly cohortChanged: number;
}

/**
 * Makes one feed of a selection retrieved whole, and answers with it: a
 * selection that was incomplete, or a retrieval that was, makes none.
 *
 * @param selection - What the pull brought home.
 * @param client - The ChRIS client.
 * @returns The `feed.created` envelope, or the refusal.
 */
async function pullFeed_answer(selection: PulledSelection, client: Client): Promise<CommandEnvelope> {
  if (!selection.selectionComplete) {
    sink_errLine(chalk.red(
      'pull: New feed not created because the requested selection was incomplete.',
    ));
    exitCode_set(1);
    return envelope_error('');
  }
  const incomplete: boolean = selection.firingErrors > 0 || selection.tasks.some(
    (task: RetrieveTask) => task.status !== 'pulled',
  );
  if (incomplete) {
    sink_errLine(chalk.red('pull: New feed not created because retrieval was incomplete.'));
    exitCode_set(1);
    return envelope_error('');
  }
  const created: PulledFeedResult | null = await pulledFeed_create(selection.title, selection.tasks, client);
  if (created === null) {
    exitCode_set(1);
    return envelope_error('');
  }
  // The cohort's members are home, but this line answers with the feed it
  // made (what `F=$(pull --new-feed …)` holds): the cohort goes out on the
  // session bus instead, so a surface showing it redraws (#1252).
  if (selection.cohortChanged > 0) {
    ambient_publish({ kind: 'envelope', envelope: { status: 'ok', rendered: '', model: cohortModel_wrap(await cohort_read()) } });
  }
  // The feed a pull created is a model, so a surface binds to its root
  // (the place a run appended to it takes as input) rather than reading
  // the id and the path out of the text above.
  return envelope_ok('', {
    kind: 'feed.created',
    data: {
      feedId: created.feedID,
      rootInstanceId: created.rootInstanceID,
      owner: created.owner,
      path: `/home/${created.owner}/feeds/feed_${created.feedID}/pl-dircopy_${created.rootInstanceID}/data`,
    },
  });
}

/**
 * Validates `--new-feed` options against `--detach` / `--nowait`.
 *
 * @param titles - Values passed to `--new-feed`.
 * @param nowait - Whether `--detach` or `--nowait` is active.
 * @returns The validated feed title (or null), or a refusal envelope.
 */
function newFeedTitle_validate(
  titles: readonly string[],
  nowait: boolean,
): { /** Validated feed title. */ title: string | null } | { /** Refusal envelope. */ refusal: CommandEnvelope } {
  if (titles.length > 1) return { refusal: pullLine_refuse('--new-feed may only be specified once.') };
  const title: string | null = titles[0] === undefined ? null : titles[0].trim();
  if (title === '') return { refusal: pullLine_refuse('--new-feed requires a title.') };
  if (nowait && title !== null) return { refusal: pullLine_refuse('--new-feed cannot be combined with --detach.') };
  return { title };
}

/**
 * Writes any data and error text produced by `cubepath` to the active sink.
 *
 * @param cubeEnvelope - The envelope returned by `builtin_cubepath`.
 */
function cubeEnvelope_write(cubeEnvelope: CommandEnvelope): void {
  if (cubeEnvelope.rendered.length > 0) sink_get().data_write(cubeEnvelope.rendered);
  if (cubeEnvelope.renderedErr !== undefined && cubeEnvelope.renderedErr.length > 0) sink_get().err_write(cubeEnvelope.renderedErr);
}

/**
 * Pulls the series a line names: the handler of `pull` and of `pacs pull`.
 *
 * @param args - The line, parsed.
 * @returns The outcome; the progress and the CUBE paths stream as it runs.
 *
 * @example
 * ```ts
 * await pullLine_run({ operands: { target: ['/net/pacs/queries/42_AccessionNumber:1'] }, options: { detach: true, … } });
 * ```
 */
export async function pullLine_run(args: PullLine): Promise<CommandEnvelope> {
  const nowait: boolean = args.options.detach || args.options.nowait;
  const retryMax: number = args.options.retry ?? 0;
  const paths: string[] = args.operands.target;
  const validated = newFeedTitle_validate(args.options.newFeed, nowait);
  if ('refusal' in validated) return validated.refusal;
  const newFeedTitle: string | null = validated.title;

  const pacsIdentifier: string | null = await pacsServer_resolve();
  if (!pacsIdentifier) {
    sink_errLine(chalk.red('pull: No PACS server available. Set one with: pacs connect <id>'));
    exitCode_set(1);
    return envelope_error('');
  }
  const pacsserver: string = pacsIdentifier;

  const pathResolution: PullPathResolution = await paths_resolveToVfs(paths, pacsserver);
  const resolvedPaths: string[] = pathResolution.paths;
  const collected: PullTasks = await pullTasks_collect(resolvedPaths, pacsIdentifier, pathResolution.complete);
  const allTasks: RetrieveTask[] = collected.tasks;

  if (allTasks.length === 0) {
    sink_errLine(chalk.red('pull: No series to retrieve.'));
    exitCode_set(1);
    return envelope_error('');
  }

  const client: Client | null = await session.connection.client_get();
  if (!client) {
    sink_errLine(chalk.red('pull: Not connected to ChRIS.'));
    exitCode_set(1);
    return envelope_error('');
  }

  // Idempotent recovery: skip series whose expected file count is already
  // registered in CUBE, so re-running the same pull fetches only what is
  // missing instead of re-firing the whole study.
  const skipped: number = await retrieveTasks_skipComplete(allTasks);
  if (skipped > 0) {
    sink_dataLine(chalk.gray(`pull: ${skipped}/${allTasks.length} series already in CUBE — skipped.`));
  }
  const toFetch: RetrieveTask[] = allTasks.filter((t: RetrieveTask) => t.status !== 'pulled');

  // --nowait: fire retrieves and exit without watching
  if (nowait) return pullDetached_fire(toFetch, pacsserver);

  const events: RetrieveWatchEvents = pullEvents_make(jobletCurrent_get() !== null);
  let totalFiringErrors: number = toFetch.length > 0
    ? await retrieve_fireAndWatch(toFetch, pacsserver, client, events)
    : 0;
  totalFiringErrors += await retrieve_confirmLoop(allTasks, retryMax, pacsserver, client, events);

  // Where each series landed, before the channel closes: a surface can offer
  // the image the moment the pull says it is home.
  await pulledFolders_announce(allTasks);
  const cohortChanged: number = await cohortFolders_noteFromTasks(allTasks);
  pullSummary_print(allTasks, totalFiringErrors);

  // Report CUBE paths via cubepath; --retry handles pacsseries DB lag post-pull
  const cubeEnvelope: CommandEnvelope = await builtin_cubepath([...resolvedPaths, '--retry']);
  cubeEnvelope_write(cubeEnvelope);

  if (newFeedTitle === null) return pullCohort_answer(cohortChanged);
  return pullFeed_answer({ title: newFeedTitle, selectionComplete: collected.complete, firingErrors: totalFiringErrors, tasks: allTasks, cohortChanged }, client);
}
