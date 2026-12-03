/**
 * @file The lint ratchet: each workspace's ESLint findings, rule by rule,
 * may only fall.
 *
 * The rules are the TypeScript style guide's (`eslint.config.mjs`, the
 * guide's own file with its `files` pointed at this tree). The tree was
 * written before they were enforced, so a first run finds many; this does
 * not ask for them to be cleared. It counts what ESLint finds in each
 * workspace's sources (`packages/<name>/src`, `apps/<name>/src`) per rule
 * and compares each count with its committed ceiling in
 * `scripts/eslint-baseline.json`:
 *
 * - a count above its ceiling fails, and the findings of that rule in
 *   that workspace are printed (a rule or workspace with no ceiling has
 *   a ceiling of zero);
 * - a count below its ceiling fails too, asking for the ceiling to be
 *   lowered in the same change (`--lower` does exactly that, and raises
 *   nothing), so an improvement cannot be spent later;
 * - a file ESLint cannot read fails; a workspace whose sources yield no
 *   file to ESLint fails, so a pattern that stops matching is not taken
 *   for a clean tree;
 * - the ceilings themselves cannot rise: they are compared with the same
 *   file as it stood at the change's base (`scripts/lib/ratchetBase.mjs`
 *   says which commit that is), and one higher here than there fails.
 *   There is nothing to compare in one case only, the base's tree having
 *   no baseline file. A base that cannot be found fails.
 *
 * That last rule holds in every mode, since each of them judges or writes
 * ceilings. Run via `npm run lint`. `--only <workspace>` lints one
 * workspace and judges only it, its ceilings against the base's among the
 * rest. `--lower` lowers ceilings to what was found, writes nothing if the
 * tree does not pass, and writes no ceiling above the base's.
 * `--bootstrap` writes a first baseline only where there has never been
 * one: none in the working tree and none at the base. A baseline is
 * written whole or not at all. `--root <folder>` lints another tree.
 *
 * When a rule rises, every finding of that rule in that workspace is
 * printed, by file and line, none left out: those whose span (a finding's
 * first line to its last) holds a line the change added or changed first,
 * since the new one is likeliest there, then the rest, since a change can
 * make a finding on a line nobody touched.
 *
 * `--config <file>` lints with another ESLint config than
 * `eslint.config.mjs`, and `--baseline <file>` holds the findings to
 * another baseline than `scripts/eslint-baseline.json` (both from the
 * root). The modularity checks run this way (`npm run lint:modularity`):
 * `eslint.modularity.config.mjs`, `scripts/modularity-baseline.json`.
 * `--sites` prints every finding on every run, pass or fail, per
 * workspace and largest first (by the size a message gives in
 * parentheses), those touched by the change first: so a function that
 * grew, or a new one in place of one taken out, shows while the count
 * stays where it was. `--extensions <list>` names the extensions of the
 * sources linted (`ts` unless named; the modularity checks take `ts,mts,cts`).
 * The shape checks run the same way (`npm run lint:shape`):
 * `eslint.shape.config.mjs`, `scripts/shape-baseline.json`.
 *
 * `--moved-from <file>:<rule,...>` names rules whose ceilings this
 * baseline took over from another (the shape checks' `complexity` and
 * `max-depth`, from `scripts/eslint-baseline.json`). While the base has no
 * baseline of this name, so that there is nothing of its own to compare,
 * those rules' ceilings here (or, under `--bootstrap`, the counts about to
 * be written) are compared with that other file as it stood at the base,
 * a rule or workspace not written down there being zero: moving a ceiling
 * never raises it. Once the base has this baseline the flag changes
 * nothing.
 * A config that allows no inline comment (`noInlineConfig`, as the
 * modularity config does) has ESLint say of each that it had no effect;
 * that is meant, and is neither a finding nor a fault.
 * `--concurrency <n|off|auto>` is ESLint's
 * (default `auto`): the modularity checks need no type information and
 * run quickest with `off`.
 *
 * One run at a time writes the baseline: `--lower` and `--bootstrap`
 * claim it before they read it, and a run that finds it claimed writes
 * nothing and says so. A claim is never taken over: one left by a run
 * that was killed is a person's to remove.
 *
 * @module
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { base_resolve, fileAtCommit_read } from './lib/ratchetBase.mjs';
import { baseline_read, baseline_write, ceilings_lower, ceilings_pick, ceilings_risen, counts_judge, DIRECTIVE_RULE } from './lib/eslintCounts.mjs';
import { baseline_put, changed_read, span_touched, writer_claim } from './lib/ratchetWrite.mjs';

const args = process.argv.slice(2);
/** Takes a flag out of the arguments. */
function flag_take(name) {
  const at = args.indexOf(name);
  if (at === -1) return false;
  args.splice(at, 1);
  return true;
}
/** Takes an option and its value out of the arguments. */
function option_take(name) {
  const at = args.indexOf(name);
  if (at === -1) return undefined;
  return args.splice(at, 2)[1];
}
const root = resolve(option_take('--root') ?? fileURLToPath(new URL('..', import.meta.url)));
const only = option_take('--only');
const bootstrap = flag_take('--bootstrap');
const lower = flag_take('--lower');
const sites = flag_take('--sites');
const configFile = option_take('--config');
/** Rules whose ceilings moved here from another baseline (`--moved-from <file>:<rule,...>`); null when none did. */
const movedGiven = option_take('--moved-from');
const moved = movedGiven === undefined ? null : { file: movedGiven.split(':')[0], rules: (movedGiven.split(':')[1] ?? '').split(',').filter((rule) => rule !== '') };
/** The extensions of the sources linted, `ts` unless named (`--extensions ts,mts,cts`). */
const extensions = (option_take('--extensions') ?? 'ts').split(',').filter((extension) => extension !== '');
/** ESLint's `concurrency`: a number, `off` or `auto` (the default); a config without type information runs best with `off`. */
const concurrencyGiven = option_take('--concurrency') ?? 'auto';
const concurrency = /^[0-9]+$/.test(concurrencyGiven) ? Number(concurrencyGiven) : concurrencyGiven;
/** The baseline file, from the repository's root. */
const BASELINE_FILE = option_take('--baseline') ?? 'scripts/eslint-baseline.json';
const baselinePath = join(root, BASELINE_FILE);
/** The command that lowers this baseline's ceilings, for the words. */
const LOWER_COMMAND = configFile === undefined && BASELINE_FILE === 'scripts/eslint-baseline.json'
  ? 'npm run lint -- --lower'
  : `node scripts/eslint-ratchet.mjs${configFile === undefined ? '' : ` --config ${configFile}`} --baseline ${BASELINE_FILE} --lower`;

