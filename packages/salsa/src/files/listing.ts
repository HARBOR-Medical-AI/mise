/**
 * @file A folder's files and folders, recursively, as CUBE lists them: each row held to the folder it was listed
 * in before it is kept or walked.
 *
 * CUBE (or anything answering as it) names each row by its full store path. A row counts only when that path is
 * the listed folder plus one plain name (no empty part, no `.` or `..`), in the store's spelling with or without a
 * leading slash; anything else is refused, said once, and never walked. So a listing cannot make a download walk
 * or name a path outside the folder it asked about.
 *
 * Key components:
 * - files_listRecursive: the rows (a refused row is noted on the error stack).
 * - files_listRecursiveChecked: the rows, each with its name inside the folder, and the refusals.
 * - listedRow_name: the one-row rule.
 *
 * Typical usage:
 * ```ts
 * const { rows, refused } = await files_listRecursiveChecked('/home/me/study');
 * ```
 *
 * Dependencies: the files group lookup in ./index.
 *
 * @module
 */

import { errorStack, type ChRISEmbeddedResourceGroup, type ChrisPathNode, type FilteredResourceData } from '@fnndsc/cumin';
import { PART_PREFIX, namePart_judge } from '@fnndsc/fond';

import { files_getGroup } from './index.js';

/**
 * Represents a file or directory item in a recursive listing.
 *
 * @example
 * ```ts
 * const item: FsItem = { path: '/home/me/study/a.dcm', type: 'file', size: 1024 };
 * ```
 */
export interface FsItem {
  /** Its full store path, as CUBE named it. */
  path: string;
  /** A file or a folder. */
  type: 'file' | 'dir';
  /** Its size, for a file. */
  size?: number;
}

/**
 * A row kept, with its name inside the folder the listing started at.
 *
 * @example
 * ```ts
 * const row: ListedRow = { path: '/home/me/study/anat/t1.nii', type: 'file', relative: 'anat/t1.nii' };
 * ```
 */
export interface ListedRow extends FsItem {
  /** Its name inside the folder listed: plain parts joined by `/`. */
  relative: string;
}

/**
 * A row refused, and why.
 *
 * @example
 * ```ts
 * const refused: RefusedRow = { path: '/home/me/x/../../etc', reason: 'not a name directly inside /home/me/x' };
 * ```
 */
export interface RefusedRow {
  /** The path the row named. */
  path: string;
  /** Why it was refused. */
  reason: string;
}

/**
 * What a checked recursive listing came to.
 *
 * @example
 * ```ts
 * const listed: CheckedListing = await files_listRecursiveChecked('/home/me/study');
 * ```
 */
export interface CheckedListing {
  /** The rows kept, files and folders. */
  rows: ListedRow[];
  /** The rows refused. */
  refused: RefusedRow[];
}

/**
 * A store path in one spelling: no leading or trailing slashes.
 *
 * @param spelled - The path as given.
 * @returns It without leading and trailing slashes.
 *
 * @example
 * ```ts
 * storePath_bare('/home/me/'); // 'home/me'
 * ```
 */
