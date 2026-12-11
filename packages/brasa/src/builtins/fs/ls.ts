/**
 * @file `ls`: lists folders and files of ChRIS's filesystem (CFS).
 *
 * Declared in one record (`lsCommand`): its grammar, its help and its
 * handler. Paths glob; options may stand anywhere among them.
 *
 * Key components:
 * - lsCommand: the declaration.
 * - ls_run: the typed core behind both, and the typed API.
 *
 * Typical usage:
 * ```ts
 * await ls_run({ paths: ['docs'], long: true });
 * ```
 *
 * Dependencies: the session's filesystem, its listing cache and its cwd.
 *
 * @module
 */
import { answerNumbering_derive, handle_word, numberedFooter_render, type NumberedHandle } from '../../session/answer.js';
import chalk from 'chalk';
import { path_resolve } from '../utils.js';
import { listingCache_get } from '../../core/filesystem.js';
import type { ListingCache } from '../../core/backend.js';
import { session } from '../../session/index.js';
import { vfs, type VfsListing } from '../../lib/vfs/vfs.js';
import { ansi_strip, type ListingItem, type CommandEnvelope } from '@fnndsc/menu';
import { exitCode_set } from '../../core/handlerRun.js';
import { command_declare, type CommandArguments, type CommandGrammar } from '../../core/commandDeclaration.js';
import { error_stripDebugPrefix } from '../../core/errorText.js';
import { listingItems_mark } from '../../core/itemKinds.js';

/** Valid sort fields for ls. */
type LsSortField = 'name' | 'size' | 'date' | 'owner';

/** What an `ls` line may hold. `-a` and `-A` are taken and already hold: nothing in a listing is hidden. */
const LS_GRAMMAR = {
  operands: [
    { name: 'path', kind: 'cfsPath', optional: true, repeat: true, glob: true, summary: 'What to list; the working directory when none is given' },
  ],
  options: {
    long: { short: 'l', summary: 'Long format: detail, feed and plugin titles, each row numbered' },
    oneColumn: { short: '1', summary: 'One entry per line' },
    human: { short: 'h', summary: 'Human-readable sizes (with -l)' },
    refresh: { short: 'f', long: 'refresh', summary: 'Read afresh, past the cache' },
    reverse: { short: 'r', long: 'reverse', summary: 'Reverse the sort' },
    directory: { short: 'd', summary: 'List a folder itself, not its contents' },
    all: { short: 'a', long: 'all', summary: 'Taken: nothing in a listing is hidden' },
    almostAll: { short: 'A', long: 'almost-all', summary: 'Taken: nothing in a listing is hidden' },
    sort: { long: 'sort', summary: 'Sort by', value: { name: 'field', kind: 'enum', values: ['name', 'size', 'date', 'owner'] } },
  },
} as const satisfies CommandGrammar;

/**
 * `ls [-l1hfrdaA] [--sort <field>] [path…]`: the declaration.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [lsCommand] });
 * ```
 */
export const lsCommand = command_declare({
  name: 'ls',
  grammar: LS_GRAMMAR,
  help: {
    summary: 'List directory contents',
    description: "List the folders and files of ChRIS's filesystem: the working directory, or each path given (a wildcard matches paths). Several paths list files first, together, then each folder under its own name. The long format shows feed and plugin instance titles, and numbers each row with the handle an index names it by (@FIL2).",
    category: 'Navigation',
    posix: { group: 'Files', differs: "lists ChRIS's filesystem (CFS), not this machine's; -l numbers rows" },
    examples: [
      'ls                    # List current directory',
      'ls -l                 # Long format with titles',
      'ls -lh                # Long format with human sizes',
      'ls -f                 # Force refresh from server',
      'ls /home/user/data    # List specific directory',
      'ls *.txt              # List matching files (wildcard)',
      'ls --sort=size -r     # Sort by size, reversed',
      'ls data -l            # Options may follow the paths',
      '',
      '# Long format shows feed and plugin instance titles:',
      '# d user 0  2025-05-18  feed_875           Brain MRI Analysis',
      '# d user 0  2025-05-18  pl-dircopy_33314   pl-dircopy v2.1.2',
    ],
  },
  holds: [],
  handler: async (args: CommandArguments<typeof LS_GRAMMAR>): Promise<CommandEnvelope> => ls_run({
    paths: args.operands.path,
    long: args.options.long,
    human: args.options.human,
    oneColumn: args.options.oneColumn,
    sort: args.options.sort ?? 'name',
    reverse: args.options.reverse,
    directory: args.options.directory,
    refresh: args.options.refresh,
  }),
});

