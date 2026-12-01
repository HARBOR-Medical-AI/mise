/**
 * @file The virtual filesystem's contracts: a mount (provider), the items it
 * lists, and the options a copy takes.
 *
 * A session's filesystem is a tree of mounts. Each provider claims a path
 * prefix and answers for everything at or under it; whatever no provider
 * claims goes to the dispatcher's fallback (see `dispatcher.ts`).
 *
 * @module
 */

import { Result } from "../result.js";
import type { VfsOutcome } from "./outcome.js";

/**
 * Standard interface representing a virtual file system item.
 */
export interface VFSItem {
  /** The display name of the item. */
  name: string;
  
  /**
   * What the item is: `dir`, `file`, `link` or `vfs` (a mount), or a kind a
   * backend lists beside them. An open string: a consumer handles the kinds it
   * knows and treats any other as a plain entry.
   */
  type: string;
  
  /** Size in bytes. */
  size: number;
  
  /** Username of the owner. */
  owner: string;
  
  /** Creation date (ISO string). */
  date: string;
  
  /** Target path (for links). */
  target?: string;
  
  /** Version string (for plugins). */
  version?: string;
  
  /** Title or description, when the item has one. */
  title?: string;

  /** Backing resource ID, when the virtual entry represents one. */
  id?: number;

  /** Execution status (for job type items). */
  status?: string;

  /** Tags a backend hangs on the item, shown in a long listing as `#tag`. */
  tags?: string[];
}

/**
 * A check of the path a copy or a move will write, made by the mount once
 * it has settled that path and before it writes there: the dispatcher's
 * answer to who owns it (`EXDEV` for another mount's) and, for a copy,
 * whether it lies in what is copied (`EINVAL`).
 *
 * @param final - The absolute path about to be written.
 * @returns Done when the write may go there, or why not.
 *
 * @example
 * ```ts
 * const check: FinalPathCheck = (final: string): VfsOutcome => vfs_ok(true);
 * ```
 */
export type FinalPathCheck = (final: string) => VfsOutcome;

/**
 * Options for VFS copy operations.
 */
export interface CpOptions {
  /** Recursively copy subdirectories. */
  recursive?: boolean;
  /**
   * The destination must be one folder the copy goes into, keeping its
   * name (several sources, a target directory): anything else there is
   * refused and nothing is written (`ENOENT`, `ENOTDIR`, `EPERM`).
   */
  intoFolder?: boolean;
  /**
   * The name the copy takes inside a folder the destination holds: the
   * source's name as the operator wrote it, before any link was followed.
   * One component, which the mount checks; absent, the source's own name.
   */
  name?: string;
  /**
   * Asked of every path the copy is about to write, before it writes there.
   *
   * @param final - The absolute path about to be written.
   * @returns Done when the write may go there, or why not.
   */
  finalPath_check?(final: string): VfsOutcome;
}

/**
 * What holds a path, as the mount that owns it proved it: one holder, of a
 * kind (`dir`, `file`, `link`, or a kind the mount lists); more than one,
 * which no destructive act may choose between; or nothing, proved.
 *
 * @example
 * ```ts
 * const proof: HolderProof = { kind: 'held', holder: 'dir' };
 * ```
 */
export type HolderProof = HolderHeld | HolderAmbiguous | HolderAbsent;

/**
 * One thing holds the path.
 *
 * @example
 * ```ts
 * const held: HolderHeld = { kind: 'held', holder: 'file' };
 * ```
 */
export interface HolderHeld {
  /** The proof's kind. */
  readonly kind: 'held';
  /** What holds it: `dir`, `file`, `link`, or a kind the mount lists. */
  readonly holder: string;
}

/**
 * Distinct things hold the path (a folder and a file, or two of one kind).
 *
 * @example
 * ```ts
 * const twins: HolderAmbiguous = { kind: 'ambiguous', holders: ['dir', 'file'] };
 * ```
 */
export interface HolderAmbiguous {
  /** The proof's kind. */
  readonly kind: 'ambiguous';
  /** Their kinds. */
  readonly holders: readonly string[];
}

/**
 * Nothing holds the path, and the look that says so was whole.
 *
 * @example
 * ```ts
 * const free: HolderAbsent = { kind: 'absent' };
 * ```
 */
export interface HolderAbsent {
  /** The proof's kind. */
  readonly kind: 'absent';
}

/**
 * How a proof of what holds a path reads its last part.
 *
 * @example
 * ```ts
 * const forRemoval: HolderProofOptions = { entry: true };
 * ```
 */
export interface HolderProofOptions {
  /** The last part names the entry itself (rm, rmdir, a rename's source): a link there is the link. Absent, a link there is followed. */
  readonly entry?: boolean;
}

