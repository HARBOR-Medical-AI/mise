/**
 * @file A backend's folder kinds (a stratus region, service or limit) are
 * folders to every engine tool, because each asks the installed look
 * (`itemType_isContainer`) and none keeps its own list of type names: a
 * listed limit is numbered `DIR`, completes with `/`, and is removed as a
 * folder. The last test holds the sweep: no engine source compares an item's
 * type to `'dir'` by hand.
 */
import { describe, it, expect, afterEach, beforeAll } from '@jest/globals';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LISTING_CORE_KINDS } from '@fnndsc/fond';
import { backend_install, backendInstalled_get } from '../src/core/backend.js';
import { nullBackend_make } from '../src/null/backend.js';
import { answerAdapters_register } from '../src/session/answerAdapters.js';
import { answerNumbering_derive } from '../src/session/answer.js';
import { completions_build } from '../src/lib/completer/pathComplete.helpers.js';
import { entry_isFolder } from '../src/builtins/fs/entries.js';

/** A listed item of a kind. */
function item(name: string, type: string) {
  return { name, type, size: 0, owner: 'cloud', date: '' };
}

/** Installs a backend whose look marks `limit` a container and `secret` not. */
function stratusLike_install(): void {
  backend_install({
    ...nullBackend_make(),
    listingLook: {
      kinds: [...LISTING_CORE_KINDS, { type: 'limit', mark: 'L', container: true }, { type: 'secret', mark: '!' }],
      name_colorize: (name: string): string => name,
      name_width: (coloured: string): number => coloured.length,
    },
  });
}

describe('a backend folder kind, to the engine', () => {
  const before = backendInstalled_get();
  beforeAll(() => { answerAdapters_register(); });
  afterEach(() => { if (before !== null) backend_install(before); });

  it('is numbered DIR in a listing, and a non-container kind FIL', () => {
    stratusLike_install();
    const model = [{ path: '/net/oci/t/regions/r/limits/adm', items: [item('knowledge-base-count', 'limit'), item('token', 'secret')] }];
    const numbered = answerNumbering_derive('fs.listing', model) ?? [];
    expect(numbered.map((one) => [one.kind, one.address])).toEqual([
      ['DIR', '/net/oci/t/regions/r/limits/adm/knowledge-base-count'],
      ['FIL', '/net/oci/t/regions/r/limits/adm/token'],
    ]);
  });

  it('completes with the / a folder ends in', () => {
    stratusLike_install();
    expect(completions_build([item('compute', 'limit'), item('token', 'secret')] as never, '', '')).toEqual(['compute/', 'token']);
  });

  it('is a folder to the file verbs (cp, mv, rm walk into it)', () => {
    stratusLike_install();
    expect(entry_isFolder(item('compute', 'limit') as never)).toBe(true);
    expect(entry_isFolder(item('token', 'secret') as never)).toBe(false);
  });
});

describe('the sweep', () => {
  it('leaves no engine source comparing an item type to dir by hand: each asks itemType_isContainer', () => {
    const src: string = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full: string = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (full.endsWith('.ts')) files.push(full);
      }
    };
    walk(src);
    // ChRIS-only code may name its own folder type: a feed's files and a subject's folders are CUBE's, never a backend's kinds.
    const chrisOnly: ReadonlyArray<string> = ['builtins/fs/archive.ts', 'chris/expectSubjects.ts'];
    const offenders: string[] = files
      .filter((file: string): boolean => !chrisOnly.some((allowed: string): boolean => file.endsWith(allowed)))
      .filter((file: string): boolean => /\.type\s*[!=]==\s*'dir'/.test(readFileSync(file, 'utf-8')))
      .map((file: string): string => path.relative(src, file));
    expect(offenders).toEqual([]);
  });
});
