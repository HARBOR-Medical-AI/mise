/**
 * @file The jest coverage thresholds may rise in a change, and never fall.
 *
 * Each workspace's jest reads its `coverageThreshold` from the
 * `coverageThreshold` section of `scripts/ratchet-baseline.json`
 * (`scripts/lib/coverageThreshold.cjs`). This holds that section to the
 * same section at the change's base (`scripts/lib/ratchetBase.mjs` says
 * which commit that is): a threshold lower here, or one the base had and
 * this change dropped, fails. And it loads every workspace's jest
 * configuration and holds what jest will enforce to the section: a
 * configuration whose thresholds are not the section's (written into it by
 * hand, or left out) fails, so a threshold cannot be lowered beside the
 * file either. Nor may a `test` script undo them: one that gives jest
 * thresholds of its own, turns coverage off, passes with no tests or names
 * another configuration fails. And a new path key beside `global` fails:
 * jest measures the files it names apart, which takes them out of the
 * global threshold.
 *
 * A base whose baseline file has no `coverageThreshold` section is from
 * before this check, and holds nothing to compare with.
 *
 * Run via `npm run lint:coverage-thresholds`.
 *
 * @module
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BASELINE_FILE, base_resolve, fileAtCommit_read } from './lib/ratchetBase.mjs';

/** The measures a threshold may name. */
const MEASURES = ['statements', 'branches', 'functions', 'lines'];

/** The jest configuration files a workspace may have, in the kinds this repository writes. */
const JEST_CONFIGS = ['jest.config.cjs', 'jest.config.mjs', 'jest.config.js'];

/**
 * Reads the `coverageThreshold` section: workspace → glob (`global`, or a
 * path pattern) → measure → a percentage. Anything else is refused: a
 * threshold that is not a number compares as neither above nor below, and
 * jest takes a negative one as a count of what may stay uncovered, which
 * this check does not order.
 *
 * @param {string} text - The baseline file's text.
 * @param {string} where - What the text is, for the words.
 * @returns {Record<string, Record<string, Record<string, number>>> | null} The section; null when the file has none.
 * @throws {Error} When the text is not JSON, or the section is not thresholds.
 */
export function thresholds_read(text, where) {
  let parsed;
  try { parsed = JSON.parse(text); } catch (error) { throw new Error(`${where} is not JSON: ${error.message}`); }
  const section = parsed?.coverageThreshold;
  if (section === undefined) return null;
  const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!isMap(section)) throw new Error(`${where}: "coverageThreshold" is not a map of workspaces`);
  for (const [workspace, globs] of Object.entries(section)) {
    if (!isMap(globs)) throw new Error(`${where}: the thresholds of ${workspace} are not a map`);
    for (const [glob, measures] of Object.entries(globs)) {
      if (!isMap(measures)) throw new Error(`${where}: the thresholds of ${workspace} for ${glob} are not a map`);
      for (const [measure, pct] of Object.entries(measures)) {
        if (!MEASURES.includes(measure)) throw new Error(`${where}: ${workspace} ${glob} names "${measure}", which is not one of ${MEASURES.join(', ')}`);
        if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100) throw new Error(`${where}: the ${measure} threshold of ${workspace} for ${glob} is not a percentage (${JSON.stringify(pct)})`);
      }
    }
  }
  return section;
}

/**
 * Compares the thresholds with the same section at the base.
 *
 * @param {Record<string, Record<string, Record<string, number>>>} here - The thresholds committed in this change.
 * @param {Record<string, Record<string, Record<string, number>>>} atBase - The same section at the base.
 * @returns {string[]} One line per threshold lower here than at the base, that the base had and this change dropped, or
 * that names a path the base's did not (jest takes the files such a key names out of the global measure).
 */
export function thresholds_compare(here, atBase) {
  const faults = [];
  for (const [workspace, globs] of Object.entries(here)) {
    for (const glob of Object.keys(globs)) {
      if (glob !== 'global' && atBase[workspace]?.[glob] === undefined) faults.push(`${workspace}: a threshold for ${glob} is new; jest measures the files it names apart from the global threshold, so a path key may not be added.`);
    }
  }
  for (const [workspace, globs] of Object.entries(atBase)) {
    for (const [glob, measures] of Object.entries(globs)) {
      for (const [measure, was] of Object.entries(measures)) {
        const now = here[workspace]?.[glob]?.[measure];
        if (now === undefined) faults.push(`${workspace}: the ${measure} threshold for ${glob} (${was}) was removed; a threshold may only rise.`);
        else if (now < was) faults.push(`${workspace}: the ${measure} threshold for ${glob} was lowered from ${was} to ${now}; a threshold may only rise.`);
      }
    }
  }
  return faults;
}

/**
 * Loads each workspace's jest configuration and reads the thresholds jest will enforce.
 *
 * @param {string} root - The repository.
 * @returns {Promise<Map<string, unknown>>} Each workspace that has a jest configuration, and its `coverageThreshold` (undefined when none).
 */
