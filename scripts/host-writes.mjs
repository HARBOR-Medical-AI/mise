#!/usr/bin/env node
/**
 * @file Host-write ratchet: every place source code can change this machine's disk, start a program, or run code
 * it cannot be seen running, is a reviewed call site.
 *
 * What a download writes is placed and written by fond alone (packages/fond/src/placedPath.ts). Everything else
 * that writes the host (config, caches, tokens, state, staging) is listed here, one entry per call site, by file,
 * enclosing function and callee, with its count and the reviewed purpose; a new one fails until it is listed, and
 * the list itself is held to the change's base (scripts/lib/ratchetBase.mjs): an entry the base did not have, or a
 * count above the base's, is reviewed on its own, never admitted by growing the list.
 *
 * Read with the TypeScript type checker, not by text: each call is resolved to the declaration it reaches (through
 * aliases, re-exports, variables, destructuring, `.call`/`.apply`, `createRequire`, `globalThis`, element access),
 * and judged by where that declaration lives:
 *
 * - Node's fs, fs/promises (FileHandle methods included): a writing function is a site; a reading one is not.
 * - child_process: every call is a site (a program can write anything).
 * - `require` / a require made by `createRequire`, `import()`: a computed specifier is a site; a literal one names a
 *   module (fs and child_process are sites, a package is classified).
 * - `process.getBuiltinModule`, `process.binding`, `process.dlopen`: sites.
 * - `eval`, `Function`, the vm module, a `Worker` with `eval: true`: refused.
 * - A third-party package must be classified (scripts/host-writes-packages.json); a call into a writer package
 *   is a site; an unclassified one fails.
 * - Re-exporting an fs or child_process binding is a site; an fs module used as a value (passed, computed access)
 *   is a site.
 * - fond's operator origin (`operatorFolder_place`, `operatorFile_place`) is called only from its declared sites
 *   with its declared argument; its capabilities seam (`placedCapabilities_set`) from no source file.
 * - A module that reads CUBE listings and has a host-write site that is not a reviewed exemption is reported.
 *
 * Run via `npm run lint:host-writes`; `--write-baseline` records today's sites, keeping recorded purposes.
 *
 * @module
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { base_resolve, fileAtCommit_read } from './lib/ratchetBase.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_FILE = 'scripts/host-writes-baseline.json';
const PACKAGES_FILE = 'scripts/host-writes-packages.json';

/** fs functions (and FileHandle methods) that only read. */
const FS_READS = new Set([
  'access', 'accessSync', 'createReadStream', 'exists', 'existsSync', 'fstat', 'fstatSync', 'lstat', 'lstatSync',
  'opendir', 'opendirSync', 'read', 'readdir', 'readdirSync', 'readFile', 'readFileSync', 'readlink', 'readlinkSync',
  'readSync', 'readv', 'readvSync', 'realpath', 'realpathSync', 'stat', 'statfs', 'statfsSync', 'statSync', 'watch',
  'watchFile', 'unwatchFile', 'close', 'closeSync', 'readLines', 'readableWebStream', 'glob', 'globSync', 'native',
]);
const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
const PROCESS_MODULES = new Set(['child_process', 'node:child_process']);
const CODE_MODULES = new Set(['vm', 'node:vm']);
/** Node modules besides fs whose functions write a file (a heap snapshot, a report, a database). */
const WRITER_MODULES = new Set(['v8', 'node:v8', 'sqlite', 'node:sqlite']);
const PROCESS_METHODS = new Set(['getBuiltinModule', 'binding', 'dlopen']);

