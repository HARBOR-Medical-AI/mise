/**
 * @file The lint ratchet, held to cases of its judging and to a small tree
 * it is run over.
 *
 * - The judging (`scripts/lib/eslintCounts.mjs`): counts against ceilings
 *   both ways, ceilings against the base's, lowering that raises nothing,
 *   and a baseline that is not counts refused.
 * - The ratchet itself, run as CI runs it, over a tree made here with the
 *   repository's own `eslint.config.mjs`: a first baseline; at its
 *   ceilings it passes; a violation put in on purpose fails, naming the
 *   rule, the file and the line; a violation taken out fails until the
 *   ceiling is lowered, and `--lower` lowers it and raises nothing; a
 *   file ESLint cannot read fails; a workspace whose sources give ESLint
 *   no file fails; no baseline fails; a second `--bootstrap` is refused;
 *   and a ceiling raised beside its count fails against the base.
 * - The modularity checks, run as `npm run lint:modularity` runs them
 *   (another config, another baseline, every finding listed), over a
 *   second tree: blank lines and comments are not counted; a first
 *   baseline of their own; every over-limit function and file listed with
 *   its size on a pass; a function grown, and one put in place of one
 *   taken out, both at a flat count, listed as touched by the change; a
 *   function that grew past the limit from inside, its first line not
 *   touched, put first when the rule rises; a raised ceiling refused
 *   against the base; a fall that names the command that lowers it; no
 *   offender hidden by a comment that turns a rule off, by being an IIFE,
 *   or by being in `.mts` or `.cts`; and the style guide's run, beside it,
 *   writing nothing of theirs.
 * - The shape checks, run as `npm run lint:shape` runs them, over a third
 *   tree: the rules that moved there (`--moved-from`) held, while the base
 *   has no shape baseline, to the style guide's baseline as it stood at
 *   the base (a rule or workspace not written down there at zero), so a
 *   moved ceiling raised in moving fails, as does a first baseline that
 *   would write one; the new rule is not compared; once the base has the
 *   shape baseline the old file is not read; every finding listed largest
 *   first by its score; no offender hidden by a disabling comment, by
 *   being in `.mts`, or by being written inside another function.
 *
 * Run via `npm run test:lint`. What it makes is under one folder per run
 * in the runner's temporary folder (`RUNNER_TEMP`) or the system's, named
 * in its last line, and is left there: this test deletes nothing.
 *
 * @module
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseline_read, baseline_write, ceilings_lower, ceilings_pick, ceilings_risen, counts_judge } from './lib/eslintCounts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
let failed = 0;

/** Says how one expectation went. */
function expect_that(what, ok, detail = '') {
  if (ok) return;
  failed++;
  console.log(`FAIL  ${what}${detail === '' ? '' : `: ${String(detail).slice(0, 700)}`}`);
}

/** Writes a file, making its folders. */
function file_put(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Whether a call throws, and with what words. */
function thrown_read(act) {
  try { act(); return null; } catch (error) { return String(error.message); }
}

// ---- The judging.
const judged = counts_judge(
  { 'packages/a': { 'no-empty': 3, 'new-rule': 1 }, 'apps/new': { complexity: 2 } },
  { 'packages/a': { 'no-empty': 2, 'gone-rule': 4 }, 'packages/b': { 'max-depth': 1 } },
);
expect_that('a count above its ceiling, a rule with no ceiling and a workspace with none all rise', JSON.stringify(judged.risen.map((one) => `${one.workspace} ${one.rule} ${one.count}>${one.ceiling}`)) === JSON.stringify(['apps/new complexity 2>0', 'packages/a new-rule 1>0', 'packages/a no-empty 3>2']), JSON.stringify(judged.risen));
expect_that('a rule and a workspace no longer found fall', JSON.stringify(judged.fallen.map((one) => `${one.workspace} ${one.rule} ${one.count}<${one.ceiling}`)) === JSON.stringify(['packages/a gone-rule 0<4', 'packages/b max-depth 0<1']), JSON.stringify(judged.fallen));
const level = counts_judge({ 'packages/a': { 'no-empty': 2 } }, { 'packages/a': { 'no-empty': 2 } });
expect_that('counts at their ceilings neither rise nor fall', level.risen.length === 0 && level.fallen.length === 0);
expect_that('a ceiling raised, and one for a rule the base did not have, rose', ceilings_risen({ 'packages/a': { 'no-empty': 3, fresh: 1 } }, { 'packages/a': { 'no-empty': 2 } }).length === 2);
expect_that('a rise is said with where the ceiling stood', ceilings_risen({ 'packages/a': { complexity: 2 } }, {}, 'in old.json at the base')[0] === 'packages/a: the ceiling of complexity is 2 here and was 0 in old.json at the base; a ceiling only falls');
expect_that('picking rules keeps only those, and drops a workspace left with none', JSON.stringify(ceilings_pick({ 'packages/a': { complexity: 2, 'no-empty': 1 }, 'packages/b': { 'no-empty': 4 }, 'apps/c': { 'max-depth': 1 } }, ['complexity', 'max-depth'])) === JSON.stringify({ 'apps/c': { 'max-depth': 1 }, 'packages/a': { complexity: 2 } }));
expect_that('ceilings equal or lower than the base\'s did not rise', ceilings_risen({ 'packages/a': { 'no-empty': 1 } }, { 'packages/a': { 'no-empty': 2, other: 5 } }).length === 0);
expect_that('lowering takes the lower of count and ceiling, drops what reached zero, and adds nothing',
  JSON.stringify(ceilings_lower({ 'packages/a': { 'no-empty': 1, risen: 9, unlisted: 4 } }, { 'packages/a': { 'no-empty': 2, risen: 3, gone: 5 } })) === JSON.stringify({ 'packages/a': { 'no-empty': 1, risen: 3 } }));
expect_that('a baseline is written with workspaces and rules in order, zeros left out', baseline_write({ b: { z: 1, a: 2, none: 0 }, a: { r: 1 }, empty: { none: 0 } }) === '{\n  "a": {\n    "r": 1\n  },\n  "b": {\n    "a": 2,\n    "z": 1\n  }\n}\n');
for (const [what, text, words] of [
  ['a ceiling written as text', '{"packages/a":{"no-empty":"2"}}', 'is "2"'],
  ['a ceiling of zero', '{"packages/a":{"no-empty":0}}', 'is 0'],
  ['a negative ceiling', '{"packages/a":{"no-empty":-1}}', 'is -1'],
  ['a ceiling with a fraction', '{"packages/a":{"no-empty":1.5}}', 'is 1.5'],
  ['a workspace that is a number', '{"packages/a":3}', 'is not a map of rules'],
  ['a baseline that is a list', '[]', 'is not a map of workspaces'],
  ['a baseline that is not JSON', '{', 'is not JSON'],
]) {
  expect_that(`${what} is refused`, (thrown_read(() => baseline_read(text, 'x')) ?? '').includes(words), thrown_read(() => baseline_read(text, 'x')));
}

// ---- The ratchet over a tree made here.
const run = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'lint-ratchet-test-'));
const tree = join(run, 'tree');
mkdirSync(join(tree, 'scripts', 'lib'), { recursive: true });
for (const file of ['eslint-ratchet.mjs', 'lib/eslintCounts.mjs', 'lib/ratchetBase.mjs', 'lib/ratchetWrite.mjs']) copyFileSync(join(here, file), join(tree, 'scripts', file));
copyFileSync(join(repo, 'eslint.config.mjs'), join(tree, 'eslint.config.mjs'));
// The repository's own installed tools, so ESLint, its plugins and TypeScript are the ones the repository uses.
symlinkSync(join(repo, 'node_modules'), join(tree, 'node_modules'), 'dir');
file_put(join(tree, 'package.json'), JSON.stringify({ name: 'lint-ratchet-test-tree', private: true, type: 'module', scripts: { lint: JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts.lint } }));
file_put(join(tree, '.gitignore'), 'node_modules\n');
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', noEmit: true }, include: ['src'] });
file_put(join(tree, 'packages/alpha/tsconfig.json'), TSCONFIG);
file_put(join(tree, 'apps/beta/tsconfig.json'), TSCONFIG);
/** A source file with a known set of findings: an empty block among them. */
const SOURCE = 'export function tally(values: number[]): number {\n  let sum: number = 0;\n  for (const value of values) { sum += value; }\n  try { sum += 1; } catch { }\n  return sum;\n}\n';
file_put(join(tree, 'packages/alpha/src/tally.ts'), SOURCE);
file_put(join(tree, 'apps/beta/src/tally.ts'), SOURCE);

