/**
 * @file Plugin Execute Builtin
 *
 * This module implements the builtin for executing plugins "in place"
 * based on current directory context.
 *
 * @module
 */

import { Dictionary, procCache_get } from '@fnndsc/cumin';
import { errorStack, Result, type StackMessage } from '@fnndsc/fond';
import { type ListingItem, envelope_error, envelope_ok, feedPath_isData, type CommandEnvelope } from '@fnndsc/menu';
import { plugin_executeInPlace, plugins_list, syncSeams_cube, PluginExecutionResult } from '@fnndsc/salsa';
import chalk from 'chalk';

import { executableArguments_parse } from './argumentTokens.js';
import { newFeed_cacheAdd, run_follow } from './feedCreation.js';
import { operandRuns_split } from './operandRuns.js';
import { OperandRefusal, operands_read, stage_lines, stage_make, stageMade_lines, stageWriter_default, stageWriter_none, type BinOperands, type Stage } from './operands.js';
import { pluginSelector_normalize } from './pluginSelector.js';
import type { CommandDeclaration } from '../core/commandDeclaration.js';
import { exitCode_set } from '../core/handlerRun.js';
import { path_resolve } from '../core/paths.js';
import { vfs } from '../lib/vfs/vfs.js';
import { session } from '../session/index.js';
import { runs_awaitSettled, settlement_render, settlementStatus_derive, type RunSettlement } from './res/runWait.js';
import { sink_dataLine, sink_errLine } from '../core/sink.js';
import { pluginDeclaration_get, pluginWords_parse, type PluginLine, type PluginLineParse } from '../chris/binDeclarations.js';
import { echoNode_render, echoParameters_render, type DeclaredParameter } from './runEcho.js';

/**
 * Reads a plugin's kind from CUBE: `fs`, `ds` or `ts`.
 *
 * @param pluginName - The `/bin` name, `<name>-v<version>`.
 * @returns The kind, or null when CUBE did not say.
 */
async function pluginKind_read(pluginName: string): Promise<string | null> {
  const match: RegExpMatchArray | null = pluginName.match(/^(.+)-v(.+)$/);
  if (match === null) return null;
  const listed: unknown = await plugins_list({ search: { name_exact: match[1] as string, version: match[2] as string } });
  const row: Record<string, unknown> | undefined = (listed as { tableData?: Array<Record<string, unknown>> } | null)?.tableData?.[0];
  const kind: unknown = row?.['type'];
  return typeof kind === 'string' ? kind : null;
}

/**
 * Reads the parameters a plugin declares, for the echo of a run's defaults.
 *
 * @param pluginName - The `/bin` name, `<name>-v<version>`.
 * @returns The parameters, or null when CUBE did not say.
 */
async function pluginParameters_read(pluginName: string): Promise<DeclaredParameter[] | null> {
  const match: RegExpMatchArray | null = pluginName.match(/^(.+)-v(.+)$/);
  if (match === null) return null;
  try {
    const descriptor: Record<string, unknown> | null = await syncSeams_cube.cubeDescriptor_read(match[1] as string, match[2] as string);
    const rows: unknown = descriptor?.['parameters'];
    if (!Array.isArray(rows)) return null;
    return rows.flatMap((row: unknown): DeclaredParameter[] => {
      const name: unknown = (row as { name?: unknown } | null)?.name;
      return typeof name === 'string' ? [{ name, default: (row as { default?: unknown }).default }] : [];
    });
  } catch {
    return null;
  }
}

/**
 * Executes a plugin in the current directory context: its line parsed
 * against the declaration made from CUBE's parameters (binDeclarations.ts),
 * a bad line refused before anything runs.
 *
 * This function is called when the user types a plugin name that exists in /bin.
 *
 * @param pluginName - Full plugin name with version (e.g., pl-dcm2niix-v2.1.1).
 * @param args - The words after it, carrying their shell words when a line gave them.
 * @param place - Where the run stands instead of the session's cwd, so a
 *   caller can run off a node without moving the operator (`gather process`
 *   runs off its cohort's feed root).
 * @param dry - Resolve the run and print it, creating and running nothing (`whatif`).
 * @returns Command envelope whose status matches parsing and execution.
 *
 * @example
 * ```typescript
 * // User types: pl-dcm2niix-v2.1.1 --outputdir results -- feed_title="Brain MRI"
 * await builtin_executePlugin('pl-dcm2niix-v2.1.1', [
 *   '--outputdir', 'results', '--', 'feed_title=Brain MRI'
 * ]);
 * ```
 */
