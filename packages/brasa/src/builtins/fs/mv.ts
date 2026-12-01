/**
 * @file `mv`: moves or renames files and folders within ChRIS's filesystem
 * (CFS), reported as a command envelope.
 *
 * Declared in one record (`mvCommand`): the sources, then the destination,
 * each a path that may be a wildcard; a lone source, or `-t`, asks where.
 * Each path is acted on where the store keeps it (`storePath_resolve`): a
 * source is the entry itself, so moving a link moves the link, never what
 * it points at; a destination through a link lands in the link's target.
 * What mv says names the paths as the session resolves them.
 *
 * Key components:
 * - mvCommand: the declaration.
 * - builtin_mv: the declaration run over words already split.
 * - mv_run: the typed core behind both, and the typed API.
 *
 * Typical usage:
 * ```ts
 * await builtin_mv(['old.txt', 'new.txt']);
 * await mv_run({ sources: ['a.txt', 'b.txt'], dest: 'archive/' });
 * ```
 *
 * Dependencies: the session's filesystem and listing cache, and the
 * destination question.
 *
 * @module
 */
import path from 'path';

import { errno_words, mv_render, vfs_fail, vfsRefusal_text, type HolderProof, type VFSDispatcher, type VfsOutcome } from '@fnndsc/fond';
import { CommandEnvelope, envelope_ok, envelope_error } from '@fnndsc/menu';
import chalk from 'chalk';

import type { ListingCache } from '../../core/backend.js';
import { command_declare, type CommandArguments, type CommandGrammar } from '../../core/commandDeclaration.js';
import { declaredCommand_run } from '../../core/commandParse.js';
import { listingCache_get, vfsDispatcher_get } from '../../core/filesystem.js';
import { exitCode_set } from '../../core/handlerRun.js';
import { path_resolve, storePath_resolve } from '../utils.js';
import { destination_ask, destination_missing, operands_fix, targetFolder_prove } from './destination.js';
import { dotOperand_refuse, holders_say } from './entries.js';

/** Outcome of one move source, for the envelope model. */
export interface MvOutcome {
  source: string;
  moved: boolean;
}

/** Model payload for the fs.mv envelope. */
export interface MvModelData {
  dest: string;
  outcomes: MvOutcome[];
  moved: number;
  failed: number;
}

/** What an `mv` line may hold. */
const MV_GRAMMAR = {
  operands: [
    { name: 'paths', kind: 'cfsPath', repeat: true, glob: true, summary: 'The sources, then the destination; a lone source asks where it goes' },
  ],
  options: {
    askTarget: { short: 't', summary: 'Every operand is a source; asks for the target directory, and the answer must be one' },
    targetDirectory: { long: 'target-directory', summary: 'Every operand is a source; move into this directory', value: { name: 'dir', kind: 'cfsPath' } },
  },
} as const satisfies CommandGrammar;

/**
 * Runs a parsed `mv` line: into a target directory given or asked for, to a
 * destination asked for a lone source, or to the last operand.
 *
 * @param args - The typed line.
 * @returns The move's envelope, or the refusal of an abandoned question.
 */
async function mv_handle(args: CommandArguments<typeof MV_GRAMMAR>): Promise<CommandEnvelope> {
  const paths: string[] = args.operands.paths;
  // `--target-directory <dir>` names the TARGET DIRECTORY, so every operand
  // is a source: the shell's own answer to "several things, one destination".
  const target: string | undefined = args.options.targetDirectory;
  if (target !== undefined) return mv_run({ sources: paths, dest: target, intoFolder: true });
  // `-t` alone is that line with the directory not said: a question
  // (an-absent-value-is-a-question), and the answer wants a directory:
  // `mv a b` without it means rename a ONTO b, the right reading of that
  // line and the wrong thing for a set. One operand names what to move and
  // not where: a question too, not a usage error. The answer opens where
  // the file already lives, so the ordinary case is a rename.
  if (args.options.askTarget || paths.length === 1) {
    // Fixing resolves each source, which would turn `link/.` into the link: refused first, as written.
    const dotted: string | undefined = paths.find((source: string): boolean => dotOperand_refuse(source) !== null);
    if (dotted !== undefined) {
      exitCode_set(1);
      return envelope_error('', undefined, `${chalk.red(`mv: ${dotted}: its last part names no entry of its own, and nothing is moved`)}\n`);
    }
    // The sources are fixed before the question: other commands run while it is open.
    const sources: string[] = await operands_fix(paths);
    const chosen: string = await destination_ask({
      verb: 'mv', commit: 'MOVE HERE', sources, ...(args.options.askTarget ? { wantsDirectory: true } : {}),
    });
    if (chosen === '') {
      exitCode_set(1);
      return envelope_error('', undefined, `${chalk.red(destination_missing('mv'))}\n`);
    }
    return mv_run({ sources, dest: chosen, intoFolder: args.options.askTarget });
  }
  // The last operand is the destination, all others are sources.
  return mv_run({ sources: paths.slice(0, -1), dest: paths[paths.length - 1] ?? '' });
}