const git = (...args) => execFileSync('git', args, { cwd: tree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
git('init', '-q', '-b', 'main');
for (const [key, value] of [['user.email', 'ratchet@example.invalid'], ['user.name', 'ratchet'], ['commit.gpgsign', 'false']]) git('config', key, value);
const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD'); };
const noBaseline = commit('a tree with no baseline');

/** Runs the ratchet in the tree, as `npm run lint` does, with a base named. */
function ratchet_run(base, ...flags) {
  const ran = spawnSync('npm', ['run', '-s', 'lint', '--', ...flags], { cwd: tree, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, RATCHET_BASE: base } });
  return { status: ran.status, said: `${ran.stdout}${ran.stderr}` };
}
const BASELINE = join(tree, 'scripts/eslint-baseline.json');

const none = ratchet_run(noBaseline);
expect_that('with no baseline the ratchet fails, saying so', none.status === 1 && none.said.includes('does not exist: there are no ceilings'), none.said);
const first = ratchet_run(noBaseline, '--bootstrap');
expect_that('--bootstrap writes the first baseline', first.status === 0 && first.said.includes('wrote scripts/eslint-baseline.json'), first.said);
const written = JSON.parse(readFileSync(BASELINE, 'utf8'));
expect_that('the baseline counts the empty block in each workspace', written['packages/alpha']?.['no-empty'] === 1 && written['apps/beta']?.['no-empty'] === 1, JSON.stringify(written));
const again = ratchet_run(noBaseline, '--bootstrap');
expect_that('a second --bootstrap is refused', again.status === 1 && again.said.includes('a baseline is written once'), again.said);
const atCeilings = ratchet_run(noBaseline);
expect_that('at its ceilings the tree passes (and against a base with no baseline file there is nothing to compare)', atCeilings.status === 0 && atCeilings.said.includes('each rule in each workspace at its ceiling'), atCeilings.said);
const withBaseline = commit('the first baseline');

// A violation put in on purpose.
file_put(join(tree, 'apps/beta/src/tally.ts'), `${SOURCE}export function second(): void {\n  try { tally([]); } catch { }\n}\n`);
const planted = ratchet_run(withBaseline);
expect_that('a violation put in on purpose fails, naming the rule, the workspace, the file and the line',
  planted.status === 1 && planted.said.includes('apps/beta: 2 findings of no-empty, its ceiling is 1') && planted.said.includes('apps/beta/src/tally.ts:8:'), planted.said);
// The ceiling raised beside it: the tree is at its ceilings again, and the base says no.
const pristine = readFileSync(BASELINE, 'utf8');
// Every count the planted function added is taken into the baseline by hand, as someone hiding it would.
const hidden = spawnSync(process.execPath, ['-e', `
  import('${join(tree, 'scripts/lib/eslintCounts.mjs')}').then(async ({ baseline_write }) => {
    const { ESLint } = await import('eslint');
    const eslint = new ESLint({ cwd: ${JSON.stringify(tree)} });
    const counts = {};
    for (const workspace of ['packages/alpha', 'apps/beta']) for (const result of await eslint.lintFiles([workspace + '/src/**/*.ts'])) for (const message of result.messages) { (counts[workspace] ??= {})[message.ruleId] = (counts[workspace][message.ruleId] ?? 0) + 1; }
    process.stdout.write(baseline_write(counts));
  });`], { cwd: tree, encoding: 'utf8' });
writeFileSync(BASELINE, hidden.stdout);
const raised = ratchet_run(withBaseline);
expect_that('a ceiling raised beside its count fails against the base', raised.status === 1 && raised.said.includes('apps/beta: the ceiling of no-empty is 2 here and was 1 at the base'), raised.said);
const unnamed = spawnSync('npm', ['run', '-s', 'lint'], { cwd: tree, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_EVENT_NAME: 'push', RATCHET_BEFORE: '0'.repeat(40) } });
expect_that('a base that cannot be named fails the ratchet', unnamed.status === 1 && `${unnamed.stdout}${unnamed.stderr}`.includes('could not be compared'), `${unnamed.stdout}${unnamed.stderr}`);
// The same, asked of one workspace alone, and then with --lower: the base rule holds in every mode, and a
// refusal leaves the baseline as it was.
const raisedBaseline = readFileSync(BASELINE, 'utf8');
const raisedOnly = ratchet_run(withBaseline, '--only', 'apps/beta');
expect_that('a count and ceiling raised together fail under --only too', raisedOnly.status === 1 && raisedOnly.said.includes('apps/beta: the ceiling of no-empty is 2 here and was 1 at the base'), raisedOnly.said);
for (const flags of [['--lower'], ['--only', 'apps/beta', '--lower']]) {
  const raisedLower = ratchet_run(withBaseline, ...flags);
  expect_that(`a count and ceiling raised together: ${flags.join(' ')} lowers nothing and leaves the baseline as it was`, raisedLower.status === 1 && raisedLower.said.includes('nothing lowered') && readFileSync(BASELINE, 'utf8') === raisedBaseline, raisedLower.said);
}
writeFileSync(BASELINE, pristine);
file_put(join(tree, 'apps/beta/src/tally.ts'), SOURCE);