/**
 * The workspaces with sources: every folder under `packages/` and `apps/` that has a `src`.
 *
 * @returns {string[]} Their folders, from the root, in order.
 */
function workspaces_list() {
  const found = [];
  for (const group of ['packages', 'apps']) {
    if (!existsSync(join(root, group))) continue;
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(root, group, entry.name, 'src'))) found.push(`${group}/${entry.name}`);
    }
  }
  return found.sort();
}

const started = Date.now();
const workspaces = workspaces_list().filter((workspace) => only === undefined || workspace === only);
const faults = [];
if (moved !== null && (moved.file === '' || moved.rules.length === 0 || movedGiven.split(':').length !== 2)) faults.push(`--moved-from ${movedGiven}: give the file and the rules that moved, as <file>:<rule,...>`);
if (workspaces.length === 0) faults.push(only === undefined ? `no workspace with a src folder under ${root}: nothing was linted` : `no workspace ${only} with a src folder`);

const eslint = new ESLint({ cwd: root, concurrency, errorOnUnmatchedPattern: false, ...(configFile === undefined ? {} : { overrideConfigFile: join(root, configFile) }) });
/** Counts per workspace and rule. */
const counts = {};
/** Findings per workspace and rule: the file (from the root), the first and last line, the column and the message's first line. */
const findings = {};
let files = 0;
for (const workspace of workspaces) {
  const results = await eslint.lintFiles(extensions.map((extension) => `${workspace}/src/**/*.${extension}`));
  // A workspace whose sources gave ESLint nothing has not been checked.
  if (results.length === 0) faults.push(`${workspace}: its sources yielded no file to ESLint: the workspace was not linted`);
  files += results.length;
  for (const result of results) {
    const file = relative(root, result.filePath);
    for (const message of result.messages) {
      if (message.fatal === true) {
        faults.push(`${file}:${message.line ?? 0}: ESLint could not read it: ${message.message}`);
        continue;
      }
      // A config that allows no inline comment says of each one that it had no effect: so it is meant.
      if (message.ruleId === null && /has no effect because you have 'noInlineConfig' setting/.test(message.message)) continue;
      // A message with no rule is a comment that disables a rule nothing broke; with the config's own
      // warning about a file it does not cover it is a fault of the patterns, said as one.
      if (message.ruleId === null && !/disable directive/i.test(message.message)) {
        faults.push(`${file}: ${message.message}`);
        continue;
      }
      const rule = message.ruleId ?? DIRECTIVE_RULE;
      counts[workspace] ??= {};
      counts[workspace][rule] = (counts[workspace][rule] ?? 0) + 1;
      ((findings[workspace] ??= {})[rule] ??= []).push({ file, line: message.line, endLine: message.endLine ?? message.line, column: message.column, message: message.message.split('\n')[0] });
    }
  }
}
const total = Object.values(counts).reduce((sum, rules) => sum + Object.values(rules).reduce((inner, count) => inner + count, 0), 0);
const seconds = Math.round((Date.now() - started) / 1000);