/**
 * `mv [-t] [--target-directory <dir>] <paths…>`: the declaration.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [mvCommand] });
 * ```
 */
export const mvCommand = command_declare({
  name: 'mv',
  grammar: MV_GRAMMAR,
  help: {
    summary: 'Move or rename files or directories (supports wildcards and multiple sources)',
    description: "Moves or renames files or folders within ChRIS's filesystem: the last operand is the destination, and into a folder it names an entry keeps its name. Given only a source, the destination is asked for. A link is moved as itself, never what it points at; a destination through a link lands in the folder it points at.",
    category: 'Files',
    posix: { group: 'Files', differs: 'moves within CFS' },
    examples: [
      'mv old.txt new.txt                # Rename file',
      'mv dir1/ dir2/                    # Move directory into dir2',
      'mv file.txt /home/user/archive/   # Move into existing directory',
      'mv file1 file2 file3 dest/        # Move multiple files',
      'mv uploads/* backup/              # Move with wildcard',
      'mv --target-directory backup/ a b # Move several into one folder',
      'mv -t a.txt b.txt                 # Ask which folder they go to',
      'mv "file with spaces.txt" dest/   # Use quotes for spaces',
    ],
  },
  handler: mv_handle,
});

/**
 * `mv` over words already split: the declaration's parse and handler.
 *
 * @param args - The words after `mv`.
 * @returns An envelope whose rendered text reports progress and results and
 *   whose model carries per-source outcomes, or the refusal of a bad line.
 */
export async function builtin_mv(args: string[]): Promise<CommandEnvelope> {
  return declaredCommand_run(mvCommand, args);
}

/** One move, as the store is asked it and as mv says it. */
interface EntryMove {
  /** The source entry, where the store keeps it. */
  srcStore: string;
  /** The destination, where the store keeps it. */
  destStore: string;
  /** The source as the session names it, for what mv says. */
  srcPath: string;
  /** Whether the destination must be one folder (a trailing slash, several sources, a target directory). */
  intoFolder: boolean;
}

/**
 * Moves one entry. A rename inside a mount with its own verbs and no proof
 * of what holds a path (a tag under /proc/tags) is that mount's, as asked;
 * across one it refuses. Elsewhere the source is proved first (nothing
 * there, more than one holder, or a proof that failed moves nothing), and
 * the mount names the move with mv's naming: into a folder the destination
 * holds, or one written with a trailing slash, the entry keeps its name.
 * That name is chosen there alone, never here.
 *
 * @param dispatcher - The session's filesystem.
 * @param move - The source and destination, as the store keeps them.
 * @returns Done, or why not.
 */
async function entry_move(dispatcher: VFSDispatcher, move: EntryMove): Promise<VfsOutcome> {
  const { srcStore, destStore, srcPath, intoFolder }: EntryMove = move;
  if (!dispatcher.holderProof_offered(srcStore) || !dispatcher.holderProof_offered(destStore)) return dispatcher.rename(srcStore, destStore, { mvNaming: true, intoFolder });
  const source: VfsOutcome<HolderProof> = await dispatcher.holder_prove(srcStore, { entry: true });
  if (!source.ok) return source;
  if (source.value.kind === 'absent') return vfs_fail('ENOENT', `Source not found: ${srcPath}`);
  if (source.value.kind === 'ambiguous') return vfs_fail('EPERM', `${holders_say(source.value.holders)} share ${srcPath}, and neither is moved`);
  return dispatcher.rename(srcStore, destStore, { mvNaming: true, intoFolder });
}

