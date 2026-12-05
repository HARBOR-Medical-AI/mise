/**
 * @file One folder's listing as the session's filesystem gives it, told
 * whole or partial: the one test every writer of the listing cache applies.
 *
 * A mount lists what it read and leaves an error beside its rows for what
 * it could not (a refused page, a store that answered 500 under a folder of
 * mounts). Such a listing is shown with its reason and never kept or
 * announced as the whole folder.
 *
 * Key components:
 * - FolderListing: a folder's rows, and what the read could not reach.
 * - folderListing_read: list one folder and tell whole from partial.
 * - folderListing_keep: keep a whole listing, unless a change overtook its read.
 *
 * Typical usage:
 * ```ts
 * const listed: Result<FolderListing> = await folderListing_read('/home/ada');
 * if (listed.ok && listed.value.unread === null) cache.cache_set('/home/ada', listed.value.items);
 * ```
 *
 * Dependencies: the session's filesystem (`core/filesystem.js`) and fond's error stack.
 *
 * @module
 */
import { errorStack, Ok, Err, type Result, type StackMessage, type VFSItem } from '@fnndsc/fond';
import type { ListingItem } from '@fnndsc/menu';

import { listingItemsFromVfs_make } from './listing.js';
import type { ListingCache } from '../../core/backend.js';
import { vfsDispatcher_get } from '../../core/filesystem.js';

/** How a listing is sorted. */
interface ListingSort {
  /** The field the rows are sorted by. */
  sort?: 'name' | 'size' | 'date' | 'owner';
  /** Whether the order is reversed. */
  reverse?: boolean;
}

/**
 * A folder's rows and what, if anything, the read could not reach.
 *
 * @example
 * ```ts
 * const whole: FolderListing = { items: [], unread: null };
 * ```
 */
export interface FolderListing {
  /** The rows read. */
  items: ListingItem[];
  /** The last error the read left beside its rows, as pushed; null when the listing is whole. */
  unread: string | null;
}

/**
 * Lists one folder through the session's filesystem. The errors the read
 * leaves stay on the stack for the caller to say; the listing is whole only
 * when it left none.
 *
 * @param physicalPath - The folder, where the store keeps it.
 * @param options - How the rows are sorted.
 * @returns The rows and whether they are the whole folder, or Err when the folder did not list.
 *
 * @example
 * ```ts
 * const listed: Result<FolderListing> = await folderListing_read('/home/ada', { sort: 'name' });
 * ```
 */
export async function folderListing_read(physicalPath: string, options?: ListingSort): Promise<Result<FolderListing>> {
  const mark: number = errorStack.checkpoint_mark();
  const listed: Result<VFSItem[]> = options === undefined ? await vfsDispatcher_get().list(physicalPath) : await vfsDispatcher_get().list(physicalPath, options);
  if (!listed.ok) return Err();
  const errors: StackMessage[] = errorStack.stack_getAll().slice(mark).filter((message: StackMessage): boolean => message.type === 'error');
  return Ok({ items: listingItemsFromVfs_make(listed.value), unread: errors.at(-1)?.message ?? null });
}

/**
 * Keeps a whole listing in the cache, unless its folder (or the store folder
 * an alias resolved to) was invalidated after `since`: a read begun before a
 * change (an upload, an rm) brings back the folder as it was, and kept it
 * would stand as current.
 *
 * @param cache - The listing cache.
 * @param physicalPath - The folder key the listing is cached under.
 * @param items - Its rows, read whole.
 * @param since - The cache's stamp taken before the read; undefined when the cache keeps none.
 * @param resolvedPath - The store path the folder resolved to, when `physicalPath` is an alias/link.
 * @returns Whether the cache kept the rows.
 *
 * @example
 * ```ts
 * const since: number | undefined = cache.stamp_take?.();
 * const listed: Result<FolderListing> = await folderListing_read('/home/ada');
 * if (listed.ok && listed.value.unread === null) folderListing_keep(cache, '/home/ada', listed.value.items, since);
 * ```
 */
export function folderListing_keep(
  cache: ListingCache,
  physicalPath: string,
  items: ListingItem[],
  since: number | undefined,
  resolvedPath?: string,
): boolean {
  const aliasTarget: string | undefined = resolvedPath !== undefined && resolvedPath !== physicalPath ? resolvedPath : undefined;
  if (since === undefined) {
    return aliasTarget === undefined ? cache.cache_set(physicalPath, items) : cache.cache_set(physicalPath, items, { resolvedPath: aliasTarget });
  }
  if (aliasTarget !== undefined) {
    if (typeof cache.stamp_isStale === 'function') {
      if (cache.stamp_isStale(aliasTarget, since)) return false;
    } else if (!cache.cache_set(aliasTarget, items, { since })) {
      return false;
    }
  }
  return cache.cache_set(physicalPath, items, aliasTarget === undefined ? { since } : { since, resolvedPath: aliasTarget });
}
