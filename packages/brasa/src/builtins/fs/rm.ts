/**
 * @file `rm`: removes files and folders of ChRIS's filesystem (CFS).
 *
 * Declared in one record (`rmCommand`): paths, which glob, and the switches
 * `-r`/`-R`, `-f`, `-i` and `-I`. Each path names the entry itself: `rm` of
 * a link removes the link, never what it points at.
 *
 * Key components:
 * - rmCommand: the declaration.
 * - rm_run: the typed core behind both, and the typed API.
 * - rmSummary_format: the line that sums up several removals.
 *
 * Typical usage:
 * ```ts
 * await rm_run({ recursive: true, force: false, interactive: false, once: false, paths: ['scratch'] });
 * ```
 *
 * Dependencies: the session's filesystem and listing cache, the store-path
 * resolver, and the surface (which asks `-i` and `-I`'s questions).
 *
 * @module
 */
import path from 'path';

import { errno_words, rm_render, vfs_fail, vfs_ok, vfsOutcome_isUnconfirmed, type HolderProof, type VFSDispatcher, type VfsOutcome } from '@fnndsc/fond';
import { CommandEnvelope, envelope_ok, envelope_error, FS_PROMPT_PURPOSES } from '@fnndsc/menu';
import chalk from 'chalk';

import type { ListingCache } from '../../core/backend.js';
import { command_declare, type CommandArguments, type CommandGrammar } from '../../core/commandDeclaration.js';
import { listingCache_get, vfsDispatcher_get } from '../../core/filesystem.js';
import { repl_confirm } from '../../core/question.js';
import { sink_get } from '../../core/sink.js';
import { path_resolve, storePath_resolve } from '../utils.js';
import { dotOperand_refuse, folderTree_remove, holderKind_isFolder, holders_say } from './entries.js';

/**
 * Prompts the user for confirmation. The question names what it is for, a
 * removal (`fs.rm`), so a surface draws its destructive control by that,
 * never by its words.
 *
 * @param message - The prompt message.
 * @param target - What is to go: a path, or how many.
 * @returns A Promise resolving to true if user confirms (y/Y), false otherwise.
 */
async function prompt_confirm(message: string, target: string): Promise<boolean> {
  // Asked through the SURFACE, never through this process's stdin. Under a
  // daemon that stdin belongs to whoever started the daemon — not to the
  // operator running `rm -i` from a browser three rooms away, who would
  // have waited forever for a question asked of somebody else's terminal.
  return repl_confirm(message, { purpose: FS_PROMPT_PURPOSES.remove, subject: { path: target } });
}

/**
 * Why a question came back with no answer.
 *
 * A question can end without a yes or a no: the operator abandoned it, or
 * the surface that was asked lost the ability to answer. Neither is a
 * removal failing — nothing was attempted — so `rm` keeps the file, says
 * which one it kept and why, and reports an ordinary outcome.
 *
 * @param error - Whatever the ask rejected with.
 * @returns A phrase that finishes 'skipped x: ...'.
 */
function unanswered_reason(error: unknown): string {
  return error instanceof Error && error.message !== ''
    ? error.message
    : 'the question could not be answered';
}

/**
 * What `rm` is asked to do: its switches, and its operands as typed.
 *
 * @example
 * ```ts
 * const args: RmArgs = { recursive: true, force: false, interactive: false, once: false, paths: ['scratch'] };
 * ```
 */
export interface RmArgs {
  /** Remove folders with all they hold (`-r`, `-R`). */
  recursive: boolean;
  /** Nothing there is fine (`-f`). */
  force: boolean;
  /** Ask before each removal (`-i`). */
  interactive: boolean;
  /**
   * Ask ONCE for the whole list rather than once per target (`-I`), which
   * is what a set deserves: twenty questions to remove twenty files is a
   * confirmation an operator learns to dismiss without reading.
   */
  once: boolean;
  /** The operands, as typed. */
  paths: string[];
}

/**
 * Formats the multi-target removal summary line.
 *
 * @param successCount - Number of items removed successfully.
 * @param failCount - Number of items that failed to remove.
 * @returns The summary string, or null if there is nothing to summarise.
 */
