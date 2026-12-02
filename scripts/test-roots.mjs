/**
 * @file Every test file in a workspace is one its jest runs.
 *
 * A test file that no jest root reaches never runs, and never fails: it
 * reads as coverage that is not there. This lists each workspace's test
 * files (a `*.test.*` or `*.spec.*` file, tracked or not yet tracked, under
 * `packages/*` or `apps/*`) and asks that workspace's jest which files it
 * would run (`jest --listTests`, so its own `roots`, `testMatch` and
 * ignore patterns decide). A test file jest does not list fails the check,
 * as does one in a workspace that has no jest configuration.
 *
 * Run over this repository by `npm run test:ratchets` (scripts/ratchets.test.mjs),
 * after the dependencies are installed; by hand, `node scripts/test-roots.mjs [root]`.
 *
 * @module
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A test file, by its name: what a jest `testMatch` of `*.test.*` or `*.spec.*` would take. */
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** The jest configuration files a workspace may have. */
const JEST_CONFIGS = ['jest.config.js', 'jest.config.cjs', 'jest.config.mjs', 'jest.config.ts', 'jest.config.json'];

/**
 * Lists the test files git knows of under a workspace, tracked or not yet tracked, that are there.
 *
 * @param {string} root - The repository.
 * @param {string} workspace - The workspace, from the root.
 * @returns {string[]} The test files, from the root.
 */
function testFiles_list(root, workspace) {
  const listing = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', workspace], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return listing.split('\0').filter((path) => path !== '' && TEST_FILE.test(path) && existsSync(join(root, path)));
}

/**
 * Asks a workspace's jest which test files it would run.
 *
 * @param {string} root - The repository.
 * @param {string} workspace - The workspace, from the root.
 * @returns {Set<string>} The files, from the root.
 * @throws {Error} When jest cannot list them.
 */
function jestFiles_list(root, workspace) {
  const jest = join(root, 'node_modules', 'jest', 'bin', 'jest.js');
  const said = execFileSync(process.execPath, [jest, '--listTests', '--json'], { cwd: join(root, workspace), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  return new Set(JSON.parse(said).map((file) => relative(root, file)));
}

/**
 * Finds the test files no jest root reaches, in every workspace.
 *
 * @param {string} root - The repository.
 * @returns {{ checked: number, faults: string[] }} How many test files were found, and a line per one jest does not run.
 */
export function testRoots_check(root) {
  const faults = [];
  let checked = 0;
  for (const group of ['packages', 'apps']) {
    if (!existsSync(join(root, group))) continue;
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      const workspace = `${group}/${entry.name}`;
      if (!entry.isDirectory() || !existsSync(join(root, workspace, 'package.json'))) continue;
      const files = testFiles_list(root, workspace);
      if (files.length === 0) continue;
      checked += files.length;
      if (!JEST_CONFIGS.some((name) => existsSync(join(root, workspace, name)))) {
        for (const file of files) faults.push(`${file}: ${workspace} has no jest configuration, so nothing runs it`);
        continue;
      }
      let listed;
      try {
        listed = jestFiles_list(root, workspace);
      } catch (error) {
        faults.push(`${workspace}: its jest could not list its tests: ${String(error.stderr ?? error.message).trim().split('\n')[0]}`);
        continue;
      }
      for (const file of files) if (!listed.has(file)) faults.push(`${file}: no root of ${workspace}'s jest reaches it, so it never runs`);
    }
  }
  return { checked, faults };
}

/** Runs the check; the exit status is whether it passed. */
function main() {
  const root = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url));
  const { checked, faults } = testRoots_check(root);
  if (checked === 0) {
    console.error('test-roots: no test file was found: nothing was checked');
    process.exit(1);
  }
  if (faults.length > 0) {
    console.error(`test-roots: ${faults.length} test file(s) that jest does not run:`);
    for (const line of faults) console.error(`  ${line}`);
    console.error('Move each under a jest root of its workspace, or remove it with the reason.');
    process.exit(1);
  }
  console.log(`test-roots: all ${checked} test files are run by their workspace's jest.`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) main();
