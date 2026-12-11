/**
 * @file Virtual File System Router.
 *
 * Handles path resolution and dispatching to the session's filesystem: the
 * backend's mounts and fallback, and the core's own (`/usr`).
 *
 * @module
 */
import * as path from 'path';

import { Result, Ok, Err, errorStack, grid_render, long_render, listingItems_sort, type ListingLook, type StackMessage } from '@fnndsc/fond';
import { type ListingItem, type CommandEnvelope, envelope_ok, envelope_error } from '@fnndsc/menu';
import chalk from 'chalk';

import { folderListing_keep, folderListing_read, type FolderListing } from './folderListing.js';
import { ambient_publish, ambient_hasListeners } from '../../core/ambient.js';
import { backendInstalled_get, type Backend, type KeptListing, type ListingCache } from '../../core/backend.js';
import { error_stripDebugPrefix } from '../../core/errorText.js';
import { listingCache_get, listingCache_holds, vfsDispatcher_get } from '../../core/filesystem.js';
import { itemType_isContainer, listingItems_mark, listingLook_get } from '../../core/itemKinds.js';
import { storePath_resolve } from '../../core/paths.js';
import { session } from '../../session/index.js';
import { spinner } from '../spinner.js';

/**
 * Virtual File System Router.
 * Dispatches operations to Virtual or Native providers.
 */
/**
 * A resolved directory listing with its freshness.
 */
export interface VfsListing {
  /** The absolute path listed. */
  path: string;
  /** The entries. */
  items: ListingItem[];
  /** True when current; false when served stale with a revalidation running behind it. */
  fresh: boolean;
  /** What the read could not reach, when the rows are not the whole folder; absent for a whole listing. */
  unread?: string;
  /** True when the path is not a folder: its one row is its own entry, found in its parent. */
  entry?: boolean;
}

export class VFS {
  /**
   * Gets data for a directory (Virtual or Native).
   * Separated from rendering to allow Result<T> pattern.
   *
   * @param targetPath - The path to get data for. If empty, uses CWD.
   * @param options - Options including directory flag and sort.
   * @returns Result<ListingItem[]> - Ok with items or Err with error message.
   */
  async data_get(targetPath?: string, options: { sort?: 'name' | 'size' | 'date' | 'owner', reverse?: boolean, directory?: boolean } = {}): Promise<Result<ListingItem[]>> {
    const resolved: Result<VfsListing> = await this.listing_get(targetPath, options);
    return resolved.ok ? Ok(resolved.value.items) : Err();
  }

  /** Background revalidations in flight, one per path. */
  private revalidating: Map<string, Promise<void>> = new Map();

  /**
   * Re-fetches one listing behind a stale serve and publishes the fresh
   * result as an ambient `fs.listing` envelope, so every surface showing
   * that path repaints. One fetch per path at a time, on an error stack of
   * its own. A read that could not reach the whole folder replaces nothing
   * and announces nothing: the stale listing stands. The read is a piece of
   * the backend's work of its own, begun under the session as it is at
   * launch, and is announced only when the cache kept it: a read overtaken
   * by a change in the folder or by a change of who is connected, or done
   * as another user, is not the folder the surfaces' identity now sees.
   *
   * @param effectivePath - The absolute path to refresh.
   */
  private listing_revalidate(effectivePath: string): Promise<void> {
    const inflight: Promise<void> | undefined = this.revalidating.get(effectivePath);
    if (inflight) return inflight;
    const listing_refresh = async (): Promise<void> => {
      // A change while this read is out (an rm, an upload) makes what it
      // brings back the folder as it was: the cache does not keep it.
      const since: number | undefined = listingCache_get().stamp_take?.();
      const resolvedPath: string = await storePath_resolve(effectivePath);
      const fetched: Result<FolderListing> = await folderListing_read(resolvedPath, {});
      if (!fetched.ok || fetched.value.unread !== null) return;
      const items: ListingItem[] = fetched.value.items;
      if (!folderListing_keep(listingCache_get(), effectivePath, items, since, resolvedPath)) return;
      ambient_publish({
        kind: 'envelope',
        envelope: { status: 'ok', rendered: '', model: { kind: 'fs.listing', data: [{ path: effectivePath, items: listingItems_mark(items), fresh: true }] } },
      });
    };
    const work_mark: Backend['work_run'] = backendInstalled_get()?.work_run;
    const run: Promise<void> = errorStack.scope_run(async (): Promise<void> => {
      await (work_mark === undefined ? listing_refresh() : work_mark(listing_refresh, true));
    })
      .catch((): void => { /* the stale listing stands until the next visit */ })
      .finally((): void => { this.revalidating.delete(effectivePath); });
    this.revalidating.set(effectivePath, run);
    return run;
  }

