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
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { repo_judge } from './host-writes.mjs';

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
  ['new Function', "export function f(code: string): unknown { return new Function(code); }", 'new Function'],
  ['a listing module that writes', "import { files_listRecursive } from '@fnndsc/salsa';\nimport { writeFileSync } from 'fs';\nexport async function f(): Promise<void> { await files_listRecursive('/x'); writeFileSync('/y', 'z'); }", 'a module that reads CUBE listings writes the host'],
];

let failures = 0;
for (const [name, code, expected] of CASES) {
  const root = mkdtempSync(join(tmpdir(), 'host-writes-'));
  try {
    mkdirSync(join(root, 'packages/x/src'), { recursive: true });
    writeFileSync(join(root, 'packages/x/src/case.ts'), code);
    const { faults } = repo_judge(root, {}, {});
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
  const root = mkdtempSync(join(tmpdir(), 'host-writes-'));
  try {
    mkdirSync(join(root, 'packages/x/src'), { recursive: true });
    writeFileSync(join(root, 'packages/x/src/case.ts'), "import { writeFileSync } from 'fs';\nexport function f(): void { writeFileSync('/a', '1'); writeFileSync('/b', '2'); }");
    const { faults } = repo_judge(root, { 'packages/x/src/case.ts::f::fs.writeFileSync': { count: 1, reason: 'one' } }, {});
    if (!faults.some((fault) => fault.includes('2 calls, 1 reviewed'))) {
      failures++;
      console.error(`FAIL a duplicate call: ${JSON.stringify(faults)}`);
    }
    // And reads are not sites.
    writeFileSync(join(root, 'packages/x/src/case.ts'), "import { readFileSync, statSync } from 'fs';\nexport function f(): void { readFileSync('/a'); statSync('/b'); }");
    if (repo_judge(root, {}, {}).faults.length !== 0) {
      failures++;
      console.error('FAIL reads counted as writes');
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