/**
 * Prefixes each entry line of a long listing with its handle, and adds the
 * footer. The handles come from the listing's own numbering; when the lines
 * and the entries do not pair one to one, the listing is left as it was
 * rather than wearing numbers that could be wrong.
 *
 * @param rendered - The long listing as drawn.
 * @param listings - The entries, per target, in drawn order.
 * @returns The listing with handles, or as it was.
 */
function longHandles_add(rendered: string, listings: ReadonlyArray<LsListing>): string {
  const handles: NumberedHandle[] = answerNumbering_derive('fs.listing', listings) ?? [];
  if (handles.length === 0) return rendered;
  const lines: string[] = rendered.split('\n');
  const entry_is = (line: string): boolean => /^[dl-] /.test(ansi_strip(line));
  if (lines.filter(entry_is).length !== handles.length) return rendered;
  const width: number = Math.max(...handles.map((handle: NumberedHandle): number => handle_word(handle).length));
  let at: number = 0;
  const out: string[] = lines.map((line: string): string => {
    if (!entry_is(line)) return line;
    const handle: NumberedHandle | undefined = handles[at++];
    return `${chalk.cyan((handle === undefined ? '' : handle_word(handle)).padEnd(width))}  ${line}`;
  });
  const text: string = out.join('\n');
  return `${text}${text.endsWith('\n') ? '' : '\n'}${chalk.gray(numberedFooter_render(handles))}\n`;
}

/** Typed invocation options for ls. */
export interface LsOptions {
  /** Paths to list; empty or omitted lists the session cwd. */
  paths?: string[];
  /** Long (detailed) listing. */
  long?: boolean;
  /** Human-readable sizes in the long listing. */
  human?: boolean;
  /** One entry per line. */
  oneColumn?: boolean;
  /** Sort field. */
  sort?: LsSortField;
  /** Reverse the sort order. */
  reverse?: boolean;
  /** List the entry itself rather than its contents. */
  directory?: boolean;
  /** Invalidate cached listings before reading. */
  refresh?: boolean;
}

/**
 * One listed target and its resolved entries, for the envelope model.
 *
 * @property path - The listed directory (resolved; the cwd when none given).
 * @property items - The listing entries in display order.
 */
export interface LsListing {
  path: string;
  items: ListingItem[];
  /** False when the listing was served stale; a refresh follows on the ambient bus. */
  fresh?: boolean;
  /** What the read could not reach, when the rows are not the whole folder; absent for a whole listing. */
  unread?: string;
}

/** The blocks of a listing as drawn: their text, what went wrong, and the entries per target. */
interface LsDrawn {
  /** The listing text, block after block. */
  rendered: string;
  /** What each block could not list or read, naming its path when there are several. */
  renderedErr: string;
  /** Whether any target failed or was read only in part. */
  anyFailed: boolean;
  /** The entries per target, in drawn order. */
  listings: LsListing[];
}

/** One target as listed: its envelope, and its entries when it listed. */
interface LsRead {
  /** The listing as rendered, or its failure. */
  envelope: CommandEnvelope;
  /** The entries, whole or in part; absent when the target did not list. */
  listing?: VfsListing;
}

/**
 * Lists each target, in argument order.
 *
 * @param targets - The resolved targets; undefined for the working directory.
 * @param options - The listing options.
 * @returns Each target's listing, in the same order.
 */
