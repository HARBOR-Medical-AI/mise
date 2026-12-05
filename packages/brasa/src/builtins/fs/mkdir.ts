/**
 * @file `mkdir`: makes folders in ChRIS's filesystem (CFS).
 *
 * Declared in one record (`mkdirCommand`): folders, which glob, and `-p`.
 * A path through a link is made where the link points; a path a projection
 * holds itself (a tag under /proc/tags) is the projection's to make.
 *
 * Key components:
 * - mkdirCommand: the declaration.
 * - mkdir_run: the typed core behind both, and the typed API.
 *
 * Typical usage:
 * ```ts
 * await mkdir_run({ paths: ['experiments/run1'], parents: true });
 * ```
 *
 * Dependencies: the session's filesystem and listing cache, the store-path
 * resolver, and the error stack (a provider's reason).
 *
 * @module
 */
import { errno_words, errorStack, vfsOutcome_convertToResult, mkdir_render, type Result, type StackMessage, type VFSDispatcher, type VFSItem, type VfsOutcome } from '@fnndsc/fond';
import { CommandEnvelope, envelope_ok, envelope_error } from '@fnndsc/menu';
import chalk from 'chalk';

import { command_declare, type CommandArguments, type CommandGrammar } from '../../core/commandDeclaration.js';
import { listingCache_get, vfsDispatcher_get } from '../../core/filesystem.js';
import { path_resolve, storePath_resolve, error_stripDebugPrefix } from '../utils.js';
import { pathEntry_find, entry_isFolder, folderTree_make, holderKind_isFolder } from './entries.js';

/** Outcome of one mkdir target, for the envelope model. */
export interface MkdirOutcome {
  path: string;
  created: boolean;
  /** Already a folder, and `-p` says that is fine. */
  existed?: boolean;
  /** There now, but the store did not answer the request to make it: who made it is not known. */
  present?: boolean;
}

/** Typed invocation options for mkdir. */
export interface MkdirOptions {
  /** Directory paths to create, absolute or relative to the session cwd. */
  paths: string[];
  /**
   * Make missing parents too, and take a folder already there as done
   * (`-p`). Without it, as POSIX has it, a missing parent or an existing
   * target is an error.
   */
  parents?: boolean;
}

/**
 * Makes a folder in a projection. Under `-p` a folder already there is
 * fine, as it is on a disk; without it the projection's own refusal stands.
 *
 * @param targetPath - The absolute virtual path.
 * @param parents - Whether `-p` was given.
 * @returns The outcome.
 */
async function virtualFolder_make(targetPath: string, parents: boolean): Promise<MkdirOutcome> {
  if (parents) {
    const slash: number = targetPath.lastIndexOf('/');
    const siblings: Result<VFSItem[]> = await vfsDispatcher_get().list(targetPath.slice(0, slash) || '/');
    if (siblings.ok && siblings.value.some((item: VFSItem): boolean => item.name === targetPath.slice(slash + 1))) {
      return { path: targetPath, created: false, existed: true };
    }
  }
  return { path: targetPath, created: vfsOutcome_convertToResult(await vfsDispatcher_get().mkdir(targetPath), 'mkdir', targetPath).ok };
}

/**
 * Whether what `-p` found at its path is a folder, so the path is done: by
 * what the mount proved holds it, when the refusal carries that (several
 * holders, or something it could not name, are not a folder); else, for a
 * mount that says nothing, by what its parent lists.
 *
 * @param dispatcher - The session's filesystem.
 * @param targetPath - The path.
 * @param made - The `EEXIST` the mount answered.
 * @returns True only for one folder there.
 */
async function existingFolder_is(dispatcher: VFSDispatcher, targetPath: string, made: VfsOutcome): Promise<boolean> {
  if (made.ok) return false;
  if (made.held !== undefined) return made.held?.kind === 'held' && holderKind_isFolder(made.held.holder);
  return entry_isFolder(await pathEntry_find(dispatcher, targetPath));
}

/**
 * The kernel's reason a verb failed, after what it was doing.
 *
 * @param doing - The verb and its operand, as the refusal opens.
 * @returns `doing: reason`, the reason the stack held (its debug prefix stripped).
 */
function refusal_said(doing: string): string {
  const reason: StackMessage | undefined = errorStack.stack_pop();
  if (reason === undefined) return `${doing}: failed`;
  const said: string = error_stripDebugPrefix(reason.message);
  // The dispatcher's refusal already names the verb; a provider's names the operand first.
  return said.startsWith('mkdir:') ? said : `${doing}: ${said.replace(/^[^:]*: /, '')}`;
}

/**
 * Says a folder that is there after a request the store did not answer:
 * there, never "created", and who made it is not known.
 *
 * @param shown - The folder as the session names it.
 * @returns The line.
 */