  /**
   * Returns a cached listing or cached parent-leaf entry when available.
   *
   * @param listCache - Active listing cache.
   * @param effectivePath - Resolved path being listed.
   * @param sort - Optional sort field (`'name'`, `'size'`, `'date'`, `'owner'`).
   * @param reverse - Whether to reverse the sort order.
   * @returns `Ok(VfsListing)` on a usable cache hit, or null on a cache miss.
   */
  private cachedListing_get(
    listCache: ListingCache,
    effectivePath: string,
    sort?: 'name' | 'size' | 'date' | 'owner',
    reverse?: boolean,
  ): Result<VfsListing> | null {
    const cached = listCache.cache_get<ListingItem[]>(effectivePath);
    if (cached && (cached.fresh || ambient_hasListeners())) {
      if (!cached.fresh) void this.listing_revalidate(effectivePath);
      const sortField: 'name' | 'size' | 'date' | 'owner' = sort || 'name';
      const sortedItems: ListingItem[] = listingItems_sort(cached.data, sortField, reverse);
      return Ok({ path: effectivePath, items: sortedItems, fresh: cached.fresh });
    }

    // Shell wildcard expansion reads and caches the parent directory before
    // passing each matched path to ls. Leaf entries are not directories to
    // descend into, so return the matching cached entry itself.
    const parentLeaf: ListingItem | null = this.leafFromParentCache_get(effectivePath);
    if (parentLeaf) {
      return Ok({ path: effectivePath, items: [parentLeaf], fresh: true, entry: true });
    }
    return null;
  }

  /**
   * Resolves a directory listing with its freshness. A fresh cached
   * listing is served as is. A stale one is served at once only when a
   * host can carry the refresh (an ambient listener exists — the daemon),
   * with the revalidation running behind it; at a plain console the stale
   * entry is refetched in line, because nobody would deliver the refresh.
   * `/proc` paths never touch this cache.
   *
   * @param targetPath - The path to list; the working directory when empty.
   * @param options - Sort and `-d` options.
   * @returns The listing, its absolute path, and whether it is current.
   */
  async listing_get(targetPath?: string, options: { sort?: 'name' | 'size' | 'date' | 'owner', reverse?: boolean, directory?: boolean } = {}): Promise<Result<VfsListing>> {
    try {
      const cwd: string = await session.getCWD();
      const effectivePath: string = targetPath
        ? path.posix.resolve(cwd, targetPath)
        : cwd;

      // -d: show the target entry itself rather than descending into it
      if (options.directory && targetPath) {
        const entry: Result<ListingItem[]> = await this.directoryEntry_get(effectivePath, options);
        return entry.ok ? Ok({ path: effectivePath, items: entry.value, fresh: true }) : Err();
      }

      // A path the backend keeps its own freshness for (ChRIS: /proc) skips
      // the listing cache entirely, so its refreshes and live reads show.
      const cacheable: boolean = listingCache_holds(effectivePath);

      // Check cache first
      const listCache: ListingCache = listingCache_get();
      if (cacheable) {
        const cached: Result<VfsListing> | null = this.cachedListing_get(listCache, effectivePath, options.sort, options.reverse);
        if (cached !== null) return cached;
      }

      // Delegate path queries to the unified vfsDispatcher (which handles both virtual and native paths)
      const beforeList: number = errorStack.checkpoint_mark();
      const since: number | undefined = listCache.stamp_take?.();
      const resolvedPath: string = await storePath_resolve(effectivePath);
      // Listed where the store keeps it (a /proc data path, a link); kept and said under the name asked.
      const vfsResult: Result<FolderListing> = await folderListing_read(resolvedPath, options);
      if (vfsResult.ok) {
        return Ok(freshFolderListing_build(listCache, effectivePath, cacheable, vfsResult.value, since, resolvedPath));
      }

      // `ls FILE` names the file, as POSIX ls does: a path that will not
      // list as a folder is looked for in its parent, and an entry that is
      // not a folder is the answer. The failed listing's complaint goes with
      // it; a path the parent does not hold still fails as it did.
      const entry: ListingItem | null = await this.entryFromParent_fetch(effectivePath);
      if (entry !== null) {
        errorStack.checkpoint_drain(beforeList);
        return Ok({ path: effectivePath, items: [entry], fresh: true, entry: true });
      }
      return Err();
    } catch (error: unknown) {
      const errorMsg: string = error instanceof Error ? error.message : String(error);
      errorStack.stack_push("error", `Failed to get directory data: ${errorMsg}`);
      return Err();
    }
  }