async function targets_list(targets: ReadonlyArray<string | undefined>, options: Parameters<typeof vfs.list>[1]): Promise<LsRead[]> {
  const reads: LsRead[] = [];
  for (const target of targets) {
    const kept: { listing?: VfsListing } = {};
    const envelope: CommandEnvelope = await vfs.list(target, options, kept);
    reads.push(kept.listing === undefined ? { envelope } : { envelope, listing: kept.listing });
  }
  return reads;
}

/**
 * Appends one target listing's error output, failure flag, and model entry into `drawn`.
 *
 * @param drawn - The accumulating drawn output.
 * @param read - The target's listing envelope and optional VFS listing.
 * @param pathArg - The path as written on the line.
 * @param multipleReads - Whether more than one target was listed.
 */
function blockOutcome_append(
  drawn: LsDrawn,
  read: LsRead,
  pathArg: string | undefined,
  multipleReads: boolean,
): void {
  const { envelope, listing } = read;
  if (listing?.unread !== undefined && multipleReads) {
    drawn.renderedErr += `${chalk.yellow(`ls: ${pathArg}: ${error_stripDebugPrefix(listing.unread)}`)}\n`;
  } else if (envelope.renderedErr !== undefined) {
    drawn.renderedErr += envelope.renderedErr;
  }
  if (envelope.status === 'error') drawn.anyFailed = true;
  // The entries for the model: the listing vfs.list just rendered, the
  // rows a partial read kept among them and what it could not read.
  if (listing !== undefined) {
    drawn.listings.push({ path: listing.path, items: listingItems_mark(listing.items), fresh: listing.fresh, ...(listing.unread === undefined ? {} : { unread: error_stripDebugPrefix(listing.unread) }) });
  }
}

/**
 * Draws each target's block in order: a folder among several under its own
 * `name:` header, a blank line between blocks. A folder read only in part
 * keeps its header and rows, and what it could not read is said under its
 * own name, in the text and in its model entry.
 *
 * @param order - The targets' indices, in drawn order.
 * @param reads - Each target's listing, by index.
 * @param pathArgs - The paths as written, for the headers.
 * @param folders - The indices that are folders among several operands.
 * @returns The drawn blocks.
 */
function blocks_draw(
  order: ReadonlyArray<number>,
  reads: ReadonlyArray<LsRead>,
  pathArgs: ReadonlyArray<string>,
  folders: ReadonlySet<number>,
): LsDrawn {
  const drawn: LsDrawn = { rendered: '', renderedErr: '', anyFailed: false, listings: [] };
  let blocks: number = 0;
  for (const index of order) {
    const read: LsRead = reads[index];
    const { envelope, listing } = read;
    // A listing kept its rows, whole or in part: its block is drawn under its name.
    if (folders.has(index)) {
      drawn.rendered += `${blocks > 0 ? '\n' : ''}${pathArgs[index]}:\n`;
      blocks++;
    } else if (listing !== undefined && blocks === 0 && reads.length > 1) {
      blocks++;
    }
    drawn.rendered += envelope.rendered;
    blockOutcome_append(drawn, read, pathArgs[index], reads.length > 1);
  }
  return drawn;
}

/**
 * Forgets the kept listing of each path named, or of the working directory
 * when none is: `ls -f` reads them afresh.
 *
 * @param pathArgs - The paths as written.
 * @returns What was forgotten, a line each.
 */
async function listings_forget(pathArgs: ReadonlyArray<string>): Promise<string> {
  const listCache: ListingCache = listingCache_get();
  // The named listing only. A refresh used to clear EVERY listing too,
  // so one REFRESH press made the next navigation anywhere fetch again
  // — /bin included, seconds — for a staleness nobody had claimed.
  const forgotten: string[] = pathArgs.length === 0 ? [await session.getCWD()] : [];
  for (const pathArg of pathArgs) forgotten.push(await path_resolve(pathArg));
  let said: string = '';
  for (const resolvedPath of forgotten) {
    said += `${chalk.gray(`[Cache] Invalidating: ${resolvedPath}`)}\n`;
    listCache.cache_invalidate?.(resolvedPath);
  }
  return said;
}

/**
 * Normalizes optional `ls` presentation flags to their concrete defaults.
 *
 * @param runOptions - Raw `ls` options.
 * @returns Concrete presentation options for `targets_list`.
 */