function folderPresent_render(shown: string): string {
  return chalk.yellow(`Directory there: ${shown} (CUBE did not answer the request to make it: who made it is not known)`);
}

/**
 * Forgets every listing above a folder `-p` made that does not yet hold the
 * folder it leads to: the store makes missing parents in one step and names
 * none of them, so each listing up to the first that already held its child
 * is behind.
 *
 * @param targetPath - The folder made.
 */
function ancestors_invalidate(targetPath: string): void {
  const cache = listingCache_get();
  let child: string = targetPath;
  while (child !== '/') {
    const parent: string = child.substring(0, child.lastIndexOf('/')) || '/';
    const name: string = child.substring(child.lastIndexOf('/') + 1);
    const kept: { data: unknown; fresh: boolean } | null = cache.cache_get(parent);
    const holds: boolean = kept !== null && Array.isArray(kept.data)
      && (kept.data as VFSItem[]).some((item: VFSItem): boolean => item.name === name);
    // The folder made is new, so its own parent is always behind.
    if (holds && child !== targetPath) break;
    cache.cache_invalidate?.(parent);
    child = parent;
  }
}

/**
 * Forgets the listings a made folder changed, by the session's path and by
 * the store's: its parent's, or under `-p` every one above it that is behind.
 *
 * @param shown - The folder as the session names it.
 * @param targetPath - The folder in the store.
 * @param parents - Whether `-p` was given.
 */
function listings_forget(shown: string, targetPath: string, parents: boolean): void {
  for (const at of new Set([shown, targetPath])) {
    if (parents) ancestors_invalidate(at);
    else listingCache_get().cache_invalidate?.(at.substring(0, at.lastIndexOf('/')) || '/');
  }
}

/** What an `mkdir` line may hold. */
const MKDIR_GRAMMAR = {
  operands: [
    { name: 'paths', kind: 'cfsPath', repeat: true, glob: true, summary: 'The folders to make' },
  ],
  options: {
    parents: { short: 'p', long: 'parents', summary: 'Make missing parents too, and take a folder already there as done' },
  },
} as const satisfies CommandGrammar;

/**
 * `mkdir [-p] <directory…>`: the declaration.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [mkdirCommand] });
 * ```
 */
export const mkdirCommand = command_declare({
  name: 'mkdir',
  grammar: MKDIR_GRAMMAR,
  help: {
    summary: 'Create directories',
    description: 'Makes each folder in ChRIS\'s filesystem. Without -p, as on Linux: a missing parent is "No such file or directory" and an existing folder is "File exists". A path through a link is made where the link points. Under /proc/tags a folder is a tag.',
    category: 'Files',
    posix: { group: 'Files', differs: 'makes CFS folders; -p for parents' },
    examples: [
      'mkdir newdir               # Create single directory',
      'mkdir dir1 dir2            # Create multiple directories',
      'mkdir -p experiments/run1  # Create nested directory, parents included',
      'mkdir /proc/tags/urgent    # Make a tag (setfattr hangs it on a feed)',
    ],
  },
  handler: async (args: CommandArguments<typeof MKDIR_GRAMMAR>): Promise<CommandEnvelope> =>
    mkdir_run({ paths: args.operands.paths, parents: args.options.parents }),
});

/** Accumulator for rendered mkdir output and per-target outcomes. */
interface MkdirReportState {
  /** Buffered stdout lines. */
  rendered: string;
  /** Buffered stderr lines. */
  renderedErr: string;
  /** Per-target outcomes. */
  outcomes: MkdirOutcome[];
}

/**
 * Records the outcome of creating a folder inside a virtual projection,
 * committing output to `state` before invalidating listing caches.
 *
 * @param made - The virtual folder creation outcome.
 * @param shown - The resolved logical path.
 * @param targetPath - The resolved store path.
 * @param pathArg - The path as typed.
 * @param state - The mutable output and outcome accumulator.
 */
function virtualOutcome_record(
  made: MkdirOutcome,
  shown: string,
  targetPath: string,
  pathArg: string,
  state: MkdirReportState,
): void {
  if (made.created) state.rendered += `${mkdir_render(shown, true)}\n`;
  else if (made.existed !== true) state.renderedErr += `${chalk.red(refusal_said(`mkdir: cannot create directory '${pathArg}'`))}\n`;
  state.outcomes.push({ ...made, path: shown });
  if (made.created) listings_forget(shown, targetPath, false);
}

/**
 * Records the outcome of creating a folder in the backing store,
 * committing output to `state` before invalidating listing caches.
 *
 * @param made - The VFS mkdir outcome.
 * @param existedAsFolder - Whether an `EEXIST` under `-p` was confirmed to be an existing folder.
 * @param names - The logical, store, and raw path strings, plus `-p` flag.
 * @param names.shown - The resolved logical path.
 * @param names.targetPath - The resolved store path.
 * @param names.pathArg - The path as typed.
 * @param names.parents - Whether `-p` was given.
 * @param state - The mutable output and outcome accumulator.
 */
