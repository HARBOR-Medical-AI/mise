/**
 * @file A mutation decides only on whole listings: the call closure of every mutation root is pinned.
 *
 * Each root is a salsa function or native-mount method that makes, writes,
 * copies, moves or removes. Its call closure, resolved through the
 * TypeScript type checker across every salsa source file (re-exports and
 * dynamic `import()` followed, helpers shared with display code included),
 * may reach only the proofs and the strict listing: `pathHolders_prove`,
 * `folderEmptiness_prove`, `files_listWhole`. A forgiving finder, the
 * listing made for showing (`files_listOutcome`, `files_listAll`), or the
 * cumin walks behind them (`resources_getAll`,
 * `resources_listAndFilterByOptions`) reached from any root fails here,
 * naming the chain of calls. chili's `files_rm` decides on salsa's
 * `path_remove`, which is pinned as its root.
 */

import * as path from 'path';

import * as ts from 'typescript';

import { closureBreaches_find, type Breach, type ClosureRoot, type ClosureRules } from './support/callClosure';

/** salsa's own source. */
const SRC: string = path.resolve(__dirname, '../src');

/** The listings no mutation may reach. */
const FORBIDDEN: ReadonlySet<string> = new Set([
  'files_listOutcome', 'files_listAll', 'resources_getAll', 'resources_listAndFilterByOptions',
  // The forgiving finders: each reads a listing made for showing and treats what it could not read as nothing there.
  'files_list', 'files_listRecursive', 'files_listRecursiveChecked', 'files_path_isDirectory', 'fileId_resolve',
  'pathHolders_find', 'folderPath_holder', 'entry_find', 'entries_find', 'path_checkIsDir', 'path_checkFileExists',
]);

/** The only listings a mutation may reach. */
const ALLOWED: ReadonlySet<string> = new Set(['pathHolders_prove', 'folderEmptiness_prove', 'files_listWhole']);

/** The native mount's methods that change anything. */
const NATIVE_MUTATIONS: readonly string[] = ['write', 'mkdir', 'mkdirTree', 'rmdir', 'rename', 'rm', 'rmTree', 'cp'];

/** Every mutation root, by file. */
const ROOTS: readonly ClosureRoot[] = [
  ...NATIVE_MUTATIONS.map((name: string): ClosureRoot => ({ file: path.join(SRC, 'vfs/providers/native.ts'), className: 'NativeVfsProvider', name })),
  { file: path.join(SRC, 'files/move.ts'), name: 'files_move' },
  { file: path.join(SRC, 'files/create.ts'), name: 'files_create' },
  { file: path.join(SRC, 'files/create.ts'), name: 'files_mkdir' },
  { file: path.join(SRC, 'files/create.ts'), name: 'files_touch' },
  { file: path.join(SRC, 'files/create.ts'), name: 'file_place' },
  { file: path.join(SRC, 'files/copy.ts'), name: 'files_copyRecursively' },
  { file: path.join(SRC, 'files/copy.ts'), name: 'files_copy' },
  { file: path.join(SRC, 'files/removal.ts'), name: 'path_remove' },
  { file: path.join(SRC, 'files/removal.ts'), name: 'folderByPath_delete' },
  { file: path.join(SRC, 'files/index.ts'), name: 'files_delete' },
  { file: path.join(SRC, 'files/replace.ts'), name: 'file_write' },
  { file: path.join(SRC, 'files/upload.ts'), name: 'uploadPlan_make' },
  { file: path.join(SRC, 'files/upload.ts'), name: 'files_uploadPath' },
  { file: path.join(SRC, 'files/upload.ts'), className: 'UploadPlan', name: 'file_store' },
  { file: path.join(SRC, 'files/upload.ts'), className: 'UploadPlan', name: 'file_tryStore' },
];

/** A program over every file a tsconfig names. */
function program_make(configPath: string): ts.Program {
  const parsed: ts.ParsedCommandLine | undefined = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic: ts.Diagnostic): void => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')); },
  });
  if (parsed === undefined) throw new Error(`cannot read ${configPath}`);
  return ts.createProgram(parsed.fileNames, parsed.options);
}

/** The breaches, as lines a failure prints. */
function breaches_say(breaches: readonly Breach[]): string[] {
  return breaches.map((breach: Breach): string => breach.chain.join(' -> '));
}

describe('every mutation root reaches only whole listings', () => {
  const program: ts.Program = program_make(path.resolve(__dirname, '../tsconfig.json'));
  const rules: ClosureRules = { owns: (fileName: string): boolean => path.resolve(fileName).startsWith(SRC), forbidden: FORBIDDEN, allowed: ALLOWED };

  it('no root reaches a forgiving listing', () => {
    expect(breaches_say(closureBreaches_find(program, ROOTS, rules))).toEqual([]);
  });

  it('the walk is followed across modules, into a copy\'s whole source walk', () => {
    // With the read of a folder by its id forbidden, the copy's own read of its source is found: the walk is not vacuous.
    const strict: ClosureRules = { ...rules, forbidden: new Set(['freshListingRows_place']), allowed: new Set() };
    const cp: ClosureRoot[] = ROOTS.filter((root: ClosureRoot): boolean => root.name === 'cp');
    expect(breaches_say(closureBreaches_find(program, cp, strict))).toContain('NativeVfsProvider.cp -> path_copy -> tree_copy -> sourceTree_walk -> sourceFolder_walk -> sourceNames_settle -> freshListingRows_place');
  });
});

describe('the pin fails on a forgiving listing reached through a helper shared with display code', () => {
  const fixture: string = path.resolve(__dirname, 'fixtures/mutationPin');
  const program: ts.Program = ts.createProgram(['listing.ts', 'shared.ts', 'mutate.ts'].map((file: string): string => path.join(fixture, file)), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.Node16, moduleResolution: ts.ModuleResolutionKind.Node16, strict: true, noEmit: true,
  });
  const rules: ClosureRules = { owns: (fileName: string): boolean => path.resolve(fileName).startsWith(fixture), forbidden: new Set(['files_listAll']), allowed: new Set(['files_listWhole']) };

  it('names the chain from the mutation, through the dynamic import and the shared helper, to the listing', () => {
    expect(breaches_say(closureBreaches_find(program, [{ file: path.join(fixture, 'mutate.ts'), name: 'folder_remove' }], rules))).toEqual(['folder_remove -> names_gather -> files_listAll']);
  });

  it('follows a method through the type it is called on: a `list` of another type is not followed', () => {
    expect(closureBreaches_find(program, [{ file: path.join(fixture, 'mutate.ts'), name: 'folder_write' }], rules)).toEqual([]);
    expect(breaches_say(closureBreaches_find(program, [{ file: path.join(fixture, 'mutate.ts'), className: 'Display', name: 'list' }], rules))).toEqual(['Display.list -> files_listAll']);
  });

  it('a root that is not where it is named fails, rather than passing unwalked', () => {
    expect(() => closureBreaches_find(program, [{ file: path.join(fixture, 'mutate.ts'), name: 'folder_gone' }], rules)).toThrow('no root folder_gone');
  });
});