  /**
   * Lists the parent folder from the store when its cache entry is absent or stale.
   *
   * @param listCache - Active listing cache.
   * @param parentPath - The parent directory path.
   * @param options - Sort options forwarded to the parent listing.
   * @returns The parent items (if read) and whether the parent was read whole.
   */
  private async parentItemsForEntry_fetch(
    listCache: ListingCache,
    parentPath: string,
    options: Parameters<typeof folderListing_read>[1],
  ): Promise<[ListingItem[] | null, boolean]> {
    // The parent is read only to find one name; what it could not read is not this answer's.
    const parentMark: number = errorStack.checkpoint_mark();
    const since: number | undefined = listCache.stamp_take?.();
    const resolvedParent: string = await storePath_resolve(parentPath);
    const parentResult: Result<FolderListing> = await folderListing_read(resolvedParent, options);
    errorStack.checkpoint_drain(parentMark);
    if (!parentResult.ok) return [null, false];
    const items: ListingItem[] = parentResult.value.items;
    const whole: boolean = parentResult.value.unread === null;
    if (whole) folderListing_keep(listCache, parentPath, items, since, resolvedParent);
    return [items, whole];
  }

  /**
   * Returns the directory entry for `absolutePath` itself (not its contents).
   * Looks up the entry in the parent's listing, read where the store keeps
   * it (`storePath_resolve`) — used to implement `ls -d`.
   *
   * @param absolutePath - The fully resolved path of the target.
   * @param options - Sort options forwarded to the parent listing.
   */
  private async directoryEntry_get(
    absolutePath: string,
    options: { sort?: 'name' | 'size' | 'date' | 'owner'; reverse?: boolean },
  ): Promise<Result<ListingItem[]>> {
    const baseName: string = path.posix.basename(absolutePath);
    const parentPath: string = path.posix.dirname(absolutePath);

    if (!baseName || absolutePath === '/') {
      return Ok([{ name: '/', type: 'vfs', size: 0, owner: 'root', date: '' }]);
    }

    // Fetch parent listing (use cache when it is current)
    const listCache: ListingCache = listingCache_get();
    const cached: KeptListing<ListingItem[]> | null = listCache.cache_get<ListingItem[]>(parentPath);
    const [parentItems, parentWhole] = cached?.fresh === true
      ? [cached.data, true]
      : await this.parentItemsForEntry_fetch(listCache, parentPath, options);

    if (parentItems) {
      const match: ListingItem | undefined = parentItems.find((item: ListingItem) => item.name === baseName);
      if (match) return Ok([match]);
    }

    // The parent does not name it. A path that lists is a folder all the
    // same (a mount the parent's listing does not show); one that does not,
    // under a parent read whole, is not there, and saying so is the answer:
    // a folder made up from the path's name read as one that exists, to
    // `ls -d` and to `du` alike. Under a parent not read whole its absence
    // is not proved, and its own read's failure is the answer.
    const mark: number = errorStack.checkpoint_mark();
    const itself = await vfsDispatcher_get().list(await storePath_resolve(absolutePath), options);
    const said: StackMessage[] = errorStack.checkpoint_drain(mark);
    if (itself.ok) {
      return Ok([{ name: baseName, type: 'dir', size: 0, owner: 'system', date: '' }]);
    }
    return unlistedEntryFailure_report(absolutePath, parentPath, parentWhole, said);
  }