export async function builtin_executePlugin(
  pluginName: string,
  args: string[],
  place?: string,
  dry: boolean = false,
): Promise<CommandEnvelope> {
  const declaration: CommandDeclaration | null = await pluginDeclaration_get(pluginName);
  if (declaration === null) {
    sink_errLine(chalk.red(`${pluginName}: could not read the plugin's parameters from CUBE, so the line cannot be read`));
    exitCode_set(1);
    return envelope_error('');
  }
  const parsed: PluginLineParse = await pluginWords_parse(declaration, args);
  if (!parsed.ok) {
    sink_errLine(chalk.red(parsed.refusal));
    exitCode_set(1);
    return envelope_error('');
  }
  return pluginParsed_run(pluginName, parsed.line, place, dry);
}

/**
 * Dispatches a plugin inspection flag (`--parameters`, `--readme`, or `--readme --raw`).
 *
 * @param pluginName - Full plugin name with version.
 * @param inspect - Which inspection view the line requested.
 * @returns The inspection command envelope.
 */
async function pluginInspect_run(pluginName: string, inspect: NonNullable<PluginLine['inspect']>): Promise<CommandEnvelope> {
  const flags: string[] = inspect === 'parameters' ? ['--parameters'] : inspect === 'readme' ? ['--readme'] : ['--readme', '--raw'];
  const { pluginExecutable_handle } = await import('./executable.js');
  return (await pluginExecutable_handle(pluginName, flags)) ?? envelope_ok('');
}

/**
 * Splits a plugin line's operands into individual run word lists, keeping all operands together for `fs` plugins.
 *
 * @param pluginName - Full plugin name with version.
 * @param operands - The raw operand tokens from the parsed line.
 * @returns The per-run operand lists, or an error envelope when an operand refusal was reported.
 */
async function pluginOperandRuns_resolve(pluginName: string, operands: readonly string[]): Promise<string[][] | CommandEnvelope> {
  try {
    const parsedOperands: BinOperands = await operands_read(operands);
    const placed: boolean = parsedOperands.directories.length > 1 || parsedOperands.subjects.length > 0;
    return placed && await pluginKind_read(pluginName) === 'fs' ? [[...operands]] : await operandRuns_split(operands);
  } catch (error: unknown) {
    if (!(error instanceof OperandRefusal)) throw error;
    sink_errLine(chalk.red(`${pluginName}: ${error.message}`));
    return envelope_error('');
  }
}

/**
 * Dispatches multiple directory-operand runs of a plugin and awaits their combined settlement unless detached.
 *
 * @param pluginName - Full plugin name with version.
 * @param line - The parsed plugin line.
 * @param runs - The per-run operand lists.
 * @param dry - True to resolve and print without executing.
 * @returns The last run's envelope, with status `'error'` if any run failed.
 */
async function pluginMultiRuns_execute(
  pluginName: string,
  line: PluginLine,
  runs: ReadonlyArray<string[]>,
  dry: boolean,
): Promise<CommandEnvelope> {
  const instanceIDs: number[] = [];
  let last: CommandEnvelope = envelope_ok('');
  let failed: boolean = false;
  for (const words of runs) {
    sink_dataLine(chalk.gray(`${pluginName} ${words[0]}:`));
    last = await pluginRun_execute(pluginName, { ...line, operands: words, detach: true }, undefined, dry);
    failed ||= last.status === 'error';
    const instanceID: unknown = last.model?.kind === 'run.scheduled' ? (last.model.data as { instanceId?: unknown }).instanceId : undefined;
    if (typeof instanceID === 'number') instanceIDs.push(instanceID);
  }
  if (!line.detach && instanceIDs.length > 0) {
    const settlement: RunSettlement = await runs_awaitSettled(instanceIDs, pluginName);
    sink_dataLine(settlement_render(settlement, pluginName));
    if (settlement.outcome === 'settled' && settlement.failed > 0) exitCode_set(1);
  }
  return failed ? { ...last, status: 'error' } : last;
}