/** fond's operator origin: each reviewed call, by file, enclosing function, callee and argument, with its count. */
const OPERATOR_SITES = [
  { file: 'packages/salsa/src/files/download.ts', fn: 'remoteFile_download', callee: 'operatorFolder_place', arg: 'destination', count: 1 },
  { file: 'packages/salsa/src/files/download.ts', fn: 'remoteFile_download', callee: 'operatorFile_place', arg: 'destination', count: 1 },
  { file: 'packages/salsa/src/files/download.ts', fn: 'remoteFolder_download', callee: 'operatorFolder_place', arg: 'destination', count: 2 },
  { file: 'packages/salsa/src/files/download.ts', fn: 'download_many', callee: 'operatorFolder_place', arg: 'destination', count: 2 },
  { file: 'packages/brasa/src/builtins/berth/berth.ts', fn: 'filePlaces_plan', callee: 'operatorFolder_place', arg: 'folder', count: 2 },
  { file: 'packages/chell/src/core/deliveryPlace.ts', fn: 'deliveryPlacement_resolve', callee: 'operatorFile_place', arg: 'resolved', count: 1 },
  { file: 'packages/chell/src/core/deliveryPlace.ts', fn: 'deliveryPlacement_resolve', callee: 'operatorFolder_place', arg: 'resolved', count: 1 },
  { file: 'packages/fond/src/placedPath.ts', fn: 'operatorFile_place', callee: 'operatorFolder_place', arg: 'path.dirname(target)', count: 1 },
];
const OPERATOR_FUNCTIONS = new Set(['operatorFolder_place', 'operatorFile_place']);
const SEAM_FUNCTIONS = new Set(['placedCapabilities_set']);
/** Functions whose call marks a module as reading CUBE listings. */
const LISTING_FUNCTIONS = new Set(['files_listRecursive', 'files_listRecursiveChecked', 'files_path_isDirectory', 'remoteTree_list', 'deliveryRows_list']);

/**
 * The source files to read, relative to the root.
 *
 * @param base - The repository root.
 * @returns Their paths.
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
  return found.map((file) => relative(base, file).split(sep).join('/')).sort();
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
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name) return at.name.getText();
    if ((ts.isArrowFunction(at) || ts.isFunctionExpression(at)) && at.parent && (ts.isVariableDeclaration(at.parent) || ts.isPropertyAssignment(at.parent))) return at.parent.name.getText();
    if (ts.isFunctionExpression(at) && at.name) return at.name.getText();
  }
  return '<module>';
}

/**
 * Where a declaration lives: the ambient module it is declared in (`fs`, `child_process`…), the package of a
 * node_modules file, or the repository file.
 *
 * @param declaration - The declaration.
 * @returns Its home.
 */
function home_read(declaration) {
  let module = null;
  for (let at = declaration; at; at = at.parent) {
    if (ts.isModuleDeclaration(at) && ts.isStringLiteral(at.name)) {
      module = at.name.text;
      break;
    }
  }
  const file = declaration.getSourceFile().fileName.split(sep).join('/');
  const inModules = file.lastIndexOf('/node_modules/');
  let pkg = null;
  if (inModules >= 0) {
    const rest = file.slice(inModules + '/node_modules/'.length).split('/');
    pkg = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    if (pkg.startsWith('@types/')) pkg = pkg.slice('@types/'.length);
  }
  const lib = /\/typescript\/lib\/lib\.[^/]*\.d\.ts$/.test(file);
  return { module, pkg, lib, file };
}

/**
 * The declaration a call reaches: its resolved signature's, or (for `.call`, `.apply`) the function's own.
 *
 * @param checker - The checker.
 * @param node - The call or new expression.
 * @returns The declaration and the name it is known by, or null.
 */
function reached_read(checker, node) {
  const callee = node.expression;
  if (ts.isPropertyAccessExpression(callee) && ['call', 'apply'].includes(callee.name.text)) {
    const signatures = checker.getTypeAtLocation(callee.expression).getCallSignatures();
    const declaration = signatures[0]?.getDeclaration();
    if (declaration) return { declaration, name: declaration.name?.getText() ?? callee.expression.getText() };
  }
  const signature = checker.getResolvedSignature(node);
  const declaration = signature?.getDeclaration();
  if (!declaration) return null;
  let name = declaration.name?.getText();
  if (!name && declaration.parent && ts.isInterfaceDeclaration(declaration.parent)) name = declaration.parent.name.text;
  return { declaration, name: name ?? '?' };
}

/**
 * The interface a member is declared in, when it is one (FileHandle, Require, Process).
 *
 * @param declaration - The declaration.
 * @returns The interface's name, or null.
 */
function owner_read(declaration) {
  const parent = declaration.parent;
  return parent && (ts.isInterfaceDeclaration(parent) || ts.isClassDeclaration(parent)) && parent.name ? parent.name.text : null;
}

/**
 * The module a string literal names.
 *
 * @param node - The node.
 * @returns The specifier, or null.
 */
function literal_read(node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
}

/**
 * A bare package name from a specifier, or null for a relative, node or workspace one.
 *
 * @param specifier - The specifier.
 * @returns The package.
 */
function package_name(specifier) {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:') || specifier.startsWith('@fnndsc/')) return null;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return builtinModules.includes(name) ? null : name;
}

/**
 * Judges one call or new expression.
 *
 * @param checker - The checker.
 * @param node - The node.
 * @param found - Where sites, refusals and notes go.
 * @param packages - The package classification.
 */