/**
 * Forgets the cached listings a move changes at a path: beneath it and of
 * its parent, by each name it has.
 *
 * @param listCache - The session's listing cache.
 * @param names - The path as the session names it and as the store keeps it.
 */
function listings_invalidate(listCache: ListingCache, names: readonly string[]): void {
  for (const name of new Set(names)) {
    listCache.cache_invalidate?.(path.posix.dirname(name));
    listCache.cache_invalidateTree?.(name);
  }
}

/** Typed invocation options for mv. */
export interface MvOptions {
  /** Source paths, absolute or relative to the session cwd. */
  sources: string[];
  /** Destination path (a directory when several sources are given). */
  dest: string;
  /** The destination must be one folder (a target directory): anything else refuses the command. Several sources, or a trailing slash, ask it too. */
  intoFolder?: boolean;
}

/** What a move says as it goes, and each source's outcome. */
interface MoveReport {
  /** The progress and results. */
  rendered: string;
  /** Every refusal, each in its mount's words. */
  renderedErr: string;
  /** Each source, moved or not. */
  outcomes: MvOutcome[];
}

/** One move's place: the session's filesystem and its listings, the destination as named and as kept, and how it is asked. */
interface MovePlace {
  /** The session's filesystem. */
  dispatcher: VFSDispatcher;
  /** The session's listing cache. */
  listCache: ListingCache;
  /** The destination as the session names it. */
  destPath: string;
  /** The destination where the store keeps it. */
  destStore: string;
  /** The destination must be one folder. */
  intoFolder: boolean;
  /** How many sources there are, for what is said. */
  count: number;
}

/**
 * Moves one source, the entry itself: moving a link moves the link, not
 * what it points at.
 *
 * @param place - Where it goes, and how.
 * @param src - The source as written.
 * @param report - What is said, and the outcomes.
 */
async function source_move(place: MovePlace, src: string, report: MoveReport): Promise<void> {
  try {
    const srcPath: string = await path_resolve(src);
    const srcStore: string = await storePath_resolve(srcPath, { entry: true });
    report.rendered += place.count > 1 ? `${chalk.gray(`Moving ${srcPath}...`)}\n` : `Moving ${srcPath} to ${place.destPath}...\n`;
    const moved: VfsOutcome = await entry_move(place.dispatcher, { srcStore, destStore: place.destStore, srcPath, intoFolder: place.intoFolder });
    if (place.count === 1) report.rendered += `${mv_render(srcPath, place.destPath, moved.ok)}\n`;
    if (!moved.ok) {
      // The mount said WHY; a bare "Failed to move" makes an operator guess at a reason already known.
      const said: string = moved.reason ?? vfsRefusal_text('rename', moved, srcPath, place.destPath);
      report.renderedErr += `${chalk.red(said.startsWith('mv:') ? said : `mv: ${said}`)}\n`;
    }
    report.outcomes.push({ source: srcPath, moved: moved.ok });
    // The source's parent and the moved subtree: listings cached beneath the
    // old path would otherwise serve the vanished tree until their TTL expires.
    if (moved.ok) listings_invalidate(place.listCache, [srcPath, srcStore]);
  } catch (e: unknown) {
    const msg: string = e instanceof Error ? e.message : String(e);
    report.renderedErr += `${chalk.red(`mv: ${src}: ${msg}`)}\n`;
    report.outcomes.push({ source: src, moved: false });
  }
}

/**
 * Refuses each source ending in `.` or `..` as written, and says so:
 * resolved, `link/.` would name the link. A destination so written
 * (`mv file .`) is a folder, and is not refused. Nothing is awaited.
 *
 * @param sources - The sources as written.
 * @param report - What is said.
 * @returns For each source, in order, whether it was refused.
 */
function dottedSources_refuse(sources: readonly string[], report: MoveReport): boolean[] {
  return sources.map((src: string): boolean => {
    const dotted: VfsOutcome<never> | null = dotOperand_refuse(src);
    if (dotted === null || dotted.ok) return false;
    report.renderedErr += `${chalk.red(`mv: ${src}: ${dotted.reason ?? errno_words(dotted.errno)}`)}\n`;
    return true;
  });
}

/**
 * Reports every source not moved, in order: a refused one as written, the
 * rest as the session names them.
 *
 * @param report - The outcomes.
 * @param sources - The sources as written.
 * @param dotted - Which were refused as written.
 */
