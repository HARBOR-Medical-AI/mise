/**
 * @file The lines a launched daemon prints: its stack, where it listens, and how to attach.
 *
 * The launcher prints them once, line by line, after the daemon listens and its berth is written. They are built
 * here from facts the launcher already holds, with no read of the host and no write, so the same facts give the
 * same lines.
 *
 * Key components:
 * - LaunchBanner: the facts the lines are made from.
 * - launchBanner_lines: the lines.
 *
 * Typical usage:
 * ```ts
 * for (const line of launchBanner_lines(banner)) console.log(line);
 * ```
 *
 * Dependencies: chalk (at the level the launcher set); brasa's banner rows and their painter; hostControl.ts for
 * the declared tiers; token.ts for how a token is worded.
 *
 * @module
 */

import { stackBannerRow_paint, type StackBannerRow } from '@fnndsc/brasa/core';
import chalk from 'chalk';

import { hostControl_describe, type HostControlPolicy } from './hostControl.js';
import type { TokenWords } from './token.js';

/**
 * What a launched daemon's banner says.
 *
 * @example
 * ```ts
 * const banner: LaunchBanner = { stackRows, url: 'ws://127.0.0.1:4100', build: 'abc1234', hostControl: HOST_CONTROL_OFF, bindHost: '127.0.0.1', resumed: 0, identity: 'chris@cube', words, berthPath, attachHint: ' chris@cube', displayHost: '127.0.0.1', port: 4100, webRoot: null, notePath: null };
 * ```
 */
export interface LaunchBanner {
  /** The stack, one row per package. */
  stackRows: StackBannerRow[];
  /** The wire's address. */
  url: string;
  /** The build hash. */
  build: string;
  /** The declared host-control policy. */
  hostControl: HostControlPolicy;
  /** The address bound. */
  bindHost: string;
  /** How many tasks were picked up again after a restart. */
  resumed: number;
  /** The identity hosted. */
  identity: string;
  /** How the token is worded where it is printed. */
  words: TokenWords;
  /** The berth record's path. */
  berthPath: string;
  /** What follows `chell --remote` to attach: the identity, or nothing. */
  attachHint: string;
  /** The host named in printed addresses. */
  displayHost: string;
  /** The port bound. */
  port: number;
  /** The web surface served, or null. */
  webRoot: string | null;
  /** The file these lines are also written to, or null. */
  notePath: string | null;
}

/**
 * The host-control lines: annunciated every launch, since this daemon acts on its own host.
 *
 * @param hostControl - The declared policy.
 * @param bindHost - The address bound.
 * @returns The lines; none when host control is off.
 */
function hostControlBanner_lines(hostControl: HostControlPolicy, bindHost: string): string[] {
  if (hostControl.tiers.size === 0) return [];
  const lines: string[] = [chalk.yellow(`[!] HOST CONTROL: ${hostControl_describe(hostControl)} — ${hostControl.tiers.has('tasks') && hostControl.tiers.size === 1 ? 'this session may start jobs that change the cloud and bill' : `\`!\`, pipes, and the disk are this host's${hostControl.tiers.has('tasks') ? '; jobs may change the cloud and bill' : ''}`}`)];
  if (hostControl.exposed && bindHost !== '127.0.0.1') {
    lines.push(chalk.red(`[!] HOST CONTROL EXPOSED ON ${bindHost}: the attach URL is a shell on this host`));
  }
  return lines;
}

/**
 * The lines a launched daemon prints, in order. The stack, every package written out once, versions in a clean
 * column: the build hash rides the listening line rather than one row's version, which pushed that row past the
 * column the rest share. The token is printed where somebody reads it off a terminal, and nowhere else (`words`).
 *
 * @param banner - What the banner says.
 * @returns The lines, coloured at chalk's level.
 *
 * @example
 * ```ts
 * for (const line of launchBanner_lines(banner)) console.log(line);
 * ```
 */
export function launchBanner_lines(banner: LaunchBanner): string[] {
  const lines: string[] = banner.stackRows.map((row: StackBannerRow): string => `    ${stackBannerRow_paint(row, { name: chalk.bold.cyan, phrase: chalk.white, version: chalk.gray })}`);
  lines.push(chalk.green(`[+] CALYPSO listening on ${banner.url} ${chalk.gray(`(build ${banner.build})`)}`));
  lines.push(...hostControlBanner_lines(banner.hostControl, banner.bindHost));
  if (banner.resumed > 0) lines.push(chalk.yellow(`[!] ${String(banner.resumed)} task${banner.resumed === 1 ? '' : 's'} picked up again after the restart (ls /proc)`));
  lines.push(chalk.gray(`    identity:  ${banner.identity}`));
  lines.push(chalk.gray(`    token:     ${banner.words.token}`));
  lines.push(chalk.gray(`    berth:     ${banner.berthPath}`));
  lines.push(chalk.gray(`    attach a surface with:  chell --remote${banner.attachHint}`));
  if (banner.bindHost !== '127.0.0.1') {
    // Berth discovery is a file in this host's runtime directory, so it cannot
    // reach another machine. An explicit address is how a surface elsewhere
    // attaches, and it is worth printing ready to paste.
    lines.push(chalk.gray(`    from another machine:   chell --remote --attach ${banner.url} ${banner.words.flag}`));
  }
  if (banner.webRoot !== null) {
    lines.push(chalk.green(`[+] ARGUS web surface at http://${banner.displayHost}:${String(banner.port)}/${banner.words.query}${banner.words.aside}`));
    lines.push(chalk.gray(`    serving:   ${banner.webRoot}`));
  }
  if (banner.notePath !== null) {
    lines.push(chalk.gray(`    these lines also in:  ${banner.notePath}`));
    lines.push(chalk.gray('    or run:               calypso --berths'));
  }
  return lines;
}