/**
 * Runs a plugin line already read: a look at the plugin when it asks for
 * one, else one run per directory operand, or one run.
 *
 * @param pluginName - Full plugin name with version.
 * @param line - The line, read against the plugin's declaration.
 * @param place - Where the run stands instead of the session's cwd.
 * @param dry - Resolve the run and print it, creating and running nothing.
 * @returns Command envelope whose status matches the run.
 *
 * @example
 * ```ts
 * await pluginParsed_run('pl-dircopy-v2.1.1', { operands: ['~/uploads'], parameters: {}, run: { title: 'T' }, context: [], detach: false, inspect: null });
 * ```
 */
export async function pluginParsed_run(
  pluginName: string,
  line: PluginLine,
  place?: string,
  dry: boolean = false,
): Promise<CommandEnvelope> {
  if (line.inspect !== null) return pluginInspect_run(pluginName, line.inspect);
  if (place !== undefined) return pluginRun_execute(pluginName, line, place, dry);
  // Several directory operands are several runs, one each, and file operands
  // stand in one node; to an fs plugin every operand is its one `dir`,
  // untranslated, so that line is one run and its paths are not looked at.
  const runs: string[][] | CommandEnvelope = await pluginOperandRuns_resolve(pluginName, line.operands);
  if ('status' in runs) return runs;
  if (runs.length === 1) return pluginRun_execute(pluginName, line, undefined, dry);
  // Every run is dispatched before any is waited for; then one wait holds the line for them all.
  return pluginMultiRuns_execute(pluginName, line, runs, dry);
}

/** Where an operand puts a run: a place to stand, a stage, or an fs plugin's `dir`. */
interface OperandPlacement {
  /** The directory the run stands in instead of cwd. */
  readonly operandPlace: string | null;
  /** The stage file operands were shaped into. */
  readonly stage: Stage | null;
  /** An fs plugin's `dir`, its operands untranslated. */
  readonly operandDir: string | null;
  /** The plugin's own `key=value` words among the operands. */
  readonly assigned: string[];
}

/** A line with no operand: nothing placed. */
const PLACEMENT_NONE: OperandPlacement = { operandPlace: null, stage: null, operandDir: null, assigned: [] };

/**
 * Places operands for an `fs` plugin into its comma-separated `dir` parameter, refusing `as` subjects.
 *
 * @param pluginName - Full plugin name with version.
 * @param operands - The parsed operands.
 * @param placed - The base placement record.
 * @returns The placement with `operandDir` set, or an error envelope on `as`.
 */
function fsOperand_place(pluginName: string, operands: BinOperands, placed: OperandPlacement): OperandPlacement | CommandEnvelope {
  const named = operands.subjects.find((subject): boolean => subject.named);
  if (named !== undefined) {
    sink_errLine(chalk.red(`${pluginName}: as ${named.name}: an fs plugin takes paths as its dir, not subjects`));
    return envelope_error('');
  }
  return { ...placed, operandDir: [...operands.directories, ...operands.subjects.flatMap((subject): string[] => subject.files)].join(',') };
}

/**
 * Places a run by its input operand (operands.ts): a directory replaces cwd;
 * files are shaped into a stage the run roots the feed with; to an fs plugin
 * an operand is its `dir`, untranslated. A bare `key=value` among the
 * operands is the plugin's, as it always was.
 *
 * @param pluginName - Full plugin name with version.
 * @param line - The line, read.
 * @param dry - True to plan the stage without writing it.
 * @returns Where the run stands, or the refusal already said.
 */
