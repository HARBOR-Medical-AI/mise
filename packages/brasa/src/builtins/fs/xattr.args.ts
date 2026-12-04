/**
 * @file The words of a feed's tags: the one attribute and `getfattr`'s
 * dump. The targets a feed is named by are menu's `feedRef_parse`,
 * the same for `setfacl` and `setfattr`.
 *
 * A feed's tags are, in POSIX terms, an extended attribute: `setfattr -n
 * tag -v urgent feed_12` hangs one, `getfattr feed_12` reads them. One
 * attribute exists, `tag` (also spelled `user.tag`), and it holds many
 * values — CUBE's tags on the feed.
 *
 * The line itself is parsed against each command's declaration
 * (`xattr.ts`). Dependency-free, as `acl.args.ts` is, so these are tested
 * without the engine.
 *
 * @module
 */

/** The one attribute a feed carries. */
export const XATTR_TAG: string = 'tag';

/** The names that attribute answers to: `tag`, and `user.tag` as Linux namespaces it. */
export const XATTR_NAMES: readonly ['tag', 'user.tag'] = ['tag', 'user.tag'];

/**
 * Renders a feed's tags the way `getfattr` dumps attributes: a `# file:`
 * line, then one `tag="…"` line per value; nothing under it when bare.
 *
 * @param path - The path as named.
 * @param tags - The tag names.
 * @returns The block.
 *
 * @example
 * ```ts
 * xattr_render('feed_12', ['urgent']); // '# file: feed_12\ntag="urgent"'
 * ```
 */
export function xattr_render(path: string, tags: ReadonlyArray<string>): string {
  return [`# file: ${path}`, ...tags.map((tag: string): string => `${XATTR_TAG}="${tag.replace(/"/g, '\\"')}"`)].join('\n');
}
