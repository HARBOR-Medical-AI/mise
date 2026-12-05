/**
 * @file Wildcard expansion for shell commands.
 *
 * Matches glob patterns against the session's filesystem.
 *
 * @module
 */
import { Result, Ok, Err, errorStack } from '@fnndsc/fond';
import type { ListingItem } from '@fnndsc/menu';
import { Minimatch, minimatch } from 'minimatch';

import { ShellWord, shellWord_literal } from './parser.js';
import { folderListing_keep, folderListing_read, type FolderListing } from './vfs/folderListing.js';
import type { KeptListing, ListingCache } from '../core/backend.js';
import { error_stripDebugPrefix } from '../core/errorText.js';
import { listingCache_get } from '../core/filesystem.js';
import { itemType_isContainer } from '../core/itemKinds.js';
import { path_resolve, storePath_resolve } from '../core/paths.js';
import { session } from '../session/index.js';

/** A VFS item selected by wildcard expansion. */
export interface WildcardMatch {
  path: string;
  type: ListingItem['type'];
}

/**
 * Lists a directory for expansion, through a CFS link and the listing cache.
 * A listing that could not reach the whole folder is no ground to expand on:
 * the words it would give stand for only part of what the pattern names.
 * Nor is a kept listing gone stale: the folder is read whole again.
 *
 * @param logicalDir - The directory as the caller spells it.
 * @param pattern - The word being expanded, for the refusal.
 * @returns Its items; null when it did not list; 'partial' (said) when it listed only in part.
 */
async function directoryItems_list(logicalDir: string, pattern: string): Promise<ListingItem[] | null | 'partial'> {
  const physicalDir: string = await storePath_resolve(logicalDir);
  const listCache: ListingCache = listingCache_get();
  const cached: KeptListing<ListingItem[]> | null = listCache.cache_get<ListingItem[]>(physicalDir);
  if (cached?.fresh === true) return cached.data;
  const since: number | undefined = listCache.stamp_take?.();
  const listed: Result<FolderListing> = await folderListing_read(physicalDir);
  if (!listed.ok) return null;
  if (listed.value.unread !== null) {
    errorStack.stack_push('error', `cannot expand '${pattern}': ${logicalDir} could not be read whole (${error_stripDebugPrefix(listed.value.unread)})`);
    return 'partial';
  }
  folderListing_keep(listCache, physicalDir, listed.value.items, since);
  return listed.value.items;
}

/**
 * Splits a resolved shell-word value and its quote-aware glob pattern into
 * path components, identifying the literal base directory and the index of the
 * first component to expand.
 *
 * @param cwd - Current working directory.
 * @param resolvedValue - Resolved shell-word value.
 * @param resolvedPattern - Resolved quote-aware minimatch pattern.
 * @returns Component arrays, starting component index, and literal base path.
 */
function wildcardBase_split(
  cwd: string,
  resolvedValue: string,
  resolvedPattern: string,
): [string[], string[], number, string] {
  const hasSlash: boolean = resolvedValue.includes('/');
  const valueParts: string[] = hasSlash ? resolvedValue.split('/') : [resolvedValue];
  const patternParts: string[] = hasSlash ? resolvedPattern.split('/') : [resolvedPattern];
  const magicIndex: number = patternParts.findIndex((part: string): boolean => new Minimatch(part).hasMagic());
  const first: number = magicIndex === -1 ? patternParts.length - 1 : magicIndex;
  const base: string = hasSlash ? (valueParts.slice(0, first).join('/') || '/') : cwd;
  return [valueParts, patternParts, first, base];
}

/**
 * Filters directory items against a literal segment or glob pattern and sorts
 * matches lexicographically by name.
 *
 * @param items - Directory items to filter.
 * @param pattern - Minimatch pattern for this path component.
 * @param literal - Exact name when the component has no glob magic, or null.
 * @returns Matching items sorted by name.
 */
