/**
 * @file The home folder's two readings every package shares: a typed `~`,
 * and the XDG base folders.
 *
 * Key components:
 * - home_expand: `~` and `~/…` made the home folder; anything else as given.
 * - xdgDir_resolve: `$XDG_<KIND>_HOME` when it names an absolute folder,
 *   else the home's default for that kind.
 *
 * Typical usage:
 * ```ts
 * const jobs: string = path.join(xdgDir_resolve('state', env), 'brasa', 'jobs');
 * ```
 *
 * Dependencies: node:os, node:path.
 *
 * @module
 */

import { homedir } from 'node:os';
import * as path from 'node:path';

/**
 * A path with a leading `~` made the home folder, as a shell would: `~` alone
 * and `~/` followed by a path. Anything else is returned as given: a
 * relative path stays relative (the caller decides what it is relative to),
 * and `~name` is another account's home, which this does not look up.
 *
 * @param typed - The path as typed.
 * @param home - Reads the home folder, asked only for a path that starts with `~` (a test's seam).
 * @returns The path, its `~` expanded.
 *
 * @example
 * ```ts
 * home_expand('~/.ssh/id_ed25519.pub'); // '/home/chris/.ssh/id_ed25519.pub'
 * home_expand('keys/id.pub');           // 'keys/id.pub'
 * ```
 */
export function home_expand(typed: string, home: () => string = homedir): string {
  if (typed === '~') return home();
  return typed.startsWith('~/') ? path.join(home(), typed.slice(2)) : typed;
}

/** The XDG base folders a program keeps its own files under. */
export type XdgKind = 'config' | 'state' | 'cache' | 'data';

/** Where one kind of XDG folder is named, and where it is without a name. */
interface XdgPlace {
  /** The variable that names it (`XDG_CONFIG_HOME`). */
  variable: string;
  /** Its default, under the home folder (`.config`). */
  under: string;
}

/** Each kind's variable and its default under the home folder (the XDG Base Directory specification). */
const XDG_KINDS: Readonly<Record<XdgKind, XdgPlace>> = {
  config: { variable: 'XDG_CONFIG_HOME', under: '.config' },
  state: { variable: 'XDG_STATE_HOME', under: '.local/state' },
  cache: { variable: 'XDG_CACHE_HOME', under: '.cache' },
  data: { variable: 'XDG_DATA_HOME', under: '.local/share' },
};

/**
 * An XDG base folder, as the specification reads it: the variable when it
 * names an absolute path, else the kind's default under the home folder. An
 * empty variable is unset, and a relative one is passed over (the
 * specification calls it invalid), so neither puts a program's files in
 * whatever folder it was started in.
 *
 * The result is spelled, not normalised: a `..` in the variable or the home
 * reaches the caller's folder check rather than being folded away first,
 * and a trailing `/` is trimmed from the home.
 *
 * @param kind - Which base folder.
 * @param env - The environment holding the variable; `process.env` in production.
 * @param home - Reads the home folder, asked only when the variable does not answer (a test's seam).
 * @returns The base folder, absolute when the home is.
 *
 * @example
 * ```ts
 * xdgDir_resolve('cache', { XDG_CACHE_HOME: '' }, () => '/home/chris'); // '/home/chris/.cache'
 * xdgDir_resolve('state', { XDG_STATE_HOME: '/s' });                    // '/s'
 * ```
 */
export function xdgDir_resolve(kind: XdgKind, env: Readonly<Record<string, string | undefined>> = process.env, home: () => string = homedir): string {
  const { variable, under } = XDG_KINDS[kind];
  const given: string | undefined = env[variable];
  if (given !== undefined && given !== '' && path.isAbsolute(given)) return given;
  const spelled: string = home();
  // An empty home stays relative, as a join gave; a home of only slashes is the root.
  return spelled === '' ? under : `${spelled.replace(/\/+$/, '')}/${under}`;
}
