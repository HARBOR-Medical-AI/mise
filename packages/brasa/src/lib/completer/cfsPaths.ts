/**
 * @file Completion of a path in ChRIS's filesystem (CFS): the entries of the
 * folder a partial path names that start with its last part, read through
 * the session's filesystem and kept in the listing cache.
 *
 * Key components:
 * - cfsPaths_complete: the candidates for a partial path.
 *
 * Typical usage:
 * ```ts
 * const candidates: string[] = await cfsPaths_complete('~/uploads/sub');
 * ```
 *
 * Dependencies: the session's working directory and home, its filesystem
 * dispatcher and listing cache.
 *
 * @module
 */
import * as path from 'path';

import type { Result } from '@fnndsc/fond';
import type { ListingItem } from '@fnndsc/menu';

import { partialPath_split, completions_build } from './pathComplete.helpers.js';
import { backendInstalled_get, type ListingCache } from '../../core/backend.js';
import { listingCache_get } from '../../core/filesystem.js';
import { storePath_resolve } from '../../core/paths.js';
import { session } from '../../session/index.js';
import { folderListing_keep, folderListing_read, type FolderListing } from '../vfs/folderListing.js';

/**
 * The entries of the folder a partial path names that start with its last
 * part, in the partial's own style (tilde or relative kept), a folder
 * ending in `/`.
 *
 * @param partial - The path typed so far.
 * @returns The candidates; none when the folder cannot be listed.
 *
 * @example
 * ```ts
 * await cfsPaths_complete('/home/mise-e2e/'); // ['/home/mise-e2e/feeds/', '/home/mise-e2e/uploads/', …]
 * ```
 */
export async function cfsPaths_complete(partial: string): Promise<string[]> {
  let effectivePartial: string = partial;

  if (partial.startsWith('~')) {
    const home: string = (await backendInstalled_get()?.session.home_get()) ?? '/';
    if (partial === '~' || partial === '~/') {
      effectivePartial = home + (partial.endsWith('/') ? '/' : '');
    } else if (partial.startsWith('~/')) {
      effectivePartial = path.posix.join(home, partial.substring(2));
    }
  }

  const { dirToList, prefix } = partialPath_split(effectivePartial);

  let absDirToList: string;
  if (dirToList.startsWith('/')) {
    absDirToList = dirToList;
  } else {
    const cwd: string = await session.getCWD();
    absDirToList = dirToList ? path.posix.resolve(cwd, dirToList) : cwd;
  }

  let items: ListingItem[] = [];
  const listCache: ListingCache = listingCache_get();

  const cached: { data: ListingItem[]; fresh: boolean } | null = listCache.cache_get<ListingItem[]>(absDirToList);
  if (cached) {
    items = cached.data;
  } else {
    items = await folderItems_read(absDirToList, listCache);
  }

  // The partial's own style (tilde or relative) is kept, and a folder ends in "/".
  return completions_build(rootWords_add(absDirToList, items), prefix, partial);
}

/**
 * Resolves a folder to its canonical store path when the backend's link resolver is available.
 *
 * @param folder - The folder path.
 * @returns The resolved store path, or `folder` when link resolution is unavailable.
 */
async function folderStore_resolve(folder: string): Promise<string> {
  try {
    return await storePath_resolve(folder);
  } catch {
    return folder;
  }
}

/**
 * Reads a folder to complete in, keeping a whole listing unless a change
 * to the folder landed while it was read.
 *
 * @param folder - The folder.
 * @param listCache - The listing cache.
 * @returns What it listed; none when it could not be listed.
 */
async function folderItems_read(folder: string, listCache: ListingCache): Promise<ListingItem[]> {
  try {
    // The session's filesystem answers every path: the backend's mounts and fallback, and the core's.
    const since: number | undefined = listCache.stamp_take?.();
    const resolvedFolder: string = await folderStore_resolve(folder);
    const listed: Result<FolderListing> = await folderListing_read(folder);
    if (!listed.ok) return [];
    const items: ListingItem[] = listed.value.items;
    // Only a whole listing is kept, and only what it listed; what a
    // partial or failed one offered completes this once.
    if (items.length > 0 && listed.value.unread === null) folderListing_keep(listCache, folder, items, since, resolvedFolder);
    return items;
  } catch {
    // A folder that cannot be listed (permissions, not a folder) completes nothing of its own.
    return [];
  }
}

/**
 * The names completed at the root even when its listing lacks them, added
 * to a copy of the rows: offered whether the listing was kept or read,
 * never kept as listed.
 *
 * @param folder - The folder being completed in.
 * @param items - Its rows, as kept or read.
 * @returns The rows, with the root's own words after them at the root.
 */
function rootWords_add(folder: string, items: ListingItem[]): ListingItem[] {
  if (folder !== '/' && folder !== '') return items;
  const hasItem = (name: string): boolean => items.some((item: ListingItem): boolean => item.name === name);
  const words: ListingItem[] = (backendInstalled_get()?.completion?.rootWords ?? ['usr'])
    .filter((name: string): boolean => !hasItem(name))
    .map((name: string): ListingItem => ({ name, type: 'vfs', size: 0, owner: 'root', date: new Date().toISOString() }));
  return [...items, ...words];
}