/**
 * How a rename names what it moves.
 *
 * @example
 * ```ts
 * const naming: RenameOptions = { mvNaming: true, intoFolder: false };
 * ```
 */
export interface RenameOptions {
  /**
   * `mv`'s naming: into a destination that holds a folder the entry keeps
   * its own name. Absent, the destination is the entry's new path, as
   * rename(2) takes it.
   */
  readonly mvNaming?: boolean;
  /** The destination was written with a trailing slash: a folder the entry goes into, keeping its name. */
  readonly intoFolder?: boolean;
  /**
   * Asked of the path the entry will take, once the mount has settled it and before it moves anything.
   *
   * @param final - The absolute path the entry will take.
   * @returns Done when the move may go there, or why not.
   */
  finalPath_check?(final: string): VfsOutcome;
}

/**
 * How a write treats a file already at its path.
 *
 * @example
 * ```ts
 * const touching: WriteOptions = { existing: 'keep' };
 * ```
 */
export interface WriteOptions {
  /**
   * `replace` (the default): the file's content becomes what was given.
   * `keep`: a file already there is left as it is and nothing is written
   * (`touch`); a missing one is made with the content.
   */
  readonly existing?: 'replace' | 'keep';
  /**
   * The identity what is written was read under (an edit's read). A mount
   * that writes to a backend makes the write on it, asks it immediately
   * before the backend is changed, and refuses the write when it is no
   * longer the session's, or is not one the mount can write under. A mount
   * that keeps its files itself ignores it.
   */
  readonly identity?: WriteIdentity;
}

/**
 * The identity a write was read under, as a mount is handed it.
 *
 * @example
 * ```ts
 * const unbound: WriteIdentity = { current_is: async (): Promise<boolean> => false };
 * ```
 */
export interface WriteIdentity {
  /** Whether the session's connection is still the one the write was read under. */
  current_is(): Promise<boolean>;
}

/** One entry of a subtree a mount answers whole, from what it already holds. */
export interface VFSSubtreeEntry {
  /** The entry's path below the subtree's root (`feed_5/pl-x_10/status`). */
  rel: string;
  /** The entry as a listing would show it. */
  item: VFSItem;
  /** Levels below the root (1 for its children). */
  depth: number;
  /** What a test may ask of it beyond the listing (`status`, `plugin`, ...). */
  attrs?: Readonly<Record<string, string>>;
}

/** A subtree a mount answered: its entries in walk order, and what it could not answer. */
export interface VFSSubtree {
  entries: VFSSubtreeEntry[];
  /** Folders below the root (`rel` paths) whose contents must be walked instead. */
  unanswered: string[];
}

/**
 * Base contract that every Virtual File System Provider must implement.
 */
export interface VFSProvider {
  /** The path prefix this provider matches (e.g. '/net/pacs', '/bin'); empty for a fallback. */
  prefix: string;

  /**
   * Whether this mount's `cp` copies out of the mount into the fallback's
   * tree (a PACS pull into a feed's folder), as well as within itself, where
   * its own `cp` decides. Absent or false, the mount copies only within
   * itself, and the dispatcher refuses any other pair.
   */
  readonly copiesOut?: boolean;

  /**
   * Whether this mount's `cp` and `rename` honour `intoFolder`: the
   * destination proved one folder, and anything else refused with nothing
   * written. Absent or false, an act that needs a folder is not asked of it.
   */
  readonly intoFolderOffered?: boolean;

  /**
   * Proves that nothing stands at a path this mount owns.
   *
   * A mount that can tell "not there" from "could not be read" offers this;
   * true is a proof (the place was looked at, whole, and is empty of that
   * name), and false is anything less: a refusal, an outage, a listing
   * that did not come back complete, or simply not knowing. A mount that
   * does not offer it never proves absence.
   *
   * @param path - A path at or under this mount's prefix.
   * @returns True only when the path is proved absent.
   */
  absence_prove?(path: string): Promise<boolean>;

  /**
   * Proves what holds a path this mount owns: one holder and its kind,
   * several, or nothing. A look that could not be made whole is a failure
   * (`EIO`), and so is a file met where a folder is needed on the way
   * (`ENOTDIR`); neither is an absence. A mount that does not offer it is
   * asked its own verbs directly.
   *
   * @param path - A path at or under this mount's prefix.
   * @returns The proof, or why none could be made.
   */
  holder_prove?(path: string): Promise<VfsOutcome<HolderProof>>;

  /**
   * Lists the contents of a directory matching this provider.
   *
   * @param path - The absolute virtual directory path.
   * @param options - Optional sorting controls.
   * @returns A Promise resolving to a Result containing VFSItems.
   */
  list(
    path: string,
    options?: { sort?: "name" | "size" | "date" | "owner"; reverse?: boolean }
  ): Promise<Result<VFSItem[]>>;