export function rmSummary_format(successCount: number, failCount: number): string | null {
  if (!(successCount > 0 || failCount > 0)) return null;
  if (successCount > 0 && failCount === 0) {
    return chalk.green(`Successfully removed ${successCount} item${successCount !== 1 ? 's' : ''}`);
  }
  if (successCount > 0 && failCount > 0) {
    return chalk.yellow(`Removed ${successCount} item${successCount !== 1 ? 's' : ''}, failed ${failCount}`);
  }
  return chalk.red(`Failed to remove ${failCount} item${failCount !== 1 ? 's' : ''}`);
}

/** Outcome of one removal target, for the envelope model. */
export interface RmOutcome {
  path: string;
  removed: boolean;
  skipped: boolean;
  /**
   * The store accepted the removal and was not seen to finish it by the
   * deadline: not removed, and not kept either (it may yet go). Absent for
   * every other outcome.
   */
  unconfirmed?: true;
}

/** What one removal did: the kind of thing removed (null when not known), its outcome, and whether nothing was there. */
interface EntryRemoval {
  type: 'file' | 'dir' | 'link' | null;
  outcome: VfsOutcome;
  /** Nothing held the path, proved: under `-f` that is fine, and nothing is said. */
  absent?: boolean;
}

/**
 * Removes one path. A mount with its own verbs and no proof of what holds a
 * path (a tag) removes or refuses for itself. Elsewhere the owning mount's
 * proof decides (`holder_prove`): a file or link is removed, a folder only
 * with `-r` (with all it holds), more than one holder is refused, a proof
 * that failed is an error, and only a proved absence is fine under `-f`.
 *
 * @param dispatcher - The session's filesystem.
 * @param target - The absolute path.
 * @param recursive - `-r`.
 * @param force - `-f`.
 * @returns What was removed, and the outcome.
 */
async function entry_remove(dispatcher: VFSDispatcher, target: string, recursive: boolean, force: boolean): Promise<EntryRemoval> {
  if (!dispatcher.holderProof_offered(target)) {
    return { type: null, outcome: recursive ? await dispatcher.rmTree(target) : await dispatcher.rm(target) };
  }
  const proof: VfsOutcome<HolderProof> = await dispatcher.holder_prove(target, { entry: true });
  if (!proof.ok) return { type: null, outcome: proof };
  const held: HolderProof = proof.value;
  if (held.kind === 'absent') return { type: null, outcome: force ? vfs_ok(true) : vfs_fail('ENOENT'), absent: true };
  if (held.kind === 'ambiguous') return { type: null, outcome: vfs_fail('EPERM', `${holders_say(held.holders)} share ${target}, and neither is removed`) };
  if (holderKind_isFolder(held.holder)) {
    return { type: 'dir', outcome: recursive ? await folderTree_remove(dispatcher, target) : vfs_fail('EISDIR') };
  }
  return { type: held.holder === 'link' ? 'link' : 'file', outcome: await dispatcher.rm(target) };
}

/** What an `rm` line may hold. */
const RM_GRAMMAR = {
  operands: [
    { name: 'paths', kind: 'cfsPath', repeat: true, glob: true, summary: 'What to remove: files, or folders with -r; a wildcard matches paths' },
  ],
  options: {
    recursive: { short: 'r', long: 'recursive', summary: 'Remove folders and all they hold (without it a folder is "Is a directory")' },
    recursiveAlias: { short: 'R', summary: 'The same as -r' },
    force: { short: 'f', long: 'force', summary: 'Force removal: a path not there is fine' },
    interactive: { short: 'i', long: 'interactive', summary: 'Ask before every removal' },
    once: { short: 'I', summary: 'Ask ONCE for the whole list, naming how many' },
  },
} as const satisfies CommandGrammar;

/**
 * `rm [-rRfiI] <path…>`: the declaration.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [rmCommand] });
 * ```
 */
