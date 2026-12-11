/**
 * @file Builtin expect command: a claim the session can refuse.
 *
 * A workflow that only acts is a demonstration. `expect` is what makes one a
 * TEST: it states a claim about the session — what a path holds, and,
 * through the subjects a backend registers, how many things are gathered,
 * what a run's status is, whether a cluster verifies — and refuses, non-zero,
 * when the claim does not hold. Because it is a verb rather than a
 * harness, a workflow asserts wherever it is played: in CI, at an operator's
 * console, or in someone else's browser after they were handed the file.
 *
 * Time lives here and nowhere else. `--within` polls until the claim holds or
 * the deadline passes, which is why no other verb needs a timeout and why the
 * language has no sleep: a sleep asserts nothing and lies about how long the
 * work actually took.
 *
 * The grammar, the polling and the verdict are the core's, and so is `path`
 * (`exists`, `count`). Everything else a claim can be about belongs to a
 * backend's world, and the backend registers it (`Backend.expectSubjects`):
 * this file names no backend. Declared in one record (`expectCommand`).
 *
 * Key components:
 * - expectCommand: the declaration.
 * - claim_holds: whether a reading meets a comparison.
 * - expectSubjects_get: every subject this session can make claims about.
 *
 * Typical usage:
 * ```ts
 * await declaredCommand_run(expectCommand, ['path', '~/results', 'count', 'gt', '0', '--within', '20m']);
 * ```
 *
 * Dependencies: the session's filesystem for `path`; the backend's
 * subjects; the duration reader `--within` shares with `play --pace`.
 *
 * @module
 */
import chalk from 'chalk';
import path from 'path';
import { CommandEnvelope, envelope_ok, envelope_error } from '@fnndsc/menu';
import { path_resolve } from '../utils.js';
import { command_declare, type CommandArguments, type CommandGrammar } from '../../core/commandDeclaration.js';
import { duration_parse } from '../../lib/duration.js';
import { vfs } from '../../lib/vfs/vfs.js';
import type { ListingItem } from '@fnndsc/menu';
import { backendInstalled_get, type ExpectAsk, type ExpectReading, type ExpectSubject } from '../../core/backend.js';
import { commandCancellation_enable, commandCancellation_signalGet } from '../../core/cancellation.js';
import type { Result } from '@fnndsc/fond';
import { exitCode_set } from '../../core/handlerRun.js';
import { itemType_isContainer } from '../../core/itemKinds.js';

export { duration_parse };

/** The model kind under which a checked claim travels to a surface. */
export const EXPECT_MODEL_KIND: string = 'expect.result';

/** How the two sides of a claim are compared. */
const PREDICATES: ReadonlyArray<string> = [
  'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'notContains', 'matches',
];


/** Predicates that only mean anything about numbers. */
const NUMERIC_PREDICATES: ReadonlySet<string> = new Set(['gt', 'gte', 'lt', 'lte']);

/** How often a waiting claim asks again. */
const RECHECK_MS: number = 2000;

/** What a claim turned out to be. */
export interface ExpectVerdict {
  /** What was asked about, as the operator wrote it. */
  claim: string;
  /** Whether the claim held. */
  held: boolean;
  /** The value asked for. */
  wanted: string;
  /** The value found; absent when the subject could not be read at all. */
  got: string | null;
  /** Why the subject could not answer, when it could not. */
  refusal?: string;
  /** How long the claim was waited on. */
  waitedMs: number;
}


/**
 * Evaluates a numeric ordering predicate (`gt`, `gte`, `lt`, `lte`).
 *
 * @param got - The value the session answered.
 * @param predicate - The numeric predicate.
 * @param wanted - The value the claim asked for.
 * @returns Whether the claim holds, or a refusal when either side is not a number.
 */
