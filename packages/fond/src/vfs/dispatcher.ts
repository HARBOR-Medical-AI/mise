/**
 * @file The virtual filesystem's dispatcher: routes each request to the
 * mount that owns the path.
 *
 * Mounts (providers) are registered with a path prefix; the longest prefix
 * that matches at a segment boundary wins, so `/proc/jobs` takes precedence
 * over `/proc`, and `/procs` is not under `/proc`. A path no mount claims
 * goes to the fallback, the provider given to the constructor. The
 * dispatcher itself knows no backend: a backend registers its mounts and
 * names its fallback.
 *
 * @module
 */

import { Result, Ok, Err } from "../result.js";
import { errorStack } from "../errorStack.js";
import { VFSProvider, VFSItem, CpOptions, type HolderProof, type HolderProofOptions, type RenameOptions, type VFSSubtree, type WriteOptions } from "./provider.js";
import * as path from "path";

import { vfs_ok, vfs_fail, type VfsOutcome } from "./outcome.js";

/**
 * A path in the one spelling mounts are matched by: from the root, with no
 * `.`, `..`, doubled or trailing slash.
 *
 * @param pathStr - The path as written.
 * @returns The same path, canonical.
 */
function path_canonicalize(pathStr: string): string {
  return path.posix.resolve("/", pathStr);
}

/**
 * The fallback when none is given: it holds nothing, and says so by name
 * rather than answering with an empty folder.
 */
const VFS_FALLBACK_NONE: VFSProvider = {
  prefix: "",
  async list(path: string): Promise<Result<VFSItem[]>> {
    errorStack.stack_push("error", `No mount serves ${path}.`);
    return Err();
  },
  async cp(src: string): Promise<VfsOutcome> {
    return vfs_fail("ENOENT", `cp: no mount serves ${src}`);
  },
  holder_prove(where: string): Promise<VfsOutcome<HolderProof>> {
    return Promise.resolve(vfs_fail("EIO", `cannot prove what holds ${where}: nothing serves this path`));
  },
};

/** Where a path stands in a session's tree (`VFSDispatcher.path_standing`). */
export type PathStanding = 'outside' | 'absent' | 'unknown';

/**
 * Routes filesystem requests to the mount that owns each path, or to the
 * fallback.
 */
export class VFSDispatcher {
  private providers: VFSProvider[] = [];
  private defaultProvider: VFSProvider;
  private pathResolver?: (path: string) => Promise<string>;
  /** Whether an item type is a folder; folders and mounts until a backend's look says more. */
  private containerTest: (type: string) => boolean = (type: string): boolean => type === 'dir' || type === 'vfs';

  /**
   * @param fallback - The provider for paths no mount claims; one that holds
   *   nothing, and says so, when none is given.
   */
  constructor(fallback: VFSProvider = VFS_FALLBACK_NONE) {
    this.defaultProvider = fallback;
  }

  /**
   * Says which item types are folders, beyond `dir` and `vfs`: the installed
   * backend's listing look, through `itemType_isContainer`.
   *
   * @param test - True for a type that holds other items.
   */
  containerTest_register(test: (type: string) => boolean): void {
    this.containerTest = test;
  }

  /**
   * Registers a path resolution hook that maps logical paths to physical paths.
   *
   * @param resolver - The resolver function mapping a logical path to a physical path.
   */
  pathResolver_register(resolver: (path: string) => Promise<string>): void {
    this.pathResolver = resolver;
  }

  /**
   * Registers a new VFS Provider.
   *
   * @param provider - The provider instance to register.
   */
  provider_register(provider: VFSProvider): void {
    this.providers.push(provider);
    // Sort by prefix length descending to match most specific prefix first
    this.providers.sort((a: VFSProvider, b: VFSProvider) => b.prefix.length - a.prefix.length);
  }

  /**
   * Returns every registered mount (not the fallback). Used by callers that
   * need to detect parent-of-prefix paths.
   */
  providers_get(): VFSProvider[] {
    return [...this.providers];
  }

  /**
   * Resolves the matching provider for a given virtual path.
   *
   * @param pathStr - The absolute virtual path.
   * @returns The matching mount, or the fallback.
   */
  provider_get(pathStr: string): VFSProvider {
    const absolutePath: string = pathStr.startsWith("/") ? pathStr : "/" + pathStr;
    const match: VFSProvider | undefined = this.providers.find(
      (p: VFSProvider) => absolutePath === p.prefix || absolutePath.startsWith(p.prefix + "/")
    );
    return match || this.defaultProvider;
  }