// A baseline is written for the first time only where there has never been one. Deleted from the working
// tree while the base has it, or with a base that cannot be found: no --bootstrap.
renameSync(BASELINE, `${BASELINE}.aside`);
const reboot = ratchet_run(withBaseline, '--bootstrap');
expect_that('--bootstrap is refused when the base has a baseline, and writes nothing', reboot.status === 1 && reboot.said.includes('the base has a scripts/eslint-baseline.json') && !existsSync(BASELINE), reboot.said);
const lostBase = spawnSync('npm', ['run', '-s', 'lint', '--', '--bootstrap'], { cwd: tree, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, RATCHET_BASE: 'no-such-ref' } });
expect_that('--bootstrap is refused when the base cannot be found, and writes nothing', lostBase.status === 1 && `${lostBase.stdout}${lostBase.stderr}`.includes('could not be compared') && !existsSync(BASELINE), `${lostBase.stdout}${lostBase.stderr}`);
renameSync(`${BASELINE}.aside`, BASELINE);
const lostBaseLower = spawnSync('npm', ['run', '-s', 'lint', '--', '--lower'], { cwd: tree, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, RATCHET_BASE: 'no-such-ref' } });
expect_that('--lower with a base that cannot be found lowers nothing', lostBaseLower.status === 1 && readFileSync(BASELINE, 'utf8') === pristine, `${lostBaseLower.stdout}${lostBaseLower.stderr}`);

// A new finding at the end of a file that already has many of the same rule: it is shown, by its line.
const NOISY = `${SOURCE}${Array.from({ length: 20 }, (_unused, at) => `export function noisy${at}(): void {\n  try { tally([]); } catch { }\n}\n`).join('')}`;
file_put(join(tree, 'apps/beta/src/tally.ts'), NOISY);
const noisyCounts = spawnSync(process.execPath, ['--input-type=module', '-e', `
  import { ESLint } from 'eslint';
  import { baseline_write } from ${JSON.stringify(join(tree, 'scripts/lib/eslintCounts.mjs'))};
  const eslint = new ESLint({ cwd: ${JSON.stringify(tree)} });
  const counts = {};
  for (const workspace of ['packages/alpha', 'apps/beta']) for (const result of await eslint.lintFiles([workspace + '/src/**/*.ts'])) for (const message of result.messages) { (counts[workspace] ??= {})[message.ruleId] = (counts[workspace][message.ruleId] ?? 0) + 1; }
  process.stdout.write(baseline_write(counts));`], { cwd: tree, encoding: 'utf8' });
writeFileSync(BASELINE, noisyCounts.stdout);
const noisyBase = commit('a file with twenty-one empty blocks, and its ceilings');
const lastLine = NOISY.split('\n').length + 1;
file_put(join(tree, 'apps/beta/src/tally.ts'), `${NOISY}export function latest(): void {\n  try { tally([]); } catch { }\n}\n`);
const buried = ratchet_run(noisyBase);
const emptyBlocks = buried.said.split('\n').filter((line) => line.includes('apps/beta/src/tally.ts:') && line.includes('Empty block statement'));
expect_that('a new finding after twenty existing ones of its rule is put first, by its line',
  buried.status === 1 && buried.said.includes('apps/beta: 22 findings of no-empty, its ceiling is 21. On lines this change added or changed (1):') && emptyBlocks[0]?.includes(`apps/beta/src/tally.ts:${lastLine}:`),
  buried.said);
// And every finding of the rule is listed, none cut off: a new one need not be on a changed line (a type that
// moved elsewhere can make one), so the twenty-one on lines nobody touched are all there, the last included.
expect_that('every finding of a rising rule is listed, those on unchanged lines past the fifteenth included',
  emptyBlocks.length === 22 && buried.said.includes("The rest of that rule's findings there (21):") && emptyBlocks.some((line) => line.includes(`apps/beta/src/tally.ts:${lastLine - 3}:`)) && !buried.said.includes('more'),
  `${emptyBlocks.length} listed; ${buried.said.slice(0, 500)}`);
// Back to the small tree and its baseline, committed, for the cases below.
file_put(join(tree, 'apps/beta/src/tally.ts'), SOURCE);
writeFileSync(BASELINE, pristine);
const restored = commit('the small tree again');