function numericClaim_holds(
  got: string,
  predicate: string,
  wanted: string,
): { /** Whether the claim held. */ held: boolean } | { /** Refusal message. */ refusal: string } {
  const left: number = Number(got);
  const right: number = Number(wanted);
  if (Number.isNaN(left) || Number.isNaN(right)) {
    return { refusal: `${predicate} compares numbers, and "${Number.isNaN(left) ? got : wanted}" is not one` };
  }
  if (predicate === 'gt') return { held: left > right };
  if (predicate === 'gte') return { held: left >= right };
  if (predicate === 'lt') return { held: left < right };
  return { held: left <= right };
}

/**
 * Evaluates an equality predicate (`eq`, `ne`), comparing numerically when both sides parse as numbers.
 *
 * @param got - The value the session answered.
 * @param predicate - Either `'eq'` or `'ne'`.
 * @param wanted - The value the claim asked for.
 * @returns Whether the equality or inequality holds.
 */
function equalityClaim_holds(
  got: string,
  predicate: 'eq' | 'ne',
  wanted: string,
): { /** Whether the claim held. */ held: boolean } {
  // A count read back as text and a count written as a number are the same
  // claim: 14 and "14" must not disagree because one came from a table.
  const numeric: boolean = got.trim() !== '' && wanted.trim() !== ''
    && !Number.isNaN(Number(got)) && !Number.isNaN(Number(wanted));
  const same: boolean = numeric ? Number(got) === Number(wanted) : got === wanted;
  return { held: predicate === 'eq' ? same : !same };
}

/**
 * Compares what was found against what was wanted.
 *
 * @param got - The value the session answered.
 * @param predicate - How to compare.
 * @param wanted - The value the claim asked for.
 * @returns Whether the claim holds, or a refusal when the comparison is not meaningful.
 */
export function claim_holds(
  got: string,
  predicate: string,
  wanted: string,
): { /** Whether the claim held. */ held: boolean } | { /** Refusal message. */ refusal: string } {
  if (NUMERIC_PREDICATES.has(predicate)) return numericClaim_holds(got, predicate, wanted);
  if (predicate === 'eq' || predicate === 'ne') return equalityClaim_holds(got, predicate, wanted);
  if (predicate === 'contains') return { held: got.includes(wanted) };
  if (predicate === 'notContains') return { held: !got.includes(wanted) };

  try {
    return { held: new RegExp(wanted).test(got) };
  } catch {
    return { refusal: `matches needs a regular expression, and "${wanted}" is not one` };
  }
}


/** How far beneath a named folder a claim will look for what it was asked about. */
export const DEEP_MAX: number = 4;

/**
 * Walks a folder, gathering what it holds and the folders under it.
 *
 * A plugin's output is routinely NESTED — pfdicom writes under
 * `share/incoming/<input tree>`, and a converter mirrors its input — so a
 * claim about what a run produced, made at the node's own folder, would be
 * false about a run that worked perfectly. The walk is bounded: a claim is
 * a question about a result, not a crawl of the filesystem.
 *
 * @param root - Where to start.
 * @param depth - How many levels below the root to visit.
 * @returns Every item found, with the folder each was found in.
 */
export async function folder_walkDeep(root: string, depth: number): Promise<Array<{ folder: string; item: ListingItem }>> {
  const found: Array<{ folder: string; item: ListingItem }> = [];
  const queue: Array<{ path: string; level: number }> = [{ path: root, level: 0 }];

  while (queue.length > 0) {
    const here = queue.shift() as { path: string; level: number };
    const listed: Result<ListingItem[]> = await vfs.data_get(here.path);
    if (!listed.ok) continue;
    for (const item of listed.value) {
      found.push({ folder: here.path, item });
      if (itemType_isContainer(item.type) && here.level < depth) {
        queue.push({ path: `${here.path.replace(/\/$/, '')}/${item.name}`, level: here.level + 1 });
      }
    }
  }
  return found;
}

/**
 * Turns a shell-style pattern into a matcher.
 *
 * @param pattern - A glob such as `*.nii*`.
 * @returns A regular expression anchored to the whole name.
 */
