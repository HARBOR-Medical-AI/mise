/**
 * @file `find`: walk the namespace and print the paths an expression selects.
 *
 * POSIX's form: starting points first (`.` when none), then an expression of
 * tests and actions joined by implicit AND, `-o`, `!`/`-not` and parentheses.
 * The walk reads every folder through the listing cache (`vfs.listing_get`),
 * the same listings `ls` reads, so a tree already seen is walked without a
 * word to CUBE; only a folder never listed, or one whose listing expired, is
 * fetched. A starting point is walked where the store keeps it
 * (`storePath_resolve`: a run's `data` path, a link named on the line, as
 * POSIX's `-H`), and links met below it are not followed (POSIX's default),
 * the paths printed as the starting point was typed. A long walk says how far
 * it has got, and Ctrl-C stops it, saying where; a folder that cannot be read
 * is named and the command fails, as POSIX `find` does, without stopping the
 * walk.
 *
 * Tests: `-name`, `-iname`, `-path`, `-ipath` (shell patterns, `*` crossing `/`
 * in a path), `-type f|d|l`, `-newermt DATE`, and, where the namespace knows
 * them, `-status` and `-plugin` (a job's, in `/proc/jobs`); options `-maxdepth N`,
 * `-mindepth N`; actions `-print` (the default) and `-print0`. Anything else
 * is refused by name.
 *
 * Declared in one record (`findCommand`) as an expression grammar: its words
 * are tests and operators, not options, so it parses them itself and
 * completes them itself (`find_complete`).
 *
 * @module
 */
import path from 'path';

import { errorStack, type Result, type VFSSubtree } from '@fnndsc/fond';
import { DAG_LIVE_STATUSES, DAG_SETTLED_STATUSES, envelope_error, type CommandEnvelope, type ListingItem } from '@fnndsc/menu';
import chalk from 'chalk';

import { commandCancellation_enable, commandCancellation_signalGet } from '../../core/cancellation.js';
import type { ExpressionDeclaration } from '../../core/commandDeclaration.js';
import { vfsDispatcher_get } from '../../core/filesystem.js';
import { exitCode_set } from '../../core/handlerRun.js';
import { spinner } from '../../lib/spinner.js';
import { vfs, type VfsListing } from '../../lib/vfs/vfs.js';
import { path_resolve, storePath_resolve } from '../utils.js';

/** One entry the walk visits. */
export interface FindNode {
  /** The path as printed (relative to how its starting point was typed). */
  shown: string;
  /** The entry's own name. */
  name: string;
  /** `d` a folder (any kind the namespace lists into), `l` a link, `f` anything else. */
  type: 'f' | 'd' | 'l';
  /** ISO date, when the listing carries one. */
  date?: string;
  /** Levels below its starting point. */
  depth: number;
  /** A job's or feed's status, when the namespace knows it. */
  status?: string;
  /** The plugin a job ran. */
  plugin?: string;
  /** The pipeline whose run made a job ('' for a direct run), when the namespace knows it. */
  pipeline?: string;
  /** The workflow (pipeline run) that made a job ('' for a direct run). */
  workflow?: string;
}

/** A parsed expression. */
export type FindExpr =
  | { kind: 'and' | 'or'; left: FindExpr; right: FindExpr }
  | { kind: 'not'; operand: FindExpr }
  | { kind: 'test'; test: (node: FindNode) => boolean }
  | { kind: 'print'; separator: string };

/** What the command line asks for. */
export interface FindQuery {
  starts: string[];
  expr: FindExpr;
  maxdepth: number;
  mindepth: number;
  /** Whether the expression names an action; without one, every match is printed. */
  acts: boolean;
  /** Whether a test asks which pipeline run made a job (`-pipeline`, `-workflow`). */
  asksRuns: boolean;
  /** One pipeline run asked for by id (`-workflow N`, no pattern): `/proc/jobs` is searched for its feeds alone. */
  workflowId: number | null;
}

/** How long a walk runs before it says how far it has got. */
const PROGRESS_AFTER_MS: number = 1500;

/** Listing types the namespace descends into. */
const FOLDER_TYPES: ReadonlySet<string> = new Set(['dir', 'vfs', 'job']);