async function runOperand_place(pluginName: string, line: PluginLine, dry: boolean): Promise<OperandPlacement | CommandEnvelope> {
  let operands: BinOperands;
  try {
    operands = await operands_read(line.operands);
  } catch (error: unknown) {
    if (!(error instanceof OperandRefusal)) throw error;
    sink_errLine(chalk.red(`${pluginName}: ${error.message}`));
    return envelope_error('');
  }
  const placed: OperandPlacement = { ...PLACEMENT_NONE, assigned: operands.rest };
  if (operands.directory === null && operands.subjects.length === 0) return placed;
  const kind: string | null = await pluginKind_read(pluginName);
  if (kind === null) {
    sink_errLine(chalk.red(`${pluginName}: could not read the plugin's kind from CUBE, so the operand cannot be placed`));
    return envelope_error('');
  }
  if (kind === 'fs') return fsOperand_place(pluginName, operands, placed);
  if (operands.directory !== null) return { ...placed, operandPlace: operands.directory };
  let stage: Stage;
  try {
    stage = await stage_make(operands.subjects, await path_resolve('~'), dry ? stageWriter_none() : stageWriter_default());
  } catch (error: unknown) {
    if (!(error instanceof OperandRefusal)) throw error;
    sink_errLine(chalk.red(`${pluginName}: ${error.message}`));
    return envelope_error('');
  }
  if (dry) sink_dataLine(chalk.cyan(`would stage under ${stage.path}`));
  for (const stageLine of stage_lines(stage)) sink_dataLine(chalk.cyan(stageLine));
  return { ...placed, stage, operandPlace: stage.path };
}

/** A run's parameters: the plugin's, and the context after the line's `--`. */
interface RunParameters {
  /** What the plugin instance is posted with. */
  readonly pluginParams: Dictionary;
  /** The context (`feed_title`, ...) after `--`. */
  readonly contextParams: Dictionary;
}

/**
 * The parameters the line gave, and the context after its `--`. The run's
 * own fields (`title`, `compute_resource_name`, the limits) go to CUBE in
 * the same request, by the names its plugin instance takes.
 *
 * @param line - The line, read.
 * @param assigned - The plugin's `key=value` words among the operands.
 * @param operandDir - An fs plugin's `dir`, when its operands gave one.
 * @returns The parameters, or the refusal already said.
 */
function runParameters_read(line: PluginLine, assigned: readonly string[], operandDir: string | null): RunParameters | CommandEnvelope {
  let pluginParams: Dictionary = { ...line.run, ...line.parameters };
  let contextParams: Dictionary = {};
  if (assigned.length > 0) {
    try {
      pluginParams = { ...pluginParams, ...executableArguments_parse(assigned) };
    } catch (e: unknown) {
      const msg: string = e instanceof Error ? e.message : String(e);
      sink_errLine(chalk.red(`Error parsing plugin parameters: ${msg}`));
      return envelope_error('');
    }
  }

  if (operandDir !== null) pluginParams['dir'] = operandDir;

  if (line.context.length > 0) {
    try {
      contextParams = executableArguments_parse(line.context);
    } catch (e: unknown) {
      const msg: string = e instanceof Error ? e.message : String(e);
      sink_errLine(chalk.red(`Error parsing context parameters: ${msg}`));
      return envelope_error('');
    }
  }
  return { pluginParams, contextParams };
}

/**
 * Says every reason a run could not be made, taken off the error stack in order.
 *
 * @returns The error envelope.
 */
function executionFailure_report(): CommandEnvelope {
  sink_errLine(chalk.red('Plugin execution failed:'));
  let error: StackMessage | undefined = errorStack.stack_pop();
  while (error) {
    sink_errLine(chalk.red(`  - ${error.message}`));
    error = errorStack.stack_pop();
  }
  return envelope_error('');
}

/**
 * Puts a new run into the process cache, so /proc reflects it at once, and
 * follows it until it settles, so the header's pulse is right whether or not
 * anyone has a pane open on its feed.
 *
 * @param result - What CUBE made.
 * @param contextParams - The run's context, its feed title among it.
 * @param cwd - Where the run stood.
 */
