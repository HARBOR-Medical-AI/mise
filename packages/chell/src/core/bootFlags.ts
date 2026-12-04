/**
 * @file Pure derivation of chell boot flags from the parsed CLI config.
 *
 * Centralizes the interactive/prefetch/logo flag logic, and the arguments a
 * remote surface is started with, so they can be unit-tested independently of
 * the boot sequence. Dependency-free (type-only imports).
 *
 * @module
 */
import type { ChellCLIConfig } from './cli.js';
import type { RemoteRunOptions } from '../remote/client.js';

/**
 * Resolved boot flags controlling interactivity, prefetching, and the splash.
 */
export interface BootFlags {
  isInteractiveSession: boolean;
  useAsciiBoot: boolean;
  prefetchPlugins: boolean;
  prefetchFeeds: boolean;
  prefetchPublicFeeds: boolean;
  prefetchJobs: boolean;
  showLogo: boolean;
}

/**
 * Determines whether `config` represents an interactive REPL or attach session.
 *
 * @param config - Parsed CLI configuration.
 * @returns True when the session is interactive.
 */
function interactiveSession_is(config: ChellCLIConfig): boolean {
  if (config.mode === 'execute' || config.mode === 'script') return false;
  return !(config.mode === 'remote' && config.commandToExecute !== undefined);
}

/**
 * Resolves an interactive boolean flag that defaults to true when interactive and false otherwise.
 *
 * @param interactive - Whether the session is interactive.
 * @param setting - Explicit user flag setting, if any.
 * @returns The resolved boolean flag.
 */
function interactiveFlag_resolve(interactive: boolean, setting: boolean | undefined): boolean {
  return interactive && (setting ?? true);
}

/**
 * Computes the boot flags from the CLI config and TTY availability.
 *
 * Prefetch and logo flags are gated on an interactive session; ASCII boot is
 * forced when not attached to a TTY.
 *
 * @param config - The parsed CLI config.
 * @param isTTY - Whether stdout is a TTY.
 * @returns The resolved boot flags.
 */
export function bootFlags_compute(config: ChellCLIConfig, isTTY: boolean): BootFlags {
  const isInteractiveSession: boolean = interactiveSession_is(config);
  const useAsciiBoot: boolean = (config.asciiBoot ?? false) || !isTTY;
  const prefetchFeeds: boolean = interactiveFlag_resolve(isInteractiveSession, config.prefetchFeeds);
  return {
    isInteractiveSession,
    useAsciiBoot,
    prefetchPlugins: interactiveFlag_resolve(isInteractiveSession, config.prefetchPlugins),
    prefetchFeeds,
    prefetchPublicFeeds: interactiveFlag_resolve(prefetchFeeds, config.prefetchPublicFeeds),
    prefetchJobs: interactiveFlag_resolve(isInteractiveSession, config.prefetchJobs),
    showLogo: interactiveFlag_resolve(isInteractiveSession && isTTY, config.showLogo),
  };
}

/**
 * An explicit daemon address a remote surface attaches to.
 *
 * @example
 * ```ts
 * const attach: RemoteAttachArgs = { address: 'ws://host:1234', token: 'tok' };
 * ```
 */
export interface RemoteAttachArgs {
  /** The daemon's address. */
  address: string;
  /** The attach token, when one was typed or handed over. */
  token?: string;
}

/**
 * What `chell --remote` hands the remote client.
 *
 * @example
 * ```ts
 * const args: RemoteRunArgs = { identity: 'chris@cube', attach: undefined, options: { stopOnError: false } };
 * ```
 */
export interface RemoteRunArgs {
  /** The `<user>@<where>` to attach to, as typed, or undefined for the sole live berth. */
  identity: string | undefined;
  /** An explicit daemon address, which wins over identity resolution. */
  attach: RemoteAttachArgs | undefined;
  /** How the client runs: stop on error, host requests, the session's art. */
  options: RemoteRunOptions;
}

/**
 * Derives the remote client's arguments from the CLI config and boot flags.
 * A one-shot line draws no art; an explicit address wins over identity
 * resolution, since a daemon on another machine has no berth here to resolve.
 *
 * @param config - The parsed CLI config, in remote mode.
 * @param flags - The boot flags.
 * @returns The identity, the explicit address, and the client's options.
 *
 * @example
 * ```ts
 * remoteRunArgs_derive({ mode: 'remote', attach: 'ws://h:1', attachToken: 't' }, bootFlags_compute(config, true));
 * // { identity: undefined, attach: { address: 'ws://h:1', token: 't' }, options: { stopOnError: false, allowHostRequests: false, splash: { colorize: true } } }
 * ```
 */
export function remoteRunArgs_derive(config: ChellCLIConfig, flags: Pick<BootFlags, 'isInteractiveSession' | 'showLogo' | 'useAsciiBoot'>): RemoteRunArgs {
  const splash: { colorize: boolean } | undefined = flags.isInteractiveSession && flags.showLogo && config.commandToExecute === undefined
    ? { colorize: !flags.useAsciiBoot }
    : undefined;
  const attach: RemoteAttachArgs | undefined = config.attach !== undefined
    ? { address: config.attach, ...(config.attachToken !== undefined ? { token: config.attachToken } : {}) }
    : undefined;
  return {
    identity: config.remoteTarget,
    attach,
    options: { stopOnError: config.stopOnError === true, allowHostRequests: config.allowHostRequests === true, ...(splash !== undefined ? { splash } : {}) },
  };
}