  /**
   * Finds a path's own entry in its parent's listing, read afresh when it is
   * not kept: the answer to `ls FILE` when the path does not list as a
   * folder.
   *
   * @param absolutePath - The path that did not list.
   * @returns Its entry when the parent holds it and it is not a folder, else null.
   */
  private async entryFromParent_fetch(absolutePath: string): Promise<ListingItem | null> {
    if (absolutePath === '/') return null;
    const baseName: string = path.posix.basename(absolutePath);
    const parentPath: string = path.posix.dirname(absolutePath);
    const cached: KeptListing<ListingItem[]> | null = listingCache_get().cache_get<ListingItem[]>(parentPath);
    let parentItems: ListingItem[] | null = cached?.fresh === true ? cached.data : null;
    if (parentItems === null) {
      const parentMark: number = errorStack.checkpoint_mark();
      const since: number | undefined = listingCache_get().stamp_take?.();
      const resolvedParent: string = await storePath_resolve(parentPath);
      const parent: Result<FolderListing> = await folderListing_read(resolvedParent, {});
      // The parent was only asked to find one name; what it could not read is not this listing's.
      errorStack.checkpoint_drain(parentMark);
      if (!parent.ok) return null;
      parentItems = parent.value.items;
      if (parent.value.unread === null && listingCache_holds(parentPath)) {
        folderListing_keep(listingCache_get(), parentPath, parentItems, since, resolvedParent);
      }
    }
    const item: ListingItem | undefined = parentItems.find((candidate: ListingItem): boolean => candidate.name === baseName);
    if (!item || itemType_isContainer(item.type)) return null;
    return item;
  }

  /**
   * Finds a non-directory target in its cached parent listing, when that
   * listing is current.
   *
   * @param absolutePath - Absolute path whose parent was previously listed.
   * @returns The matching leaf item, or null when absent, directory-like, or the parent's kept listing is stale.
   */
  private leafFromParentCache_get(absolutePath: string): ListingItem | null {
    const baseName: string = path.posix.basename(absolutePath);
    const parentPath: string = path.posix.dirname(absolutePath);
    const cached: KeptListing<ListingItem[]> | null = listingCache_get().cache_get<ListingItem[]>(parentPath);
    // A kept listing gone stale may name what has gone: the path is read instead.
    if (cached?.fresh !== true) return null;

    const item: ListingItem | undefined = cached.data.find(
      (candidate: ListingItem): boolean => candidate.name === baseName,
    );
    // A link is not a leaf: plain `ls` follows a link to a directory (POSIX),
    // so it must fall through to the dispatcher, whose PathMapper resolves
    // the target. Returning the link entry here rendered `ls ~/public` as
    // the link itself whenever the parent listing happened to be cached.
    if (!item || itemType_isContainer(item.type) || item.type === 'link') {
      return null;
    }
    return item;
  }