async function sourcesUnmoved_report(report: MoveReport, sources: readonly string[], dotted: readonly boolean[]): Promise<void> {
  const fixed: string[] = await operands_fix(sources.filter((_src: string, index: number): boolean => !dotted[index]));
  let next: number = 0;
  for (const [index, src] of sources.entries()) {
    report.outcomes.push({ source: dotted[index] ? src : fixed[next++] ?? src, moved: false });
  }
}

/**
 * The move's envelope: what was said, the summary for several sources, and
 * each source's outcome.
 *
 * @param report - What was said, and the outcomes.
 * @param destPath - The destination as the session names it.
 * @param several - Whether there were several sources.
 * @returns The envelope, an error when any source was not moved.
 */
function mvEnvelope_make(report: MoveReport, destPath: string, several: boolean): CommandEnvelope {
  const successCount: number = report.outcomes.filter((outcome: MvOutcome): boolean => outcome.moved).length;
  const failCount: number = report.outcomes.length - successCount;
  let rendered: string = report.rendered;
  if (several) {
    rendered += failCount === 0
      ? `${chalk.green(`✓ Moved ${successCount} file(s) to ${destPath}`)}\n`
      : `${chalk.yellow(`⚠ Moved ${successCount} file(s), ${failCount} failed`)}\n`;
  }
  const modelData: MvModelData = { dest: destPath, outcomes: report.outcomes, moved: successCount, failed: failCount };
  if (failCount === 0) return envelope_ok(rendered, { kind: 'fs.mv', data: modelData });
  const envelope: CommandEnvelope = envelope_error(rendered, undefined, report.renderedErr || undefined);
  envelope.model = { kind: 'fs.mv', data: modelData };
  return envelope;
}

/**
 * Moves or renames files or directories: the shared typed core behind the
 * parsed builtin and the typed API. Several sources, a trailing slash, or a
 * target directory go into one folder, proved once before anything is
 * moved; anything else there refuses the whole command, every source
 * reported not moved.
 *
 * @param options - Sources, destination, and whether the destination must be a folder.
 * @returns An envelope whose rendered text reports results and whose
 *   `fs.mv` model carries per-source outcomes.
 */
export async function mv_run(options: MvOptions): Promise<CommandEnvelope> {
  // One copy of the sources, taken at entry, is checked, moved and reported:
  // a caller changing its array meanwhile changes nothing here.
  const sources: readonly string[] = [...options.sources];
  const dest: string = options.dest;
  if (sources.length === 0 || dest === '') {
    return envelope_error(`${chalk.red('Usage: mv <source...> <dest>')}\n`);
  }
  // Each source ending in `.` or `..` is refused before the destination is
  // looked at, and its outcome keeps its place among the others.
  const report: MoveReport = { rendered: '', renderedErr: '', outcomes: [] };
  const dotted: boolean[] = dottedSources_refuse(sources, report);
  const several: boolean = sources.length > 1;
  if (dotted.every((refused: boolean): boolean => refused)) {
    await sourcesUnmoved_report(report, sources, dotted);
    return mvEnvelope_make(report, dest, several);
  }
  const destPath: string = await path_resolve(dest);
  // Written where the store keeps it: into a linked folder lands in the link's target.
  const destStore: string = await storePath_resolve(destPath);
  const dispatcher: VFSDispatcher = vfsDispatcher_get();
  const intoFolder: boolean = options.intoFolder === true || several || dest.endsWith('/');
  const refused: string | null = intoFolder ? await targetFolder_prove(dispatcher, 'mv', destStore, destPath) : null;
  if (refused !== null) {
    report.renderedErr += `${chalk.red(refused)}\n`;
    await sourcesUnmoved_report(report, sources, dotted);
    return mvEnvelope_make(report, destPath, several);
  }
  const listCache: ListingCache = listingCache_get();
  const place: MovePlace = { dispatcher, listCache, destPath, destStore, intoFolder, count: sources.length };
  for (const [index, src] of sources.entries()) {
    if (dotted[index]) report.outcomes.push({ source: src, moved: false });
    else await source_move(place, src, report);
  }
  // The destination subtree (a moved directory replaces whatever listings
  // were cached beneath it) and its parent.
  listings_invalidate(listCache, [destPath, destStore]);
  return mvEnvelope_make(report, destPath, several);
}
