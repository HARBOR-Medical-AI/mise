#!/usr/bin/env node
/**
 * @file Fixtures for the host-write ratchet: every spelling it must see, and the rules around it.
 *
 * Each case writes one source file into a scratch repository (packages/x/src/case.ts), judges it with an empty
 * baseline, and checks the fault it must give (or that it gives none).
 *
 * Usage: node scripts/host-writes.test.mjs
 *
 * @module
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { repo_judge } from './host-writes.mjs';

// Inside the repository, so the type checker finds Node's types and the workspace packages.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES = {};

/** A scratch repository with the case's files. */
function scratch_make(files) {
  const root = mkdtempSync(join(ROOT, '.host-writes-case-'));
  for (const [name, code] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'packages/x/src', name)), { recursive: true });
    writeFileSync(join(root, 'packages/x/src', name), code);
  }
  return root;
}

const CASES = [
  ['a named, aliased write import', "import { writeFileSync as put } from 'node:fs';\nexport function f(): void { put('/x', 'y'); }", 'case.ts::f::fs.writeFileSync'],
  ['a namespace write', "import * as fs from 'fs';\nexport function f(): void { fs.mkdirSync('/x'); }", 'case.ts::f::fs.mkdirSync'],
  ['a default-import promises write', "import fs from 'fs';\nexport async function f(): Promise<void> { await fs.promises.writeFile('/x', 'y'); }", 'case.ts::f::fs.writeFile'],
  ['fs passed as a value', "import * as fs from 'fs';\nexport function f(g: (m: unknown) => void): void { g(fs); }", 'case.ts::f::fs(unresolved)'],
  ['computed member access', "import * as fs from 'fs';\nexport function f(): void { (fs as any)['create' + 'WriteStream']('/x'); }", 'fs(unresolved)'],
  ['a computed dynamic import', "export async function f(name: string): Promise<unknown> { return import(name); }", 'case.ts::f::import(computed)'],
  ['getBuiltinModule', "export function f(): unknown { return process.getBuiltinModule('node:fs'); }", 'case.ts::f::process.getBuiltinModule'],
  ['require of fs', "export function f(): unknown { return require('fs'); }", 'case.ts::f::require(fs)'],
  ['the WriteStream constructor', "import * as fs from 'fs';\nexport function f(): unknown { return new fs.WriteStream('/x'); }", 'case.ts::f::fs.WriteStream'],
  ['any child_process call', "import { spawnSync } from 'node:child_process';\nexport function f(): void { spawnSync('curl', ['-o', '/x', 'http://y']); }", 'case.ts::f::child_process.spawnSync'],
  ['an unclassified package', "import tar from 'tar';\nexport const x = tar;", 'imports tar, a package not yet classified'],
  ['operatorFolder_place off its sites', "import { operatorFolder_place } from '@fnndsc/fond';\nexport function f(request: { destination: string }): unknown { return operatorFolder_place(request.destination, true); }", 'is not a declared operator site'],
  ['eval', "export function f(code: string): unknown { return eval(code); }", 'case.ts: eval'],
  ['new Function', "export function f(code: string): unknown { return new Function(code); }", 'Function (code from a string'],
  ['a listing module that writes', "import { files_listRecursive } from '@fnndsc/salsa';\nimport { writeFileSync } from 'fs';\nexport async function f(): Promise<void> { await files_listRecursive('/x'); writeFileSync('/y', 'z'); }", 'a module that reads CUBE listings writes the host'],
  // The spellings a syntax-only reading missed (stand-in, B4 round 1).
  ['promises imported by name', "import { promises } from 'node:fs';\nexport async function f(): Promise<void> { await promises.writeFile('/x', 'y'); }", 'case.ts::f::fs.writeFile'],
  ['fs.promises held in a variable', "import * as fs from 'fs';\nexport async function f(): Promise<void> { const q = fs.promises; await q.writeFile('/x', 'y'); }", 'case.ts::f::fs.writeFile'],
  ['a write called through .call', "import { writeFileSync } from 'fs';\nexport function f(): void { writeFileSync.call(null, '/x', 'y'); }", 'case.ts::f::fs.writeFileSync'],
  ['a write held in a variable', "import { createWriteStream } from 'fs';\nexport function f(): void { const w = createWriteStream; w('/x'); }", 'case.ts::f::fs.createWriteStream'],
  ['createRequire called at once', "import { createRequire } from 'node:module';\nexport function f(): unknown { return createRequire(import.meta.url)('node:fs'); }", 'require(node:fs)'],
  ['createRequire held', "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nexport function f(): unknown { return req('fs'); }", 'require(fs)'],
  ['globalThis.process.getBuiltinModule', "export function f(): unknown { return globalThis.process.getBuiltinModule('node:fs'); }", 'process.getBuiltinModule'],
  ['child_process destructured', "import * as cp from 'node:child_process';\nexport function f(): void { const { execSync } = cp; execSync('touch /x'); }", 'child_process.execSync'],
  ['indirect eval', "export function f(code: string): unknown { return (0, eval)(code); }", 'eval'],
  ['globalThis.eval', "export function f(code: string): unknown { return globalThis.eval(code); }", 'eval'],
  ['Function without new', "export function f(code: string): unknown { return Function(code)(); }", 'Function'],
  ['a dynamic import of vm', "export async function f(): Promise<unknown> { return import('node:vm'); }", 'the vm module'],
  ['a required package not classified', "export function f(): unknown { return require('tar'); }", 'imports tar, a package not yet classified'],
  ['the operator origin under another name', "import { operatorFolder_place as here } from '@fnndsc/fond';\nexport function f(wire: { destination: string }): unknown { return here(wire.destination, true); }", 'is not a declared operator site'],
  ['the operator origin through a namespace', "import * as fond from '@fnndsc/fond';\nexport function f(wire: { destination: string }): unknown { return fond.operatorFile_place(wire.destination); }", 'is not a declared operator site'],
  ['a write handed on as a value', "import { unlinkSync } from 'node:fs';\nexport function f(paths: string[]): void { paths.forEach(unlinkSync); }", 'fs.unlinkSync(handed on)'],
  ['a write through Reflect.apply', "import * as fs from 'node:fs';\nexport function f(): void { Reflect.apply(fs.writeFileSync, undefined, ['/x', 'y']); }", 'fs.writeFileSync(handed on)'],
  ['getBuiltinModule on any', "export function f(): unknown { return (process as any).getBuiltinModule('node:fs'); }", 'getBuiltinModule(unresolved)'],
  ['a computed call on a cast process', "export function f(k: string): unknown { return (process as any)[k]('fs'); }", 'a call nothing resolves'],
  ['the Function constructor through a cast', "export function f(code: string): unknown { return ((() => 0).constructor as any)(code)(); }", 'a call nothing resolves'],
  ['mainModule.require', "export function f(): unknown { return process.mainModule?.require('fs'); }", 'require(fs)'],
  ['a Worker on a data: URL', "import { Worker } from 'node:worker_threads';\nexport function f(): unknown { return new Worker(new URL('data:text/javascript,0')); }", 'a Worker on code this lint does not read'],
  ['a heap snapshot', "import { writeHeapSnapshot } from 'node:v8';\nexport function f(): void { writeHeapSnapshot('/x'); }", 'v8.writeHeapSnapshot'],
];