function storeOutcome_record(
  made: VfsOutcome,
  existedAsFolder: boolean,
  names: {
    /** Logical path. */ shown: string;
    /** Store path. */ targetPath: string;
    /** Raw operand. */ pathArg: string;
    /** Parents flag. */ parents: boolean;
  },
  state: MkdirReportState,
): void {
  const { shown, targetPath, pathArg, parents } = names;
  if (made.ok) {
    const present: boolean = made.present === true;
    state.rendered += `${present ? folderPresent_render(shown) : mkdir_render(shown, true)}\n`;
    state.outcomes.push(present ? { path: shown, created: false, present } : { path: shown, created: true });
    listings_forget(shown, targetPath, parents);
    return;
  }
  if (made.errno === 'EEXIST') {
    if (existedAsFolder) {
      state.outcomes.push({ path: shown, created: false, existed: true });
    } else {
      state.renderedErr += `${chalk.red(`mkdir: cannot create directory '${pathArg}': File exists`)}\n`;
      state.outcomes.push({ path: shown, created: false });
    }
    return;
  }
  if (made.errno === 'ENOENT') {
    state.renderedErr += `${chalk.red(`mkdir: cannot create directory '${pathArg}': No such file or directory`)}\n`;
    state.outcomes.push({ path: shown, created: false });
    return;
  }
  if (made.errno === 'ENOTDIR') {
    // A file above the target: CUBE would otherwise have made a folder over it.
    state.renderedErr += `${chalk.red(`mkdir: cannot create directory '${pathArg}': Not a directory`)}\n`;
    state.outcomes.push({ path: shown, created: false });
    return;
  }
  state.rendered += `${mkdir_render(shown, false)}\n`;
  // A refusal with no words of its own (a store that will not, EACCES) still says why.
  state.renderedErr += `${chalk.red(made.reason ?? `mkdir: cannot create directory '${pathArg}': ${errno_words(made.errno)}`)}\n`;
  state.outcomes.push({ path: shown, created: false });
}

/**
 * Creates directories: the shared typed core behind the parsed builtin and
 * the typed API.
 *
 * @param options - The directories to create, and whether parents come too.
 * @returns An envelope whose rendered text reports each directory and whose
 *   model lists per-target outcomes.
 */
export async function mkdir_run(options: MkdirOptions): Promise<CommandEnvelope> {
  const args: string[] = options.paths;
  const parents: boolean = options.parents === true;
  if (args.length === 0) {
    return envelope_error('', undefined, `${chalk.red('Usage: mkdir [-p] <directory> [directory...]')}\n`);
  }

  const state: MkdirReportState = {
    rendered: '',
    renderedErr: '',
    outcomes: [],
  };

  for (const pathArg of args) {
    try {
      const shown: string = await path_resolve(pathArg);
      const targetPath: string = await storePath_resolve(pathArg);
      // A projection that makes folders (a tag under /proc/tags) makes them
      // itself; one that makes none refuses by name.
      const dispatcher: VFSDispatcher = vfsDispatcher_get();
      if (dispatcher.path_isVirtual(targetPath)) {
        const made: MkdirOutcome = await virtualFolder_make(targetPath, parents);
        virtualOutcome_record(made, shown, targetPath, pathArg, state);
        continue;
      }
      const made: VfsOutcome = parents ? await folderTree_make(dispatcher, targetPath) : await dispatcher.mkdir(targetPath);
      const existedAsFolder: boolean = !made.ok && made.errno === 'EEXIST' && parents
        ? await existingFolder_is(dispatcher, targetPath, made)
        : false;
      storeOutcome_record(made, existedAsFolder, { shown, targetPath, pathArg, parents }, state);
    } catch (e: unknown) {
      const msg: string = e instanceof Error ? e.message : String(e);
      state.renderedErr += `${chalk.red(`mkdir: ${pathArg}: ${msg}`)}\n`;
      state.outcomes.push({ path: pathArg, created: false });
    }
  }

  const { rendered, renderedErr, outcomes } = state;

  const anyFailed: boolean = outcomes.some((outcome: MkdirOutcome): boolean => !outcome.created && outcome.existed !== true && outcome.present !== true);
  const model: { kind: string; data: MkdirOutcome[] } = { kind: 'fs.mkdir', data: outcomes };
  if (anyFailed) {
    const envelope: CommandEnvelope = envelope_error(rendered, undefined, renderedErr || undefined);
    envelope.model = model;
    return envelope;
  }
  return envelope_ok(rendered, model);
}