// Two runs lowering different workspaces at once: both reductions are in the baseline at the end. One may be
// told the other is writing and write nothing; run again, it lowers.
const CLEAN = SOURCE.replace('  try { sum += 1; } catch { }\n', '  sum += 1;\n');
file_put(join(tree, 'packages/alpha/src/tally.ts'), CLEAN);
file_put(join(tree, 'apps/beta/src/tally.ts'), CLEAN);
/** Starts a run without waiting for it. */
const ratchet_start = (...flags) => new Promise((resolve) => {
  const child = spawn('npm', ['run', '-s', 'lint', '--', ...flags], { cwd: tree, env: { PATH: process.env.PATH, HOME: process.env.HOME, RATCHET_BASE: restored } });
  let said = '';
  child.stdout.on('data', (chunk) => { said += chunk; });
  child.stderr.on('data', (chunk) => { said += chunk; });
  child.on('close', (status) => resolve({ status, said, flags }));
});
for (let round = 0; round < 3; round++) {
  writeFileSync(BASELINE, pristine);
  const together = await Promise.all([ratchet_start('--only', 'packages/alpha', '--lower'), ratchet_start('--only', 'apps/beta', '--lower')]);
  for (const one of together) {
    if (one.status === 0) continue;
    // The only refusal allowed: the other was writing. Run again, it must lower.
    expect_that(`round ${round}: a lowering that did not write says another run was writing`, one.said.includes('another run is writing scripts/eslint-baseline.json'), one.said);
    const retried = await ratchet_start(...one.flags);
    expect_that(`round ${round}: the refused lowering, run again, lowers`, retried.status === 0, retried.said);
  }
  const both = JSON.parse(readFileSync(BASELINE, 'utf8'));
  expect_that(`round ${round}: two workspaces lowered at once: both reductions survive`, both['packages/alpha']?.['no-empty'] === undefined && both['apps/beta']?.['no-empty'] === undefined && JSON.stringify(both) !== pristine.trim(), JSON.stringify(both));
  expect_that(`round ${round}: nothing is left behind beside the baseline`, readdirSync(join(tree, 'scripts')).filter((name) => name.startsWith('eslint-baseline.json.')).length === 0, readdirSync(join(tree, 'scripts')).join(' '));
}
// A claim that is there is never taken over. Whatever it holds (nothing yet, a process that is gone, one
// that is here), a writer that finds it writes nothing, and the claim and the baseline are as they were.
writeFileSync(BASELINE, pristine);
const CLAIM = `${BASELINE}.lock`;
const claims = [
  ['an empty claim, as one being made would look to a careless reader', '', 'was left by a run that is no longer running. Look that no ratchet is running, remove that file'],
  ['a claim left by a run that is gone', '2147483646', 'was left by a run that is no longer running (process 2147483646)'],
  ['a claim held by a run that is here', String(process.pid), `another run is writing scripts/eslint-baseline.json (process ${process.pid})`],
];
for (const [what, holds, words] of claims) {
  // Held open by this process for as long as the other runs, as a claimant's would be.
  const handle = openSync(CLAIM, 'w');
  writeSync(handle, holds);
  const refused = await ratchet_start('--only', 'packages/alpha', '--lower');
  const claimAfter = readFileSync(CLAIM, 'utf8');
  closeSync(handle);
  expect_that(`${what} stops a writer, which writes nothing and leaves the claim alone`,
    refused.status === 1 && refused.said.includes(words) && claimAfter === holds && readFileSync(BASELINE, 'utf8') === pristine && existsSync(CLAIM),
    `${refused.said} | claim after: ${JSON.stringify(claimAfter)}`);
  renameSync(CLAIM, `${CLAIM}.aside-${claims.findIndex((one) => one[0] === what)}`);
}
// With the claim out of the way the same run lowers, and lets its own claim go.
const freed = await ratchet_start('--only', 'packages/alpha', '--lower');
expect_that('with no claim in the way the writer lowers, and its own claim is gone when it ends', freed.status === 0 && !existsSync(CLAIM), freed.said);

// A long report is delivered whole down a pipe, to its last finding, with the failing status.
const MANY = 4000;
// The small tree as it was, so that the only faults are rules that rose.
file_put(join(tree, 'packages/alpha/src/tally.ts'), SOURCE);
file_put(join(tree, 'apps/beta/src/tally.ts'), SOURCE);
file_put(join(tree, 'apps/beta/src/many.ts'), Array.from({ length: MANY }, (_unused, at) => `export function many${at}(): void {\n  try { void ${at}; } catch { }\n}\n`).join(''));
writeFileSync(BASELINE, pristine);
const long = await ratchet_start();
const lastFinding = `apps/beta/src/many.ts:${MANY * 3 - 1}:`;
expect_that('a report of thousands of findings reaches the reader whole: its last finding is there, and the status is 1',
  long.status === 1 && long.said.length > 300000 && long.said.includes(lastFinding) && /apps\/beta\/src\/(many|tally)\.ts:\d+:\d+ /.test(long.said.trimEnd().split('\n').pop() ?? '') && !long.said.includes('each rule in each workspace at its ceiling'),
  `status ${long.status}, ${long.said.length} bytes, last line: ${long.said.trimEnd().split('\n').pop()?.slice(0, 160)}`);
// A file with every rule switched off for it stays in its place: it adds no finding to the cases below.
file_put(join(tree, 'apps/beta/src/many.ts'), '/* eslint-disable */\nexport const none = 0;\n');
// Back to the small tree and its baseline for the cases below.
file_put(join(tree, 'packages/alpha/src/tally.ts'), SOURCE);
file_put(join(tree, 'apps/beta/src/tally.ts'), SOURCE);
writeFileSync(BASELINE, pristine);

// A violation taken out.
file_put(join(tree, 'packages/alpha/src/tally.ts'), SOURCE.replace('  try { sum += 1; } catch { }\n', '  sum += 1;\n'));
const improved = ratchet_run(withBaseline);
expect_that('a violation taken out fails until the ceiling is lowered', improved.status === 1 && improved.said.includes('packages/alpha: no-empty fell to 0 (ceiling 1)') && improved.said.includes('--lower'), improved.said);
const lowered = ratchet_run(withBaseline, '--lower');
const after = JSON.parse(readFileSync(BASELINE, 'utf8'));
expect_that('--lower lowers that ceiling and raises nothing', lowered.status === 0 && after['packages/alpha']?.['no-empty'] === undefined && after['apps/beta']['no-empty'] === 1 && ceilings_risen(after, JSON.parse(pristine)).length === 0, `${lowered.said} ${JSON.stringify(after)}`);
const afterLowering = ratchet_run(withBaseline);
expect_that('after lowering the tree passes', afterLowering.status === 0, afterLowering.said);
// --lower on a tree that does not pass changes nothing.
file_put(join(tree, 'apps/beta/src/tally.ts'), `${SOURCE}export function second(): void {\n  try { tally([]); } catch { }\n}\n`);
const refusedLower = ratchet_run(withBaseline, '--lower');
expect_that('--lower on a tree with a count above its ceiling lowers nothing', refusedLower.status === 1 && readFileSync(BASELINE, 'utf8') === baseline_write(after), refusedLower.said);
file_put(join(tree, 'apps/beta/src/tally.ts'), SOURCE);