  /**
   * Where a path stands for the session that owns this tree.
   *
   * `outside`: no mount serves it and the fallback holds nothing, so the
   * path is not this tree's at all. `absent`: the mount that owns it has
   * proved nothing is there (`absence_prove`). `unknown`: anything else,
   * a mount that cannot prove absence, a proof that failed, or a path
   * above a mount.
   *
   * A caller that would look somewhere else for a file (the engine's own
   * disk) may do so on `outside` or `absent`, and never on `unknown`: a
   * read that failed is not a file that is missing.
   *
   * @param pathStr - The absolute path.
   * @returns Where it stands.
   */
  async path_standing(pathStr: string): Promise<PathStanding> {
    const target: string = path_canonicalize(pathStr);
    const provider: VFSProvider = this.provider_get(target);
    if (provider === this.defaultProvider && !this.path_isVirtual(target)) {
      if (provider === VFS_FALLBACK_NONE) return 'outside';
    } else if (provider === this.defaultProvider) {
      return 'unknown';
    }
    if (provider.absence_prove === undefined) return 'unknown';
    try {
      return (await provider.absence_prove(target)) ? 'absent' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /**
   * Whether a path belongs to a mount rather than to the fallback.
   *
   * Two shapes count: a path a mount owns (at or under its prefix), and a
   * path that is a strict ancestor of a mount's prefix (`/proc` above
   * `/proc/jobs`), whose only children are the mounts beneath it. The root
   * `/` never counts: it is the fallback's own root.
   *
   * It keeps the fallback from being asked to answer for a path it has no
   * folder behind, which cannot succeed and only fills the error stack once
   * per ancestor a path walk visits.
   *
   * @param pathStr - The absolute (or root-relative) path to classify.
   * @returns True when a mount owns, or is owned by, the path.
   */
  path_isVirtual(pathStr: string): boolean {
    const absolutePath: string = pathStr.startsWith("/") ? pathStr : "/" + pathStr;
    const clean: string =
      absolutePath.length > 1 && absolutePath.endsWith("/") ? absolutePath.slice(0, -1) : absolutePath;
    if (clean === "/") return false;
    return this.providers.some(
      (p: VFSProvider) =>
        p.prefix.length > 0 &&
        (clean === p.prefix || clean.startsWith(p.prefix + "/") || p.prefix.startsWith(clean + "/")),
    );
  }

  /**
   * Asks the mount that owns a path to answer its whole subtree from what it
   * holds (see {@link VFSProvider.subtree}).
   *
   * @param pathStr - The subtree's root.
   * @returns The answer, or null when the mount cannot give one.
   */
  async subtree(pathStr: string): Promise<VFSSubtree | null> {
    const absolutePath: string = pathStr.startsWith("/") ? pathStr : "/" + pathStr;
    const clean: string = absolutePath.length > 1 && absolutePath.endsWith("/") ? absolutePath.slice(0, -1) : absolutePath;
    const provider: VFSProvider = this.provider_get(clean);
    if (provider === this.defaultProvider || provider.subtree === undefined) return null;
    return provider.subtree(clean);
  }

  /**
   * Dispatches directory listing to matched provider.
   * Supports dynamic intermediate parent path synthesis for virtual prefixes.
   *
   * @param pathStr - The absolute virtual path to list.
   * @param options - Sort controls.
   * @returns Promise resolving to Result<VFSItem[]>.
   */
  async list(
    pathStr: string,
    options?: { sort?: "name" | "size" | "date" | "owner"; reverse?: boolean }
  ): Promise<Result<VFSItem[]>> {
    const absolutePath: string = pathStr.startsWith("/") ? pathStr : "/" + pathStr;
    const cleanPath: string = absolutePath.endsWith("/") && absolutePath.length > 1 ? absolutePath.slice(0, -1) : absolutePath;

    const virtualSubdirs: Set<string> = this.mountNames_below(cleanPath);
    if (virtualSubdirs.size > 0) return this.mountFolder_list(pathStr, virtualSubdirs, options);

    const provider: VFSProvider = this.provider_get(pathStr);
    if (provider === this.defaultProvider && this.pathResolver) {
      try {
        const resolvedPath: string = await this.pathResolver(pathStr);
        return provider.list(resolvedPath, options);
      } catch (e: unknown) {
        // Deliberate absorption: same read-only-listing rationale as above.
      }
    }
    return provider.list(pathStr, options);
  }

  /**
   * The names the mounts below a folder add to it: for each mount whose
   * prefix lies under the folder, the prefix's next segment after it.
   *
   * @param cleanPath - The folder, absolute, with no trailing `/`.
   * @returns The names, none when no mount lies under it.
   */
  private mountNames_below(cleanPath: string): Set<string> {
    const prefixParent: string = cleanPath === "/" ? "/" : cleanPath + "/";
    const children: VFSProvider[] = this.providers.filter(
      (p) => p.prefix.startsWith(prefixParent)
    );
    const virtualSubdirs: Set<string> = new Set<string>();
    if (children.length === 0) return virtualSubdirs;
    const segmentIndex: number = cleanPath === "/" ? 1 : cleanPath.split("/").length;
    for (const p of children) {
      const segments: string[] = p.prefix.split("/");
      const nextSegment: string = segments[segmentIndex];
      if (nextSegment) {
        virtualSubdirs.add(nextSegment);
      }
    }
    return virtualSubdirs;
  }

  /**
   * Lists a folder that holds mounts: each mount's name, then what the store
   * holds there under any other name. The store is asked by the path the
   * resolver gives, or by the path as asked when it gives none.
   *
   * @param pathStr - The folder, as it was asked.
   * @param virtualSubdirs - The names the mounts below it add.
   * @param options - Sort controls.
   * @returns The mounts' names and the store's rows.
   */
  private async mountFolder_list(
    pathStr: string,
    virtualSubdirs: Set<string>,
    options: Parameters<VFSProvider['list']>[1],
  ): Promise<Result<VFSItem[]>> {
    const vfsItems: VFSItem[] = Array.from(virtualSubdirs).map((name) => ({
      name,
      type: "vfs",
      size: 0,
      owner: "root",
      date: new Date().toISOString(),
    }));

    // The fallback may hold real items in this folder too: list them beside the mounts
    let resolvedPathStr: string = pathStr;
    if (this.pathResolver) {
      try {
        resolvedPathStr = await this.pathResolver(pathStr);
      } catch (e: unknown) {
        // Deliberate absorption: for a read-only listing, the logical
        // path is a valid fallback (the provider lists what it can);
        // contrast cp(), where a guessed path could write wrongly.
      }
    }
    for (const item of await this.storeRows_beside(resolvedPathStr, options)) {
      if (!virtualSubdirs.has(item.name)) vfsItems.push(item);
    }
    return Ok(vfsItems);
  }

  /**
   * What the store holds at a folder of mounts, listed beside the mounts.
   * The store holding nothing there, by its own proof (`holder_prove`), is
   * an answer, as is a session with no store. Any other failure to read it
   * stays on the error stack as the listing's diagnostic, so a listing that
   * could not read the store is never taken for a whole one.
   *
   * @param at - The folder, as the store is asked it.
   * @param options - Sort controls.
   * @returns The store's rows there; none when it holds none or could not be read.
   */
  private async storeRows_beside(at: string, options: Parameters<VFSProvider['list']>[1]): Promise<VFSItem[]> {
    if (this.defaultProvider === VFS_FALLBACK_NONE) return [];
    const mark: number = errorStack.checkpoint_mark();
    const listed: Result<VFSItem[]> = await this.defaultProvider.list(at, options);
    if (listed.ok) return listed.value;
    const proofMark: number = errorStack.checkpoint_mark();
    let absent: boolean = false;
    try {
      const proof: VfsOutcome<HolderProof> | undefined = await this.defaultProvider.holder_prove?.(at);
      absent = proof?.ok === true && proof.value.kind === 'absent';
    } catch {
      absent = false;
    }
    errorStack.checkpoint_drain(absent ? mark : proofMark);
    return [];
  }

  /**
   * The path a provider is asked with: as given for a mount, and through
   * the path resolver for the fallback, when one is registered. An entry
   * (what rm, rmdir and a rename's source act on) has only its folder
   * resolved (the root is the root): a link it names is the link, never what it points at. An
   * operation never proceeds on a guessed path: a path that does not
   * resolve fails the operation.
   *
   * @param provider - The provider the path belongs to.
   * @param pathStr - The path as asked.
   * @param what - How a resolution failure names the path (`source path`, `path`).
   * @param operation - The verb, for the failure's words.
   * @param entry - The last part names the entry itself, unresolved.
   * @returns The path to ask with, or why the operation cannot proceed.
   */
  private async pathFor_provider(provider: VFSProvider, pathStr: string, what: string, operation: string, entry: boolean = false): Promise<VfsOutcome<string>> {
    if (provider !== this.defaultProvider || !this.pathResolver) return vfs_ok(pathStr);
    const at: string = path_canonicalize(pathStr);
    try {
      if (entry) return vfs_ok(at === '/' ? at : path.posix.join(await this.pathResolver(path.posix.dirname(at)), path.posix.basename(at)));
      return vfs_ok(await this.pathResolver(pathStr));
    } catch (e: unknown) {
      const msg: string = e instanceof Error ? e.message : String(e);
      return vfs_fail('EIO', `${operation}: cannot resolve ${what} ${pathStr}: ${msg}`);
    }
  }

  /**
   * The mount that owns a path, or none.
   *
   * {@link provider_get} answers the fallback for whatever no mount claims,
   * and that includes a path that is only a parent of mounts (`/net` above
   * `/net/pacs`), which the fallback has no folder behind. Such a path has
   * no owner: nothing can be copied out of it or into it.
   *
   * @param pathStr - The absolute path.
   * @returns The owning mount or the fallback; null for a parent of mounts.
   */
  private owner_find(pathStr: string): VFSProvider | null {
    const provider: VFSProvider = this.provider_get(pathStr);
    return provider === this.defaultProvider && this.path_isVirtual(pathStr) ? null : provider;
  }

  /**
   * Copies within a mount, or out of a mount that offers it into the
   * fallback; any other pair of mounts answers `EXDEV`.
   *
   * A mount's `cp` is given two paths and treats both as its own, so a copy
   * handed to the source's mount with a destination it does not own writes
   * somewhere nobody asked for. Who owns each path is settled here, before
   * either mount is asked anything, and again once the paths are resolved,
   * since a resolver can answer a path another mount owns:
   *
   * - both paths in one mount: it copies, or refuses its own destination;
   * - the source in a mount that declares `copiesOut`, the destination in
   *   the fallback: the source's mount copies, the destination resolved as
   *   the fallback resolves its own paths;
   * - anything else, a parent of mounts on either side included: `EXDEV`.
   *
   * @param asked - Source path.
   * @param askedDest - Destination path.
   * @param options - Copy options.
   * @returns Done, or why not.
   */
  async cp(asked: string, askedDest: string, options: CpOptions): Promise<VfsOutcome> {
    // One spelling for every question: `/./etc/x` and `/etc/x` are one path,
    // and a mount is found by its prefix, letter for letter.
    const src: string = path_canonicalize(asked);
    const dest: string = path_canonicalize(askedDest);
    const source: VFSProvider | null = this.owner_find(src);
    const destination: VFSProvider | null = this.owner_find(dest);
    if (source === null) return vfs_fail('EXDEV', `cp: ${src} is a folder of mounts, and holds nothing of its own to copy`);
    if (destination === null) return vfs_fail('EXDEV', `cp: ${dest} is a folder of mounts, and nothing is copied into it`);
    const offered: boolean = source === destination || (source.copiesOut === true && destination === this.defaultProvider);
    if (!offered) {
      return vfs_fail('EXDEV', `cp: ${src} and ${dest}: they are on different mounts, and no copy between them is offered`);
    }
    const from: VfsOutcome<string> = await this.pathFor_provider(source, src, 'source path', 'cp');
    if (!from.ok) return from;
    const to: VfsOutcome<string> = await this.pathFor_provider(destination, dest, 'destination path', 'cp');
    if (!to.ok) return to;
    const fromPath: string = path_canonicalize(from.value);
    const toPath: string = path_canonicalize(to.value);
    if (this.owner_find(fromPath) !== source) return vfs_fail('EXDEV', `cp: ${src} resolves to ${fromPath}, which another mount owns`);
    if (this.owner_find(toPath) !== destination) return vfs_fail('EXDEV', `cp: ${dest} resolves to ${toPath}, which another mount owns`);
    return source.cp(fromPath, toPath, this.copyOptions_bind(options, destination, fromPath));
  }

  /**
   * A copy's options with the check the mount asks of every path it would
   * write: inside the source `EINVAL`, not the mount's own `EXDEV`, then the caller's.
   *
   * @param options - The copy's options, as asked.
   * @param destination - The mount the destination belongs to.
   * @param fromPath - The source, resolved and canonical.
   * @returns The options, the check bound.
   */
  private copyOptions_bind(options: CpOptions, destination: VFSProvider, fromPath: string): CpOptions {
    const inside: string = fromPath === '/' ? '/' : `${fromPath}/`;
    const final_check = (final: string): VfsOutcome => {
      const at: string = path_canonicalize(final);
      if (at === fromPath || at.startsWith(inside)) return vfs_fail('EINVAL', `cp: cannot copy ${fromPath} to ${at}: a destination inside what is copied`);
      const refused: VfsOutcome<never> | null = this.finalOwner_refuse(destination, at, 'cp');
      if (refused !== null) return refused;
      return options.finalPath_check === undefined ? vfs_ok(true) : options.finalPath_check(final);
    };
    return {
      ...options,
      finalPath_check(final: string): VfsOutcome {
        return final_check(final);
      },
    };
  }

  /**
   * The refusal of a path a copy or a move would write that is not the
   * mount's own: below a folder of mounts, or another mount's.
   *
   * @param provider - The mount that writes.
   * @param at - The path it would write, canonical.
   * @param operation - The verb, for the words.
   * @returns `EXDEV`, or null when the path is the mount's own.
   */
  private finalOwner_refuse(provider: VFSProvider, at: string, operation: string): VfsOutcome<never> | null {
    const ownerless: string | null = this.ownerless_find(at);
    if (ownerless !== null) return vfs_fail('EXDEV', `${operation}: ${ownerless} is a folder of mounts, and nothing is written into it`);
    if (this.provider_get(at) === provider) return null;
    return vfs_fail('EXDEV', `${operation}: ${at} is another mount's, and nothing is written there`);
  }

  /**
   * Whether the mount that owns a destination honours `intoFolder`
   * (`intoFolderOffered`); a path no mount owns takes nothing.
   *
   * @param pathStr - The destination.
   * @returns True when its mount declares it.
   *
   * @example
   * ```ts
   * if (!dispatcher.intoFolder_offered('/proc/tags/qc')) refuse();
   * ```
   */
  intoFolder_offered(pathStr: string): boolean {
    const owner: VFSProvider | null = this.owner_find(path_canonicalize(pathStr));
    return owner !== null && owner.intoFolderOffered === true;
  }

  /**
   * Reads a file whole, as text, through the provider that owns it.
   *
   * @param pathStr - The absolute path of the file.
   * @returns Its content, or why not (`EROFS` where no read is offered).
   */
  async read(pathStr: string): Promise<VfsOutcome<string>> {
    const provider: VFSProvider = this.provider_get(pathStr);
    if (!provider.read) return this.readFailure_classify(pathStr, vfs_fail('EROFS'));
    const at: VfsOutcome<string> = await this.pathFor_provider(provider, pathStr, 'path', 'read');
    return this.readFailure_classify(pathStr, at.ok ? await provider.read(at.value) : at);
  }

  /**
   * A failed read of a folder says so: whatever the owning mount answered
   * (CUBE's "File not found", a projection's own words, a mount that reads
   * nothing), a path its parent lists as a folder is a directory, as a
   * disk says.
   *
   * @param pathStr - The path read.
   * @param outcome - The read's answer.
   * @returns The answer, or `EISDIR` when it failed on a folder.
   */
  private async readFailure_classify<T>(pathStr: string, outcome: VfsOutcome<T>): Promise<VfsOutcome<T>> {
    if (outcome.ok || outcome.errno === 'EISDIR') return outcome;
    const clean: string = pathStr.length > 1 && pathStr.endsWith('/') ? pathStr.slice(0, -1) : pathStr;
    if (clean === '/') return vfs_fail('EISDIR');
    const slash: number = clean.lastIndexOf('/');
    const name: string = clean.slice(slash + 1);
    const mark: number = errorStack.checkpoint_mark();
    const siblings: Result<VFSItem[]> = await this.list(clean.slice(0, slash) || '/');
    errorStack.checkpoint_drain(mark);
    const folder: boolean = siblings.ok && siblings.value.some((item: VFSItem): boolean => item.name === name && this.containerTest(item.type));
    return folder ? vfs_fail('EISDIR') : outcome;
  }

  /**
   * Reads a file whole, as bytes, through the provider that owns it.
   *
   * @param pathStr - The absolute path of the file.
   * @returns Its bytes, or why not.
   */
  async readBinary(pathStr: string): Promise<VfsOutcome<Buffer>> {
    const provider: VFSProvider = this.provider_get(pathStr);
    if (!provider.readBinary) return this.readFailure_classify(pathStr, vfs_fail('EROFS'));
    const at: VfsOutcome<string> = await this.pathFor_provider(provider, pathStr, 'path', 'read');
    return this.readFailure_classify(pathStr, at.ok ? await provider.readBinary(at.value) : at);
  }

  /**
   * Writes a file whole, through the provider that owns it; a mount that
   * holds no writable files answers `EROFS`.
   *
   * @param pathStr - The absolute path of the file.
   * @param content - The new content, whole.
   * @param options - What becomes of a file already there.
   * @returns Done, or why not.
   */
  async write(pathStr: string, content: string | Buffer, options?: WriteOptions): Promise<VfsOutcome> {
    const provider: VFSProvider = this.provider_get(pathStr);
    if (!provider.write) return vfs_fail('EROFS');
    const at: VfsOutcome<string> = await this.pathFor_provider(provider, pathStr, 'path', 'write');
    if (!at.ok) return at;
    return options === undefined ? provider.write(at.value, content) : provider.write(at.value, content, options);
  }

  /**
   * Makes a folder, through the provider that owns its path.
   *
   * @param pathStr - The absolute path of the new folder.
   * @returns Done, or why not.
   */
  async mkdir(pathStr: string): Promise<VfsOutcome> {
    const provider: VFSProvider = this.provider_get(pathStr);
    if (!provider.mkdir) return vfs_fail('EROFS');
    const at: VfsOutcome<string> = await this.pathFor_provider(provider, pathStr, 'path', 'mkdir');
    return at.ok ? provider.mkdir(at.value) : at;
  }

  /**
   * Whether the provider that owns a folder makes it and its parents in one step.
   *
   * @param pathStr - The absolute path of the folder.
   * @returns True when `mkdirTree` is offered there.
   */
  mkdirTree_offered(pathStr: string): boolean {
    return this.provider_get(pathStr).mkdirTree !== undefined;
  }

  /**
   * Makes a folder and any missing parents in one step, where the owning
   * provider can; elsewhere `EROFS`, and `mkdir -p` walks instead.
   *
   * @param pathStr - The absolute path of the folder.
   * @returns Done, or why not.
   */
  async mkdirTree(pathStr: string): Promise<VfsOutcome> {
    const provider: VFSProvider = this.provider_get(pathStr);
    if (!provider.mkdirTree) return vfs_fail('EROFS');
    const at: VfsOutcome<string> = await this.pathFor_provider(provider, pathStr, 'path', 'mkdir');
    return at.ok ? provider.mkdirTree(at.value) : at;
  }

  /**
   * Removes an empty folder, through the provider that owns it, as asked
   * and as resolved: a path that resolves into another mount, or one no
   * mount owns, answers `EXDEV`.
   *
   * @param pathStr - The absolute path of the folder.
   * @returns Done, or why not.
   */
  async rmdir(pathStr: string): Promise<VfsOutcome> {
    const provider: VFSProvider = this.provider_get(pathStr);
    if (!provider.rmdir) return vfs_fail('EROFS');
    const at: VfsOutcome<string> = await this.removalPath_resolve(provider, pathStr, 'rmdir');
    return at.ok ? provider.rmdir(at.value) : at;
  }

  /**
   * Renames within one mount; a rename across mounts answers `EXDEV`, and
   * so does one with an operand no mount owns (a parent of mounts, or a
   * path below one), as asked or as resolved: such a path is handed to the
   * fallback only for want of an owner, and nothing behind it is a folder.
   * The source is the entry itself (a link is the link); a link at the end
   * of the destination is followed.
   *
   * @param src - The absolute path now.
   * @param dest - The absolute path it takes, or with `mvNaming` a folder it goes into.
   * @param options - How the mount names the entry; passed through as given.
   * @returns Done, or why not.
   */
  async rename(src: string, dest: string, options?: RenameOptions): Promise<VfsOutcome> {
    const provider: VFSProvider = this.provider_get(src);
    if (provider !== this.provider_get(dest)) return vfs_fail('EXDEV');
    if (!provider.rename) return vfs_fail('EROFS');
    const asked: VfsOutcome<never> | null = this.mutationOwnerless_refuse(src, 'mv') ?? this.mutationOwnerless_refuse(dest, 'mv');
    if (asked !== null) return asked;
    const from: VfsOutcome<string> = await this.pathFor_provider(provider, src, 'source path', 'mv', true);
    if (!from.ok) return from;
    const to: VfsOutcome<string> = await this.pathFor_provider(provider, dest, 'destination path', 'mv');
    if (!to.ok) return to;
    // A resolver can answer a path another mount owns, or one no mount owns;
    // and a path as spelled (`/work/../mnt/team/x`) can name another mount's
    // than the one its spelling picked. Each is owned by its canonical name.
    const operands: ReadonlyArray<readonly [string, string]> = [[src, from.value], [dest, to.value]];
    for (const [operand, resolved] of operands) {
      const refused: VfsOutcome<never> | null = this.mutationOwnerless_refuse(resolved, 'mv') ?? this.ownerElsewhere_refuse(provider, operand, resolved, 'mv');
      if (refused !== null) return refused;
    }
    if (options === undefined) return provider.rename(from.value, to.value);
    // A naming that derives the entry's path in the mount: that path is checked once settled.
    const final_check = (final: string): VfsOutcome =>
      this.finalOwner_refuse(provider, path_canonicalize(final), 'mv') ?? (options.finalPath_check === undefined ? vfs_ok(true) : options.finalPath_check(final));
    return provider.rename(from.value, to.value, {
      ...options,
      finalPath_check(final: string): VfsOutcome {
        return final_check(final);
      },
    });
  }

  /**
   * The nearest path, at or above a path, that no provider owns (a parent of
   * mounts), on the walk up a proof of the path would make. A mount proves
   * within itself, so only a path the fallback owns walks up to the root.
   *
   * @param pathStr - The path.
   * @returns That path, or null when every step has an owner.
   */
  private ownerless_find(pathStr: string): string | null {
    const target: string = path_canonicalize(pathStr);
    if (this.owner_find(target) === null) return target;
    if (this.provider_get(target) !== this.defaultProvider) return null;
    for (let at: string = path.posix.dirname(target); at !== '/'; at = path.posix.dirname(at)) {
      if (this.owner_find(at) === null) return at;
    }
    return null;
  }

  /**
   * Whether what holds a path is proved before an act on it: where the
   * owning mount offers a proof, and where no mount owns the path or a step
   * above it (there the proof answers an error). False for a mount with its
   * own verbs and no proof (the tag projection): it is asked directly.
   *
   * @param pathStr - The path.
   * @returns True when {@link holder_prove} decides.
   *
   * @example
   * ```ts
   * if (!dispatcher.holderProof_offered(target)) return dispatcher.rm(target);
   * ```
   */
  holderProof_offered(pathStr: string): boolean {
    return this.ownerless_find(pathStr) !== null || this.provider_get(pathStr).holder_prove !== undefined;
  }

  /**
   * Proves what holds a path, through the mount that owns it, resolved as
   * the act it decides is resolved (the same provider, the same
   * `pathFor_provider`), so a proof and the act it allows are about one
   * place: the entry itself for rm, rmdir and a rename's source (`entry`),
   * a link at the end followed for anything else. A path no provider owns,
   * or one whose proof would walk up through a parent of mounts, is an
   * error: mount names are not an absence. So is one that resolves to a
   * path another mount owns (`EXDEV`): the provider chosen for the path as
   * asked holds nothing of that path's.
   *
   * @param pathStr - The absolute path.
   * @param options - Whether the last part names the entry itself.
   * @returns What holds it, or why that could not be proved.
   *
   * @example
   * ```ts
   * const proof: VfsOutcome<HolderProof> = await dispatcher.holder_prove('/home/ada/x', { entry: true });
   * ```
   */
  async holder_prove(pathStr: string, options: HolderProofOptions = {}): Promise<VfsOutcome<HolderProof>> {
    const unowned: VfsOutcome<never> | null = this.ownerless_refuse(pathStr);
    if (unowned !== null) return unowned;
    const provider: VFSProvider = this.provider_get(pathStr);
    if (!provider.holder_prove) return vfs_fail('EROFS', `cannot prove what holds ${path_canonicalize(pathStr)}: its mount offers no proof`);
    const at: VfsOutcome<string> = await this.pathFor_provider(provider, pathStr, 'path', 'prove', options.entry === true);
    if (!at.ok) return at;
    const resolved: VfsOutcome<never> | null = this.ownerless_refuse(at.value) ?? this.ownerElsewhere_refuse(provider, pathStr, at.value, 'prove');
    return resolved ?? provider.holder_prove(at.value);
  }

  /**
   * The refusal of a path that resolves to one another mount owns: the
   * provider chosen for the path as asked would be handed a path it does
   * not own, and would answer for its own map (an absence, a removal of
   * nothing) instead of the owner's.
   *
   * @param provider - The provider chosen for the path as asked.
   * @param asked - The path as asked.
   * @param resolved - The path it resolved to.
   * @param operation - The verb, for the words.
   * @returns `EXDEV`, or null when the resolved path is the provider's own.
   */
  private ownerElsewhere_refuse(provider: VFSProvider, asked: string, resolved: string, operation: string): VfsOutcome<never> | null {
    const canonical: string = path_canonicalize(resolved);
    if (this.provider_get(canonical) === provider) return null;
    const spelled: string = path_canonicalize(asked) === canonical ? `${asked} is` : `${path_canonicalize(asked)} resolves to`;
    return vfs_fail('EXDEV', `${operation}: ${spelled} ${canonical}, which another mount owns`);
  }

  /**
   * The path a removal hands its provider, the entry itself (only its folder
   * resolved: a link is removed, never what it points at), owned as rename's operands are:
   * no operand a parent of mounts (or below one), as asked or as resolved,
   * and the resolved path the same provider's own.
   *
   * @param provider - The provider chosen for the path as asked.
   * @param pathStr - The path as asked.
   * @param operation - The verb (`rm`, `rmdir`).
   * @returns The path to ask with, or why the removal is not asked (`EXDEV`, `EIO`).
   */
  private async removalPath_resolve(provider: VFSProvider, pathStr: string, operation: string): Promise<VfsOutcome<string>> {
    const asked: VfsOutcome<never> | null = this.mutationOwnerless_refuse(pathStr, operation);
    if (asked !== null) return asked;
    const at: VfsOutcome<string> = await this.pathFor_provider(provider, pathStr, 'path', operation, true);
    if (!at.ok) return at;
    return this.mutationOwnerless_refuse(at.value, operation) ?? this.ownerElsewhere_refuse(provider, pathStr, at.value, operation) ?? at;
  }

  /**
   * The refusal of a rename or a removal with an operand no mount owns: a
   * parent of mounts, or a path below one that the fallback would be handed
   * for want of an owner. Nothing is moved out of one or into one, or removed.
   *
   * @param pathStr - An operand, as asked or as resolved.
   * @param operation - The verb (`mv`, `rm`, `rmdir`).
   * @returns `EXDEV`, or null when every step up has an owner.
   */
  private mutationOwnerless_refuse(pathStr: string, operation: string): VfsOutcome<never> | null {
    const ownerless: string | null = this.ownerless_find(pathStr);
    if (ownerless === null) return null;
    const nothing: string = operation === 'mv' ? 'moved out of it or into it' : 'removed from it';
    return vfs_fail('EXDEV', `${operation}: ${ownerless} is a folder of mounts, and nothing is ${nothing}`);
  }

  /**
   * The refusal of a proof that would read a parent of mounts as a folder.
   *
   * @param pathStr - The path asked, or the one it resolved to.
   * @returns The failure, or null when every step up has an owner.
   */
  private ownerless_refuse(pathStr: string): VfsOutcome<never> | null {
    const ownerless: string | null = this.ownerless_find(pathStr);
    if (ownerless === null) return null;
    return vfs_fail('EIO', `cannot prove what holds ${path_canonicalize(pathStr)}: ${ownerless} is a folder of mounts, and nothing of its own is proved there`);
  }

  /**
   * Removes a file or a link, through the provider that owns it, as asked
   * and as resolved (`EXDEV` otherwise, as {@link rmdir}).
   *
   * @param pathStr - The absolute path of the entry.
   * @returns Done, or why not.
   */
  async rm(pathStr: string): Promise<VfsOutcome> {
    const provider: VFSProvider = this.provider_get(pathStr);
    if (!provider.rm) return vfs_fail('EROFS');
    const at: VfsOutcome<string> = await this.removalPath_resolve(provider, pathStr, 'rm');
    return at.ok ? provider.rm(at.value) : at;
  }

  /**
   * Whether the provider that owns a folder removes it whole in one step.
   *
   * @param pathStr - The absolute path of the folder.
   * @returns True when `rmTree` is offered there.
   */
  rmTree_offered(pathStr: string): boolean {
    return this.provider_get(pathStr).rmTree !== undefined;
  }

  /**
   * Removes a folder and everything under it in one step, where the
   * owning provider can; elsewhere `EROFS`, and `rm -r` walks instead. Owned
   * as asked and as resolved (`EXDEV` otherwise, as {@link rmdir}).
   *
   * @param pathStr - The absolute path of the folder.
   * @returns Done, or why not.
   */
  async rmTree(pathStr: string): Promise<VfsOutcome> {
    const provider: VFSProvider = this.provider_get(pathStr);
    if (!provider.rmTree) return vfs_fail('EROFS');
    const at: VfsOutcome<string> = await this.removalPath_resolve(provider, pathStr, 'rm');
    return at.ok ? provider.rmTree(at.value) : at;
  }

  /**
   * Resolves a lazy link through the provider that owns it.
   *
   * This is deliberately distinct from {@link list}: a structural traversal
   * can display an unresolved link without causing its provider to fetch the
   * target from a remote service.
   *
   * @param pathStr - Absolute path of the provider-defined link.
   * @returns The resolved target path, or an error if unsupported or absent.
   */
  async linkTarget_resolve(pathStr: string): Promise<Result<string>> {
    const provider: VFSProvider = this.provider_get(pathStr);
    if (provider.linkTarget_resolve) {
      return provider.linkTarget_resolve(pathStr);
    }
    errorStack.stack_push('error', `Link resolution not supported for path: ${pathStr}`);
    return Err();
  }
}
