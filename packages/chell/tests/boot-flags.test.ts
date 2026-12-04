/**
 * @file Unit tests for the pure boot-flags derivation.
 *
 * @module
 */
import { describe, it, expect } from '@jest/globals';
import { bootFlags_compute, remoteRunArgs_derive } from '../src/core/bootFlags.js';

describe('bootFlags_compute', () => {
  it('enables interactive defaults on a TTY', () => {
    const f = bootFlags_compute({ mode: 'interactive' }, true);
    expect(f).toEqual({
      isInteractiveSession: true,
      useAsciiBoot: false,
      prefetchPlugins: true,
      prefetchFeeds: true,
      prefetchPublicFeeds: true,
      prefetchJobs: true,
      showLogo: true,
    });
  });

  it('forces ASCII boot and hides the logo when not a TTY', () => {
    const f = bootFlags_compute({ mode: 'interactive' }, false);
    expect(f.useAsciiBoot).toBe(true);
    expect(f.showLogo).toBe(false);
  });

  it('disables prefetch/logo for execute mode', () => {
    const f = bootFlags_compute({ mode: 'execute' }, true);
    expect(f.isInteractiveSession).toBe(false);
    expect(f.prefetchPlugins).toBe(false);
    expect(f.prefetchFeeds).toBe(false);
    expect(f.prefetchPublicFeeds).toBe(false);
    expect(f.prefetchJobs).toBe(false);
    expect(f.showLogo).toBe(false);
  });

  it('treats a remote one-shot command as non-interactive', () => {
    const f = bootFlags_compute({ mode: 'remote', commandToExecute: 'pwd' }, true);
    expect(f.isInteractiveSession).toBe(false);
    expect(f.prefetchPlugins).toBe(false);
    expect(f.prefetchFeeds).toBe(false);
    expect(f.prefetchPublicFeeds).toBe(false);
    expect(f.prefetchJobs).toBe(false);
    expect(f.showLogo).toBe(false);
  });

  it('keeps a remote attachment without a command interactive', () => {
    const f = bootFlags_compute({ mode: 'remote' }, true);
    expect(f.isInteractiveSession).toBe(true);
    expect(f.showLogo).toBe(true);
  });

  it('publicFeeds requires feeds to be on', () => {
    const f = bootFlags_compute({ mode: 'interactive', prefetchFeeds: false }, true);
    expect(f.prefetchFeeds).toBe(false);
    expect(f.prefetchPublicFeeds).toBe(false);
  });

  it('honours explicit opt-outs', () => {
    const f = bootFlags_compute({ mode: 'interactive', prefetchPlugins: false, showLogo: false, asciiBoot: true, prefetchPublicFeeds: false, prefetchJobs: false }, true);
    expect(f.prefetchPlugins).toBe(false);
    expect(f.showLogo).toBe(false);
    expect(f.useAsciiBoot).toBe(true);
    expect(f.prefetchPublicFeeds).toBe(false);
    expect(f.prefetchJobs).toBe(false);
    expect(bootFlags_compute({ mode: 'script' }, true).isInteractiveSession).toBe(false);
  });
});

describe('remoteRunArgs_derive', () => {
  it('attaches to an explicit address with its token, and draws the art on an interactive terminal', () => {
    const config = { mode: 'remote' as const, attach: 'ws://host:1234', attachToken: 'tok', remoteTarget: 'chris@cube' };
    expect(remoteRunArgs_derive(config, bootFlags_compute(config, true))).toEqual({
      identity: 'chris@cube',
      attach: { address: 'ws://host:1234', token: 'tok' },
      options: { stopOnError: false, allowHostRequests: false, splash: { colorize: true } },
    });
  });

  it('draws no art for a one-shot line, carries -e and --allow-host-requests, and resolves the berth when no address is given', () => {
    const config = { mode: 'remote' as const, commandToExecute: 'ls', stopOnError: true, allowHostRequests: true };
    expect(remoteRunArgs_derive(config, bootFlags_compute(config, true))).toEqual({
      identity: undefined,
      attach: undefined,
      options: { stopOnError: true, allowHostRequests: true },
    });
  });

  it('draws the art uncoloured under --ascii-boot, and none off a terminal', () => {
    const ascii = { mode: 'remote' as const, asciiBoot: true };
    expect(remoteRunArgs_derive(ascii, bootFlags_compute(ascii, true)).options.splash).toEqual({ colorize: false });
    const piped = { mode: 'remote' as const };
    expect(remoteRunArgs_derive(piped, bootFlags_compute(piped, false)).options.splash).toBeUndefined();
  });

  it('attaches by address alone when no token was given', () => {
    const config = { mode: 'remote' as const, attach: 'ws://host:1234' };
    expect(remoteRunArgs_derive(config, bootFlags_compute(config, true)).attach).toEqual({ address: 'ws://host:1234' });
  });
});