export const rmCommand = command_declare({
  name: 'rm',
  grammar: RM_GRAMMAR,
  help: {
    summary: 'Remove files or directories',
    description: "Removes each path from ChRIS's filesystem (a wildcard matches paths). A folder goes only with -r, with all it holds. A link is removed itself, never what it points at. With -i each removal is asked first; with -I one question covers the whole list. Every target is fixed before any question, so a cd while one is open moves nothing.",
    category: 'Files',
    posix: { group: 'Files', differs: 'removes from CFS; -r for folders, -i asks' },
    examples: [
      'rm file.txt           # Remove single file',
      'rm file1 file2        # Remove multiple files',
      'rm *.json             # Remove all .json files (wildcard)',
      'rm -i *.log           # Prompt before removing each .log file',
      'rm -r directory/      # Remove directory recursively',
      'rm -rf temp_*         # Force remove all temp_* dirs',
      'rm -- --weird-name    # Remove file starting with --',
      'rm -- -dash-file      # Remove file starting with -',
    ],
  },
  handler: async (args: CommandArguments<typeof RM_GRAMMAR>): Promise<CommandEnvelope> => rm_run({
    recursive: args.options.recursive || args.options.recursiveAlias,
    force: args.options.force,
    interactive: args.options.interactive,
    once: args.options.once,
    paths: args.operands.paths,
  }),
});

/** One operand fixed before any question: the path as the session names it. */
interface FixedOperand {
  /** The absolute path as the session names it, for what rm says. */
  shown: string;
}

/** One operand at its turn: where it is shown, and the store entry acted on. */
interface FixedTarget extends FixedOperand {
  /** The entry itself in the store: a link, not what it points at. */
  target: string;
}

/** An operand that could not be fixed: the failure, reported in its place. */
interface UnfixedTarget {
  /** Why: a refusal, or what resolving it threw. */
  failure: unknown;
}

/**
 * Forgets the listings a removal changed: the folder that held the entry and
 * everything cached beneath it, by the session's path and by the store's.
 *
 * @param fixed - The operand, as shown and in the store.
 */
function listings_forget(fixed: FixedTarget): void {
  const listCache: ListingCache = listingCache_get();
  for (const at of new Set([fixed.shown, fixed.target])) {
    listCache.cache_invalidate?.(path.posix.dirname(at));
    // Also drop the removed target and any listings cached beneath it:
    // a later re-upload to the same path must not inherit still-fresh
    // nested listings from the deleted tree.
    listCache.cache_invalidateTree?.(at);
  }
}

/**
 * Fixes one operand before any question, as the session names it; where
 * the store keeps it is asked only at its turn, after the removals before
 * it (`rm link link/child` must not reach what the link pointed at). An
 * operand ending in `.` or `..` is refused as written, before it is
 * resolved: resolving it would name the folder before it (`link/.` is not
 * `link`).
 *
 * @param pathArg - The operand as typed.
 * @returns The fixed operand, or the failure to report in its place.
 */
async function target_fix(pathArg: string): Promise<FixedOperand | UnfixedTarget> {
  const dotted: VfsOutcome<never> | null = dotOperand_refuse(pathArg);
  if (dotted !== null && !dotted.ok) return { failure: new Error(dotted.reason ?? errno_words(dotted.errno)) };
  try {
    return { shown: await path_resolve(pathArg) };
  } catch (failure: unknown) {
    return { failure };
  }
}

/**
 * What an `rm` line has said and done: each line streamed live when a
 * question is asked (so each prompt appears in sequence with its result),
 * buffered into the envelope otherwise; one outcome per operand.
 */
class RmReport {
  /** Buffered stdout. */
  private rendered: string = '';
  /** Buffered stderr. */
  private renderedErr: string = '';
  /** One outcome per operand, in order. */
  readonly outcomes: RmOutcome[] = [];
  /** How many were removed. */
  successCount: number = 0;
  /** How many failed. */
  failCount: number = 0;
  /** Whether lines stream through the sink (`-i`, `-I`) rather than buffer. */
  private readonly live: boolean;

  /**
   * Starts an empty report.
   *
   * @param live - True to stream through the sink (`-i`, `-I`).
   */
  constructor(live: boolean) {
    this.live = live;
  }

  /**
   * Emits one line of stdout output.
   *
   * @param line - The line to emit (without trailing newline).
   */
  out_emit(line: string): void {
    if (this.live) {
      sink_get().data_write(`${line}\n`);
    } else {
      this.rendered += `${line}\n`;
    }
  }

  /**
   * Emits one line of error output.
   *
   * @param line - The line to emit (without trailing newline).
   */
  err_emit(line: string): void {
    if (this.live) {
      sink_get().err_write(`${line}\n`);
    } else {
      this.renderedErr += `${line}\n`;
    }
  }