  /**
   * List contents of a directory (Virtual or Native).
   * Convenience method that fetches data and renders it.
   * Implements optimistic rendering with progress feedback:
   * - Stale cache: serve immediately with "(cached, refreshing...)" indicator
   * - Cache miss: show "Fetching..." after 500ms if still loading
   *
   * @param targetPath - The path to list. If empty, uses CWD.
   * @param options - Listing options (long, human, sort, reverse, directory).
   */
  async list(targetPath?: string, options: { long?: boolean, human?: boolean, oneColumn?: boolean, sort?: 'name' | 'size' | 'date' | 'owner', reverse?: boolean, directory?: boolean } = {}, kept?: { listing?: VfsListing }): Promise<CommandEnvelope> {
    // Resolve effective path for cache checking
    const cwd: string = await session.getCWD();
    const effectivePath: string = targetPath
      ? path.posix.resolve(cwd, targetPath)
      : cwd;

    // A cache miss will wait on the wire; a stale entry may be served at
    // once (listing_get decides, and revalidates behind it where a host can
    // carry the refresh).
    const isCacheMiss: boolean = !listingCache_get().cache_get(effectivePath);

    // For cache miss, show loading indicator after 500ms timeout
    let spinnerStarted: boolean = false; // Flag to track if spinner was actually started
    let spinnerDelayTimeout: NodeJS.Timeout | null = null;

    if (isCacheMiss) {
      spinnerDelayTimeout = setTimeout(() => {
        spinner.start('Fetching directory from remote', true); // The spinner message with timing
        spinnerStarted = true;
      }, 500);
    }

    // Only this listing's walk may name a parent whose links went unchecked.
    const unreadLinks_take = async (): Promise<string[]> => (await backendInstalled_get()?.vfs?.unreadLinks_take?.()) ?? [];
    await unreadLinks_take();

    // Fetch data (may be from cache)
    const listing: Result<VfsListing> = await this.listing_get(targetPath, options);
    // The caller that wants the entries too takes them here, not by a second
    // read: a path the cache never holds (/proc) would be asked of CUBE again.
    if (kept !== undefined && listing.ok) kept.listing = listing.value;
    const blindParents: string[] = await unreadLinks_take();

    // Clear loading timeout and indicator
    if (spinnerDelayTimeout) clearTimeout(spinnerDelayTimeout);
    if (spinnerStarted) spinner.stop();

    if (!listing.ok) {
      return listFailure_envelope(blindParents);
    }

    // A listing that could not read part of what it holds says so, and
    // still shows what it read: the mount names what failed, and that
    // reason travels with the answer rather than being dropped for looking
    // like success (#462).
    const unread: string | undefined = listing.value.unread;
    const partial: string = unread === undefined ? '' : `${chalk.yellow(error_stripDebugPrefix(unread))}\n`;

    if (listing.value.items.length === 0) {
      return partial === '' ? envelope_ok('') : envelope_error('', undefined, partial);
    }

    // Render based on options. A long listing over feeds shows their tags:
    // one map for the whole listing, never a read per feed.
    const look: ListingLook = listingLook_get();
    const rows: string = options.long
      ? `${long_render(await longRows_annotate(listing.value.items), { human: !!options.human }, look)}\n`
      : `${grid_render(listing.value.items, { oneColumn: !!options.oneColumn }, look)}\n`;

    return listSuccess_envelope(rows, listing.value.fresh, partial);
  }

  // Removed legacy virtual directory list helpers (fully unified under StaticVfsProvider and VFSDispatcher)
}

/**
 * Shared VFS singleton.
 */
export const vfs: VFS = new VFS();

/**
 * Pushes the appropriate error onto `errorStack` when `directoryEntry_get`
 * neither finds `absolutePath` in its parent nor lists `absolutePath` itself.
 *
 * @param absolutePath - Target path that could not be resolved as an entry.
 * @param parentPath - Parent directory path.
 * @param parentWhole - Whether the parent directory was read in full.
 * @param said - Error stack messages drained from listing `absolutePath`.
 * @returns `Err()`.
 */