export async function configThresholds_read(root) {
  const require = createRequire(import.meta.url);
  const found = new Map();
  for (const group of ['packages', 'apps']) {
    if (!existsSync(join(root, group))) continue;
    for (const name of readdirSync(join(root, group)).sort()) {
      const file = JEST_CONFIGS.map((one) => join(root, group, name, one)).find((path) => existsSync(path));
      if (file === undefined) continue;
      const config = file.endsWith('.cjs') ? require(file) : (await import(pathToFileURL(file).href)).default;
      found.set(`${group}/${name}`, config?.coverageThreshold);
    }
  }
  return found;
}

/**
 * Holds what each jest configuration enforces to the section.
 *
 * @param {Map<string, unknown>} configs - What `configThresholds_read` gave.
 * @param {Record<string, Record<string, Record<string, number>>>} section - The section committed here.
 * @returns {string[]} One line per workspace whose jest does not enforce the section's thresholds, or that the section names and has no jest.
 */
export function configs_judge(configs, section) {
  const faults = [];
  for (const [workspace, enforced] of configs) {
    const kept = section[workspace];
    if (enforced === undefined && kept === undefined) continue;
    if (kept === undefined) faults.push(`${workspace}: its jest configuration sets coverage thresholds of its own; they belong in ${BASELINE_FILE} ("coverageThreshold"), read by scripts/lib/coverageThreshold.cjs.`);
    else if (JSON.stringify(enforced) !== JSON.stringify(kept)) faults.push(`${workspace}: its jest configuration enforces ${JSON.stringify(enforced ?? null)}, not ${BASELINE_FILE}'s ${JSON.stringify(kept)}; read them with coverageThreshold_read('${workspace}').`);
  }
  for (const workspace of Object.keys(section)) if (!configs.has(workspace)) faults.push(`${workspace}: ${BASELINE_FILE} keeps coverage thresholds for it, and it has no jest configuration to enforce them.`);
  return faults;
}

/** A `test` script's words that would let coverage, or the tests themselves, go unheld. */
const UNHOLDING = [/--coverageThreshold\b/, /--coverage=false\b/, /--no-coverage\b/, /--passWithNoTests\b/];

/** A `--config` (or `-c`) a `test` script gives jest, and its value. */
const CONFIG_GIVEN = /(?:^|\s)(?:--config|-c)(?:=|\s+)['"]?([^\s'"]+)/g;

/**
 * Holds every `test` script, the root's and each workspace's, to running its own jest as configured: none may
 * give jest thresholds of its own, turn coverage off, pass with no tests, or name a configuration other than
 * the workspace's own.
 *
 * @param {string} root - The repository.
 * @returns {string[]} One line per script that does.
 */
export function testScripts_judge(root) {
  const faults = [];
  const places = [''];
  for (const group of ['packages', 'apps']) {
    if (!existsSync(join(root, group))) continue;
    for (const name of readdirSync(join(root, group)).sort()) if (existsSync(join(root, group, name, 'package.json'))) places.push(`${group}/${name}`);
  }
  for (const place of places) {
    if (!existsSync(join(root, place, 'package.json'))) continue;
    const script = JSON.parse(readFileSync(join(root, place, 'package.json'), 'utf8')).scripts?.test;
    if (typeof script !== 'string') continue;
    const who = place === '' ? 'the root' : place;
    for (const word of UNHOLDING) if (word.test(script)) faults.push(`${who}: its test script gives jest ${script.match(word)[0]}, which lets what it tests go unheld.`);
    for (const [, given] of script.matchAll(CONFIG_GIVEN)) {
      const own = place !== '' && JEST_CONFIGS.some((name) => resolve(root, place, given) === resolve(root, place, name));
      if (!own) faults.push(`${who}: its test script gives jest --config ${given}, which is not its own jest configuration.`);
    }
  }
  return faults;
}

/** Runs the check; the exit status is whether it passed. */
async function main() {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url)));
  const faults = [];
  let section;
  try {
    section = thresholds_read(readFileSync(join(root, BASELINE_FILE), 'utf8'), BASELINE_FILE);
  } catch (error) {
    console.error(`coverage-thresholds: ${error.message}`);
    process.exit(1);
  }
  if (section === null) {
    console.error(`coverage-thresholds: ${BASELINE_FILE} has no "coverageThreshold" section: nothing holds the thresholds`);
    process.exit(1);
  }
  try {
    const base = base_resolve(process.env, root);
    const text = fileAtCommit_read(base.sha, BASELINE_FILE, root);
    const atBase = text === null ? null : thresholds_read(text, `${BASELINE_FILE} at the base (${base.sha.slice(0, 8)})`);
    if (atBase !== null) faults.push(...thresholds_compare(section, atBase).map((line) => `${line} (base: ${base.how}, ${base.sha.slice(0, 8)})`));
  } catch (error) {
    faults.push(`the thresholds could not be compared with the base's: ${error.message}`);
  }
  faults.push(...configs_judge(await configThresholds_read(root), section));
  faults.push(...testScripts_judge(root));
  if (faults.length > 0) {
    console.error(`coverage-thresholds: ${faults.length} fault(s):`);
    for (const line of faults) console.error(`  ${line}`);
    process.exit(1);
  }
  console.log(`coverage-thresholds: ${Object.keys(section).length} workspaces' jest enforce ${BASELINE_FILE}'s thresholds, none lower than the base's.`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