  /**
   * Notes an operand the operator did not have removed: a no, or a question
   * left unanswered (with why).
   *
   * @param pathArg - The operand as typed.
   * @param unanswered - Why the question had no answer, or null for a no.
   */
  skip_note(pathArg: string, unanswered: string | null): void {
    this.out_emit(chalk.gray(unanswered === null ? `skipped '${pathArg}'` : `skipped '${pathArg}': ${unanswered}`));
    this.outcomes.push({ path: pathArg, removed: false, skipped: true });
  }

  /**
   * Notes an operand that could not be removed.
   *
   * @param pathArg - The operand as typed.
   * @param reason - Why.
   * @param unconfirmed - True when the removal was accepted and not seen done.
   */
  failure_note(pathArg: string, reason: string, unconfirmed: boolean = false): void {
    this.err_emit(chalk.red(`rm: cannot remove '${pathArg}': ${reason}`));
    this.outcomes.push(unconfirmed ? { path: pathArg, removed: false, skipped: false, unconfirmed: true } : { path: pathArg, removed: false, skipped: false });
    this.failCount++;
  }

  /**
   * Notes the operands never asked about once the operator walked away:
   * a set of files silently left alone is worse than a set left alone out loud.
   *
   * @param notAsked - The operands after the abandoned one.
   */
  notAsked_note(notAsked: readonly string[]): void {
    if (notAsked.length === 0) return;
    this.out_emit(chalk.gray(`${notAsked.length} more not asked about, and kept`));
    for (const kept of notAsked) {
      this.outcomes.push({ path: kept, removed: false, skipped: true });
    }
  }

  /**
   * The line's envelope, the outcomes as its model.
   *
   * @param several - True when the line named more than one operand, which earns a summary.
   * @returns An error envelope when any removal failed, ok otherwise.
   */
  envelope_build(several: boolean): CommandEnvelope {
    if (several) {
      const summary: string | null = rmSummary_format(this.successCount, this.failCount);
      if (summary) {
        this.out_emit('');
        this.out_emit(summary);
      }
    }
    const model: { kind: string; data: RmOutcome[] } = { kind: 'fs.rm', data: this.outcomes };
    if (this.failCount > 0) {
      const envelope: CommandEnvelope = envelope_error(this.rendered, undefined, this.renderedErr || undefined);
      envelope.model = model;
      return envelope;
    }
    const envelope: CommandEnvelope = envelope_ok(this.rendered, model);
    return envelope;
  }
}

/**
 * The answer when the one question for the whole list (`-I`) was not a yes:
 * nothing removed, everything kept, and why when it went unanswered.
 *
 * @param paths - The operands.
 * @param unanswered - Why the question had no answer, or null for a no.
 * @returns The envelope keeping them all.
 */
function rmKept_answer(paths: readonly string[], unanswered: string | null): CommandEnvelope {
  const why: string = unanswered === null ? '' : `: ${unanswered}`;
  return envelope_ok(`${chalk.gray(`nothing removed (${paths.length} kept)${why}`)}\n`, {
    kind: 'fs.rm',
    data: paths.map((path: string): RmOutcome => ({ path, removed: false, skipped: true })),
  });
}

/**
 * Records what removing one operand came to: removed, absent under `-f`, or
 * a failure; what is cached of the place is forgotten when it changed.
 *
 * @param report - Where it is said.
 * @param pathArg - The operand as typed.
 * @param resolution - The operand, as shown and in the store.
 * @param removed - What the removal came to.
 * @param several - True when the line named more than one operand.
 */
function rmRemoval_record(report: RmReport, pathArg: string, resolution: FixedTarget, removed: EntryRemoval, several: boolean): void {
  // Accepted and not seen done is not removed (it fails below), and what
  // is cached of the place is stale all the same.
  if (vfsOutcome_isUnconfirmed(removed.outcome)) listings_forget(resolution);

  if (removed.outcome.ok && removed.absent === true) {
    // `-f` on something not there: nothing removed, nothing to say.
    report.outcomes.push({ path: pathArg, removed: false, skipped: false });
    return;
  }
  if (removed.outcome.ok) {
    if (several) {
      report.out_emit(chalk.gray(`removed '${pathArg}'`));
    } else {
      report.out_emit(rm_render({ success: true, path: resolution.shown, type: removed.type }));
    }
    report.outcomes.push({ path: pathArg, removed: true, skipped: false });
    report.successCount++;
    listings_forget(resolution);
  } else {
    report.failure_note(pathArg, removed.outcome.reason ?? errno_words(removed.outcome.errno), vfsOutcome_isUnconfirmed(removed.outcome));
  }
}

