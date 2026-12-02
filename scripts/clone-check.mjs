/**
 * @file The clone check: each workspace's duplicated code may only fall.
 *
 * Every workspace's sources (`packages/<name>/src`, `apps/<name>/src`,
 * every `.ts`, `.mts` and `.cts` file, less the files `eslint.modularity.config.mjs` leaves
 * out, each with its reason) are read into tokens and searched for
 * clones, as `scripts/lib/clones.mjs` says: a span of 150 tokens or 30
 * code lines that is the same as another, within a file or across
 * workspaces, comments and formatting not counted, identifiers all alike.
 * Each workspace's count is its tokens inside a clone, and is compared
 * with its ceiling in `scripts/clone-baseline.json` (the lint ratchet's
 * format, one rule, `duplicated-tokens`), as the lint ratchet compares
 * its own (`scripts/eslint-ratchet.mjs`):
 *
 * - a count above its ceiling fails (a workspace with no ceiling has a
 *   ceiling of zero): a new clone and a grown one both raise it;
 * - a count below its ceiling fails too, until the ceiling is lowered in
 *   the same change (`--lower`, which raises nothing);
 * - a workspace with no source file fails, and so does a missing
 *   baseline;
 * - the ceilings cannot rise: they are compared with the same file at the
 *   change's base (`scripts/lib/ratchetBase.mjs`), and one higher here
 *   fails. `--bootstrap` writes a first baseline only where neither the
 *   tree nor the base has one.
 *
 * Every run lists every clone class, largest first, with its tokens, its
 * code lines and each place it is, those with a place on a line the
 * change added or changed first. Run via `npm run lint:clones`;
 * `--root <folder>` checks another tree.
 *
 * @module
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clones_find, duplicated_count, tokens_read } from './lib/clones.mjs';
import { baseline_read, baseline_write, ceilings_lower, ceilings_risen, counts_judge } from './lib/eslintCounts.mjs';
import { base_resolve, fileAtCommit_read } from './lib/ratchetBase.mjs';
import { baseline_put, changed_read, span_touched, writer_claim } from './lib/ratchetWrite.mjs';

/** The baseline file, from the repository's root. */
const BASELINE_FILE = 'scripts/clone-baseline.json';
/** The one rule the baseline holds. */
const RULE = 'duplicated-tokens';
/** The config that names the files left out. */
const EXCLUSIONS_FILE = 'eslint.modularity.config.mjs';

const args = process.argv.slice(2);
const rootAt = args.indexOf('--root');
const root = resolve(rootAt === -1 ? fileURLToPath(new URL('..', import.meta.url)) : args[rootAt + 1]);
const bootstrap = args.includes('--bootstrap');
const lower = args.includes('--lower');
const baselinePath = join(root, BASELINE_FILE);
const faults = [];
const started = Date.now();

/** A file's workspace: its first two folders. */
const workspace_of = (file) => file.split('/').slice(0, 2).join('/');

/**
 * Every source file the check reads, by workspace.
 *
 * @param {Set<string>} excluded - Files left out, from the root.
 * @returns {Map<string, string[]>} Each workspace with a `src` folder to its `.ts`, `.mts` and `.cts` files, from the root, in order.
 */
function sources_list(excluded) {
  const found = new Map();
  for (const group of ['packages', 'apps']) {
    if (!existsSync(join(root, group))) continue;
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      const src = join(root, group, entry.name, 'src');
      if (!entry.isDirectory() || !existsSync(src)) continue;
      const files = readdirSync(src, { recursive: true }).map(String).filter((path) => /\.[mc]?ts$/.test(path))
        .map((path) => `${group}/${entry.name}/src/${path.split('\\').join('/')}`).filter((file) => !excluded.has(file)).sort();
      found.set(`${group}/${entry.name}`, files);
    }
  }
  return new Map([...found].sort(([one], [other]) => one.localeCompare(other)));
}

let excluded = new Set();
try {
  const { MODULARITY_EXCLUDED } = await import(pathToFileURL(join(root, EXCLUSIONS_FILE)).href);
  excluded = new Set(MODULARITY_EXCLUDED.map((one) => one.file));
} catch (error) {
  faults.push(`${EXCLUSIONS_FILE} could not be read for the files left out: ${error.message}`);
}
const workspaces = sources_list(excluded);
if (workspaces.size === 0) faults.push(`no workspace with a src folder under ${root}: nothing was checked`);
const symbols = new Map();
const files = [];
for (const [workspace, list] of workspaces) {
  if (list.length === 0) faults.push(`${workspace}: its src folder holds no .ts, .mts or .cts file: the workspace was not checked`);
  for (const file of list) files.push({ file, ...tokens_read(readFileSync(join(root, file), 'utf8'), file, symbols) });
}
const classes = clones_find(files);
const counts = Object.fromEntries(Object.entries(duplicated_count(classes, workspace_of)).map(([workspace, count]) => [workspace, { [RULE]: count }]));
const total = classes.length;
const seconds = Math.round((Date.now() - started) / 1000);