function unlistedEntryFailure_report(
  absolutePath: string,
  parentPath: string,
  parentWhole: boolean,
  said: readonly StackMessage[],
): Result<ListingItem[]> {
  const reason: StackMessage | undefined = said.filter((message: StackMessage): boolean => message.type === 'error').at(-1);
  if (parentWhole) errorStack.stack_push('error', `Cannot list ${absolutePath}: No such file or directory`);
  else errorStack.stack_push('error', reason === undefined ? `Cannot list ${absolutePath}: ${parentPath} could not be read whole, and it did not list` : error_stripDebugPrefix(reason.message));
  return Err();
}

/**
 * Stores a freshly read folder listing in the cache when eligible and packages
 * the resulting `VfsListing`.
 *
 * @param listCache - Active listing cache.
 * @param effectivePath - Resolved path that was listed.
 * @param cacheable - Whether the path is eligible for caching.
 * @param folder - The read folder listing and any unread error reason.
 * @param since - Cache stamp taken before the read began.
 * @param resolvedPath - Physical store path resolved from `effectivePath`.
 * @returns The packaged `VfsListing`.
 */
function freshFolderListing_build(
  listCache: ListingCache,
  effectivePath: string,
  cacheable: boolean,
  folder: FolderListing,
  since: number | undefined,
  resolvedPath?: string,
): VfsListing {
  const { items, unread } = folder;
  // Cache the results, where the backend lets them be kept, unless a
  // change to the folder landed while they were being read.
  if (cacheable && unread === null) {
    folderListing_keep(listCache, effectivePath, items, since, resolvedPath);
  }
  return unread === null ? { path: effectivePath, items, fresh: true } : { path: effectivePath, items, fresh: true, unread };
}

/**
 * Builds the error envelope when `VFS.list` fails to obtain a listing,
 * appending any warnings about parent folders whose links could not be read.
 *
 * @param blindParents - Parent paths whose links could not be read during path resolution.
 * @returns The error command envelope.
 */
function listFailure_envelope(blindParents: readonly string[]): CommandEnvelope {
  const lastError = errorStack.stack_pop();
  let renderedErr: string = lastError ? `${chalk.red(error_stripDebugPrefix(lastError.message))}\n` : '';
  // The walk to this path passed a folder whose links this identity may
  // not read (a shared feed's owner's home): a link there was not seen,
  // and may be why the path is not where the walk looked.
  for (const parent of blindParents) {
    renderedErr += `${chalk.yellow(`ls: links in '${parent}' could not be read; the path was walked as written`)}\n`;
  }
  return envelope_error('', undefined, renderedErr);
}

/**
 * Packages rendered directory rows into a command envelope, appending the
 * stale-cache refresh indicator when `fresh` is false.
 *
 * @param rows - Rendered long or grid output string.
 * @param fresh - Whether the listing is current.
 * @param partial - Warning text when part of the folder could not be read, or `''`.
 * @returns The command envelope.
 */
function listSuccess_envelope(rows: string, fresh: boolean, partial: string): CommandEnvelope {
  // Served stale: say so. The refresh is already running behind this
  // answer and reaches every surface as an ambient listing.
  const rendered: string = fresh ? rows : `${rows}${chalk.gray('(cached, refreshing...)')}\n`;
  return partial === '' ? envelope_ok(rendered) : envelope_error(rendered, undefined, partial);
}

/**
 * What a long listing's rows carry beyond the listing, from the backend
 * (ChRIS: a feed's tags).
 *
 * @param items - The rows.
 * @returns The rows, annotated.
 */
async function longRows_annotate(items: ListingItem[]): Promise<ListingItem[]> {
  const annotate: ((rows: ListingItem[]) => Promise<ListingItem[]>) | undefined = backendInstalled_get()?.vfs?.longRows_annotate;
  return annotate === undefined ? items : await annotate(items);
}
