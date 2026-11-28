#!/usr/bin/env node
/**
 * @file Host-write ratchet: every place source code can change this machine's disk, start a program, or load
 * code it cannot be seen loading, is a reviewed call site.
 *
 * What a download writes is placed and written by fond alone (packages/fond/src/placedPath.ts). Everything else
 * that writes the host (config, caches, tokens, state, staging) is listed here, one entry per concrete call, by
 * file, enclosing function and callee, with its count; any new one fails until it is listed with a reason. Read by
 * syntax, not by text:
 *
 * - fs, fs/promises, node:fs, node:fs/promises in any import spelling (namespace, default, named, aliased),
 *   `require`, `createRequire(...)(...)`, `await import(...)`, `process.getBuiltinModule(...)`: a write call on
 *   such a binding is a site; any other use of the binding that is not a plain call of a reading function
 *   (computed access, passing it as a value) is a site too, since what it does cannot be read.
 * - Every child_process call is a site (a program can write anything).
 * - A computed module specifier, `process.binding`, `process.dlopen` are sites; `eval`, `new Function`, `vm` and a
 *   `Worker` with `eval: true` are refused outright.
 * - A third-party package must be on the reviewed list (scripts/host-writes-packages.json) as a non-writer or a
 *   writer; importing a writer is a site; an unlisted package fails until classified.
 * - `operatorFolder_place` / `operatorFile_place` (fond's operator origin) are called only from the declared
 *   sites, with the declared argument.
 * - A module that reads CUBE listings and has a host-write site that is not a reviewed exemption is reported:
 *   a download path must go through fond.
 *
 * Run via `npm run lint:host-writes`; `--write-baseline` records today's sites (new ones need a reason added).
 *
 * @module
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'scripts', 'host-writes-baseline.json');
const PACKAGES = join(ROOT, 'scripts', 'host-writes-packages.json');

/** fs functions that only read (a call of one of these is not a site). Anything else on an fs binding is. */
const FS_READS = new Set([
  'access', 'accessSync', 'constants', 'createReadStream', 'exists', 'existsSync', 'fstat', 'fstatSync', 'lstat',
  'lstatSync', 'opendir', 'opendirSync', 'read', 'readdir', 'readdirSync', 'readFile', 'readFileSync', 'readlink',
  'readlinkSync', 'readSync', 'realpath', 'realpathSync', 'stat', 'statfs', 'statfsSync', 'statSync', 'watch',
  'watchFile', 'unwatchFile', 'Dirent', 'Stats', 'promises', 'close', 'closeSync',
]);
const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
const PROCESS_MODULES = new Set(['child_process', 'node:child_process']);
const CODE_MODULES = new Set(['vm', 'node:vm']);

/** fond's operator origin: where it may be called, and with what. */
const OPERATOR_SITES = [
  { file: 'packages/salsa/src/files/download.ts', args: ['destination'] },
  { file: 'packages/brasa/src/builtins/berth/berth.ts', args: ['folder'] },
  { file: 'packages/chell/src/core/deliveryPlace.ts', args: ['resolved'] },
];
const OPERATOR_FUNCTIONS = new Set(['operatorFolder_place', 'operatorFile_place']);
/** Names whose import marks a module as reading CUBE listings. */
const LISTING_NAMES = new Set(['files_listRecursive', 'files_listRecursiveChecked', 'files_path_isDirectory', 'FsItem', 'ListedRow', 'remoteTree_list', 'deliveryRows_list']);

/**
 * The source files to read.
 *
 * @param base - The repository root.
 * @returns Their paths, relative to the root.
 */
function sources_list(base) {
  const found = [];
  for (const group of ['packages', 'apps']) {
    const top = join(base, group);
    if (!existsSync(top)) continue;
    for (const name of readdirSync(top)) {
      const src = join(top, name, 'src');
      if (existsSync(src)) tree_walk(src, found);
    }
  }
  return found.map((file) => relative(base, file)).sort();
}

/**
 * Walks a folder for TypeScript sources (not declarations).
 *
 * @param folder - The folder.
 * @param found - Where they go.
 */
function tree_walk(folder, found) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const full = join(folder, entry.name);
    if (entry.isDirectory()) tree_walk(full, found);
    else if (/\.(ts|tsx|mts|cts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) found.push(full);
  }
}

/**
 * The name of the function a node is inside, for the site key.
 *
 * @param node - The node.
 * @returns The enclosing function's name, or `<module>`.
 */