function directoryItems_filterSort(
  items: readonly ListingItem[],
  pattern: string,
  literal: string | null,
): ListingItem[] {
  return items
    .filter((item: ListingItem): boolean => (literal !== null ? item.name === literal : minimatch(item.name, pattern)))
    .sort((a: ListingItem, b: ListingItem): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Resolves the minimatch pattern and optional literal match target for one path component.
 *
 * @param rawPattern - Component pattern string from `patternParts`.
 * @param rawValue - Corresponding rendered component string from `valueParts`.
 * @returns Tuple of `[pattern, literal]`.
 */
function componentPattern_resolve(rawPattern: string | undefined, rawValue: string | undefined): [string, string | null] {
  const pattern: string = rawPattern || '*';
  const literal: string | null = new Minimatch(pattern).hasMagic() ? null : (rawValue ?? pattern);
  return [pattern, literal];
}

/**
 * Processes the directory listing outcome for one parent candidate, appending
 * matched child paths to `next` and returning `false` when the expansion must fail.
 *
 * @param next - Destination array of next-level matches.
 * @param parent - Parent candidate match.
 * @param items - Listed items for `parent.path`, `'partial'`, `null`, or `'skip'`.
 * @param pattern - Minimatch pattern for the current component.
 * @param literal - Exact component name when `pattern` has no magic, or null.
 * @param isFirstLevel - Whether this is the first expanded wildcard component.
 * @returns True to continue expanding, false to abort with `Err()`.
 */
function parentItems_collect(
  next: WildcardMatch[],
  parent: WildcardMatch,
  items: ListingItem[] | null | 'partial' | 'skip',
  pattern: string,
  literal: string | null,
  isFirstLevel: boolean,
): boolean {
  if (items === 'skip') return true;
  if (items === 'partial') return false;
  if (items === null) {
    return !(isFirstLevel || itemType_isContainer(parent.type));
  }
  const kept: ListingItem[] = directoryItems_filterSort(items, pattern, literal);
  for (const item of kept) {
    next.push({ path: `${parent.path}/${item.name}`.replace(/\/+/g, '/'), type: item.type });
  }
  return true;
}

/**
 * Strips the leading `cwd` prefix from matches when the expansion started in `cwd`.
 *
 * @param matches - Expanded wildcard matches.
 * @param base - Literal base path where expansion started.
 * @param cwd - Current working directory.
 * @returns Matches formatted relative to `cwd` when `base === cwd`, else unchanged.
 */
function cwdMatches_strip(matches: WildcardMatch[], base: string, cwd: string): WildcardMatch[] {
  if (base !== cwd) return matches;
  const prefixLength: number = cwd.replace(/\/+$/, '').length + 1;
  return matches.map((match: WildcardMatch): WildcardMatch => ({ ...match, path: match.path.slice(prefixLength) }));
}

/**
 * Expands a rendered pattern and its quote-aware minimatch pattern, one path
 * component at a time, as POSIX `sh` does: a wildcard may stand in any component. The
 * literal lead is listed once, then each match of each later component.
 *
 * @param value - Rendered shell-word value.
 * @param globPattern - Quote-aware minimatch pattern.
 * @returns A Promise resolving to Result<WildcardMatch[]>, sorted by name at each level.
 *          Ok([]) = no matches (not an error).
 *          Err(...) = couldn't expand (API failure, permission denied, etc.).
 */
async function wildcardMatches_expand(
  value: string,
  globPattern: string,
): Promise<Result<WildcardMatch[]>> {
  try {
    const cwd: string = await session.getCWD();
    const resolvedValue: string = await path_resolve(value);
    const resolvedPattern: string = await path_resolve(globPattern);

    // A word with no directory part is one component, matched in cwd. A path
    // keeps its literal lead (`~/...` resolved, a quoted `*` as itself) and
    // expands from the first component that holds a wildcard.
    const [valueParts, patternParts, first, base] = wildcardBase_split(cwd, resolvedValue, resolvedPattern);

    let matches: WildcardMatch[] = [{ path: base, type: 'dir' }];
    for (let index: number = first; index < patternParts.length; index++) {
      const [pattern, literal] = componentPattern_resolve(patternParts[index], valueParts[index]);
      const next: WildcardMatch[] = [];
      let failed: boolean = false;
      for (let at: number = 0; at < matches.length && !failed; at++) {
        const parent: WildcardMatch = matches[at];
        // Past the first level a file has nothing under it, nor a link or
        // other entry that cannot be listed; a container that cannot be (a
        // folder, a mount, a kind the backend's look holds others in) is no ground.
        const items: ListingItem[] | null | 'partial' | 'skip' = index > first && parent.type === 'file'
          ? 'skip'
          : await directoryItems_list(parent.path, value);
        failed = !parentItems_collect(next, parent, items, pattern, literal, index === first);
      }
      if (failed) return Err();
      matches = next;
    }

    // A match under cwd reads as the caller typed it: the bare name.
    return Ok(cwdMatches_strip(matches, base, cwd));

  } catch (error: unknown) {
    const errorMsg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to expand wildcard '${value}': ${errorMsg}`);
    return Err();
  }
}

/**
 * Expands one quote-aware shell word against the ChRIS filesystem.
 *
 * @param word - Parsed shell word.
 * @returns Expanded words, or the original word when it has no match.
 */
export async function shellWord_expand(word: ShellWord): Promise<Result<ShellWord[]>> {
  if (!word.pathnameExpansion) return Ok([word]);

  const result: Result<WildcardMatch[]> = await wildcardMatches_expand(word.value, word.globPattern);
  if (!result.ok) return result;
  if (result.value.length === 0) return Ok([word]);
  return Ok(result.value.map((match: WildcardMatch): ShellWord => ({
    ...shellWord_literal(match.path),
    pathnameExpanded: true,
  })));
}

/**
 * Expands selected quote-aware shell words in argument order.
 *
 * @param words - Parsed shell words.
 * @param eligible - Predicate that preserves explicit cross-realm operands.
 * @returns Expanded words, retaining literal words when no path matches.
 */
export async function shellWords_expand(
  words: readonly ShellWord[],
  eligible: (word: ShellWord, index: number) => boolean,
): Promise<Result<ShellWord[]>> {
  const expanded: ShellWord[] = [];
  for (const [index, word] of words.entries()) {
    if (!eligible(word, index)) {
      expanded.push(word);
      continue;
    }
    const result: Result<ShellWord[]> = await shellWord_expand(word);
    if (!result.ok) return result;
    expanded.push(...result.value);
  }
  return Ok(expanded);
}