  /**
   * Copies files or folders from/to paths under this provider.
   *
   * @param src - The absolute source path.
   * @param dest - The absolute destination path.
   * @param options - Copy flags like recursive.
   * @returns Done, or why not.
   */
  cp(src: string, dest: string, options: CpOptions): Promise<VfsOutcome>;

  /**
   * Reads a file whole, as text.
   *
   * @param path - The absolute path of the file.
   * @returns Its content, or why not (`ENOENT`, `EISDIR`, ...).
   */
  read?(path: string): Promise<VfsOutcome<string>>;

  /**
   * Reads a file whole, as bytes.
   *
   * @param path - The absolute path of the file.
   * @returns Its bytes, or why not.
   */
  readBinary?(path: string): Promise<VfsOutcome<Buffer>>;

  /**
   * Writes a file whole: its content after the write is exactly what was
   * given, whether or not it existed before; or, asked to keep what is
   * there, a file already at the path is left as it is. Absent, the mount
   * holds no writable files.
   *
   * @param path - The absolute path of the file.
   * @param content - The new content, whole.
   * @param options - What becomes of a file already there ({@link WriteOptions}).
   * @returns Done, or why not (`ENOENT` for a missing folder, `EISDIR`, ...).
   */
  write?(path: string, content: string | Buffer, options?: WriteOptions): Promise<VfsOutcome>;

  /**
   * Makes one folder; its parent must exist. Absent, the mount makes none.
   *
   * @param path - The absolute path of the new folder.
   * @returns Done, or why not (`EEXIST`, `ENOENT` for a missing parent, ...).
   */
  mkdir?(path: string): Promise<VfsOutcome>;

  /**
   * Makes a folder and any missing parents in one step, for a mount whose
   * store can (`mkdir -p`). Absent, `mkdir -p` makes each missing parent in
   * turn.
   *
   * @param path - The absolute path of the folder.
   * @returns Done, or why not (`EEXIST` when something is already there,
   *   with what holds it when the mount proved that, `vfs_failHeld`).
   */
  mkdirTree?(path: string): Promise<VfsOutcome>;

  /**
   * Removes an empty folder (`rmdir`).
   *
   * @param path - The absolute path of the folder.
   * @returns Done, or why not (`ENOENT`, `ENOTDIR`, `ENOTEMPTY`, ...).
   */
  rmdir?(path: string): Promise<VfsOutcome>;

  /**
   * Renames an entry within this mount (`mv`).
   *
   * @param src - The absolute path now.
   * @param dest - The absolute path it takes, or, with `mvNaming`, the
   *   folder it goes into when that path holds one.
   * @param options - How the entry is named ({@link RenameOptions}).
   * @returns Done, or why not (`ENOENT`, `EEXIST` where the mount cannot replace, ...).
   */
  rename?(src: string, dest: string, options?: RenameOptions): Promise<VfsOutcome>;

  /**
   * Removes a file or a link (`rm`); a folder is refused with `EISDIR`.
   *
   * @param path - The absolute path of the entry.
   * @returns Done, or why not.
   */
  rm?(path: string): Promise<VfsOutcome>;

  /**
   * Removes a folder and everything under it in one step, for a mount
   * whose store can (`rm -r`). Absent, `rm -r` removes what it holds one
   * entry at a time.
   *
   * @param path - The absolute path of the folder.
   * @returns Done, or why not.
   */
  rmTree?(path: string): Promise<VfsOutcome>;

  /**
   * Resolves the target of a provider-defined lazy link when an operation
   * actually follows it.
   *
   * Listings must not use this hook: providers may expose an unresolved link
   * as structural metadata without paying for its target until navigation.
   *
   * @param path - Absolute virtual path naming the link.
   * @returns The target path, or an error when the provider cannot resolve it.
   */
  linkTarget_resolve?(path: string): Promise<Result<string>>;

  /**
   * The path in the backend's store a path under this mount stands for:
   * where the mount's own link leads, with the rest of the path after it
   * (`/proc/jobs/feed_1/pl-x_2/data/a.txt` is the job's output folder and
   * `a.txt` in it). Null when the mount holds the path itself (a file it
   * makes, a folder of its own). The session's path resolver asks it, then
   * follows the store's links on what it answers.
   *
   * @param path - Absolute path under this mount.
   * @returns The store path, null when the mount holds the path, or an error
   *   (its reason stacked) when the link leads nowhere.
   */
  storePath_resolve?(path: string): Promise<Result<string | null>>;

  /**
   * Answers everything beneath a path at once, from what the mount already
   * holds, so a walk (`find`) need not list it folder by folder. Null when
   * the mount holds nothing it can answer from.
   *
   * @param path - The subtree's root.
   * @returns The entries in walk order and what is left to walk, or null.
   */
  subtree?(path: string): Promise<VFSSubtree | null>;
}
