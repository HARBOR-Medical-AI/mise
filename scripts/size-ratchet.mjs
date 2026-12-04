#!/usr/bin/env node
/**
 * @file The size ratchet: each workspace's lines of code may only fall.
 *
 * Counts the lines of code in the sources of every workspace
 * (`packages/<name>/src` and `apps/<name>/src`: `.ts`, `.js`, `.mjs` and
 * their kin; tests kept under `src` are left out, as they are by the cast
 * ratchet) and compares each workspace's count with its committed
 * ceiling, the `code` section of `scripts/ratchet-baseline.json`. A
 * workspace not named there has a ceiling of zero.
 *
 * A line of code is a line on which a token of the program stands. A
 * comment is not one, nor is a blank line: what explains the code costs
 * nothing here. Lines are read as the compiler reads them
 * (`ts.createSourceFile`, then each token of the tree), so a string or a
 * template that holds `//` or `/*` is code, and each line of a template
 * that runs over several is code.
 *
 * A count above its ceiling fails. A count below it fails too, with the
 * instruction to lower the ceiling in the same change (`--lower` writes
 * it), so what was taken out cannot quietly be put back elsewhere. The
 * ceilings themselves cannot rise: they are compared with the same
 * section as it stood at the change's base (`scripts/lib/ratchetBase.mjs`),
 * and one higher here than there fails. A base whose baseline file has no
 * `code` section is from before this ratchet, and holds nothing to compare
 * with.
 *
 * Usage: node scripts/size-ratchet.mjs [--root <dir>] [--lower]
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { base_resolve, ceilings_compare, ceilings_read, fileAtCommit_read } from './lib/ratchetBase.mjs';

/** The baseline file, from the repository's root. */
const BASELINE_FILE = 'scripts/ratchet-baseline.json';

/** The section of the baseline file that holds the ceilings. */
const SECTION = 'code';

/** The sources read: TypeScript and JavaScript, modules and scripts. */
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** A test kept beside the code it tests: not counted. */
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** The kind a file is parsed as, by its extension. */
const SCRIPT_KIND = { ts: ts.ScriptKind.TS, mts: ts.ScriptKind.TS, cts: ts.ScriptKind.TS, tsx: ts.ScriptKind.TSX, jsx: ts.ScriptKind.JSX };

/**
 * Lists the sources under a folder, tests left out.
 *
 * @param {string} dir - The folder.
 * @returns {string[]} The files; none when the folder is not there.
 */
function sources_list(dir) {
  if (!existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules' && entry.name !== 'dist' && entry.name !== '__tests__') found.push(...sources_list(path)); }
    else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) found.push(path);
  }
  return found.sort();
}

/**
 * Counts the lines of code in a source: the lines a token of the program
 * stands on. Comments (doc blocks among them) and blank lines are not
 * counted; a line inside a string or a template that spans lines is.
 *
 * @param {string} text - The source.
 * @param {string} name - Its file name, whose extension says how it is parsed.
 * @returns {number} Its lines of code.
 */
export function codeLines_count(text, name) {
  const extension = /\.([a-z]+)$/.exec(name)?.[1] ?? 'ts';
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false, SCRIPT_KIND[extension] ?? ts.ScriptKind.JS);
  const lines = new Set();
  const visit = (node) => {
    // A doc block is a node of its own in the tree, and a comment.
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(source);
    if (children.length > 0) { for (const child of children) visit(child); return; }
    const start = node.getStart(source);
    if (node.end <= start) return;
    const first = source.getLineAndCharacterOfPosition(start).line;
    const last = source.getLineAndCharacterOfPosition(node.end - 1).line;
    for (let line = first; line <= last; line++) lines.add(line);
  };
  visit(source);
  return lines.size;
}

/**
 * Counts the lines of code of every workspace under a root.
 *
 * @param {string} root - The repository.
 * @returns {{ counts: Record<string, number>, files: number }} Each workspace's lines of code, and the files read.
 */
export function code_count(root) {
  const counts = {};
  let files = 0;
  for (const group of ['packages', 'apps']) {
    if (!existsSync(join(root, group))) continue;
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sources = sources_list(join(root, group, entry.name, 'src'));
      if (sources.length === 0) continue;
      files += sources.length;
      counts[`${group}/${entry.name}`] = sources.reduce((sum, file) => sum + codeLines_count(readFileSync(file, 'utf8'), file), 0);
    }
  }
  return { counts, files };
}