function call_judge(checker, node, found, packages) {
  const site = (callee) => found.sites.push(`${found.file}::${enclosing_name(node)}::${callee}`);
  const reached = reached_read(checker, node);
  const specifier = node.arguments?.[0];
  if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    module_judge(literal_read(specifier), 'import', site, found);
    return;
  }
  // A class constructed by name (`new fs.WriteStream(…)`): judged by the class, whose constructor may be its base's.
  if (ts.isNewExpression(node)) {
    const named = checker.getSymbolAtLocation(node.expression);
    const target = named && named.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(named) : named;
    const declaration = target?.declarations?.[0];
    const home = declaration ? home_read(declaration) : null;
    if (home?.module && FS_MODULES.has(home.module) && target.name === 'WriteStream') {
      site('fs.WriteStream');
      return;
    }
  }
  if (!reached) {
    // A call on `any` (a cast process, a globalThis typed any): its name is all there is to read.
    const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ts.isIdentifier(node.expression) ? node.expression.text : null;
    if (name !== null && ['getBuiltinModule', 'binding', 'dlopen', 'require'].includes(name)) site(`${name}(unresolved)`);
    // A computed or cast callee nothing resolves (`(process as any)[k](…)`, `(Reflect.get(p, k) as any)(…)`,
    // `(f.constructor as any)(code)`): what it reaches cannot be read, so it is a site to review.
    let callee = node.expression;
    while (ts.isParenthesizedExpression(callee) || ts.isAsExpression(callee) || ts.isNonNullExpression(callee)) callee = callee.expression;
    if (name === null && (ts.isElementAccessExpression(callee) || ts.isCallExpression(callee) || ts.isPropertyAccessExpression(callee))) site('a call nothing resolves');
    return;
  }
  const home = home_read(reached.declaration);
  const owner = owner_read(reached.declaration);
  if (home.lib && (reached.name === 'eval' || owner === 'FunctionConstructor' || reached.name === 'FunctionConstructor')) {
    found.refusals.push(`${found.file}: ${reached.name === 'eval' ? 'eval' : 'Function'} (code from a string is not read by this lint)`);
    return;
  }
  if (home.module !== null && CODE_MODULES.has(home.module)) {
    found.refusals.push(`${found.file}: the vm module (code from a string is not read by this lint)`);
    return;
  }
  if (home.pkg === 'node' && ts.isNewExpression(node) && (reached.name === 'Worker' || owner === 'Worker') && node.arguments?.[1] && /\beval\s*:\s*true\b/.test(node.arguments[1].getText())) {
    found.refusals.push(`${found.file}: a Worker with eval`);
    return;
  }
  // A Worker runs code this lint reads only when it names a file of the repository by a literal: a `data:` URL or
  // a path outside it is refused; a source handed in (a seam) is a site to review.
  if (home.pkg === 'node' && ts.isNewExpression(node) && (reached.name === 'Worker' || owner === 'Worker') && !workerSource_isLiteral(node.arguments?.[0])) {
    const given = node.arguments?.[0];
    if (given !== undefined && (ts.isIdentifier(given) || ts.isPropertyAccessExpression(given))) site('Worker(a source handed in)');
    else found.refusals.push(`${found.file}: a Worker on code this lint does not read (a data: URL, or a path not written out)`);
    return;
  }
  if (home.pkg === 'node' && (owner === 'Require' || owner === 'RequireFunction' || owner === 'Module' || (reached.name === 'require' && owner === null))) {
    module_judge(literal_read(specifier), 'require', site, found);
    return;
  }
  if (home.pkg === 'node' && owner === 'Process' && PROCESS_METHODS.has(reached.name)) {
    site(`process.${reached.name}`);
    return;
  }
  if (home.module !== null && FS_MODULES.has(home.module)) {
    // A module function (or a FileHandle method) that is not a read; the WriteStream constructor. Methods of
    // what a read returns (Stats, Dirent, a watcher, a read stream) are not writes.
    if (owner === 'WriteStream') site('fs.WriteStream');
    else if ((owner === null || owner === 'FileHandle' || owner.endsWith('Fn')) && !FS_READS.has(reached.name) && !(owner?.endsWith('Fn') && /^(stat|lstat|readdir|realpath|readFile|readlink|exists|access)/i.test(owner))) site(`${owner === 'FileHandle' ? 'FileHandle' : 'fs'}.${reached.name}`);
    return;
  }
  if (home.module !== null && PROCESS_MODULES.has(home.module)) {
    // Starting a program; a started one's own methods (on, once, kill) start nothing.
    if (owner === null) site(`child_process.${reached.name}`);
    return;
  }
  if (home.module !== null && WRITER_MODULES.has(home.module)) {
    if (/write|snapshot|^DatabaseSync$|^open$/i.test(reached.name) || owner === 'DatabaseSync') site(`${home.module.replace(/^node:/, '')}.${reached.name}`);
    return;
  }
  if (home.pkg === 'node' && owner === 'ProcessReport' && /^write/.test(reached.name)) {
    site(`process.report.${reached.name}`);
    return;
  }
  if (home.pkg !== null && home.pkg !== 'node' && packages[home.pkg] === 'writer') {
    site(`package:${home.pkg}.${reached.name}`);
    return;
  }
  fond_judge(node, reached, home, found);
}