function lsOptions_normalize(runOptions: LsOptions): {
  /** Long format flag. */
  long: boolean;
  /** Human-readable sizes flag. */
  human: boolean;
  /** Single-column flag. */
  oneColumn: boolean;
  /** Sort field. */
  sort: LsSortField;
  /** Reverse sort flag. */
  reverse: boolean;
  /** Directory-as-entry flag. */
  directory: boolean;
} {
  return {
    long: runOptions.long ?? false,
    human: runOptions.human ?? false,
    oneColumn: runOptions.oneColumn ?? false,
    sort: runOptions.sort ?? 'name',
    reverse: runOptions.reverse ?? false,
    directory: runOptions.directory ?? false,
  };
}

/**
 * Orders multiple `ls` targets so file operands precede directory blocks unless `-d` is active.
 *
 * @param targets - Resolved target paths.
 * @param reads - Completed VFS reads by target index.
 * @param directory - Whether `-d` was requested.
 * @returns The ordered indices and the set of multi-operand folder indices.
 */
function targets_order(
  targets: ReadonlyArray<string | undefined>,
  reads: ReadonlyArray<LsRead>,
  directory: boolean,
): { /** Ordered target indices. */ order: number[]; /** Multi-operand folder indices. */ folders: Set<number> } {
  const order: number[] = targets.map((_target: string | undefined, index: number): number => index);
  const folders: Set<number> = new Set<number>();
  if (targets.length > 1 && !directory) {
    for (const index of order) {
      const listing: VfsListing | undefined = reads[index].listing;
      if (listing !== undefined && listing.entry !== true) folders.add(index);
    }
    order.sort((a: number, b: number): number => Number(folders.has(a)) - Number(folders.has(b)));
  }
  return { order, folders };
}

/**
 * Lists directories: the shared typed core behind the parsed builtin and
 * the typed API.
 *
 * @param runOptions - Target paths, sorting, and presentation flags.
 * @returns An envelope whose rendered text carries the listing and whose
 *   `fs.listing` model carries the entries per target.
 */
export async function ls_run(runOptions: LsOptions): Promise<CommandEnvelope> {
  const pathArgs: string[] = runOptions.paths ?? [];
  const shouldRefresh: boolean = runOptions.refresh ?? false;
  const options = lsOptions_normalize(runOptions);

  let rendered: string = '';
  let renderedErr: string = '';

  if (shouldRefresh) rendered += await listings_forget(pathArgs);

  // One or more listings, in argument order; each returns its own envelope.
  const targets: Array<string | undefined> = [];
  if (pathArgs.length === 0) {
    targets.push(undefined);
  } else {
    for (const pathArg of pathArgs) {
      targets.push(await path_resolve(pathArg));
    }
  }

  // Several operands read as a shell gives them: files first, together, then
  // each folder under its own `name:` header, a blank line between blocks.
  // A folder is what listed as one: its own listing says so, even where its
  // parent could not be read to name it.
  const reads: LsRead[] = await targets_list(targets, options);
  const { order, folders } = targets_order(targets, reads, options.directory);

  const drawn: LsDrawn = blocks_draw(order, reads, pathArgs, folders);
  rendered += drawn.rendered;
  renderedErr += drawn.renderedErr;
  const anyFailed: boolean = drawn.anyFailed;
  const listings: LsListing[] = drawn.listings;

  // A failed listing is a failed command: aggregating error envelopes into an
  // ok status would let `ls missing-dir` exit 0.
  if (anyFailed) {
    exitCode_set(1);
  }
  // The long form is a table: each entry wears the handle an index expands
  // to (#1099), and a footer says what is numbered. The short grid stays the
  // POSIX grid.
  if (options.long) rendered = longHandles_add(rendered, listings);
  const result: CommandEnvelope = { status: anyFailed ? 'error' : 'ok', rendered };
  result.model = { kind: 'fs.listing', data: listings };
  if (renderedErr.length > 0) {
    result.renderedErr = renderedErr;
  }
  return result;
}