/**
 * Formats the prompt and target summary for a single `-I` (`once`) confirmation.
 *
 * @param paths - All target paths on the command line.
 * @returns The prompt text and target label.
 */
function onceQuestion_build(paths: readonly string[]): { /** Confirmation prompt. */ prompt: string; /** Target label. */ target: string } {
  const target: string = paths.length === 1 ? paths[0] ?? '' : `${String(paths.length)} items`;
  const prompt: string = `rm: remove ${paths.length === 1 ? `'${target}'` : target}? (y/n): `;
  return { prompt, target };
}

/**
 * Extracts a human-readable message from a thrown value.
 *
 * @param error - What was thrown.
 * @returns The error message.
 */
function thrownError_say(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Asks the single `-I` (`once`) confirmation question before any removal.
 *
 * @param paths - All target paths on the command line.
 * @returns The refusal/kept envelope when declined or unanswered, or null when confirmed.
 */
async function onceConfirmation_ask(paths: readonly string[]): Promise<CommandEnvelope | null> {
  let agreed: boolean = false;
  let unanswered: string | null = null;
  const { prompt, target } = onceQuestion_build(paths);
  try {
    agreed = await prompt_confirm(prompt, target);
  } catch (e: unknown) {
    // A question with no answer keeps everything, the same as a no. It
    // says why, so a surface that has quietly lost its voice is not read
    // as an operator who declined.
    unanswered = unanswered_reason(e);
  }
  return agreed ? null : rmKept_answer([...paths], unanswered);
}

/**
 * Resolves and removes one confirmed operand, recording the outcome or failure on `report`.
 *
 * @param dispatcher - The VFS dispatcher.
 * @param report - The accumulating removal report.
 * @param target - Operand paths and removal flags.
 * @param target.pathArg - The path as typed.
 * @param target.shown - The resolved logical path.
 * @param target.recursive - Whether `-r` is active.
 * @param target.force - Whether `-f` is active.
 * @param target.multiple - Whether multiple paths were given on the line.
 */
async function confirmedOperand_remove(
  dispatcher: VFSDispatcher,
  report: RmReport,
  target: {
    /** Raw path operand. */ pathArg: string;
    /** Resolved logical path. */ shown: string;
    /** Recursive flag. */ recursive: boolean;
    /** Force flag. */ force: boolean;
    /** Multiple operands flag. */ multiple: boolean;
  },
): Promise<void> {
  const { pathArg, shown, recursive, force, multiple } = target;
  try {
    const resolution: FixedTarget = { shown, target: await storePath_resolve(shown, { entry: true }) };
    const removed: EntryRemoval = await entry_remove(dispatcher, resolution.target, recursive, force);
    rmRemoval_record(report, pathArg, resolution, removed, multiple);
  } catch (e: unknown) {
    report.failure_note(pathArg, thrownError_say(e));
  }
}

/**
 * Creates the `RmReport` for a removal run, streaming when `-i` or `-I` is active.
 *
 * @param interactive - Whether `-i` is active.
 * @param once - Whether `-I` is active.
 * @returns The initialized report.
 */
function rmReport_create(interactive: boolean, once: boolean): RmReport {
  return new RmReport(interactive || once);
}

/**
 * Finalizes the removal report, noting any paths skipped after an abandoned `-i` prompt.
 *
 * @param report - The removal report.
 * @param paths - All target paths on the command line.
 * @param abandonedAt - Index where the operator abandoned `-i`, or null.
 * @returns The completed command envelope.
 */
function rmReport_finish(
  report: RmReport,
  paths: readonly string[],
  abandonedAt: number | null,
): CommandEnvelope {
  if (abandonedAt !== null) report.notAsked_note(paths.slice(abandonedAt + 1));
  return report.envelope_build(paths.length > 1);
}

/**
 * Prompts for interactive removal of a single operand and records any refusal
 * or abandonment on the report.
 *
 * @param report - The removal report.
 * @param pathArg - The operand as typed.
 * @returns `'confirmed'`, `'skipped'`, or `'abandoned'`.
 */
async function interactiveOperand_confirm(
  report: RmReport,
  pathArg: string,
): Promise<'confirmed' | 'skipped' | 'abandoned'> {
  try {
    const confirmed: boolean = await prompt_confirm(`rm: remove '${pathArg}'? (y/n): `, pathArg);
    if (!confirmed) {
      report.skip_note(pathArg, null);
      return 'skipped';
    }
    return 'confirmed';
  } catch (e: unknown) {
    // Abandoning is an answer, and it answers for the rest of the
    // walk: an operator who backed out of this question is not
    // waiting to be asked the next nineteen.
    report.skip_note(pathArg, unanswered_reason(e));
    return 'abandoned';
  }
}

/**
 * Processes one fixed operand in `rm_run`: notes resolution failure, asks for
 * interactive confirmation when `-i` is active, and removes when confirmed.
 *
 * @param dispatcher - The VFS dispatcher.
 * @param report - The removal report.
 * @param pathArg - The operand as typed.
 * @param operand - Resolved operand or resolution failure.
 * @param runArgs - Flags and target paths.
 * @returns `true` to continue the operand walk, or `false` when `-i` was abandoned.
 */
async function fixedOperand_step(
  dispatcher: VFSDispatcher,
  report: RmReport,
  pathArg: string,
  operand: FixedOperand | UnfixedTarget,
  runArgs: RmArgs,
): Promise<boolean> {
  if ('failure' in operand) {
    report.failure_note(pathArg, thrownError_say(operand.failure));
    return true;
  }

  if (runArgs.interactive) {
    const verdict: 'confirmed' | 'skipped' | 'abandoned' = await interactiveOperand_confirm(report, pathArg);
    if (verdict !== 'confirmed') return verdict !== 'abandoned';
  }

  await confirmedOperand_remove(dispatcher, report, {
    pathArg,
    shown: operand.shown,
    recursive: runArgs.recursive,
    force: runArgs.force,
    multiple: runArgs.paths.length > 1,
  });
  return true;
}

/**
 * Removes files or directories: the shared typed core behind the parsed
 * builtin and the typed API.
 *
 * In interactive mode (-i, -I) output is streamed live through the sink so
 * each confirmation prompt appears in sequence with its result; the envelope
 * then carries only the model. Otherwise output is buffered into the envelope.
 *
 * @param runArgs - Flags and target paths.
 * @returns An envelope whose model lists per-target outcomes.
 */
export async function rm_run(runArgs: RmArgs): Promise<CommandEnvelope> {
  const { interactive, once, paths }: RmArgs = runArgs;

  if (paths.length === 0) {
    return envelope_error('', undefined, `${chalk.red('Usage: rm [-rfiI] <path> [path...]')}\n`);
  }

  // Every operand is fixed, as an absolute path, before any question is
  // asked: while a question is open the session runs other commands, and a
  // `cd` among them must not turn the answer into a removal somewhere else.
  // Where the store keeps it is asked at its turn, after the removals
  // before it. A path that does not resolve keeps its failure, said below.
  const fixed: Array<FixedOperand | UnfixedTarget> = [];
  for (const pathArg of paths) fixed.push(await target_fix(pathArg));

  // One question for the whole list, asked before anything is removed and
  // naming what will go. A refusal removes nothing at all — there is no
  // half of a set.
  if (once) {
    const kept: CommandEnvelope | null = await onceConfirmation_ask(paths);
    if (kept !== null) return kept;
  }

  const dispatcher: VFSDispatcher = vfsDispatcher_get();
  const report: RmReport = rmReport_create(interactive, once);
  // Where the operator walked away, when they did: everything after it was
  // never put to them.
  let abandonedAt: number | null = null;

  for (let index: number = 0; index < paths.length; index++) {
    const pathArg: string = paths[index] as string;
    const operand: FixedOperand | UnfixedTarget = fixed[index] as FixedOperand | UnfixedTarget;
    if (!await fixedOperand_step(dispatcher, report, pathArg, operand, runArgs)) {
      abandonedAt = index;
      break;
    }
  }

  return rmReport_finish(report, paths, abandonedAt);
}