let base = null;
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

if (bootstrap || lower) {
  const refused = writer_claim(baselinePath, BASELINE_FILE);
  if (refused !== null) {
    console.error(`clone-check: ${refused}`);
    process.exit(1);
  }
}

if (bootstrap) {
  const refusals = [];
  if (existsSync(baselinePath)) refusals.push(`${BASELINE_FILE} exists: a baseline is written once; after that it only falls (--lower)`);
  if (atBase !== null) refusals.push(`the base has a ${BASELINE_FILE}${baseSaid}: there are ceilings already; restore that file and lower it`);
  refusals.push(...faults);
  if (refusals.length > 0) {
    console.error(`clone-check: no baseline written: ${refusals.join('; ')}`);
    process.exit(1);
  }
  baseline_put(baselinePath, baseline_write(counts));
  console.log(`clone-check: wrote ${BASELINE_FILE}: ${total} clone class(es) over ${workspaces.size} workspaces (${files.length} files, ${seconds} s).`);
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
const { risen, fallen } = counts_judge(counts, ceilings);
if (atBase !== null) faults.push(...ceilings_risen(ceilings, atBase).map((line) => `${line}${baseSaid}`));

if (lower) {
  if (faults.length > 0 || risen.length > 0) {
    console.error('clone-check: nothing lowered: the tree does not pass as it is (run without --lower to see why).');
    process.exit(1);
  }
  const next = ceilings_lower(counts, ceilings);
  const over = atBase === null ? [] : ceilings_risen(next, atBase);
  if (over.length > 0) {
    console.error(`clone-check: nothing lowered: ${over.join('; ')}${baseSaid}`);
    process.exit(1);
  }
  baseline_put(baselinePath, baseline_write(next));
  console.log(`clone-check: lowered ${fallen.length} ceiling(s) in ${BASELINE_FILE}; none raised.`);
  process.exit(0);
}

// Every class, pass or fail: a clone that grew, or a new one in place of one taken out, shows here.
const changed = changed_read(base, root);
const class_touched = (one) => one.occurrences.some((place) => span_touched(changed, place.file, place.first, place.last));
const class_say = (one) => `    ${one.tokens} tokens, ${one.lines} code lines: ${one.occurrences.map((place) => `${place.file}:${place.first}-${place.last}`).join('  ')}`;
const touched = classes.filter(class_touched);
const rest = classes.filter((one) => !class_touched(one));
const report = [];
if (touched.length > 0) report.push(`  touched by this change (${touched.length}):`, ...touched.map(class_say));
if (rest.length > 0) report.push(`  ${touched.length > 0 ? 'the rest' : changed === null ? 'the base is not known, so none can be put first; all' : 'none touched by this change; all'} (${rest.length}):`, ...rest.map(class_say));
console.log(report.length === 0 ? 'clone-check: no clone anywhere.' : `clone-check: every clone class, largest first:\n${report.join('\n')}`);

for (const one of risen) faults.push(`${one.workspace}: ${one.count} duplicated tokens, its ceiling is ${one.ceiling}: a clone is new or has grown; the classes with a place there are listed above`);
for (const one of fallen) faults.push(`${one.workspace}: duplicated tokens fell to ${one.count} (ceiling ${one.ceiling}) — good. Lower it in ${BASELINE_FILE} as part of this change (npm run lint:clones -- --lower), so the improvement locks in.`);

if (faults.length > 0) {
  console.error(`clone-check: ${faults.length} fault(s) (${files.length} files, ${seconds} s):`);
  for (const fault of faults) console.error(`  ${fault}`);
  process.exitCode = 1;
} else {
  const sum = Object.values(counts).reduce((all, rules) => all + rules[RULE], 0);
  console.log(`clone-check: ${total} clone class(es), ${sum} duplicated tokens over ${workspaces.size} workspace(s) (${files.length} files, ${seconds} s), each workspace at its ceiling.`);
}
