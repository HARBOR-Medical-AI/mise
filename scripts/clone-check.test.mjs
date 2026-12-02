/**
 * @file The clone check, held to cases of its finding and to a small tree
 * it is run over.
 *
 * - The finding (`scripts/lib/clones.mjs`), each threshold alone: 150
 *   tokens on fewer than 30 lines is a clone; 30 code lines under 150
 *   tokens is a clone; 149 tokens on 11 lines and 29 lines of 87 tokens
 *   are not. A 40-line export list is a list, not a clone; a 30-line copy
 *   beside one still is. Comments, blank lines and spacing do not count; renamed
 *   identifiers are still a clone and a changed literal is not; a clone
 *   within one file is found; a clone across two workspaces counts in
 *   both; a token in two classes counts once.
 * - The check itself, run as CI runs it, over a tree made here: no
 *   baseline fails; a first baseline; at its ceilings it passes, listing
 *   every class and its places; a new clone fails, listed as touched by
 *   the change; a grown clone fails; a ceiling raised beside its count
 *   fails against the base; a clone taken out fails until `--lower`
 *   lowers it; a file the modularity config leaves out is not read; a
 *   clone between `.mts` and `.cts` sources is found; a workspace with no
 *   source fails.
 *
 * Run via `npm run test:clones`. What it makes is under one folder per
 * run in the runner's temporary folder (`RUNNER_TEMP`) or the system's,
 * named in its last line, and is left there: this test deletes nothing
 * (what it takes out of the tree is moved aside beside it).
 *
 * @module
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clones_find, duplicated_count, LIST_SHARE, MIN_LINES, MIN_TOKENS, span_repetition, tokens_read } from './lib/clones.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
let failed = 0;

/** Says how one expectation went. */
function expect_that(what, ok, detail = '') {
  if (ok) return;
  failed++;
  console.log(`FAIL  ${what}${detail === '' ? '' : `: ${String(detail).slice(0, 900)}`}`);
}