/**
 * Judges a module a require or import names.
 *
 * @param name - The specifier, or null when computed.
 * @param how - `require` or `import`.
 * @param site - Adds a site.
 * @param found - Where package notes go.
 */
function module_judge(name, how, site, found) {
  if (name === null) {
    site(`${how}(computed)`);
    return;
  }
  if (FS_MODULES.has(name) || PROCESS_MODULES.has(name)) site(`${how}(${name})`);
  if (CODE_MODULES.has(name)) found.refusals.push(`${found.file}: ${how}s the vm module`);
  const pkg = package_name(name);
  if (pkg !== null) found.packages.add(pkg);
}

/**
 * Notes a call that reaches fond's operator origin, its seam, or a CUBE listing.
 *
 * @param node - The call.
 * @param reached - What it reaches.
 * @param home - Where that lives.
 * @param found - Where notes go.
 */
function fond_judge(node, reached, home, found) {
  const repoFile = home.file.split('/packages/').pop();
  if (home.file.endsWith('fond/src/placedPath.ts') || home.file.includes('/fond/dist/placedPath')) {
    if (OPERATOR_FUNCTIONS.has(reached.name)) found.operatorCalls.push({ fn: reached.name, within: enclosing_name(node), arg: node.arguments[0]?.getText() ?? '', line: node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    if (SEAM_FUNCTIONS.has(reached.name)) found.refusals.push(`${found.file}: calls ${reached.name}, the writer's test seam (tests only)`);
  }
  if (LISTING_FUNCTIONS.has(reached.name) && repoFile !== undefined) found.listing = true;
}

/**
 * Judges a value use of an fs or child_process module, and a re-export of one of its bindings.
 *
 * @param checker - The checker.
 * @param node - An identifier or an export declaration.
 * @param found - Where sites go.
 */
/**
 * Whether a Worker's source is a file of the repository written out: a relative literal, or
 * `new URL('<relative literal>', import.meta.url)`; never a `data:` URL.
 *
 * @param argument - The Worker's first argument.
 * @returns True when it is.
 */
function workerSource_isLiteral(argument) {
  if (!argument) return false;
  const relative = (text) => text !== null && /^\.{1,2}\//.test(text);
  if (ts.isStringLiteralLike(argument)) return relative(argument.text);
  if (ts.isNewExpression(argument) && argument.expression.getText() === 'URL') {
    const [first, second] = argument.arguments ?? [];
    return first !== undefined && ts.isStringLiteralLike(first) && relative(first.text) && second?.getText() === 'import.meta.url';
  }
  return false;
}

function value_judge(checker, node, found) {
  if (ts.isExportDeclaration(node)) {
    const name = literal_read(node.moduleSpecifier);
    if (name !== null && (FS_MODULES.has(name) || PROCESS_MODULES.has(name))) found.sites.push(`${found.file}::<module>::re-export(${name})`);
    return;
  }
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return;
  if (ts.isCallExpression(parent) && parent.expression === node) return;
  if (ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return;
  if (ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent) || ts.isTypeReferenceNode(parent)) return;
  const symbol = checker.getSymbolAtLocation(node);
  if (!symbol) return;
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const declaration = target.valueDeclaration ?? target.declarations?.[0];
  if (!declaration) return;
  // A write function handed on as a value (forEach(unlinkSync), Reflect.apply(fs.writeFileSync, …)): a site where
  // it is handed on, since where it is called cannot be read.
  if (ts.isFunctionDeclaration(declaration) || ts.isMethodSignature(declaration)) {
    const home = home_read(declaration);
    const handedOn = !(ts.isPropertyAccessExpression(parent) && parent.name === node && ts.isCallExpression(parent.parent) && parent.parent.expression === parent);
    if (handedOn && home.module !== null && FS_MODULES.has(home.module) && !FS_READS.has(target.name)) found.sites.push(`${found.file}::${enclosing_name(node)}::fs.${target.name}(handed on)`);
    if (handedOn && home.module !== null && PROCESS_MODULES.has(home.module)) found.sites.push(`${found.file}::${enclosing_name(node)}::child_process.${target.name}(handed on)`);
  }
  // A whole module (`import * as fs`, a default fs import) used as a value: what it does cannot be read.
  if (ts.isSourceFile(declaration) || ts.isModuleDeclaration(declaration)) {
    const home = home_read(declaration);
    const name = ts.isModuleDeclaration(declaration) && ts.isStringLiteral(declaration.name) ? declaration.name.text : home.module;
    if (name !== null && (FS_MODULES.has(name) || PROCESS_MODULES.has(name))) found.sites.push(`${found.file}::${enclosing_name(node)}::${name}(unresolved)`);
  }
}

/**
 * Builds the program over every source file.
 *
 * @param base - The repository root.
 * @param files - The files, relative.
 * @returns The program.
 */
function program_make(base, files) {
  return ts.createProgram(files.map((file) => join(base, file)), {
    noEmit: true, allowJs: false, skipLibCheck: true, strict: false, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, jsx: ts.JsxEmit.ReactJSX,
    types: ['node'], esModuleInterop: true, allowSyntheticDefaultImports: true, resolveJsonModule: true,
  });
}

/**
 * Reads one file of a program.
 *
 * @param program - The program.
 * @param base - The repository root.
 * @param file - The file, relative.
 * @param packages - The package classification.
 * @returns Its sites, refusals, packages, operator calls, and whether it reads listings.
 */
export function file_read(program, base, file, packages) {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(join(base, file));
  const found = { file, sites: [], refusals: [], packages: new Set(), operatorCalls: [], listing: false };
  if (!source) return found;
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const name = literal_read(node.moduleSpecifier);
      if (name !== null && !node.importClause?.isTypeOnly) {
        const pkg = package_name(name);
        if (pkg !== null) found.packages.add(pkg);
        if (CODE_MODULES.has(name)) found.refusals.push(`${file}: imports the vm module`);
      }
      return;
    }
    if (ts.isExportDeclaration(node)) value_judge(checker, node, found);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) call_judge(checker, node, found, packages);
    if (ts.isIdentifier(node)) value_judge(checker, node, found);
    if (ts.isElementAccessExpression(node) && literal_read(node.argumentExpression) === null) {
      const type = checker.getTypeAtLocation(node.expression);
      const declaration = type.getSymbol()?.declarations?.[0];
      const home = declaration ? home_read(declaration) : null;
      if (home?.module && (FS_MODULES.has(home.module) || PROCESS_MODULES.has(home.module))) found.sites.push(`${file}::${enclosing_name(node)}::${home.module}(computed)`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * Checks the manifests themselves: every count a non-negative whole number, every package a reader or a writer, so
 * a malformed entry cannot make the comparisons meaningless.
 *
 * @param baseline - The reviewed sites.
 * @param packages - The package classification.
 * @param atBase - The baseline at the base, or null.
 * @returns The faults.
 */
function manifest_check(baseline, packages, atBase) {
  const faults = [];
  for (const [where, list] of [[BASELINE_FILE, baseline], [`${BASELINE_FILE} at the base`, atBase ?? {}]]) {
    for (const [site, entry] of Object.entries(list)) {
      if (typeof entry !== 'object' || entry === null || !Number.isSafeInteger(entry.count) || entry.count < 0) faults.push(`${where}: ${site} has no whole, non-negative count`);
    }
  }
  for (const [name, kind] of Object.entries(packages)) if (kind !== 'reader' && kind !== 'writer') faults.push(`${PACKAGES_FILE}: ${name} is ${JSON.stringify(kind)}, not reader or writer`);
  return faults;
}

/**
 * Reads the whole repository and judges it against the baseline, the package list and the base.
 *
 * @param base - The repository root.
 * @param baseline - Reviewed sites: key -> { count, reason }.
 * @param packages - Reviewed packages: name -> 'reader' | 'writer'.
 * @param atBase - The baseline at the change's base, or null when the base has none.
 * @returns The faults, and the sites counted.
 */
export function repo_judge(base, baseline, packages, atBase = null) {
  const faults = [...manifest_check(baseline, packages, atBase)];
  const counts = new Map();
  const operatorCounts = new Map();
  const files = sources_list(base);
  const program = program_make(base, files);
  for (const file of files) {
    const found = file_read(program, base, file, packages);
    faults.push(...found.refusals);
    for (const site of found.sites) counts.set(site, (counts.get(site) ?? 0) + 1);
    for (const name of found.packages) if (!(name in packages)) faults.push(`${file}: imports ${name}, a package not yet classified (${PACKAGES_FILE}: reader or writer)`);
    for (const call of found.operatorCalls) {
      const key = `${file}::${call.within}::${call.fn}::${call.arg}`;
      operatorCounts.set(key, (operatorCounts.get(key) ?? 0) + 1);
      const allowed = OPERATOR_SITES.find((one) => one.file === file && one.fn === call.within && one.callee === call.fn && one.arg === call.arg);
      if (!allowed) faults.push(`${file}:${call.line}: ${call.fn}(${call.arg}) in ${call.within} is not a declared operator site (fond's operator origin is for the destination the operator named)`);
    }
    if (found.listing) {
      for (const site of new Set(found.sites)) if (!(baseline[site]?.reason ?? '').startsWith('reviewed:')) faults.push(`${site}: a module that reads CUBE listings writes the host outside fond's writers (a reviewed exemption needs a "reviewed:" reason)`);
    }
  }
  for (const one of OPERATOR_SITES) {
    const seen = operatorCounts.get(`${one.file}::${one.fn}::${one.callee}::${one.arg}`) ?? 0;
    if (seen > one.count) faults.push(`${one.file}: ${one.callee}(${one.arg}) in ${one.fn} is called ${seen} times, ${one.count} reviewed`);
  }
  for (const [site, count] of counts) {
    const listed = baseline[site];
    if (!listed) faults.push(`${site}: a host write not yet reviewed (add it to ${BASELINE_FILE} with its purpose)`);
    else if (count > listed.count) faults.push(`${site}: ${count} calls, ${listed.count} reviewed`);
    else if (!listed.reason || listed.reason.startsWith('existing before')) faults.push(`${site}: its entry says no reviewed purpose`);
  }
  if (atBase !== null) {
    for (const [site, entry] of Object.entries(baseline)) {
      const before = atBase[site];
      if (!before) faults.push(`${site}: ${BASELINE_FILE} gains it, which the base did not list: a new host write is reviewed on its own, not admitted by growing the list`);
      else if (entry.count > before.count) faults.push(`${site}: ${BASELINE_FILE} raises it from ${before.count} to ${entry.count}: reviewed on its own`);
    }
  }
  return { faults, counts };
}

/** Runs the ratchet. */
function main() {
  const baseline = existsSync(join(ROOT, BASELINE_FILE)) ? JSON.parse(readFileSync(join(ROOT, BASELINE_FILE), 'utf8')) : {};
  const packages = existsSync(join(ROOT, PACKAGES_FILE)) ? JSON.parse(readFileSync(join(ROOT, PACKAGES_FILE), 'utf8')) : {};
  let atBase = null;
  let baseNote = '';
  if (!process.argv.includes('--write-baseline')) {
    try {
      const resolved = base_resolve(process.env, ROOT);
      const text = fileAtCommit_read(resolved.sha, BASELINE_FILE, ROOT);
      atBase = text === null ? null : JSON.parse(text);
      baseNote = text === null ? `; the base (${resolved.how}, ${resolved.sha.slice(0, 8)}) has no list yet: this change brings it` : `; held to the base (${resolved.how}, ${resolved.sha.slice(0, 8)})`;
    } catch (error) {
      console.error(`host-writes: ${error.message}`);
      process.exit(2);
    }
  }
  const { faults, counts } = repo_judge(ROOT, baseline, packages, atBase);
  if (process.argv.includes('--write-baseline')) {
    const written = {};
    for (const [site, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) written[site] = { count, reason: baseline[site]?.reason ?? '' };
    writeFileSync(join(ROOT, BASELINE_FILE), `${JSON.stringify(written, null, 2)}\n`);
    console.log(`host-writes: recorded ${counts.size} site(s)`);
    return;
  }
  if (faults.length > 0) {
    console.error(`host-writes: ${faults.length} fault(s):`);
    for (const fault of faults) console.error(`  ${fault}`);
    process.exit(1);
  }
  console.log(`host-writes: ${counts.size} reviewed host-write site(s) hold${baseNote}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