// One workspace lowered alone, down to nothing: its entry goes, and the other workspace's ceilings stay.
const beforeOnly = JSON.parse(readFileSync(BASELINE, 'utf8'));
// A file with every rule switched off for it: a workspace with a source and not one finding.
file_put(join(tree, 'apps/beta/src/tally.ts'), '/* eslint-disable */\nexport const nothing = 0;\n');
const onlyFallen = ratchet_run(withBaseline, '--only', 'apps/beta');
expect_that('one workspace emptied of findings fails until lowered', onlyFallen.status === 1 && onlyFallen.said.includes('apps/beta:') && onlyFallen.said.includes('fell to 0'), onlyFallen.said);
const onlyLowered = ratchet_run(withBaseline, '--only', 'apps/beta', '--lower');
const afterOnly = JSON.parse(readFileSync(BASELINE, 'utf8'));
expect_that('--only <workspace> --lower down to nothing removes that workspace and leaves the others',
  onlyLowered.status === 0 && afterOnly['apps/beta'] === undefined && JSON.stringify(afterOnly['packages/alpha']) === JSON.stringify(beforeOnly['packages/alpha']) && Object.keys(beforeOnly).includes('apps/beta'),
  `${onlyLowered.said} before ${JSON.stringify(Object.keys(beforeOnly))} after ${JSON.stringify(Object.keys(afterOnly))}`);
const onlyAfter = ratchet_run(withBaseline, '--only', 'apps/beta');
expect_that('after that the workspace passes, alone and with the rest', onlyAfter.status === 0 && ratchet_run(withBaseline).status === 0, onlyAfter.said);
// The workspace as it was, findings and ceilings, for the cases below.
file_put(join(tree, 'apps/beta/src/tally.ts'), SOURCE);
writeFileSync(BASELINE, baseline_write(beforeOnly));

// A file ESLint cannot read.
file_put(join(tree, 'apps/beta/src/broken.ts'), 'export const = ;\n');
const broken = ratchet_run(withBaseline);
expect_that('a file ESLint cannot read fails', broken.status === 1 && broken.said.includes('apps/beta/src/broken.ts') && broken.said.includes('ESLint could not read it'), broken.said);
file_put(join(tree, 'apps/beta/src/broken.ts'), 'export {};\n');
git('add', '-A');

// A workspace whose sources give ESLint no file.
file_put(join(tree, 'packages/gamma/src/readme.txt'), 'no source here\n');
const emptyWorkspace = ratchet_run(withBaseline);
expect_that('a workspace whose sources yield no file to ESLint fails', emptyWorkspace.status === 1 && emptyWorkspace.said.includes('packages/gamma: its sources yielded no file to ESLint'), emptyWorkspace.said);