function runCache_note(result: PluginExecutionResult, contextParams: Dictionary, cwd: string): void {
  if (result.feedID !== undefined && result.dircopyInstanceID !== undefined) {
    // New feed: push dircopy root node + plugin node
    const feedTitle: string = typeof contextParams.feed_title === 'string'
      ? contextParams.feed_title
      : cwd.split('/').pop() || `feed_${result.feedID}`;
    newFeed_cacheAdd({
      feedID: result.feedID,
      title: feedTitle,
      ownerUsername: cwd.split('/')[2] ?? '',
      rootInstanceID: result.dircopyInstanceID,
      child: { id: result.pluginInstanceID, pluginName: result.pluginName },
    });
    run_follow(result.feedID);
  } else if (result.parentID !== null) {
    // Continue feed: push just the new instance
    const feedID: number | null = (() => {
      const inst = procCache_get().instance_get(result.parentID!);
      return inst ? inst.feedID : null;
    })();
    if (feedID !== null) {
      procCache_get().instance_add({
        id: result.pluginInstanceID, feedID,
        parentID: result.parentID, pluginName: result.pluginName, params: null, status: 'scheduled',
      });
      // Work added to an existing feed is a run starting too: follow it,
      // or the header counts it as scheduled for the cache's whole life.
      run_follow(feedID);
    }
  }
}

/**
 * Says what a run made and holds the line until it settles, unless detached:
 * a run that returns when CUBE accepts it reads as finished and is not, and
 * the next line of a script would work on output that does not exist. The
 * wait holds this LINE, never the session; Esc detaches.
 *
 * @param pluginName - Full plugin name with version.
 * @param result - What CUBE made.
 * @param stage - The stage the run rooted its feed with, when it did.
 * @param cwd - Where the run stood.
 * @param detach - True to return at once.
 * @returns The run as a `run.scheduled` model, so a surface can point at what it started.
 */
async function runScheduled_answer(pluginName: string, result: PluginExecutionResult, stage: Stage | null, cwd: string, detach: boolean): Promise<CommandEnvelope> {
  if (result.feedID) {
    sink_dataLine(chalk.green(`Feed created: ${result.feedID}`));
  }
  // What CUBE made of the stage: the real paths, since the data moved.
  if (stage !== null && result.feedID !== undefined && result.dircopyInstanceID !== undefined) {
    const rootOutput: string = `/home/${cwd.split('/')[2] ?? ''}/feeds/feed_${result.feedID}/pl-dircopy_${result.dircopyInstanceID}/data`;
    for (const line of stageMade_lines(stage, rootOutput)) sink_dataLine(chalk.cyan(line));
  }
  const feedIDOfRun: number | null = result.feedID !== undefined
    ? result.feedID
    : result.parentID !== null ? (procCache_get().instance_get(result.parentID)?.feedID ?? null) : null;
  sink_dataLine(chalk.green(`Job scheduled: ${pluginName} (ID: ${result.pluginInstanceID})`));
  sink_dataLine(chalk.cyan(`Output will be in: ${result.outputPath}`));

  let status: string = 'detached';
  if (!detach) {
    const settlement: RunSettlement = await runs_awaitSettled([result.pluginInstanceID], pluginName);
    sink_dataLine(settlement_render(settlement, pluginName));
    if (settlement.outcome === 'settled' && settlement.failed > 0) exitCode_set(1);
    status = settlementStatus_derive(settlement, result.pluginInstanceID);
  }
  // The run as a model, so a surface can point at what it started — the
  // feed it landed in and the instance it is — rather than parse the lines.
  const feedID: number | null = feedIDOfRun;
  if (feedID === null) return envelope_ok('');
  return envelope_ok('', {
    kind: 'run.scheduled',
    data: {
      pluginName,
      instanceId: result.pluginInstanceID,
      feedId: feedID,
      newFeed: result.feedID !== undefined,
      outputPath: result.outputPath,
      status,
    },
  });
}

/**
 * Assigns and announces the default feed title when a run outside a feed did not supply context parameters.
 *
 * @param line - The parsed plugin line.
 * @param contextParams - The mutable context parameters dictionary.
 * @param stage - The stage if file operands were staged, or null.
 * @param cwd - The effective directory where the run stands.
 */
function defaultFeedTitle_apply(line: PluginLine, contextParams: Dictionary, stage: Stage | null, cwd: string): void {
  if (line.context.length > 0 || feedPath_isData(cwd)) return;
  const defaultTitle: string = stage !== null ? stage.subjects.map((subject): string => subject.name).join(', ') : cwd.split('/').pop() || 'Untitled';
  contextParams.feed_title = defaultTitle;
  sink_dataLine(chalk.cyan(`Using feed title: "${defaultTitle}" (customize with -- feed_title="Custom Title")`));
}

