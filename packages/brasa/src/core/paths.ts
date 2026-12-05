/**
 * @file A path as the session means it: `~` is the session's home, a
 * relative path stands under the working directory, and where the store
 * keeps it (`storePath_resolve`), which every reader and lister asks.
 *
 * @module
 */
import * as path from 'path';
import { errorStack, type Result, type VFSDispatcher, type VFSProvider } from '@fnndsc/fond';
import { session } from '../session/index.js';
import { backendInstalled_get } from './backend.js';
import { vfsDispatcher_get } from './filesystem.js';

/**
 * Resolves a path against a home and a working directory, without asking
 * anything: `~` and `~/x` under the home, a relative path under the working
 * directory, and no trailing slash.
 *
 * @param inputPath - The path as typed.
 * @param home - The session's home.
 * @param cwd - The working directory.
 * @returns The absolute path.
 */
export function path_resolveFrom(inputPath: string, home: string, cwd: string): string {
  let resolved: string = inputPath;

  if (inputPath.startsWith('~')) {
    if (inputPath === '~' || inputPath === '~/') {
      resolved = home;
    } else if (inputPath.startsWith('~/')) {
      resolved = path.posix.join(home, inputPath.substring(2));
    }
  }

  if (!resolved.startsWith('/')) {
    resolved = path.posix.resolve(cwd, resolved);
  }

  if (resolved.length > 1 && resolved.endsWith('/')) {
    resolved = resolved.slice(0, -1);
  }

  return resolved;
}

/**
 * Resolves a path argument as the session means it.
 *
 * @param inputPath - The path as typed.
 * @returns The absolute path.
 */
export async function path_resolve(inputPath: string): Promise<string> {
  const home: string = (await backendInstalled_get()?.session.home_get()) ?? '/';
  const cwd: string = await session.getCWD();
  return path_resolveFrom(inputPath, home, cwd);
}

/** How many mount-and-link hops a path may take before it is read where it stands. */
const STORE_HOPS_MAX: number = 8;

/**
 * How far `storePath_resolve` goes.
 *
 * @example
 * ```ts
 * const forRemoval: StorePathOptions = { entry: true };
 * ```
 */
export interface StorePathOptions {
  /**
   * Follow the store's own links (the default). Without, only the mounts
   * answer: a run's `data` path names the folder in its feed, and a node
   * under it stays a node.
   */
  readonly links?: boolean;
  /**
   * The last part names the entry itself, where its folder is kept: `rm`,
   * `rmdir` and `mv` act on a link, not on what it points at, as POSIX's do.
   */
  readonly entry?: boolean;
}

/**
 * Checks whether `candidate` stands under a virtual mount on `dispatcher`.
 *
 * @param dispatcher - The VFS dispatcher.
 * @param candidate - The path to check.
 * @returns True when `dispatcher` reports `candidate` as virtual.
 */
function dispatcher_isMounted(dispatcher: VFSDispatcher, candidate: string): boolean {
  // A dispatcher that cannot say where its mounts are holds none.
  return typeof dispatcher.path_isVirtual === 'function' && dispatcher.path_isVirtual(candidate);
}

/** Next hop to take while resolving a store path, or `'done'` when no async hop can run. */
type StoreHopAction =
  | 'done'
  | {
    /** Virtual mount resolution hop. */
    kind: 'mount';
    /** Virtual mount provider whose `storePath_resolve` hook is defined. */
    mount: VFSProvider;
  }
  | {
    /** Physical store link-following hop. */
    kind: 'links';
    /** Backend physical link follower. */
    link_follow: (path: string) => Promise<string>;
  };

/**
 * Classifies the next hop for `at` against `dispatcher` and `link_follow`, returning
 * `'done'` synchronously when no mount hook or link follower applies.
 *
 * @param dispatcher - The VFS dispatcher.
 * @param link_follow - The backend's physical link follower, if enabled.
 * @param at - The current path.
 * @returns The hop action to execute, or `'done'`.
 */
function hopAction_classify(
  dispatcher: VFSDispatcher,
  link_follow: ((path: string) => Promise<string>) | undefined,
  at: string,
): StoreHopAction {
  if (dispatcher_isMounted(dispatcher, at)) {
    const mount: VFSProvider = dispatcher.provider_get(at);
    if (mount.storePath_resolve === undefined) return 'done';
    return { kind: 'mount', mount };
  }
  if (link_follow === undefined) return 'done';
  return { kind: 'links', link_follow };
}

/**
 * Executes one virtual-mount hop via `mount.storePath_resolve` and returns the new path,
 * or `null` when the mount failed, returned `null`, or left `at` unchanged.
 *
 * @param mount - Virtual mount provider.
 * @param at - The path before the hop.
 * @returns The new store path, or `null` when no hop occurred.
 */