// ---- The modularity checks: another config and another baseline, every finding listed, over a tree of their own.
const mtree = join(run, 'modularity');
mkdirSync(join(mtree, 'scripts', 'lib'), { recursive: true });
for (const file of ['eslint-ratchet.mjs', 'lib/eslintCounts.mjs', 'lib/ratchetBase.mjs', 'lib/ratchetWrite.mjs']) copyFileSync(join(here, file), join(mtree, 'scripts', file));
for (const config of ['eslint.config.mjs', 'eslint.modularity.config.mjs']) copyFileSync(join(repo, config), join(mtree, config));
symlinkSync(join(repo, 'node_modules'), join(mtree, 'node_modules'), 'dir');
const repoScripts = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts;
file_put(join(mtree, 'package.json'), JSON.stringify({ name: 'modularity-test-tree', private: true, type: 'module', scripts: { lint: repoScripts.lint, 'lint:modularity': repoScripts['lint:modularity'] } }));
file_put(join(mtree, '.gitignore'), 'node_modules\n');
file_put(join(mtree, 'packages/alpha/tsconfig.json'), TSCONFIG);
file_put(join(mtree, 'apps/beta/tsconfig.json'), TSCONFIG);
/** A function of `lines` counted lines (its first and last included), `padding` blank and comment lines among them besides. */
const function_make = (name, lines, padding = 0) => `export function ${name}(): number {\n  let total: number = 0;\n${Array.from({ length: lines - 4 }, (_unused, at) => `  total += ${at};`).join('\n')}\n${'\n  // not counted\n'.repeat(padding)}  return total;\n}\n`;
file_put(join(mtree, 'packages/alpha/src/long.ts'), `${function_make('tooLong', 81)}${function_make('atLimit', 80, 30)}`);
/** A file of `lines` counted lines, with blank lines and comments besides. */
const file_make = (lines) => `${Array.from({ length: lines }, (_unused, at) => `export const c${at}: number = ${at};\n\n// not counted`).join('\n')}\n`;
file_put(join(mtree, 'apps/beta/src/big.ts'), file_make(801));
file_put(join(mtree, 'apps/beta/src/limit.ts'), file_make(800));
const mgit = (...args) => execFileSync('git', args, { cwd: mtree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
mgit('init', '-q', '-b', 'main');
for (const [key, value] of [['user.email', 'ratchet@example.invalid'], ['user.name', 'ratchet'], ['commit.gpgsign', 'false']]) mgit('config', key, value);
const mcommit = (message) => { mgit('add', '-A'); mgit('commit', '-q', '-m', message); return mgit('rev-parse', 'HEAD'); };
const mNoBaseline = mcommit('a tree with long functions and files, and no baseline');
/** Runs an npm script in the modularity tree with a base named. */
function modularity_run(base, script, ...flags) {
  const ran = spawnSync('npm', ['run', '-s', script, '--', ...flags], { cwd: mtree, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, RATCHET_BASE: base } });
  return { status: ran.status, said: `${ran.stdout}${ran.stderr}` };
}
const MBASELINE = join(mtree, 'scripts/modularity-baseline.json');
const mNone = modularity_run(mNoBaseline, 'lint:modularity');
expect_that('with no modularity baseline the check fails, naming that baseline', mNone.status === 1 && mNone.said.includes('scripts/modularity-baseline.json does not exist'), mNone.said);
const mFirst = modularity_run(mNoBaseline, 'lint:modularity', '--bootstrap');
const mWritten = existsSync(MBASELINE) ? readFileSync(MBASELINE, 'utf8') : '';
expect_that('--bootstrap writes the modularity baseline: one function and one file over, the padded ones at their limits not counted',
  mFirst.status === 0 && mWritten === baseline_write({ 'packages/alpha': { 'max-lines-per-function': 1 }, 'apps/beta': { 'max-lines': 1 } }), `${mFirst.said} ${mWritten}`);
// The style guide's run beside it: its own baseline, none of these rules, the modularity baseline untouched.
const styleFirst = modularity_run(mNoBaseline, 'lint', '--bootstrap');
const styleWritten = existsSync(join(mtree, 'scripts/eslint-baseline.json')) ? readFileSync(join(mtree, 'scripts/eslint-baseline.json'), 'utf8') : '';
expect_that('the style guide\'s run writes its own baseline, with no size rule in it, and leaves the modularity baseline as it was',
  styleFirst.status === 0 && styleWritten !== '' && !styleWritten.includes('max-lines') && readFileSync(MBASELINE, 'utf8') === mWritten, `${styleFirst.said} ${styleWritten}`);
const mWithBaseline = mcommit('the first baselines');
const mPass = modularity_run(mWithBaseline, 'lint:modularity');
expect_that('at its ceilings it passes, listing the function and the file with their sizes',
  mPass.status === 0 && mPass.said.includes("packages/alpha/src/long.ts:1-81 Function 'tooLong' has too many lines (81). Maximum allowed is 80.") && /apps\/beta\/src\/big\.ts:\d+-\d+ File has too many lines \(801\)/.test(mPass.said) && mPass.said.includes('none touched by this change; all (1)') && !mPass.said.includes('atLimit') && !mPass.said.includes('limit.ts'), mPass.said);
// Grown by five lines, at a flat count: listed, with its new size, as touched by the change.
const LONG = readFileSync(join(mtree, 'packages/alpha/src/long.ts'), 'utf8');
file_put(join(mtree, 'packages/alpha/src/long.ts'), LONG.replace('  total += 10;\n', '  total += 10;\n  total += 10;\n  total += 10;\n  total += 10;\n  total += 10;\n  total += 10;\n'));
const mGrown = modularity_run(mWithBaseline, 'lint:modularity');
expect_that('a function grown at a flat count passes, listed with its size as touched by the change',
  mGrown.status === 0 && /touched by this change \(1\):\n\s+packages\/alpha\/src\/long\.ts:1-86 Function 'tooLong' has too many lines \(86\)/.test(mGrown.said), mGrown.said);
// One taken out and another put in, at a flat count: the new one is listed as touched.
file_put(join(mtree, 'packages/alpha/src/long.ts'), `${function_make('tooLong', 40)}${function_make('atLimit', 80, 30)}`);
file_put(join(mtree, 'packages/alpha/src/other.ts'), function_make('newcomer', 95));
const mSwapped = modularity_run(mWithBaseline, 'lint:modularity');
expect_that('a new function in place of one taken out, at a flat count, passes, listed as touched by the change',
  mSwapped.status === 0 && /touched by this change \(1\):\n\s+packages\/alpha\/src\/other\.ts:1-95 Function 'newcomer' has too many lines \(95\)/.test(mSwapped.said) && !mSwapped.said.includes("'tooLong'"), mSwapped.said);
mgit('checkout', '-q', '--', '.');
renameSync(join(mtree, 'packages/alpha/src/other.ts'), join(run, 'modularity-other.ts'));
// A function grown past the limit from inside, its first line untouched: put first when the rule rises.
const insideAt = LONG.lastIndexOf('  total += 70;\n');
file_put(join(mtree, 'packages/alpha/src/long.ts'), `${LONG.slice(0, insideAt)}  total += 69;\n${LONG.slice(insideAt)}`);
const mInside = modularity_run(mWithBaseline, 'lint:modularity');
expect_that('a function grown past the limit from inside fails and is put first, though its first line is not touched',
  mInside.status === 1 && /packages\/alpha: 2 findings of max-lines-per-function, its ceiling is 1\. On lines this change added or changed \(1\):\n\s+packages\/alpha\/src\/long\.ts:82:\d+ Function 'atLimit'/.test(mInside.said), mInside.said);
// Its ceiling raised beside it: the base says no.
writeFileSync(MBASELINE, baseline_write({ 'packages/alpha': { 'max-lines-per-function': 2 }, 'apps/beta': { 'max-lines': 1 } }));
const mRaised = modularity_run(mWithBaseline, 'lint:modularity');
expect_that('a modularity ceiling raised beside its count fails against the base', mRaised.status === 1 && mRaised.said.includes('packages/alpha: the ceiling of max-lines-per-function is 2 here and was 1 at the base'), mRaised.said);
writeFileSync(MBASELINE, mWritten);
mgit('checkout', '-q', '--', '.');
// The file brought under the limit: the fall names the command that lowers this baseline.
file_put(join(mtree, 'apps/beta/src/big.ts'), file_make(700));
const mFallen = modularity_run(mWithBaseline, 'lint:modularity');
expect_that('a fall names the modularity baseline and the command that lowers it',
  mFallen.status === 1 && mFallen.said.includes('apps/beta: max-lines fell to 0 (ceiling 1)') && mFallen.said.includes('Lower it in scripts/modularity-baseline.json') && mFallen.said.includes('--config eslint.modularity.config.mjs --baseline scripts/modularity-baseline.json --lower'), mFallen.said);
mgit('checkout', '-q', '--', '.');
// Nothing hides an offender: a comment that turns a rule off, a function called where it is written, a source
// in .mts or .cts. Each is counted, and the comments the config ignores are neither findings nor faults.
file_put(join(mtree, 'packages/alpha/src/hidden.ts'), `// eslint-disable-next-line max-lines-per-function\n${function_make('hidden', 90)}export const fromIife: number = (() => {\n  let total: number = 0;\n${Array.from({ length: 82 }, (_unused, at) => `  total += ${at};`).join('\n')}\n  return total;\n})();\n`);
file_put(join(mtree, 'apps/beta/src/module.mts'), function_make('moduleLong', 85));
file_put(join(mtree, 'apps/beta/src/common.cts'), `/* eslint-disable max-lines */\n${file_make(801)}`);
const mHidden = modularity_run(mWithBaseline, 'lint:modularity');
expect_that('a disabling comment, an IIFE, and sources in .mts and .cts hide no offender',
  mHidden.status === 1 && mHidden.said.includes('packages/alpha: 3 findings of max-lines-per-function, its ceiling is 1') && mHidden.said.includes("packages/alpha/src/hidden.ts:2-91 Function 'hidden' has too many lines (90)")
  && /packages\/alpha\/src\/hidden\.ts:92-177 Arrow function has too many lines \(86\)/.test(mHidden.said) && mHidden.said.includes('apps/beta: 1 findings of max-lines-per-function, its ceiling is 0') && mHidden.said.includes("apps/beta/src/module.mts:1-85 Function 'moduleLong' has too many lines (85)")
  && mHidden.said.includes('apps/beta: 2 findings of max-lines, its ceiling is 1') && /apps\/beta\/src\/common\.cts:\d+-\d+ File has too many lines \(801\)/.test(mHidden.said) && !mHidden.said.includes('noInlineConfig'), mHidden.said);
for (const made of ['packages/alpha/src/hidden.ts', 'apps/beta/src/module.mts', 'apps/beta/src/common.cts']) renameSync(join(mtree, made), join(run, `modularity-${made.split('/').pop()}`));
expect_that('with those taken out it passes again', modularity_run(mWithBaseline, 'lint:modularity').status === 0);

// ---- The shape checks: a baseline of their own, two of whose rules moved there from the style guide's.
const stree = join(run, 'shape');
mkdirSync(join(stree, 'scripts', 'lib'), { recursive: true });
for (const file of ['eslint-ratchet.mjs', 'lib/eslintCounts.mjs', 'lib/ratchetBase.mjs', 'lib/ratchetWrite.mjs']) copyFileSync(join(here, file), join(stree, 'scripts', file));
copyFileSync(join(repo, 'eslint.shape.config.mjs'), join(stree, 'eslint.shape.config.mjs'));
symlinkSync(join(repo, 'node_modules'), join(stree, 'node_modules'), 'dir');
file_put(join(stree, 'package.json'), JSON.stringify({ name: 'shape-test-tree', private: true, type: 'module', scripts: { 'lint:shape': repoScripts['lint:shape'] } }));
file_put(join(stree, '.gitignore'), 'node_modules\n');
/** A function of `branches` flat `if`s: a cognitive complexity of `branches`, a cyclomatic one of `branches + 1`. */
const branchy_make = (name, branches) => `export function ${name}(x: number): number {\n  let total: number = 0;\n${Array.from({ length: branches }, (_unused, at) => `  if (x === ${at}) total += ${at};`).join('\n')}\n  return total;\n}\n`;
/** A function with one block four deep. */
const deep_make = (name) => `export function ${name}(x: number): number {\n  if (x > 0) {\n    if (x > 1) {\n      if (x > 2) {\n        if (x > 3) {\n          return 4;\n        }\n      }\n    }\n  }\n  return 0;\n}\n`;
file_put(join(stree, 'packages/alpha/src/branchy.ts'), branchy_make('branchy', 16));
file_put(join(stree, 'apps/beta/src/deep.ts'), deep_make('deep'));
const sgit = (...args) => execFileSync('git', args, { cwd: stree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
sgit('init', '-q', '-b', 'main');
for (const [key, value] of [['user.email', 'ratchet@example.invalid'], ['user.name', 'ratchet'], ['commit.gpgsign', 'false']]) sgit('config', key, value);
const scommit = (message) => { sgit('add', '-A'); sgit('commit', '-q', '-m', message); return sgit('rev-parse', 'HEAD'); };
/** Runs `npm run lint:shape` in the shape tree with a base named. */
function shape_run(base, ...flags) {
  const ran = spawnSync('npm', ['run', '-s', 'lint:shape', '--', ...flags], { cwd: stree, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, RATCHET_BASE: base } });
  return { status: ran.status, said: `${ran.stdout}${ran.stderr}` };
}
const SBASELINE = join(stree, 'scripts/shape-baseline.json');
const OLD = join(stree, 'scripts/eslint-baseline.json');
const COG = 'sonarjs/cognitive-complexity';
// A base with neither baseline: the moved rules stood at zero there, so a first shape baseline holding them is refused.
const sNothing = scommit('sources, and no baseline of either kind');
const sOrphan = shape_run(sNothing, '--bootstrap');
expect_that('with no style-guide baseline at the base, a moved ceiling stood at zero: --bootstrap is refused and writes nothing',
  sOrphan.status === 1 && sOrphan.said.includes('packages/alpha: the ceiling of complexity is 1 here and was 0 in scripts/eslint-baseline.json at the base') && !existsSync(SBASELINE), sOrphan.said);
// The base as M-5.0 found it: the style guide's baseline held complexity and max-depth; no shape baseline.
file_put(OLD, baseline_write({ 'packages/alpha': { complexity: 1, 'no-empty': 3 }, 'apps/beta': { 'max-depth': 1 } }));
const sOld = scommit('the style guide\'s baseline, holding the rules that move');
const sFirst = shape_run(sOld, '--bootstrap');
const sWritten = existsSync(SBASELINE) ? readFileSync(SBASELINE, 'utf8') : '';
expect_that('--bootstrap writes the shape baseline: each rule counted, the moved ones at the ceilings they had',
  sFirst.status === 0 && sWritten === baseline_write({ 'packages/alpha': { complexity: 1, [COG]: 1 }, 'apps/beta': { 'max-depth': 1 } }), `${sFirst.said} ${sWritten}`);
const sPass = shape_run(sOld);
expect_that('at its ceilings it passes, the moved ones no higher than they stood, every finding listed largest first with its score',
  sPass.status === 0 && /packages\/alpha\/src\/branchy\.ts:1-\d+ Function 'branchy' has a complexity of 17\.[^\n]*\n\s+packages\/alpha\/src\/branchy\.ts:1-\d+ Refactor this function to reduce its Cognitive Complexity from 16 to the 15 allowed/.test(sPass.said) && sPass.said.includes('Blocks are nested too deeply (4)'), sPass.said);
// A second offender and every ceiling raised to hold it: the tree is at its ceilings, and nothing at the base
// is a shape baseline. The moved rule's rise is caught against the file it moved from; the new rule's is not a fault.
file_put(join(stree, 'packages/alpha/src/second.ts'), branchy_make('second', 16));
writeFileSync(SBASELINE, baseline_write({ 'packages/alpha': { complexity: 2, [COG]: 2 }, 'apps/beta': { 'max-depth': 1 } }));
const sRaised = shape_run(sOld);
expect_that('a moved ceiling raised in moving fails against the file it moved from, at the base; the new rule\'s is not compared',
  sRaised.status === 1 && sRaised.said.includes('packages/alpha: the ceiling of complexity is 2 here and was 1 in scripts/eslint-baseline.json at the base, where it stood until it moved to scripts/shape-baseline.json') && !sRaised.said.includes(`the ceiling of ${COG}`), sRaised.said);
const sRaisedLower = shape_run(sOld, '--lower');
expect_that('--lower over a moved ceiling raised in moving lowers nothing', sRaisedLower.status === 1 && sRaisedLower.said.includes('nothing lowered') && readFileSync(SBASELINE, 'utf8') === baseline_write({ 'packages/alpha': { complexity: 2, [COG]: 2 }, 'apps/beta': { 'max-depth': 1 } }), sRaisedLower.said);
// Counted afresh with the second offender in: --bootstrap would write the risen count, and is refused.
renameSync(SBASELINE, `${SBASELINE}.aside`);
const sRaisedFirst = shape_run(sOld, '--bootstrap');
expect_that('--bootstrap is refused when a moved rule\'s count is above where it stood, and writes nothing',
  sRaisedFirst.status === 1 && sRaisedFirst.said.includes('packages/alpha: the ceiling of complexity is 2 here and was 1 in scripts/eslint-baseline.json') && !existsSync(SBASELINE), sRaisedFirst.said);
renameSync(`${SBASELINE}.aside`, SBASELINE);
renameSync(join(stree, 'packages/alpha/src/second.ts'), join(run, 'shape-second.ts'));
// A moved rule in a workspace the old file had no ceiling for: zero there, so a ceiling here fails.
file_put(join(stree, 'packages/alpha/src/deep.ts'), deep_make('alsoDeep'));
writeFileSync(SBASELINE, baseline_write({ 'packages/alpha': { complexity: 1, 'max-depth': 1, [COG]: 1 }, 'apps/beta': { 'max-depth': 1 } }));
const sUnheld = shape_run(sOld);
expect_that('a moved rule the old file did not hold in a workspace stood at zero there: a ceiling for it fails',
  sUnheld.status === 1 && sUnheld.said.includes('packages/alpha: the ceiling of max-depth is 1 here and was 0 in scripts/eslint-baseline.json'), sUnheld.said);
renameSync(join(stree, 'packages/alpha/src/deep.ts'), join(run, 'shape-deep.ts'));
// The move lands: the shape baseline at its counts, the old file's rows gone. Against that base the old file
// says zero, and nothing is compared with it any more: the shape baseline is held to its own.
writeFileSync(SBASELINE, sWritten);
file_put(OLD, baseline_write({ 'packages/alpha': { 'no-empty': 3 } }));
const sMoved = scommit('the moved ceilings in the shape baseline, gone from the style guide\'s');
const sAfter = shape_run(sMoved);
expect_that('once the base has the shape baseline, the file the rules moved from is not read: at its ceilings it passes', sAfter.status === 0, sAfter.said);
writeFileSync(SBASELINE, baseline_write({ 'packages/alpha': { complexity: 2, [COG]: 1 }, 'apps/beta': { 'max-depth': 1 } }));
const sAfterRaised = shape_run(sMoved);
expect_that('and a ceiling raised then fails against the shape baseline at the base', sAfterRaised.status === 1 && sAfterRaised.said.includes('packages/alpha: the ceiling of complexity is 2 here and was 1 at the base;'), sAfterRaised.said);
writeFileSync(SBASELINE, sWritten);
// Nothing hides an offender: a disabling comment, a source in .mts, a function written inside another.
file_put(join(stree, 'apps/beta/src/hidden.mts'), `// eslint-disable-next-line complexity, sonarjs/cognitive-complexity\n${branchy_make('hidden', 16)}export function outer(): (x: number) => number {\n  return (x: number): number => {\n${Array.from({ length: 16 }, (_unused, at) => `    if (x === ${at}) return ${at};`).join('\n')}\n    return -1;\n  };\n}\n`);
const sHidden = shape_run(sMoved);
expect_that('a disabling comment, a source in .mts, and a function inside another hide no offender',
  sHidden.status === 1 && sHidden.said.includes('apps/beta: 2 findings of complexity, its ceiling is 0') && sHidden.said.includes(`apps/beta: 2 findings of ${COG}, its ceiling is 0`) && sHidden.said.includes("apps/beta/src/hidden.mts:2:8 Function 'hidden' has a complexity of 17") && !sHidden.said.includes('noInlineConfig'), sHidden.said);
renameSync(join(stree, 'apps/beta/src/hidden.mts'), join(run, 'shape-hidden.mts'));
expect_that('with that taken out it passes again', shape_run(sMoved).status === 0);

console.log(failed === 0 ? `lint ratchet: its judging, and the ratchet over a made tree, hold (made in ${run})` : `lint ratchet test: ${failed} failed (made in ${run})`);
process.exit(failed === 0 ? 0 : 1);