// ---- The base: the commit this change starts from, and the ceilings as they stood there. Found before
// anything is judged or written, and needed in every mode: a ceiling may be written here only if it is no
// higher than the base's, and a first baseline only where the base had none.
/** The base commit; null when it could not be resolved (a fault, already said). */
let base = null;
/** The ceilings at the base; null when the base's tree has no baseline file (the one case with nothing to compare). */
let atBase = null;
try {
  base = base_resolve(process.env, root);
  const text = fileAtCommit_read(base.sha, BASELINE_FILE, root);
  if (text !== null) atBase = baseline_read(text, `${BASELINE_FILE} at the base (${base.sha.slice(0, 8)})`);
} catch (error) {
  base = null;
  faults.push(`the ceilings could not be compared with the base's: ${error.message}`);
}
const baseSaid = base === null ? '' : ` (base: ${base.how}, ${base.sha.slice(0, 8)})`;
/**
 * The moved rules' ceilings in the file they moved from, as it stood at the base; null when there is nothing to
 * hold them to that way: no rule moved, the base is not known (a fault, already said), or the base has this
 * baseline, against which every ceiling is held already.
 */
let movedAtBase = null;
if (moved !== null && moved.rules.length > 0 && base !== null && atBase === null) {
  try {
    const text = fileAtCommit_read(base.sha, moved.file, root);
    movedAtBase = text === null ? {} : ceilings_pick(baseline_read(text, `${moved.file} at the base (${base.sha.slice(0, 8)})`), moved.rules);
  } catch (error) {
    faults.push(`the moved ceilings could not be compared with ${moved.file} at the base: ${error.message}`);
  }
}
/**
 * The moved rules' ceilings (or counts) that stand higher than they stood, at the base, in the file they moved from.
 *
 * @param {Record<string, Record<string, number>>} ceilings - The ceilings, or the counts about to be written.
 * @returns {string[]} One line per ceiling that rose in moving.
 */