function enclosing_name(node) {
  for (let at = node.parent; at; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at) || ts.isFunctionExpression(at)) && at.name) return at.name.getText();
    if ((ts.isArrowFunction(at) || ts.isFunctionExpression(at)) && at.parent && ts.isVariableDeclaration(at.parent)) return at.parent.name.getText();
    if ((ts.isArrowFunction(at) || ts.isFunctionExpression(at)) && at.parent && ts.isPropertyAssignment(at.parent)) return at.parent.name.getText();
  }
  return '<module>';
}

/**
 * The module a string literal names, when the node is one.
 *
 * @param node - The node.
 * @returns The specifier, or null.
 */
function literal_read(node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
}

/**
 * Reads one file: its sites, its refusals, its packages, its operator calls, whether it reads listings.
 *
 * @param base - The repository root.
 * @param file - The file, relative.
 * @returns What it holds.
 */
export function file_read(base, file) {
  const text = readFileSync(join(base, file), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = { sites: [], refusals: [], packages: new Set(), operatorCalls: [], listing: false };
  const fsBindings = new Map(); // local name -> 'namespace' | function name
  const processBindings = new Set();
  const site_add = (node, callee) => { found.sites.push(`${file}::${enclosing_name(node)}::${callee}`); };
  const binding_note = (moduleName, clause) => {
    const fsModule = FS_MODULES.has(moduleName);
    const processModule = PROCESS_MODULES.has(moduleName);
    if (!clause) return;
    if (clause.name) {
      if (fsModule) fsBindings.set(clause.name.text, 'namespace');
      if (processModule) processBindings.add(clause.name.text);
    }
    const named = clause.namedBindings;
    if (!named) return;
    if (ts.isNamespaceImport(named)) {
      if (fsModule) fsBindings.set(named.name.text, 'namespace');
      if (processModule) processBindings.add(named.name.text);
      return;
    }
    for (const element of named.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (fsModule) fsBindings.set(element.name.text, imported);
      if (processModule) processBindings.add(element.name.text);
      if (LISTING_NAMES.has(imported)) found.listing = true;
    }
  };
  const package_note = (specifier) => {
    if (specifier.startsWith('.') || specifier.startsWith('node:') || specifier.startsWith('@fnndsc/') || specifier.startsWith('/')) return;
    const parts = specifier.split('/');
    const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    if (require('node:module').builtinModules.includes(name)) return;
    found.packages.add(name);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const moduleName = literal_read(node.moduleSpecifier);
      if (moduleName !== null && !node.importClause?.isTypeOnly) {
        binding_note(moduleName, node.importClause);
        package_note(moduleName);
        if (CODE_MODULES.has(moduleName)) found.refusals.push(`${file}: imports ${moduleName} (code from a string is not read by this lint)`);
      }
      return;
    }
    if (ts.isCallExpression(node)) call_judge(node);
    if (ts.isNewExpression(node)) new_judge(node);
    if (ts.isIdentifier(node) && fsBindings.has(node.text) && fsBindings.get(node.text) === 'namespace') value_judge(node);
    ts.forEachChild(node, visit);
  };
  const call_judge = (node) => {
    const callee = node.expression;
    if (ts.isIdentifier(callee) && callee.text === 'eval') found.refusals.push(`${file}: eval`);
    if (ts.isIdentifier(callee) && (callee.text === 'require' || callee.text === 'createRequire')) {
      const name = literal_read(node.arguments[0]);
      if (callee.text === 'require' && name === null) site_add(node, 'require(computed)');
      if (name !== null && (FS_MODULES.has(name) || PROCESS_MODULES.has(name))) site_add(node, `require(${name})`);
    }
    if (callee.kind === ts.SyntaxKind.ImportKeyword) {
      const name = literal_read(node.arguments[0]);
      if (name === null) site_add(node, 'import(computed)');
      else if (FS_MODULES.has(name) || PROCESS_MODULES.has(name)) site_add(node, `import(${name})`);
      else package_note(name);
    }
    if (ts.isPropertyAccessExpression(callee) && callee.expression.getText() === 'process' && ['getBuiltinModule', 'binding', 'dlopen'].includes(callee.name.text)) site_add(node, `process.${callee.name.text}`);
    if (ts.isIdentifier(callee) && fsBindings.has(callee.text)) {
      const fn = fsBindings.get(callee.text);
      if (fn !== 'namespace' && !FS_READS.has(fn)) site_add(node, `fs.${fn}`);
    }
    if (ts.isIdentifier(callee) && processBindings.has(callee.text)) site_add(node, `child_process.${callee.text}`);
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && processBindings.has(callee.expression.text)) site_add(node, `child_process.${callee.name.text}`);
    if (ts.isIdentifier(callee) && OPERATOR_FUNCTIONS.has(callee.text)) found.operatorCalls.push({ fn: callee.text, arg: node.arguments[0]?.getText() ?? '', line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
  };
  const new_judge = (node) => {
    const name = node.expression.getText();
    if (name === 'Function') found.refusals.push(`${file}: new Function`);
    if (name === 'Worker' && node.arguments?.[1] && /eval\s*:\s*true/.test(node.arguments[1].getText())) found.refusals.push(`${file}: Worker with eval`);
    if (/(^|\.)WriteStream$/.test(name)) site_add(node, 'fs.WriteStream');
  };
  const value_judge = (node) => {
    const parent = node.parent;
    if (ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isImportSpecifier(parent)) return;
    // fs.readFileSync(...): a read; fs.writeFileSync(...), fs.promises.writeFile(...): a site.
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
      let member = parent.name.text;
      let access = parent;
      if (member === 'promises' && ts.isPropertyAccessExpression(access.parent) && access.parent.expression === access) {
        access = access.parent;
        member = access.name.text;
      }
      if (FS_READS.has(member)) return;
      site_add(node, `fs.${member}`);
      return;
    }
    // Anything else (computed access, passed as a value, spread): what it does cannot be read here.
    site_add(node, 'fs(unresolved)');
  };
  visit(source);
  return found;
}