export function storePath_bare(spelled: string): string {
  return spelled.replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * The one plain name a row has directly inside the folder it was listed in, or null: its path must be the folder
 * plus one part that is not empty, `.` or `..` (the folder's spelling with or without a leading slash).
 *
 * @param folder - The folder listed.
 * @param row - The row's path.
 * @returns The name, or null.
 *
 * @example
 * ```ts
 * listedRow_name('/home/me/x', 'home/me/x/a.dcm'); // 'a.dcm'
 * listedRow_name('/home/me/x', '/home/me/x/../y'); // null
 * ```
 */
export function listedRow_name(folder: string, row: string): string | null {
  const inside: string = storePath_bare(folder);
  const named: string = storePath_bare(row);
  const prefix: string = inside === '' ? '' : `${inside}/`;
  if (!named.startsWith(prefix)) return null;
  const name: string = named.slice(prefix.length);
  // One plain name for any machine it may be written on: no `/` or `\`, no NUL, not `.` or `..`, not a name a
  // writer keeps for its unfinished files, and an ordinary name on Windows too.
  if (name.includes('/') || name.includes('\\') || name.startsWith(PART_PREFIX)) return null;
  if (namePart_judge(name, 'linux') !== null || namePart_judge(name, 'win32') !== null) return null;
  return name;
}

/**
 * Recursively lists all files and folders under a ChRIS path; a row that is not a plain name directly inside its
 * folder is left out, never walked, and noted on the error stack.
 *
 * @param rootPath - The starting folder.
 * @returns The rows kept.
 *
 * @example
 * ```ts
 * const items: FsItem[] = await files_listRecursive('/home/me/study');
 * ```
 */
export async function files_listRecursive(rootPath: string): Promise<FsItem[]> {
  const listed: CheckedListing = await files_listRecursiveChecked(rootPath);
  for (const refused of listed.refused) errorStack.stack_push('warning', `files: a listing row was left out: ${JSON.stringify(refused.path)}: ${refused.reason}`);
  return listed.rows.map((row: ListedRow): FsItem => ({ path: row.path, type: row.type, ...(row.size !== undefined ? { size: row.size } : {}) }));
}

/**
 * Recursively lists a folder: each row kept only when it is a plain name directly inside the folder it was listed
 * in, with its name inside the starting folder; refusals returned, each once.
 *
 * @param rootPath - The starting folder.
 * @returns The rows and the refusals.
 *
 * @example
 * ```ts
 * const { rows, refused } = await files_listRecursiveChecked('/home/me/study');
 * ```
 */
export async function files_listRecursiveChecked(rootPath: string): Promise<CheckedListing> {
  const listed: CheckedListing = { rows: [], refused: [] };
  await folder_walk(rootPath, '', listed);
  return listed;
}

/**
 * Walks one folder into a listing.
 *
 * @param folder - The folder.
 * @param relative - Its name inside the starting folder ('' for the start).
 * @param listed - Where rows and refusals go.
 */
async function folder_walk(folder: string, relative: string, listed: CheckedListing): Promise<void> {
  for (const row of await group_rows('files', folder)) {
    const name: string | null = listedRow_name(folder, row.path);
    if (name === null) {
      listed.refused.push({ path: row.path, reason: `not a name directly inside ${JSON.stringify(folder)}` });
      continue;
    }
    listed.rows.push({ path: row.path, type: 'file', relative: relative === '' ? name : `${relative}/${name}`, ...(row.size !== undefined ? { size: row.size } : {}) });
  }
  for (const row of await group_rows('dirs', folder)) {
    const name: string | null = listedRow_name(folder, row.path);
    if (name === null) {
      listed.refused.push({ path: row.path, reason: `not a folder directly inside ${JSON.stringify(folder)}` });
      continue;
    }
    const inner: string = relative === '' ? name : `${relative}/${name}`;
    listed.rows.push({ path: row.path, type: 'dir', relative: inner });
    await folder_walk(row.path, inner, listed);
  }
}

/** One row of a group, as CUBE gave it. */
interface GroupRow {
  /** Its path. */
  path: string;
  /** Its size, for a file. */
  size?: number;
}

/**
 * The rows of one asset group of a folder: its files (by `fname`) or its folders (by `path`).
 *
 * @param asset - Which group.
 * @param folder - The folder.
 * @returns The rows.
 */
async function group_rows(asset: 'files' | 'dirs', folder: string): Promise<GroupRow[]> {
  const group: ChRISEmbeddedResourceGroup<ChrisPathNode> | null = await files_getGroup(asset, folder);
  if (!group) return [];
  const results: FilteredResourceData | null = await group.asset.resources_getAll();
  if (!results?.tableData) return [];
  return results.tableData.map((one: Record<string, unknown>): GroupRow => (asset === 'files'
    ? { path: typeof one['fname'] === 'string' ? one['fname'] : '', size: typeof one['fsize'] === 'number' ? one['fsize'] : 0 }
    : { path: typeof one['path'] === 'string' ? one['path'] : '' }));
}