function glob_convertToRegExp(pattern: string): RegExp {
  const escaped: string = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

/**
 * Answers a claim about a path: whether it is there, and what it holds.
 *
 * @param ask - The claim, as the path subject is asked it.
 * @returns What the path says.
 */
async function path_read(ask: ExpectAsk): Promise<ExpectReading> {
  const resolved: string = await path_resolve(ask.target ?? '');

  if (ask.property === 'exists') {
    const listed: Result<ListingItem[]> = await vfs.data_get(resolved);
    if (listed.ok) return { got: 'true' };
    // A file is not a listing: its parent knows it.
    const parent: Result<ListingItem[]> = await vfs.data_get(path.posix.dirname(resolved));
    if (!parent.ok) return { got: 'false' };
    const leaf: string = path.posix.basename(resolved);
    return { got: `${parent.value.some((item: ListingItem): boolean => item.name === leaf)}` };
  }

  if (ask.deep) {
    const walked: Array<{ folder: string; item: ListingItem }> = await folder_walkDeep(resolved, DEEP_MAX);
    const files: ListingItem[] = walked
      .map((entry): ListingItem => entry.item)
      .filter((item: ListingItem): boolean => !itemType_isContainer(item.type));
    if (ask.matching === undefined) return { got: `${files.length}` };
    const deepPattern: RegExp = glob_convertToRegExp(ask.matching);
    return { got: `${files.filter((item: ListingItem): boolean => deepPattern.test(item.name)).length}` };
  }
  const listed: Result<ListingItem[]> = await vfs.data_get(resolved);
  if (!listed.ok) return { got: null, refusal: `${resolved} cannot be listed` };
  if (ask.matching === undefined) return { got: `${listed.value.length}` };
  const pattern: RegExp = glob_convertToRegExp(ask.matching);
  return { got: `${listed.value.filter((item: ListingItem): boolean => pattern.test(item.name)).length}` };
}

/** The core's own subject: a path in the session's filesystem. */
const PATH_SUBJECT: ExpectSubject = { name: 'path', named: true, properties: { exists: 0, count: 0 }, read: path_read };

/** The registration that answers one property, and the words it takes before the comparison. */
interface PropertyAnswer {
  /** How many words the property takes before the comparison. */
  words: number;
  /** Reads the property. */
  read: (ask: ExpectAsk) => Promise<ExpectReading>;
}

/** One subject as `expect` sees it: every registration of the name, merged. */
interface SubjectEntry {
  named: boolean;
  /** Each property, with the registration that answers it and the words it takes. */
  properties: Map<string, PropertyAnswer>;
}

/**
 * Every subject this session can make claims about: the core's `path`, then
 * the backend's. Two registrations of one name are one subject, each
 * answering its own properties (ChRIS adds `tags` to `path`).
 *
 * @returns The subjects, by name, in the order they were registered.
 */
export function expectSubjects_get(): Map<string, SubjectEntry> {
  const subjects: Map<string, SubjectEntry> = new Map();
  for (const subject of [PATH_SUBJECT, ...(backendInstalled_get()?.expectSubjects ?? [])]) {
    const entry: SubjectEntry = subjects.get(subject.name) ?? { named: subject.named, properties: new Map() };
    for (const [property, words] of Object.entries(subject.properties)) {
      entry.properties.set(property, { words, read: subject.read });
    }
    subjects.set(subject.name, entry);
  }
  return subjects;
}

/**
 * Sleeps between asks, unless the command is cancelled first.
 *
 * @param ms - How long to wait.
 * @param signal - The foreground command's abort signal.
 * @returns True when the sleep completed.
 */
async function pause_take(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  if (signal?.aborted === true) return false;
  return await new Promise<boolean>((resolve): void => {
    const onAbort = (): void => { clearTimeout(timer); resolve(false); };
    const timer: ReturnType<typeof setTimeout> = setTimeout((): void => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Renders a claim the way it was made, for the readout.
 *
 * @param parts - The claim's words.
 * @returns One line.
 */
function claim_render(parts: string[]): string {
  return parts.filter((part: string): boolean => part.length > 0).join(' ');
}

/**
 * What an `expect` line may hold. The claim's words after the subject depend
 * on the subject, which the backend registers, so they are read here rather
 * than declared: a target when the subject names one, the property and its
 * own words, then the comparison and the value.
 */
const EXPECT_GRAMMAR = {
  operands: [
    { name: 'subject', kind: 'word', optional: true, summary: 'What the claim is about: path, and the subjects the backend adds' },
    { name: 'claim', kind: 'word', optional: true, repeat: true, summary: '[<target>] <property> [<predicate> <value>]' },
  ],
  options: {
    within: { long: 'within', summary: 'Keep asking until the claim holds or the time is up (30s, 20m, 2h)', value: { name: 'duration', kind: 'word' } },
    matching: { long: 'matching', summary: 'Narrow a count to names matching a shell pattern', value: { name: 'glob', kind: 'word' } },
    deep: { long: 'deep', summary: 'Count beneath the folder too' },
  },
} as const satisfies CommandGrammar;

/**
 * `expect <subject> [<target>] <property> [<predicate> <value>] [--within <duration>]`: the declaration.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [expectCommand] });
 * ```
 */
export const expectCommand = command_declare({
  name: 'expect',
  grammar: EXPECT_GRAMMAR,
  help: {
    summary: 'State a claim about the session, and refuse when it does not hold',
    description: 'A claim the session checks: it holds, or the line fails, non-zero, saying what it wanted and what it got. The core answers path (path <p> exists: whether a path is there; path <p> count [--matching <glob>]: how many things a folder holds); the session\'s backend adds the subjects of its own world, and expect with no words names every subject this session has, with their properties. The comparisons are eq, ne, gt, gte, lt, lte, contains, notContains and matches.',
    category: 'Workflows',
    examples: [
      'expect path ~/results exists',
      'expect path ~/results count --matching "*.nii*" --deep gt 0',
    ],
  },
  handler: async (args: CommandArguments<typeof EXPECT_GRAMMAR>): Promise<CommandEnvelope> => expect_run({
    subject: args.operands.subject,
    words: args.operands.claim,
    within: args.options.within,
    matching: args.options.matching,
    deep: args.options.deep,
  }),
});

/** A claim as the line made it, before its subject reads it. */
interface ExpectClaim {
  /** What it is about; absent, the line named no subject. */
  readonly subject: string | undefined;
  /** The words after the subject. */
  readonly words: readonly string[];
  /** How long to keep asking, as typed. */
  readonly within: string | undefined;
  /** The glob narrowing a count. */
  readonly matching: string | undefined;
  /** Whether a count reaches beneath the folder. */
  readonly deep: boolean;
}

/** A comparison's outcome: whether the claim held, or why it could not be compared. */
type ClaimOutcome = ReturnType<typeof claim_holds>;

/** A claim read and accepted: what to ask, and how it reads back. */
interface ExpectPlan {
  /** The target a named subject is asked about. */
  readonly target: string | undefined;
  /** The property asked. */
  readonly property: string;
  /** The words the property takes before the comparison. */
  readonly words: string[];
  /** The comparison. */
  readonly predicate: string;
  /** The value compared with. */
  readonly wanted: string;
  /** How long to keep asking, in ms; 0 asks once. */
  readonly deadlineMs: number;
  /** The registration that answers the property. */
  readonly answering: PropertyAnswer;
  /** The claim as it was made, narrowing included. */
  readonly claim: string;
}

/**
 * Refuses an `expect` line: non-zero, the reason in red.
 *
 * @param message - Why.
 * @returns The error envelope.
 */
function expectLine_refuse(message: string): CommandEnvelope {
  exitCode_set(1);
  return envelope_error('', undefined, `${chalk.red(message)}\n`);
}

/**
 * How long `--within` keeps asking.
 *
 * @param within - The duration as typed, when given.
 * @returns The duration in ms (0 when not given), or the refusal of one that does not read.
 */
function expectDeadline_read(within: string | undefined): number | CommandEnvelope {
  if (within === undefined) return 0;
  const parsedWait: number | null = duration_parse(within);
  if (parsedWait === null) return expectLine_refuse(`expect: --within takes a duration such as 30s, 20m or 2h, not "${within}".`);
  return parsedWait;
}

/**
 * The claim as it was MADE, narrowing included: a ✓ reading `count gt 0`
 * for a claim that was about `*.nii*` says the wrong thing held, and a
 * battery is read by people who were not there.
 *
 * @param subject - What the claim is about.
 * @param plan - The claim, read.
 * @param asked - The claim as the line made it.
 * @returns The claim, as one line.
 */
function expectClaim_render(subject: string, plan: Omit<ExpectPlan, 'claim'>, asked: ExpectClaim): string {
  const narrowing: string = asked.matching === undefined ? '' : `--matching '${asked.matching}'`;
  return claim_render([
    subject, plan.target ?? '', plan.property, ...plan.words, narrowing,
    asked.deep ? '--deep' : '', plan.predicate, plan.wanted,
  ]);
}

/**
 * Reads a claim against the session's subjects: its subject first, then its
 * property, comparison and wait, refusing the first that does not read.
 *
 * @param asked - The claim as the line made it.
 * @param subjects - Every subject the session has.
 * @returns The claim to check, or the refusal.
 */
function expectClaim_read(asked: ExpectClaim, subjects: Map<string, SubjectEntry>): ExpectPlan | CommandEnvelope {
  const operands: string[] = [...asked.words];
  const subject: string | undefined = asked.subject;
  const names: string = [...subjects.keys()].join(', ');

  if (subject === undefined) {
    return expectLine_refuse(`Usage: expect <${[...subjects.keys()].join('|')}> [<target>] <property> [<predicate> <value>] [--within <duration>]`);
  }

  // The subject is checked FIRST: read as a shape instead, an unknown
  // subject refuses by complaining about whatever word happened to land
  // where a comparison goes, which names the wrong fault.
  const entry: SubjectEntry | undefined = subjects.get(subject);
  if (entry === undefined) return expectLine_refuse(`expect knows nothing about "${subject}" in this session — try ${names}.`);

  // A subject that is one thing (`gather`: there is one cohort) names nothing.
  const target: string | undefined = entry.named ? operands[0] : undefined;
  const property: string | undefined = entry.named ? operands[1] : operands[0];
  const rest: string[] = entry.named ? operands.slice(2) : operands.slice(1);
  const properties: string = [...entry.properties.keys()].join(', ');

  if (property === undefined) return expectLine_refuse(`expect ${subject}: say what about it — ${properties}.`);
  const answering = entry.properties.get(property);
  if (answering === undefined) return expectLine_refuse(`expect: ${subject} has no property "${property}" — try ${properties}.`);
  // A property may take words before the comparison (`tags PatientID`).
  const words: string[] = rest.splice(0, answering.words);

  // `expect path <p> exists` is the claim in full; everything else compares.
  const predicate: string = rest[0] ?? (property === 'exists' ? 'eq' : '');
  const wanted: string = rest[1] ?? (property === 'exists' ? 'true' : '');
  if (predicate === '' || !PREDICATES.includes(predicate)) {
    return expectLine_refuse(`expect: "${predicate}" is not a comparison — use ${PREDICATES.join(', ')}.`);
  }

  const deadlineMs: number | CommandEnvelope = expectDeadline_read(asked.within);
  if (typeof deadlineMs !== 'number') return deadlineMs;
  const plan: Omit<ExpectPlan, 'claim'> = { target, property, words, predicate, wanted, deadlineMs, answering };
  return { ...plan, claim: expectClaim_render(subject, plan, asked) };
}

/**
 * The verdict on a claim, said: a ✓ when it held, else what was wanted, what
 * was got, why, and how long was waited.
 *
 * @param plan - The claim checked.
 * @param outcome - The last comparison.
 * @param reading - The last reading.
 * @param waitedMs - How long the check took.
 * @returns An ok envelope when the claim held, an error envelope when it did not.
 */
function expectVerdict_answer(
  plan: ExpectPlan,
  outcome: ClaimOutcome,
  reading: ExpectReading,
  waitedMs: number,
): CommandEnvelope {
  const { claim, wanted, deadlineMs } = plan;
  const held: boolean = 'held' in outcome && outcome.held && reading.got !== null;
  const refusal: string | undefined = 'refusal' in outcome ? outcome.refusal : reading.refusal;
  const verdict: ExpectVerdict = {
    claim,
    held,
    wanted,
    got: reading.got,
    ...(refusal !== undefined ? { refusal } : {}),
    waitedMs,
  };
  const model = { kind: EXPECT_MODEL_KIND, data: verdict };

  if (held) {
    const took: string = deadlineMs > 0 ? chalk.gray(` (${Math.round(waitedMs / 1000)}s)`) : '';
    return envelope_ok(`${chalk.green('✓')} ${claim}${took}\n`, model);
  }

  exitCode_set(1);
  const lines: string[] = [
    chalk.red(`✗ ${claim}`),
    `    wanted  ${wanted}`,
    `    got     ${reading.got ?? '—'}`,
  ];
  if (refusal !== undefined) lines.push(`    because ${refusal}`);
  if (deadlineMs > 0) lines.push(chalk.gray(`    waited  ${Math.round(waitedMs / 1000)}s of ${Math.round(deadlineMs / 1000)}s`));
  return envelope_error('', undefined, `${lines.join('\n')}\n`, );
}

/**
 * Enables foreground cancellation when a positive `--within` deadline is active.
 *
 * @param deadlineMs - The deadline in milliseconds.
 * @returns The active abort signal, or undefined when not waiting.
 */
function cancellationSignal_take(deadlineMs: number): AbortSignal | undefined {
  if (deadlineMs <= 0) return undefined;
  commandCancellation_enable();
  return commandCancellation_signalGet();
}

/**
 * Builds the subject read request for a single poll iteration.
 *
 * @param target - Optional target operand from the plan.
 * @param property - Subject property to read.
 * @param words - Subject words from the plan.
 * @param matching - Optional `--matching` filter captured before the loop.
 * @param deep - Whether `--deep` is set on the claim.
 * @returns A fresh read request payload for `answering.read`.
 */
function readRequest_build(
  target: string | undefined,
  property: string,
  words: string[],
  matching: string | undefined,
  deep: boolean,
): Parameters<ExpectPlan['answering']['read']>[0] {
  return {
    ...(target !== undefined ? { target } : {}),
    property,
    words,
    ...(matching !== undefined ? { matching } : {}),
    deep,
  };
}

/**
 * Checks a claim, asking again until it holds or `--within` runs out.
 *
 * @param asked - The claim as the line made it.
 * @returns An ok envelope when the claim holds, an error envelope when it does not.
 */
async function expect_run(asked: ExpectClaim): Promise<CommandEnvelope> {
  const plan: ExpectPlan | CommandEnvelope = expectClaim_read(asked, expectSubjects_get());
  if ('status' in plan) return plan;
  const { target, property, words, predicate, wanted, deadlineMs, answering } = plan;
  const matching: string | undefined = asked.matching;
  const started: number = Date.now();
  const signal: AbortSignal | undefined = cancellationSignal_take(deadlineMs);

  let reading: ExpectReading = { got: null };
  let outcome: ClaimOutcome = { held: false };

  for (;;) {
    reading = await answering.read(readRequest_build(target, property, words, matching, asked.deep));
    if (reading.got !== null) {
      outcome = claim_holds(reading.got, predicate, wanted);
      if ('refusal' in outcome || outcome.held) break;
    }
    const elapsed: number = Date.now() - started;
    if (elapsed >= deadlineMs) break;
    const slept: boolean = await pause_take(Math.min(RECHECK_MS, deadlineMs - elapsed), signal);
    if (!slept) break;
  }

  return expectVerdict_answer(plan, outcome, reading, Date.now() - started);
}