// A re-export in one module and a call in another: the call is a site.
const SPLIT = {
  'save.ts': "export { writeFileSync as save } from 'node:fs';\n",
  'case.ts': "import { save } from './save.js';\nexport function f(): void { save('/x', 'y'); }",
};

let failures = 0;
for (const [name, code, expected] of [...CASES, ['a re-export used elsewhere', SPLIT, 'case.ts::f::fs.writeFileSync']]) {
  const root = scratch_make(typeof code === 'string' ? { 'case.ts': code } : code);
  try {
    const { faults } = repo_judge(root, {}, PACKAGES);
    if (!faults.some((fault) => fault.includes(expected))) {
      failures++;
      console.error(`FAIL ${name}: no fault naming ${JSON.stringify(expected)}; got ${JSON.stringify(faults)}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// A second identical write in the same function counts: one reviewed, two found.
{
  const root = scratch_make({ 'case.ts': "import { writeFileSync } from 'fs';\nexport function f(): void { writeFileSync('/a', '1'); writeFileSync('/b', '2'); }" });
  try {
    const { faults } = repo_judge(root, { 'packages/x/src/case.ts::f::fs.writeFileSync': { count: 1, reason: 'one' } }, PACKAGES);
    if (!faults.some((fault) => fault.includes('2 calls, 1 reviewed'))) {
      failures++;
      console.error(`FAIL a duplicate call: ${JSON.stringify(faults)}`);
    }
    // And reads are not sites.
    writeFileSync(join(root, 'packages/x/src/case.ts'), "import { readFileSync, statSync } from 'fs';\nexport function f(): void { readFileSync('/a'); statSync('/b').isDirectory(); }");
    if (repo_judge(root, {}, PACKAGES).faults.length !== 0) {
      failures++;
      console.error(`FAIL reads counted as writes: ${JSON.stringify(repo_judge(root, {}, PACKAGES).faults)}`);
    }
    // A reviewed list that grows past its base is a fault; one the base had is not.
    writeFileSync(join(root, 'packages/x/src/case.ts'), "import { writeFileSync } from 'fs';\nexport function f(): void { writeFileSync('/a', '1'); }");
    const grown = repo_judge(root, { 'packages/x/src/case.ts::f::fs.writeFileSync': { count: 1, reason: 'one' } }, PACKAGES, {});
    if (!grown.faults.some((fault) => fault.includes('which the base did not list'))) {
      failures++;
      console.error(`FAIL growth past the base: ${JSON.stringify(grown.faults)}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (failures > 0) {
  console.error(`host-writes.test: ${failures} case(s) failed`);
  process.exit(1);
}
console.log(`host-writes.test: ${CASES.length + 2} case(s) hold`);