async function mountedHop_resolve(
  mount: VFSProvider,
  at: string,
): Promise<string | null> {
  let mapped: Result<string | null> | undefined;
  try {
    mapped = await mount.storePath_resolve?.(at);
  } catch {
    return null;
  }
  if (mapped === undefined || !mapped.ok || mapped.value === null || mapped.value === at) return null;
  return mapped.value;
}

/**
 * Follows backend store links on `at`, draining any intermediate error-stack entries.
 *
 * @param links - The backend's physical link follower.
 * @param at - The current path.
 * @returns The followed path, or `at` when link resolution fails or throws.
 */
async function linkHop_follow(links: (path: string) => Promise<string>, at: string): Promise<string> {
  // A walk that cannot follow a link (one that fails, or throws) leaves
  // the path as it was; what it noted on the way is not the read's
  // reason, which the read gives.
  const mark: number = errorStack.checkpoint_mark();
  let followed: string = at;
  try {
    followed = await links(at);
  } catch {
    // The path stands as asked.
  }
  errorStack.checkpoint_drain(mark);
  return followed;
}

/**
 * Checks whether a link-followed path has reached a terminal store location
 * (either unchanged or not landing under another virtual mount).
 *
 * @param dispatcher - The VFS dispatcher.
 * @param followed - The path after following store links.
 * @param at - The path before following store links.
 * @returns True when no further mount hop is needed.
 */
function followed_isTerminal(dispatcher: VFSDispatcher, followed: string, at: string): boolean {
  return followed === at || !dispatcher_isMounted(dispatcher, followed);
}

/**
 * Returns the backend's physical link follower unless disabled by `options.links === false`.
 *
 * @param options - Store path resolution options.
 * @returns The link follower function, or undefined.
 */
function physicalLinks_get(options: StorePathOptions): ((path: string) => Promise<string>) | undefined {
  return options.links === false ? undefined : backendInstalled_get()?.vfs?.path_physical;
}

/**
 * Resolves a path to where the store keeps its data.
 *
 * A virtual mount maps its paths into the store (`/proc` maps a `data` path
 * to the job's output folder in `/home`, a `/proc/tags` entry to the feed and
 * the rest of the path in it), and the backend follows the store's own links
 * on a store path (ChRIS: `.chrislink`s at any depth). A link may land
 * under another mount, and a mount's answer may pass through links, so the
 * two are asked in turn until neither moves the path.
 *
 * Best effort by design: a path that resolves no further stands as it is,
 * and the read that follows refuses it by its own name.
 *
 * Every file command asks it, readers and writers alike; so does the
 * dispatcher, for any path it is handed for the store (`chris/mounts.ts`).
 *
 * @param inputPath - The path as typed or as a surface gave it.
 * @param options - Whether links are followed, and whether the last part
 *   names the entry itself (see {@link StorePathOptions}).
 * @returns The store path; a path a mount holds itself (a file it makes),
 *   as resolved in the namespace.
 * @example
 * await storePath_resolve('/proc/jobs/feed_7/pl-dircopy_12/data/home_alice_uploads_set/a.txt');
 * // '/home/alice/uploads/set/a.txt', the dircopy's output holding a link to ~/uploads/set
 * await storePath_resolve('/proc/jobs/feed_7/pl-dircopy_12/data/home_alice_uploads_set', { entry: true });
 * // '/home/alice/feeds/feed_7/pl-dircopy_12/data/home_alice_uploads_set', the link itself
 */
export async function storePath_resolve(inputPath: string, options: StorePathOptions = {}): Promise<string> {
  // An absolute path needs no session to stand where it is.
  let at: string = inputPath.startsWith('/') ? path_resolveFrom(inputPath, '/', '/') : await path_resolve(inputPath);
  if (options.entry === true) {
    if (at === '/') return at;
    const parent: string = await storePath_resolve(path.posix.dirname(at), { links: options.links });
    return path.posix.join(parent, path.posix.basename(at));
  }
  const dispatcher: VFSDispatcher = vfsDispatcher_get();
  const link_follow: ((path: string) => Promise<string>) | undefined = physicalLinks_get(options);
  for (let hop: number = 0; hop < STORE_HOPS_MAX; hop++) {
    const step: StoreHopAction = hopAction_classify(dispatcher, link_follow, at);
    if (step === 'done') return at;
    if (step.kind === 'mount') {
      const next: string | null = await mountedHop_resolve(step.mount, at);
      if (next === null) return at;
      at = next;
      continue;
    }
    const followed: string = await linkHop_follow(step.link_follow, at);
    if (followed_isTerminal(dispatcher, followed, at)) return followed;
    at = followed;
  }
  return at;
}