/**
 * Judges the counts against the ceilings.
 *
 * @param {Record<string, number>} counts - Each workspace's lines of code.
 * @param {Record<string, number>} ceilings - The committed ceilings.
 * @returns {{ risen: string[], fallen: string[] }} A line per workspace above its ceiling, and one per workspace below it.
 */
export function code_judge(counts, ceilings) {
  const risen = [];
  const fallen = [];
  for (const workspace of [...new Set([...Object.keys(counts), ...Object.keys(ceilings)])].sort()) {
    const count = counts[workspace] ?? 0;
    const ceiling = ceilings[workspace] ?? 0;
    if (count > ceiling) risen.push(`${workspace}: ${count} lines of code, its ceiling is ${ceiling} (+${count - ceiling}). Code may not grow: take out as much as is put in. Comments and blank lines are not counted.`);
    else if (count < ceiling) fallen.push(`${workspace}: lines of code fell to ${count} (ceiling ${ceiling}) — good. Lower it in ${BASELINE_FILE} as part of this change (npm run lint:size -- --lower), so the improvement locks in.`);
  }
  return { risen, fallen };
}

/** Runs the check; the exit status is whether it passed. */
function main() {
  const argv = process.argv.slice(2);
  const root = resolve(argv.includes('--root') ? argv[argv.indexOf('--root') + 1] : fileURLToPath(new URL('..', import.meta.url)));
  const lowering = argv.includes('--lower');
  const baselinePath = join(root, BASELINE_FILE);
  let kept;
  let ceilings;
  try {
    const text = readFileSync(baselinePath, 'utf8');
    kept = JSON.parse(text);
    ceilings = ceilings_read(text, SECTION, BASELINE_FILE);
  } catch (error) {
    console.error(`size-ratchet: ${error.message}`);
    process.exit(2);
  }
  const { counts, files } = code_count(root);
  const { risen, fallen } = code_judge(counts, ceilings);
  const faults = [...risen];
  // A walk that read nothing has checked nothing.
  if (files === 0) faults.push(`no source file was found under ${root}: nothing was counted`);
  // The ceilings as they would stand: as committed, or (for --lower) lowered to what was counted.
  const next = lowering ? Object.fromEntries(Object.entries(ceilings).map(([workspace, ceiling]) => [workspace, Math.min(ceiling, counts[workspace] ?? 0)]).filter(([, ceiling]) => ceiling > 0)) : ceilings;
  if (!lowering) faults.push(...fallen);
  // Against the base: a ceiling raised in the same change as the code it admits is no ceiling.
  try {
    const base = base_resolve(process.env, root);
    const text = fileAtCommit_read(base.sha, BASELINE_FILE, root);
    if (text !== null && JSON.parse(text)[SECTION] !== undefined) {
      const atBase = ceilings_read(text, SECTION, `${BASELINE_FILE} at the base (${base.sha.slice(0, 8)})`);
      faults.push(...ceilings_compare(next, atBase, SECTION).map((line) => `${line} (base: ${base.how}, ${base.sha.slice(0, 8)})`));
    }
  } catch (error) {
    faults.push(`the ceilings could not be compared with the base's: ${error.message}`);
  }
  if (faults.length > 0) {
    console.error(`size-ratchet: ${faults.length} fault(s):`);
    for (const fault of faults) console.error(`  ${fault}`);
    if (lowering) console.error('size-ratchet: nothing lowered: the tree does not pass as it is.');
    process.exit(1);
  }
  const total = Object.values(counts).reduce((sum, one) => sum + one, 0);
  const listed = Object.entries(counts).map(([workspace, count]) => `${workspace} ${count}`).join(', ');
  if (lowering) {
    kept[SECTION] = next;
    writeFileSync(baselinePath, `${JSON.stringify(kept, null, 2)}\n`);
    console.log(`size-ratchet: the ceilings are lowered to the counts, none raised: ${listed}.`);
    return;
  }
  console.log(`size-ratchet: ${total} lines of code over ${Object.keys(counts).length} workspaces (${files} files), each at its ceiling: ${listed}.`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