/**
 * A shell pattern as a regular expression, the way `find` matches it: `*`
 * any run of characters (a `/` included), `?` one, `[...]` a class.
 *
 * @param pattern - The pattern.
 * @param ignoreCase - Whether case is ignored.
 * @returns The expression, anchored at both ends.
 */
export function pattern_convertToRegExp(pattern: string, ignoreCase: boolean = false): RegExp {
  let source: string = '';
  for (let i: number = 0; i < pattern.length; i++) {
    const ch: string = pattern[i] as string;
    if (ch === '*') source += '.*';
    else if (ch === '?') source += '.';
    else if (ch === '[') {
      const close: number = pattern.indexOf(']', i + 2);
      if (close === -1) { source += '\\['; continue; }
      const body: string = pattern.slice(i + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\');
      source += `[${body}]`;
      i = close;
    } else if (ch === '\\' && i + 1 < pattern.length) {
      source += (pattern[++i] as string).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    } else source += ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, ignoreCase ? 'i' : '');
}

/**
 * Reads `find`'s expression by recursive descent: `or` of `and` of `not` of
 * a primary (a test, an action, an option, or a parenthesised expression).
 * Holds the options the expression sets on the way.
 */
class FindParser {
  /** The expression's words. */
  private readonly words: string[];
  /** The word being read. */
  private at: number = 0;
  /** `-maxdepth`. */
  maxdepth: number = Number.POSITIVE_INFINITY;
  /** `-mindepth`. */
  mindepth: number = 0;
  /** Whether an action was named. */
  acts: boolean = false;
  /** Whether a test asks which pipeline run made a job. */
  asksRuns: boolean = false;
  /** One pipeline run asked for by id. */
  workflowId: number | null = null;

  /**
   * Starts at the first word of the expression.
   *
   * @param words - The expression's words.
   */
  constructor(words: string[]) {
    this.words = words;
  }

  /**
   * The word left over after the expression, when one is.
   *
   * @returns The first word not read, or undefined when every word was.
   */
  get leftover(): string | undefined {
    return this.at < this.words.length ? this.words[this.at] : undefined;
  }

  /**
   * Takes the word after a predicate as its argument.
   *
   * @param predicate - The predicate, for the refusal.
   * @returns The argument.
   * @throws {Error} When the expression ends first.
   */
  private argument_take(predicate: string): string {
    const value: string | undefined = this.words[++this.at];
    if (value === undefined) throw new Error(`find: ${predicate} needs an argument`);
    return value;
  }

  /**
   * Takes a depth bound's number.
   *
   * @param predicate - The option, for the refusal.
   * @returns The depth.
   * @throws {Error} When the argument is missing or not a number.
   */
  private depth_take(predicate: string): number {
    const value: string = this.argument_take(predicate);
    if (!/^\d+$/.test(value)) throw new Error(`find: ${predicate} takes a number, not '${value}'`);
    return Number(value);
  }

  /**
   * Reads a test that matches a pattern against one of an entry's fields.
   *
   * @param word - The predicate.
   * @returns The test, or null when the predicate is not a pattern test.
   * @throws {Error} When its argument is missing.
   */
  private patternTest_read(word: string): FindExpr | null {
    switch (word) {
      case '-name': case '-iname': {
        const re: RegExp = pattern_convertToRegExp(this.argument_take(word), word === '-iname');
        return { kind: 'test', test: (node: FindNode): boolean => re.test(node.name) };
      }
      case '-path': case '-ipath': case '-wholename': {
        const re: RegExp = pattern_convertToRegExp(this.argument_take(word), word === '-ipath');
        return { kind: 'test', test: (node: FindNode): boolean => re.test(node.shown) };
      }
      case '-pipeline': case '-workflow': {
        const wanted: string = this.argument_take(word);
        const re: RegExp = pattern_convertToRegExp(wanted, true);
        const field: 'pipeline' | 'workflow' = word === '-pipeline' ? 'pipeline' : 'workflow';
        this.asksRuns = true;
        if (field === 'workflow' && /^\d+$/.test(wanted) && this.workflowId === null) this.workflowId = Number(wanted);
        return { kind: 'test', test: (node: FindNode): boolean => node[field] !== undefined && re.test(node[field] as string) };
      }
      case '-status': case '-plugin': {
        const re: RegExp = pattern_convertToRegExp(this.argument_take(word), true);
        const field: 'status' | 'plugin' = word === '-status' ? 'status' : 'plugin';
        return { kind: 'test', test: (node: FindNode): boolean => node[field] !== undefined && re.test(node[field] as string) };
      }
      default: return null;
    }
  }

  /**
   * Reads one test, option or action.
   *
   * @param word - The predicate.
   * @returns The expression it stands for.
   * @throws {Error} When the predicate is unknown or its argument does not read.
   */
  private test_read(word: string): FindExpr {
    const matched: FindExpr | null = this.patternTest_read(word);
    if (matched !== null) return matched;
    switch (word) {
      case '-type': {
        const kind: string = this.argument_take(word);
        if (!['f', 'd', 'l'].includes(kind)) throw new Error(`find: -type takes f, d or l, not '${kind}'`);
        return { kind: 'test', test: (node: FindNode): boolean => node.type === kind };
      }
      case '-newermt': {
        const when: string = this.argument_take(word);
        const time: number = Date.parse(when);
        if (Number.isNaN(time)) throw new Error(`find: -newermt takes a date, not '${when}'`);
        return { kind: 'test', test: (node: FindNode): boolean => node.date !== undefined && Date.parse(node.date) > time };
      }
      case '-maxdepth': this.maxdepth = this.depth_take(word); return { kind: 'test', test: (): boolean => true };
      case '-mindepth': this.mindepth = this.depth_take(word); return { kind: 'test', test: (): boolean => true };
      case '-true': return { kind: 'test', test: (): boolean => true };
      case '-false': return { kind: 'test', test: (): boolean => false };
      case '-print': this.acts = true; return { kind: 'print', separator: '\n' };
      case '-print0': this.acts = true; return { kind: 'print', separator: '\0' };
      default: throw new Error(`find: unknown predicate '${word}'`);
    }
  }

  /**
   * Reads a primary: a parenthesised expression, or one test.
   *
   * @returns The expression.
   * @throws {Error} When the expression ends, or a parenthesis is not closed.
   */
  private primary_read(): FindExpr {
    const word: string | undefined = this.words[this.at];
    if (word === undefined) throw new Error('find: an expression ends where a test was expected');
    if (word === '(') {
      this.at++;
      const inner: FindExpr = this.or_read();
      if (this.words[this.at] !== ')') throw new Error("find: a '(' is not closed");
      this.at++;
      return inner;
    }
    const expr: FindExpr = this.test_read(word);
    this.at++;
    return expr;
  }

  /**
   * Reads a negation, or a primary.
   *
   * @returns The expression.
   */
  private not_read(): FindExpr {
    if (this.words[this.at] === '!' || this.words[this.at] === '-not') { this.at++; return { kind: 'not', operand: this.not_read() }; }
    return this.primary_read();
  }

  /**
   * Reads a conjunction: implicit, or `-a`/`-and`.
   *
   * @returns The expression.
   */
  private and_read(): FindExpr {
    let left: FindExpr = this.not_read();
    while (this.at < this.words.length && this.words[this.at] !== '-o' && this.words[this.at] !== '-or' && this.words[this.at] !== ')') {
      if (this.words[this.at] === '-a' || this.words[this.at] === '-and') this.at++;
      left = { kind: 'and', left, right: this.not_read() };
    }
    return left;
  }

  /**
   * Reads a disjunction: `-o`/`-or`.
   *
   * @returns The expression.
   */
  or_read(): FindExpr {
    let left: FindExpr = this.and_read();
    while (this.words[this.at] === '-o' || this.words[this.at] === '-or') { this.at++; left = { kind: 'or', left, right: this.and_read() }; }
    return left;
  }

  /**
   * Reads the whole expression; an empty one is true.
   *
   * @returns The expression.
   * @throws {Error} When the expression does not read.
   */
  expression_read(): FindExpr {
    return this.words.length === 0 ? { kind: 'test', test: (): boolean => true } : this.or_read();
  }
}

/**
 * Parses `find`'s arguments.
 *
 * @param args - The words after `find`.
 * @returns The query, or the refusal to say.
 */
export function find_parse(args: string[]): FindQuery | string {
  const starts: string[] = [];
  let i: number = 0;
  while (i < args.length && !/^[-!(]/.test(args[i] as string)) starts.push(args[i++] as string);
  if (starts.length === 0) starts.push('.');
  const parser: FindParser = new FindParser(args.slice(i));
  try {
    const expr: FindExpr = parser.expression_read();
    const leftover: string | undefined = parser.leftover;
    if (leftover !== undefined) return `find: unexpected '${leftover}'`;
    return { starts, expr, maxdepth: parser.maxdepth, mindepth: parser.mindepth, acts: parser.acts, asksRuns: parser.asksRuns, workflowId: parser.workflowId };
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Evaluates an expression on one entry, printing as its actions say.
 *
 * @param expr - The expression.
 * @param node - The entry.
 * @param out - Where printed paths go.
 * @returns Whether the expression is true for the entry.
 */
export function find_evaluate(expr: FindExpr, node: FindNode, out: string[]): boolean {
  switch (expr.kind) {
    case 'and': return find_evaluate(expr.left, node, out) && find_evaluate(expr.right, node, out);
    case 'or': return find_evaluate(expr.left, node, out) || find_evaluate(expr.right, node, out);
    case 'not': return !find_evaluate(expr.operand, node, out);
    case 'test': return expr.test(node);
    case 'print': out.push(node.shown + expr.separator); return true;
  }
}

/**
 * The plugin a `/proc/jobs` job ran, read from its name (`pl-x_10`).
 *
 * @param item - The listed entry.
 * @returns The plugin's name, or undefined when the entry is no job.
 */
function pluginName_parse(item: ListingItem): string | undefined {
  if (item.type !== 'job' || /^feed_\d+$/.test(item.name)) return undefined;
  const match: RegExpExecArray | null = /^(.+)_\d+$/.exec(item.name);
  return match === null ? undefined : match[1];
}

/**
 * An entry's kind, as `-type` names it.
 *
 * @param item - The listed entry.
 * @returns `l` a link, `d` a folder, `f` anything else.
 */
function itemType_derive(item: ListingItem): 'f' | 'd' | 'l' {
  if (item.type === 'link') return 'l';
  return FOLDER_TYPES.has(item.type) ? 'd' : 'f';
}

/**
 * Leaves a node as the walk made it: the judge of a walk with no run to consult.
 *
 * @param node - The entry.
 * @returns The same entry.
 */
function node_keep(node: FindNode): FindNode {
  return node;
}

/**
 * One `find` walk: what it printed, what failed, how far it has got, and
 * the jobs a run test could not judge. Depth first, in listing order: an
 * entry, then everything beneath it.
 */
class FindWalk {
  /** The query walked. */
  private readonly query: FindQuery;
  /** Ctrl-C (or STOP), when the walk can be stopped. */
  private readonly signal: AbortSignal | undefined;
  /** The paths printed, each with its separator. */
  readonly out: string[] = [];
  /** Every failure, said in order. */
  failures: string = '';
  /** Folders listed so far. */
  private folders: number = 0;
  /** Entries printed so far. */
  private found: number = 0;
  /** When the walk began. */
  private readonly startedAt: number = Date.now();
  /** Whether the walk has said how far it has got. */
  private announced: boolean = false;
  /** Jobs a -pipeline or -workflow test could not judge: their run is not known yet. */
  private unjudged: number = 0;

  /**
   * Starts a walk.
   *
   * @param query - The query.
   * @param signal - Ctrl-C (or STOP).
   */
  constructor(query: FindQuery, signal: AbortSignal | undefined) {
    this.query = query;
    this.signal = signal;
  }

  /**
   * Says how far the walk has got, once it has run long enough to need saying.
   */
  private progress_say(): void {
    if (Date.now() - this.startedAt < PROGRESS_AFTER_MS) return;
    const words: string = `find: ${this.folders} folder${this.folders === 1 ? '' : 's'} walked, ${this.found} found`;
    if (this.announced) spinner.updateMessage(words); else { spinner.start(words); this.announced = true; }
  }

  /**
   * Visits one entry: tested, and printed as the expression says.
   *
   * @param node - The entry.
   */
  private node_visit(node: FindNode): void {
    if (this.query.asksRuns && node.plugin !== undefined && node.pipeline === undefined && node.workflow === undefined) this.unjudged++;
    if (node.depth < this.query.mindepth) return;
    const before: number = this.out.length;
    const matched: boolean = find_evaluate(this.query.expr, node, this.out);
    if (!this.query.acts && matched) this.out.push(`${node.shown}\n`);
    if (this.out.length > before) this.found++;
  }

  /**
   * Notes that the walk was stopped, and how far it had got.
   */
  private stopped_note(): void {
    this.failures += `find: stopped (Ctrl-C) after ${this.folders} folders; ${this.found} found so far\n`;
  }

  /**
   * Walks a folder: each entry, then everything beneath it.
   *
   * @param real - Where the folder is listed.
   * @param shown - How its path is printed.
   * @param depth - Its level below the starting point.
   * @param judge - What a job's run is, when a run test asked.
   * @returns False when the walk was stopped.
   */
  private async folder_walk(real: string, shown: string, depth: number, judge: (node: FindNode) => FindNode = node_keep): Promise<boolean> {
    if (this.signal?.aborted) return false;
    if (depth >= this.query.maxdepth) return true;
    const listed: Result<VfsListing> = await vfs.listing_get(real);
    this.folders++;
    this.progress_say();
    if (!listed.ok) {
      const why: string = errorStack.stack_pop()?.message ?? 'cannot be read';
      this.failures += `find: '${shown}': ${why}\n`;
      return true;
    }
    for (const item of listed.value.items) {
      const node: FindNode = judge({
        shown: shown === '/' ? `/${item.name}` : `${shown}/${item.name}`,
        name: item.name,
        type: itemType_derive(item),
        date: item.date || undefined,
        depth: depth + 1,
        status: typeof item.status === 'string' ? item.status : undefined,
        plugin: pluginName_parse(item),
      });
      this.node_visit(node);
      if (node.type === 'd' && !(await this.folder_walk(path.posix.join(real, item.name), node.shown, node.depth, judge))) return false;
    }
    return true;
  }

  /**
   * Walks one pipeline run asked for by id under /proc/jobs: CUBE names the
   * run's jobs and the feeds they are in, and only those feeds are read, each
   * resolving alone, whether or not the index is built; every other feed is
   * left alone (#1364: a cold session indexed them all first, minutes before
   * the first line). Each job walked is judged by the run's own list, so the
   * test needs no index either.
   *
   * @param resolved - Where /proc/jobs is listed.
   * @param shownRoot - How it is printed.
   * @param workflowId - The run.
   * @returns False when the walk was stopped.
   */
  private async workflowRun_walk(resolved: string, shownRoot: string, workflowId: number): Promise<boolean> {
    // Read when asked, not at load: find's other walks owe salsa nothing.
    const { workflowJobs_get } = await import('@fnndsc/salsa');
    const run: { feeds: number[]; jobs: number[] } = await workflowJobs_get(workflowId);
    const jobs: Set<number> = new Set(run.jobs);
    const judge = (node: FindNode): FindNode => {
      if (node.plugin === undefined) return node;
      const id: number = Number(/_(\d+)$/.exec(node.name)?.[1] ?? NaN);
      return { ...node, workflow: jobs.has(id) ? String(workflowId) : '' };
    };
    for (const feedId of run.feeds) {
      const rel: string = `feed_${feedId}`;
      this.node_visit({ shown: shownRoot === '/' ? `/${rel}` : `${shownRoot}/${rel}`, name: rel, type: 'd', depth: 1 });
      if (!(await this.folder_walk(path.posix.join(resolved, rel), shownRoot === '/' ? `/${rel}` : `${shownRoot}/${rel}`, 1, judge))) {
        this.stopped_note();
        return false;
      }
    }
    return true;
  }

  /**
   * Walks a subtree a mount holds whole (/proc/jobs, from its cache): its
   * entries visited as answered, and only what it left unanswered walked.
   *
   * @param resolved - Where the subtree is listed.
   * @param shownRoot - How it is printed.
   * @param held - What the mount answered.
   * @returns False when the walk was stopped.
   */
  private async heldSubtree_walk(resolved: string, shownRoot: string, held: VFSSubtree): Promise<boolean> {
    const join = (base: string, rel: string): string => (base === '/' ? `/${rel}` : `${base}/${rel}`);
    for (const entry of held.entries) {
      if (entry.depth > this.query.maxdepth) continue;
      this.node_visit({
        shown: join(shownRoot, entry.rel),
        name: entry.item.name,
        type: itemType_derive(entry.item as ListingItem),
        date: entry.item.date || undefined,
        depth: entry.depth,
        status: entry.attrs?.['status'] ?? entry.item.status,
        plugin: entry.attrs?.['plugin'],
        pipeline: entry.attrs?.['pipeline'],
        workflow: entry.attrs?.['workflow'],
      });
    }
    for (const rel of held.unanswered) {
      const depth: number = rel.split('/').length;
      if (!(await this.folder_walk(path.posix.join(resolved, rel), join(shownRoot, rel), depth))) {
        this.stopped_note();
        return false;
      }
    }
    return true;
  }

  /**
   * Walks from one starting point, where the store keeps it: a run's data
   * path, a link on the line.
   *
   * @param start - The starting point as typed.
   * @returns False when the walk was stopped, and no later start is walked.
   */
  async start_walk(start: string): Promise<boolean> {
    const resolved: string = await storePath_resolve(start);
    const logical: string = await path_resolve(start);
    const shownRoot: string = start.startsWith('~') ? logical : start;
    const self: Result<VfsListing> = await vfs.listing_get(resolved, { directory: true });
    const entry: ListingItem | undefined = self.ok ? self.value.items[0] : undefined;
    if (entry === undefined) {
      errorStack.stack_pop();
      this.failures += `find: '${start}': No such file or directory\n`;
      return true;
    }
    const rootType: 'f' | 'd' | 'l' = itemType_derive(entry);
    this.node_visit({ shown: shownRoot, name: path.posix.basename(logical) || logical, type: rootType, date: entry.date || undefined, depth: 0 });
    if (rootType !== 'd') return true;
    if (this.query.workflowId !== null && resolved === '/proc/jobs') return this.workflowRun_walk(resolved, shownRoot, this.query.workflowId);
    const held: VFSSubtree | null = await vfsDispatcher_get().subtree(resolved).catch((): null => null);
    if (held !== null) return this.heldSubtree_walk(resolved, shownRoot, held);
    if (!(await this.folder_walk(resolved, shownRoot, 0))) {
      this.stopped_note();
      return false;
    }
    return true;
  }

  /**
   * Stops the progress line, when the walk said one.
   */
  progress_end(): void {
    if (this.announced) spinner.stop();
  }

  /**
   * The walk's envelope: the paths printed, and the failures (and the jobs
   * left unjudged, which are not a failure: said, so an answer that leaves
   * jobs out never looks whole).
   *
   * @returns An error envelope when any part of the walk failed, ok otherwise.
   */
  envelope_build(): CommandEnvelope {
    const unjudged: number = this.unjudged;
    const unjudgedNote: string = unjudged > 0
      ? `find: ${unjudged} job${unjudged === 1 ? '' : 's'} not judged: which pipeline run made ${unjudged === 1 ? 'it' : 'them'} is not known yet (being read now, behind the prompt); asked again, find judges ${unjudged === 1 ? 'it' : 'them'} too\n`
      : '';
    if (this.failures !== '') exitCode_set(1);
    const failures: string = this.failures + unjudgedNote;
    const failed: boolean = failures !== unjudgedNote;
    return { status: failed ? 'error' : 'ok', rendered: this.out.join(''), renderedErr: failures === '' ? undefined : (failed ? chalk.red(failures) : chalk.yellow(failures)) };
  }
}

/**
 * `find [path...] [expression]`.
 *
 * @param args - The words after `find`.
 * @returns The selected paths, and why any part of the walk failed.
 */
export async function builtin_find(args: string[]): Promise<CommandEnvelope> {
  const query: FindQuery | string = find_parse(args);
  if (typeof query === 'string') {
    exitCode_set(1);
    return envelope_error('', undefined, `${chalk.red(query)}\n`);
  }
  commandCancellation_enable();
  const walk: FindWalk = new FindWalk(query, commandCancellation_signalGet());
  try {
    for (const start of query.starts) {
      if (!(await walk.start_walk(start))) break;
    }
  } finally {
    walk.progress_end();
  }
  return walk.envelope_build();
}

/** find's tests, operators and actions, as completion offers them. */
const FIND_PRIMARIES: ReadonlyArray<string> = [
  '-name', '-iname', '-path', '-ipath', '-type', '-newermt', '-status', '-plugin', '-pipeline', '-workflow',
  '-maxdepth', '-mindepth', '-print', '-print0', '-true', '-false', '-not', '-o', '-or', '-a', '-and',
];

/** The tests that take the next word as their argument. */
const FIND_TAKES_ARGUMENT: ReadonlySet<string> = new Set([
  '-name', '-iname', '-path', '-ipath', '-wholename', '-type', '-newermt', '-status', '-plugin', '-pipeline', '-workflow', '-maxdepth', '-mindepth',
]);

/** The statuses `-status` completes: every CUBE job status but `unknown`. */
const FIND_STATUSES: ReadonlyArray<string> = [...DAG_LIVE_STATUSES, ...DAG_SETTLED_STATUSES];

/**
 * Completes one word of a `find` line: a path among the starting points, a
 * test or operator once the expression has begun (or when a dash is typed),
 * and `-type`'s and `-status`'s words.
 *
 * @param words - The words before the one completed.
 * @param word - The word typed so far.
 * @returns The candidates.
 *
 * @example
 * ```ts
 * await find_complete(['.', '-type'], ''); // ['f', 'd', 'l']
 * ```
 */
export async function find_complete(words: readonly string[], word: string): Promise<string[]> {
  const previous: string | undefined = words.at(-1);
  if (previous === '-type') return ['f', 'd', 'l'].filter((kind: string): boolean => kind.startsWith(word));
  if (previous === '-status') return FIND_STATUSES.filter((status: string): boolean => status.startsWith(word));
  if (previous !== undefined && FIND_TAKES_ARGUMENT.has(previous)) return [];
  const begun: boolean = words.some((one: string): boolean => /^[-!(]/.test(one));
  if (begun || word.startsWith('-')) return FIND_PRIMARIES.filter((primary: string): boolean => primary.startsWith(word));
  const { cfsPaths_complete } = await import('../../lib/completer/cfsPaths.js');
  return cfsPaths_complete(word);
}

/**
 * `find [path...] [expression]`: the declaration, an expression grammar.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [findCommand] });
 * ```
 */
export const findCommand: ExpressionDeclaration = {
  name: 'find',
  grammar: 'expression',
  help: {
    usage: 'find [path...] [expression]',
    summary: 'Walk folders and print the paths an expression selects',
    description: "Walk from each path (. when none) and print the paths the expression selects. Tests and actions join by implicit AND, -o, ! (or -not) and parentheses. A starting point is walked where the store keeps it, so a run's data path and a link named on the line are walked at their target; links met below it are not followed. Folders are read from the listing cache, so a tree already seen is walked without asking CUBE; /proc/jobs is answered whole from the session's job index. A long walk says how far it has got; Ctrl-C stops it and says where. Tests: -name PATTERN and -iname PATTERN (the entry's name matches a shell pattern; -iname ignores case); -path PATTERN and -ipath PATTERN (the printed path matches; * crosses /); -type f|d|l (a file, a folder, a link); -newermt DATE (changed after DATE: 2026-10-10, or an ISO time); -status PATTERN (a job's or feed's status in /proc/jobs: finishedWithError, started, ...); -plugin PATTERN (the plugin a job ran in /proc/jobs: pl-dircopy, 'pl-dy*'); -pipeline PATTERN (the pipeline whose run made a job in /proc/jobs; '' is a direct run); -workflow ID (the pipeline run that made a job in /proc/jobs). Options: -maxdepth N and -mindepth N (descend at most N levels; test only from level N). Actions: -print (the default) and -print0 (end each path with NUL).",
    category: 'Files',
    posix: { group: 'Files', differs: 'walks the namespace through the listing cache; a starting point is walked at its target, links below it are not followed' },
    examples: ["find ~ -name '*.nii'", 'find ~/feeds -maxdepth 2 -type d', "find . -name '*.json' -o -name '*.csv'", 'find /proc/jobs -plugin pl-dircopy -status finishedWithError', 'find /proc/jobs -maxdepth 1 -newermt 2026-10-10'],
  },
  holds: [],
  handler: (args: string[]): Promise<CommandEnvelope> => builtin_find(args),
  complete: find_complete,
};