/** Writes a file, making its folders. */
function file_put(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

let literal = 1000;
/** The operators lines take in turn, so that a block of lines is code, not a list of one shape. */
const OPERATORS = ['=', '+=', '-=', '*=', '|='];
let made = 0;
/**
 * A line of `2 * numbers + 1` tokens, `v = 1001 + 1002 ...`, every number new (`v` alone for none): no two
 * lines alike, so a block of them repeats nothing within itself. No semicolons: what comes before and after a
 * block is the file's.
 */
const line_make = (numbers) => (numbers === 0 ? 'v' : `v ${OPERATORS[made++ % OPERATORS.length]} ${Array.from({ length: numbers }, () => String(literal++)).join(' + ')}`);
/** A block of lines, each of the given numbers. */
const block_make = (widths) => widths.map(line_make).join('\n');
/** Two files that share a block and nothing else: each starts with its own number, and the block ends the file. */
const pair_make = (block, other = block) => ({ 'packages/a/src/one.ts': `const one = 1\n${block}\n`, 'apps/b/src/two.ts': `const two = 2\n${other}\n` });
/** The clone classes among files. */
function classes_find(sources) {
  const symbols = new Map();
  return clones_find(Object.entries(sources).map(([file, text]) => ({ file, ...tokens_read(text, file, symbols) })));
}
/** A block's tokens and code lines, as the finding counts them. */
function block_measure(block) {
  const { ids, lines } = tokens_read(block, 'x.ts', new Map());
  return { tokens: ids.length, lines: new Set(lines).size };
}

// ---- The thresholds, each alone.
const TEN_BY_FIFTEEN = block_make(Array(10).fill(7));
const tokensOnly = block_measure(TEN_BY_FIFTEEN);
expect_that('the token fixture is 150 tokens on 10 lines', tokensOnly.tokens === MIN_TOKENS && tokensOnly.lines === 10, JSON.stringify(tokensOnly));
const byTokens = classes_find(pair_make(TEN_BY_FIFTEEN));
expect_that('150 tokens on fewer than 30 lines is a clone, the whole block and nothing more',
  byTokens.length === 1 && byTokens[0].tokens === MIN_TOKENS && byTokens[0].occurrences.map((place) => `${place.file}:${place.first}-${place.last}`).join(' ') === 'apps/b/src/two.ts:2-11 packages/a/src/one.ts:2-11', JSON.stringify(byTokens));
const SHORT_OF_TOKENS = block_make([...Array(9).fill(7), 6, 0]);
expect_that('the 149-token fixture is 149 tokens on 11 lines', JSON.stringify(block_measure(SHORT_OF_TOKENS)) === JSON.stringify({ tokens: 149, lines: 11 }), JSON.stringify(block_measure(SHORT_OF_TOKENS)));
expect_that('149 tokens on 11 lines is not a clone', classes_find(pair_make(SHORT_OF_TOKENS)).length === 0, JSON.stringify(classes_find(pair_make(SHORT_OF_TOKENS))));
const THIRTY_LINES = block_make(Array(30).fill(1));
expect_that('the line fixture is 30 lines of 90 tokens', JSON.stringify(block_measure(THIRTY_LINES)) === JSON.stringify({ tokens: 90, lines: MIN_LINES }), JSON.stringify(block_measure(THIRTY_LINES)));
const byLines = classes_find(pair_make(THIRTY_LINES));
expect_that('30 code lines under 150 tokens is a clone', byLines.length === 1 && byLines[0].tokens === 90 && byLines[0].lines === MIN_LINES, JSON.stringify(byLines));
const TWENTY_NINE = block_make(Array(29).fill(1));
expect_that('29 code lines of 87 tokens is not a clone', classes_find(pair_make(TWENTY_NINE)).length === 0, JSON.stringify(classes_find(pair_make(TWENTY_NINE))));

// ---- A list is not a clone: names one per line, the same pattern again and again once names are alike.
/** An export list of `count` names, a few `type` names among them, as an index file writes one. */
const list_make = (prefix, count) => `export {\n${Array.from({ length: count }, (_unused, at) => `  ${at % 13 === 7 ? 'type ' : ''}${prefix}${at},`).join('\n')}\n} from './${prefix}.js'\n`;
const lists = classes_find({ 'packages/a/src/one.ts': `const one = 1\n${list_make('alpha', 40)}`, 'apps/b/src/two.ts': `const two = 2\n${list_make('beta', 40)}${list_make('gamma', 40)}` });
expect_that('a 40-line export list, in two files and twice in one, is no clone', lists.length === 0, JSON.stringify(lists));
const listTokens = tokens_read(list_make('alpha', 40), 'x.ts', new Map());
expect_that('an export list is mostly one short pattern repeated', span_repetition(listTokens.ids, 0, listTokens.ids.length) >= LIST_SHARE, String(span_repetition(listTokens.ids, 0, listTokens.ids.length)));
const copyTokens = tokens_read(THIRTY_LINES, 'x.ts', new Map());
expect_that('a 30-line copy of code is not', span_repetition(copyTokens.ids, 0, copyTokens.ids.length) < LIST_SHARE, String(span_repetition(copyTokens.ids, 0, copyTokens.ids.length)));
const listAndCopy = classes_find(pair_make(`${list_make('alpha', 40)}${THIRTY_LINES}`, `${list_make('beta', 40)}${THIRTY_LINES}`));
expect_that('a real 30-line copy beside an export list is still a clone', listAndCopy.length === 1 && listAndCopy[0].lines >= MIN_LINES, JSON.stringify(listAndCopy));

// ---- What does not count, and what does.
const commented = TEN_BY_FIFTEEN.split('\n').map((line, at) => `\n  // a note ${at}\n/** and a doc ${at} */\n${line.replace(/ /g, '   ').replace(' = ', '=')}`).join('\n');
const reformatted = classes_find(pair_make(TEN_BY_FIFTEEN, commented));
expect_that('comments, blank lines and spacing do not count', reformatted.length === 1 && reformatted[0].tokens === MIN_TOKENS, JSON.stringify(reformatted));
const renamed = classes_find(pair_make(TEN_BY_FIFTEEN, TEN_BY_FIFTEEN.replace(/^v /gm, 'total ')));
expect_that('renamed identifiers are still a clone', renamed.length === 1 && renamed[0].tokens === MIN_TOKENS, JSON.stringify(renamed));
const middle = TEN_BY_FIFTEEN.split('\n')[5];
const literalChanged = classes_find(pair_make(TEN_BY_FIFTEEN, TEN_BY_FIFTEEN.replace(middle, middle.replace(/\d+/, '7'))));
expect_that('a changed literal in the middle leaves no clone (each side of it is short)', literalChanged.length === 0, JSON.stringify(literalChanged));
const within = classes_find({ 'packages/a/src/one.ts': `const one = 1\n${TEN_BY_FIFTEEN}\nconst two = 2\n${TEN_BY_FIFTEEN}\n` });
expect_that('a clone within one file is found', within.length === 1 && within[0].occurrences.length === 2 && within[0].occurrences.every((place) => place.file === 'packages/a/src/one.ts'), JSON.stringify(within));
const workspace_of = (file) => file.split('/').slice(0, 2).join('/');
expect_that('a clone across two workspaces counts in both', JSON.stringify(duplicated_count(byTokens, workspace_of)) === JSON.stringify({ 'apps/b': MIN_TOKENS, 'packages/a': MIN_TOKENS }), JSON.stringify(duplicated_count(byTokens, workspace_of)));
const X = TEN_BY_FIFTEEN;
const Y = block_make(Array(10).fill(7));
const nested = classes_find({ 'packages/a/src/a.ts': `const a = 1\n${X}\n${Y}\n`, 'packages/b/src/b.ts': `const b = 2\n${X}\n${Y}\n`, 'packages/c/src/c.ts': `const c = 3\n${X}\nconst d = 4\n` });
const nestedCounts = duplicated_count(nested, workspace_of);
expect_that('a token in two classes counts once', nested.length === 2 && nestedCounts['packages/a'] === 300 && nestedCounts['packages/b'] === 300 && nestedCounts['packages/c'] === MIN_TOKENS, `${JSON.stringify(nestedCounts)} ${JSON.stringify(nested.map((one) => one.tokens))}`);

// ---- The check over a tree made here.
const run = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'clone-check-test-'));
const tree = join(run, 'tree');
for (const file of ['clone-check.mjs', 'lib/clones.mjs', 'lib/eslintCounts.mjs', 'lib/ratchetBase.mjs', 'lib/ratchetWrite.mjs']) {
  mkdirSync(dirname(join(tree, 'scripts', file)), { recursive: true });
  copyFileSync(join(here, file), join(tree, 'scripts', file));
}
copyFileSync(join(repo, 'eslint.modularity.config.mjs'), join(tree, 'eslint.modularity.config.mjs'));
symlinkSync(join(repo, 'node_modules'), join(tree, 'node_modules'), 'dir');
file_put(join(tree, 'package.json'), JSON.stringify({ name: 'clone-check-test-tree', private: true, type: 'module', scripts: { 'lint:clones': JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts['lint:clones'] } }));
file_put(join(tree, '.gitignore'), 'node_modules\n');
for (const [path, text] of Object.entries(pair_make(TEN_BY_FIFTEEN))) file_put(join(tree, path), text);
const git = (...args) => execFileSync('git', args, { cwd: tree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
git('init', '-q', '-b', 'main');
for (const [key, value] of [['user.email', 'clones@example.invalid'], ['user.name', 'clones'], ['commit.gpgsign', 'false']]) git('config', key, value);
const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD'); };
const noBaseline = commit('a tree with one clone and no baseline');
/** Runs the check in the tree, as `npm run lint:clones` does, with a base named. */
function check_run(base, ...flags) {
  const ran = spawnSync('npm', ['run', '-s', 'lint:clones', '--', ...flags], { cwd: tree, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, RATCHET_BASE: base } });
  return { status: ran.status, said: `${ran.stdout}${ran.stderr}` };
}
const BASELINE = join(tree, 'scripts/clone-baseline.json');

const none = check_run(noBaseline);
expect_that('with no baseline the check fails, saying so', none.status === 1 && none.said.includes('does not exist: there are no ceilings'), none.said);
const first = check_run(noBaseline, '--bootstrap');
const written = JSON.parse(readFileSync(BASELINE, 'utf8'));
expect_that('--bootstrap writes the first baseline, the clone counted in both workspaces', first.status === 0 && JSON.stringify(written) === JSON.stringify({ 'apps/b': { 'duplicated-tokens': 150 }, 'packages/a': { 'duplicated-tokens': 150 } }), `${first.said} ${JSON.stringify(written)}`);
const again = check_run(noBaseline, '--bootstrap');
expect_that('a second --bootstrap is refused', again.status === 1 && again.said.includes('a baseline is written once'), again.said);
const atCeilings = check_run(noBaseline);
expect_that('at its ceilings the tree passes, listing the class and both places', atCeilings.status === 0 && atCeilings.said.includes('150 tokens, 10 code lines: apps/b/src/two.ts:2-11  packages/a/src/one.ts:2-11') && atCeilings.said.includes('each workspace at its ceiling'), atCeilings.said);
const withBaseline = commit('the first baseline');
const pristine = readFileSync(BASELINE, 'utf8');

// A new clone, within one workspace.
const ONE = readFileSync(join(tree, 'packages/a/src/one.ts'), 'utf8');
const LINES = block_make(Array(30).fill(1));
file_put(join(tree, 'packages/a/src/one.ts'), `${ONE}const three = 3\n${LINES}\nconst four = 4\n${LINES}\n`);
const planted = check_run(withBaseline);
expect_that('a new clone fails, naming the workspace, and is listed as touched by the change',
  planted.status === 1 && planted.said.includes('packages/a: 330 duplicated tokens, its ceiling is 150') && /touched by this change \(1\):\n\s+90 tokens, 30 code lines: packages\/a\/src\/one\.ts:13-42 {2}packages\/a\/src\/one\.ts:44-73/.test(planted.said), planted.said);
// Its ceiling raised beside it: at its ceilings again, and the base says no.
writeFileSync(BASELINE, pristine.replace('"duplicated-tokens": 150\n  }\n}', '"duplicated-tokens": 330\n  }\n}'));
const raised = check_run(withBaseline);
expect_that('a ceiling raised beside its count fails against the base', raised.status === 1 && raised.said.includes('packages/a: the ceiling of duplicated-tokens is 330 here and was 150 at the base'), raised.said);
writeFileSync(BASELINE, pristine);
file_put(join(tree, 'packages/a/src/one.ts'), ONE);

// The clone grown by a line on both sides: still one class, more tokens.
const EXTRA = line_make(7);
file_put(join(tree, 'packages/a/src/one.ts'), `${ONE}${EXTRA}\n`);
file_put(join(tree, 'apps/b/src/two.ts'), `${readFileSync(join(tree, 'apps/b/src/two.ts'), 'utf8')}${EXTRA}\n`);
const grown = check_run(withBaseline);
expect_that('a grown clone fails, though the classes are as many as before',
  grown.status === 1 && grown.said.includes('apps/b: 165 duplicated tokens, its ceiling is 150') && grown.said.includes('packages/a: 165 duplicated tokens') && grown.said.includes('touched by this change (1)'), grown.said);
git('checkout', '-q', '--', '.');

// A file the modularity config leaves out is not read, though it holds the same block.
file_put(join(tree, 'packages/brasa/src/builtins/sys/fortunes.data.ts'), `const left = 5\n${TEN_BY_FIFTEEN}\n`);
file_put(join(tree, 'packages/brasa/src/index.ts'), 'export const brasa = 6\n');
const leftOut = check_run(withBaseline);
expect_that('a file the modularity config leaves out is not read', leftOut.status === 0, leftOut.said);
renameSync(join(tree, 'packages/brasa'), join(run, 'aside-brasa'));

// Sources in .mts and .cts are read as .ts ones are: a copy between them is a clone.
const MODULE_BLOCK = block_make(Array(10).fill(7));
file_put(join(tree, 'packages/a/src/extra.mts'), `const five = 5\n${MODULE_BLOCK}\n`);
file_put(join(tree, 'apps/b/src/extra.cts'), `const six = 6\n${MODULE_BLOCK}\n`);
const modules = check_run(withBaseline);
expect_that('a clone between an .mts and a .cts source is found and counted',
  modules.status === 1 && modules.said.includes('150 tokens, 10 code lines: apps/b/src/extra.cts:2-11  packages/a/src/extra.mts:2-11') && modules.said.includes('packages/a: 300 duplicated tokens, its ceiling is 150'), modules.said);
renameSync(join(tree, 'packages/a/src/extra.mts'), join(run, 'aside-extra.mts'));
renameSync(join(tree, 'apps/b/src/extra.cts'), join(run, 'aside-extra.cts'));

// A workspace whose src holds no source file.
file_put(join(tree, 'packages/gamma/src/readme.txt'), 'no source here\n');
const empty = check_run(withBaseline);
expect_that('a workspace whose src holds no source file fails', empty.status === 1 && empty.said.includes('packages/gamma: its src folder holds no .ts, .mts or .cts file'), empty.said);
renameSync(join(tree, 'packages/gamma'), join(run, 'aside-gamma'));

// The clone taken out: both workspaces fall, and fail until lowered.
file_put(join(tree, 'apps/b/src/two.ts'), 'const two = 2\n');
const fallen = check_run(withBaseline);
expect_that('a clone taken out fails until the ceilings are lowered', fallen.status === 1 && fallen.said.includes('packages/a: duplicated tokens fell to 0 (ceiling 150)') && fallen.said.includes('--lower'), fallen.said);
const lowered = check_run(withBaseline, '--lower');
expect_that('--lower lowers them, and the tree passes after', lowered.status === 0 && readFileSync(BASELINE, 'utf8') === '{}\n' && check_run(withBaseline).status === 0, `${lowered.said} ${readFileSync(BASELINE, 'utf8')}`);

console.log(failed === 0 ? `clone check: its finding, and the check over a made tree, hold (made in ${run})` : `clone check test: ${failed} failed (made in ${run})`);
process.exit(failed === 0 ? 0 : 1);