/**
 * Reads every source file and judges it against the baseline and the package list.
 *
 * @param base - The repository root.
 * @param baseline - Reviewed sites: key -> { count, reason }.
 * @param packages - Reviewed packages: name -> 'reader' | 'writer'.
 * @returns The faults, and the sites counted.
 */
export function repo_judge(base, baseline, packages) {
  const faults = [];
  const counts = new Map();
  for (const file of sources_list(base)) {
    const found = file_read(base, file);
    faults.push(...found.refusals);
    for (const site of found.sites) counts.set(site, (counts.get(site) ?? 0) + 1);
    for (const name of found.packages) {
      if (!(name in packages)) faults.push(`${file}: imports ${name}, a package not yet classified (scripts/host-writes-packages.json: reader or writer)`);
      else if (packages[name] === 'writer') counts.set(`${file}::<module>::package:${name}`, (counts.get(`${file}::<module>::package:${name}`) ?? 0) + 1);
    }
    for (const call of found.operatorCalls) {
      // fond's own placing builds on its operator origin internally.
      if (file === 'packages/fond/src/placedPath.ts') continue;
      const allowed = OPERATOR_SITES.find((one) => one.file === file);
      if (!allowed || !allowed.args.includes(call.arg)) faults.push(`${file}:${call.line}: ${call.fn}(${call.arg}) is not a declared operator site (fond's operator origin is for the destination the operator named)`);
    }
    if (found.listing) {
      for (const site of new Set(found.sites)) {
        if (!(baseline[site]?.reason ?? '').startsWith('reviewed:')) faults.push(`${site}: a module that reads CUBE listings writes the host outside fond's writers (a reviewed exemption needs a "reviewed:" reason)`);
      }
    }
  }
  for (const [site, count] of counts) {
    const listed = baseline[site];
    if (!listed) faults.push(`${site}: a host write not yet reviewed (add it to scripts/host-writes-baseline.json with its reason)`);
    else if (count > listed.count) faults.push(`${site}: ${count} calls, ${listed.count} reviewed`);
  }
  return { faults, counts };
}

/** Runs the ratchet. */
function main() {
  const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
  const packages = existsSync(PACKAGES) ? JSON.parse(readFileSync(PACKAGES, 'utf8')) : {};
  const { faults, counts } = repo_judge(ROOT, baseline, packages);
  if (process.argv.includes('--write-baseline')) {
    const written = {};
    for (const [site, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) written[site] = { count, reason: baseline[site]?.reason ?? 'existing before B4 (review when touched)' };
    writeFileSync(BASELINE, `${JSON.stringify(written, null, 2)}\n`);
    console.log(`host-writes: recorded ${counts.size} site(s)`);
    return;
  }
  if (faults.length > 0) {
    console.error(`host-writes: ${faults.length} fault(s):`);
    for (const fault of faults) console.error(`  ${fault}`);
    process.exit(1);
  }
  const lower = [...counts].filter(([site, count]) => baseline[site] && count < baseline[site].count).length;
  console.log(`host-writes: ${counts.size} reviewed host-write site(s) hold${lower > 0 ? `; ${lower} fell (lower them with --write-baseline)` : ''}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