/**
 * Echoes the target node and resolved parameter list before a plugin run is dispatched.
 *
 * @param pluginName - Full plugin name with version.
 * @param cwd - The effective directory where the run stands.
 * @param contextParams - The context parameters dictionary.
 * @param pluginParams - The plugin parameters dictionary.
 */
async function pluginCall_echo(
  pluginName: string,
  cwd: string,
  contextParams: Dictionary,
  pluginParams: Dictionary,
): Promise<void> {
  const title: string = typeof contextParams.feed_title === 'string' ? contextParams.feed_title : '';
  sink_dataLine(chalk.gray(echoNode_render(cwd, title)));
  sink_dataLine(chalk.gray(echoParameters_render(pluginParams, await pluginParameters_read(pluginName))));
}

/**
 * Executes one plugin run: at most one directory operand, or file operands.
 *
 * @param pluginName - Full plugin name with version.
 * @param line - The line, read.
 * @param place - Where the run stands instead of the session's cwd.
 * @param dry - Resolve the run and print it, creating and running nothing.
 * @returns Command envelope whose status matches parsing and execution.
 */
async function pluginRun_execute(
  pluginName: string,
  line: PluginLine,
  place?: string,
  dry: boolean = false,
): Promise<CommandEnvelope> {
  try {
    // `--detach` is the SESSION's option, never the plugin's: the line read
    // it apart from the plugin's parameters, so it is never posted to CUBE.
    const detach: boolean = line.detach;

    if (place !== undefined && line.operands.length > 0) {
      sink_errLine(chalk.red(`${pluginName}: an operand is not taken here; the run stands at ${place}`));
      return envelope_error('');
    }
    const placement: OperandPlacement | CommandEnvelope = place === undefined ? await runOperand_place(pluginName, line, dry) : PLACEMENT_NONE;
    if ('status' in placement) return placement;
    const { operandPlace, stage, operandDir, assigned } = placement;

    const parameters: RunParameters | CommandEnvelope = runParameters_read(line, assigned, operandDir);
    if ('status' in parameters) return parameters;
    const { pluginParams, contextParams } = parameters;

    // 3. Set default context params if not provided
    const cwd: string = place ?? operandPlace ?? await session.getCWD();
    defaultFeedTitle_apply(line, contextParams, stage, cwd);

    // 4. Get /bin listing for finding pl-dircopy
    const binResult: Result<ListingItem[]> = await vfs.data_get('/bin');
    if (!binResult.ok) {
      sink_errLine(chalk.red('Failed to access /bin directory'));
      return envelope_error('');
    }

    const binListing: string[] = binResult.value.map((item: ListingItem) => item.name);

    // 5. Convert plugin name from /bin format to ChRIS search format
    // Example: pl-dcm2niix-v1.0.2 → name_exact:pl-dcm2niix,version:1.0.2
    const pluginSearchString: string = pluginSelector_normalize(pluginName);

    // 5b. The resolved call, said before it is dispatched: where the run
    //     attaches and what it runs with. `whatif` stops here.
    await pluginCall_echo(pluginName, cwd, contextParams, pluginParams);
    if (dry) {
      sink_dataLine(chalk.gray(`whatif: ${pluginName} was not run; nothing was created`));
      return envelope_ok('');
    }

    // 6. Execute via salsa
    const result: PluginExecutionResult | null = await plugin_executeInPlace(
      pluginSearchString,
      pluginParams,
      contextParams,
      cwd,
      binListing
    );
    // Display all errors from the stack for better debugging
    if (!result) return executionFailure_report();

    // 7. Push to procCache so /proc reflects new jobs immediately
    runCache_note(result, contextParams, cwd);
    // 8. Render output
    return await runScheduled_answer(pluginName, result, stage, cwd, detach);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    sink_errLine(chalk.red(`Error executing plugin: ${msg}`));
    return envelope_error('');
  }
}