const movedRisen_list = (ceilings) => movedAtBase === null ? [] : ceilings_risen(ceilings_pick(ceilings, moved.rules), movedAtBase, `in ${moved.file} at the base, where it stood until it moved to ${BASELINE_FILE}`).map((line) => `${line}${baseSaid}`);

// A mode that writes claims the baseline before it reads it: what it merges into is then what it writes over.
if (bootstrap || lower) {
  const refused = writer_claim(baselinePath, BASELINE_FILE);
  if (refused !== null) {
    console.error(`eslint-ratchet: ${refused}`);
    process.exit(1);
  }
}

if (bootstrap) {
  // A first baseline is written where there has never been one: not in the working tree, and not at the
  // base. A baseline that was deleted is not a reason to count afresh.
  const refusals = [];
  if (only !== undefined) refusals.push('a baseline is of every workspace, not one');
  if (existsSync(baselinePath)) refusals.push(`${BASELINE_FILE} exists: a baseline is written once; after that it only falls (--lower)`);
  if (atBase !== null) refusals.push(`the base has a ${BASELINE_FILE}${baseSaid}: there are ceilings already; restore that file and lower it`);
  refusals.push(...movedRisen_list(counts), ...faults);
  if (refusals.length > 0) {
    console.error(`eslint-ratchet: no baseline written: ${refusals.join('; ')}`);
    process.exit(1);
  }
  baseline_put(baselinePath, baseline_write(counts));
  console.log(`eslint-ratchet: wrote ${BASELINE_FILE}: ${total} findings over ${workspaces.length} workspaces (${files} files, ${seconds} s).`);
  process.exit(0);
}

let ceilings = {};
if (!existsSync(baselinePath)) {
  faults.push(`${BASELINE_FILE} does not exist: there are no ceilings to hold the tree to (--bootstrap writes the first)`);
} else {
  try {
    ceilings = baseline_read(readFileSync(baselinePath, 'utf8'), BASELINE_FILE);
  } catch (error) {
    faults.push(error.message);
  }
}
// One workspace asked for: only its ceilings are judged, against its counts and against the base's.
const judgedCeilings = only === undefined ? ceilings : (ceilings[only] === undefined ? {} : { [only]: ceilings[only] });
const { risen, fallen } = counts_judge(counts, judgedCeilings);
// The committed ceilings against the base's, in every mode: one higher here than there is a fault.
if (atBase !== null) faults.push(...ceilings_risen(judgedCeilings, atBase).map((line) => `${line}${baseSaid}`));
// Ceilings that moved here from another baseline, while this one is new: none above where it stood there.
faults.push(...movedRisen_list(judgedCeilings));

if (lower) {
  if (faults.length > 0 || risen.length > 0) {
    console.error('eslint-ratchet: nothing lowered: the tree does not pass as it is (run without --lower to see why).');
    process.exit(1);
  }
  let next;
  if (only === undefined) {
    next = ceilings_lower(counts, ceilings);
  } else {
    // One workspace: its ceilings are replaced by what lowering leaves of them, which is nothing at all
    // when its last finding is gone; every other workspace's stay as they were.
    const loweredOnly = ceilings_lower(counts, judgedCeilings)[only];
    next = { ...ceilings };
    if (loweredOnly === undefined) delete next[only]; else next[only] = loweredOnly;
  }
  // What is about to be written is held to the base as well: lowering never puts a ceiling above the base's.
  const written = only === undefined ? next : (next[only] === undefined ? {} : { [only]: next[only] });
  const over = atBase === null ? movedRisen_list(written) : ceilings_risen(written, atBase);
  if (over.length > 0) {
    console.error(`eslint-ratchet: nothing lowered: ${over.join('; ')}${baseSaid}`);
    process.exit(1);
  }
  baseline_put(baselinePath, baseline_write(next));
  console.log(`eslint-ratchet: lowered ${fallen.length} ceiling(s) in ${BASELINE_FILE}; none raised.`);
  process.exit(0);
}

const changed = risen.length === 0 && !sites ? null : changed_read(base, root);
/** Whether a finding's span holds a line this change added or changed. */
const finding_touched = (finding) => span_touched(changed, finding.file, finding.line, finding.endLine);
for (const one of risen) {
  const found = findings[one.workspace]?.[one.rule] ?? [];
  // A finding on a line this change added or changed is the likeliest new one, and comes first. It is not
  // the only place a new one can be (a type changed here can make a finding on a line nobody touched), so
  // every finding of the rule in the workspace is printed, none left out: the new one is in the list.
  const onChanged = [];
  const others = [];
  for (const finding of found) {
    if (finding_touched(finding)) onChanged.push(finding);
    else others.push(finding);
  }
  const list = (some) => some.map((finding) => `      ${finding.file}:${finding.line}:${finding.column} ${finding.message}`).join('\n');
  const parts = [];
  if (onChanged.length > 0) parts.push(`On lines this change added or changed (${onChanged.length}):\n${list(onChanged)}`);
  if (others.length > 0) parts.push(`${onChanged.length > 0 ? 'The rest' : changed === null ? 'The base is not known, so none can be put first. All' : 'None is on a line this change added or changed. All'} of that rule's findings there (${others.length}):\n${list(others)}`);
  faults.push(`${one.workspace}: ${one.count} findings of ${one.rule}, its ceiling is ${one.ceiling}. ${parts.join('\n    ')}`);
}
for (const one of fallen) {
  faults.push(`${one.workspace}: ${one.rule} fell to ${one.count} (ceiling ${one.ceiling}) — good. Lower it in ${BASELINE_FILE} as part of this change (${LOWER_COMMAND}), so the improvement locks in.`);
}

if (sites) {
  // Every finding, pass or fail: a grown function, or a new one in place of one taken out, leaves the count
  // where it was, and shows here, among those touched by the change, with its size.
  /**
   * The size a message gives: in parentheses (`has too many lines (123)`, `nested too deeply (5)`), or as a
   * complexity (`has a complexity of 22`, `Cognitive Complexity from 31 to`); zero when it gives none.
   */
  const size_read = (finding) => Number(/\((\d+)\)|complexity of (\d+)|Complexity from (\d+) to/.exec(finding.message)?.slice(1).find((size) => size !== undefined) ?? 0);
  const list = (some) => some.map((finding) => `      ${finding.file}:${finding.line}-${finding.endLine} ${finding.message}`);
  const out = [];
  for (const workspace of Object.keys(findings).sort()) {
    const all = Object.values(findings[workspace]).flat().sort((one, other) => size_read(other) - size_read(one) || one.file.localeCompare(other.file) || one.line - other.line);
    const touched = all.filter(finding_touched);
    const rest = all.filter((finding) => !finding_touched(finding));
    out.push(`  ${workspace} (${all.length}):`);
    if (touched.length > 0) out.push(`    touched by this change (${touched.length}):`, ...list(touched));
    if (rest.length > 0) out.push(`    ${touched.length > 0 ? 'the rest' : changed === null ? 'the base is not known, so none can be put first; all' : 'none touched by this change; all'} (${rest.length}):`, ...list(rest));
  }
  console.log(out.length === 0 ? 'eslint-ratchet: no finding anywhere.' : `eslint-ratchet: every finding, per workspace, largest first:\n${out.join('\n')}`);
}

if (faults.length > 0) {
  console.error(`eslint-ratchet: ${faults.length} fault(s) (${files} files, ${seconds} s):`);
  for (const fault of faults) console.error(`  ${fault}`);
  // The status is set and the process left to end by itself: an exit called here can end it before a long
  // report has gone down a pipe, and the end of the report is where the last finding is.
  process.exitCode = 1;
} else {
  console.log(`eslint-ratchet: ${total} findings over ${workspaces.length} workspace(s) (${files} files, ${seconds} s), each rule in each workspace at its ceiling.`);
}
