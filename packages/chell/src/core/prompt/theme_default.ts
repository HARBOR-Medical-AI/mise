/**
 * @file Default prompt theme.
 *
 * Single-line prompt that fits within 80% of the terminal width.
 * When the path causes overflow the oldest ancestors are dropped and
 * replaced with `...`; if even the leaf alone is too long it is
 * front-truncated to fit.
 *
 * Format: [PHYSICAL] user@uri:path$
 *
 * @module
 */

import { ansi_width, procPromptState_get, type ProcPromptState, type PromptSegment } from '@fnndsc/menu';
import chalk from 'chalk';

import type { PromptContext, PromptTheme } from './index.js';
import { PROMPT_PALETTE, statusColor_get, type HexColor } from './palette.js';
import {
  homePath_abbreviate,
  path_truncate,
  procProgress_format,
  feedArrivals_format,
  warmupFailures_format,
  warmupPending_format,
} from './utils.js';

/** Fraction of terminal width allowed before path truncation kicks in. */
const FILL_RATIO: number = 0.8;

/** Human-readable prompt label for each process-index state. */
const PROC_STATE_LABELS: Record<ProcPromptState, string> = {
  cold: 'cold',
  cached: 'cached, refreshing',
  failed: 'failed',
};

/**
 * Renders a backend's explicit wire segments (`ctx.segments`).
 *
 * @param ctx - Prompt context.
 * @param wire - Backend wire segments.
 * @param limit - Maximum visible prompt width.
 * @returns The formatted wire prompt string.
 */
function wireSegments_render(ctx: PromptContext, wire: ReadonlyArray<PromptSegment>, limit: number): string {
  // A backend's segments, plainly: the leading ones space-separated, the
  // working directory after a colon, the glyph coloured by the last exit.
  const cwd: string = wire.find((segment: PromptSegment): boolean => segment.key === 'cwd')?.value ?? ctx.cwd;
  const head: string = wire.filter((segment: PromptSegment): boolean => segment.key !== 'cwd').map((segment: PromptSegment): string => segment.value).join(' ');
  const budget: number = limit - head.length - 3;
  const wirePath: string = path_truncate(cwd, Math.max(budget, 4));
  return `${head}:${wirePath}${chalk.hex(statusColor_get(ctx.lastExitCode))('$ ')}`;
}

/**
 * Formats `/proc` warm-up, feed indexing, roster, and arrival tags for the default prompt.
 *
 * @param procWarmup - Active `/proc` warm-up state.
 * @returns The formatted `/proc` suffix string.
 */
function procWarmupSuffix_render(procWarmup: NonNullable<PromptContext['procWarmup']>): string {
  let warmup: string = '';
  const state: ProcPromptState = procPromptState_get(procWarmup);
  const color: HexColor = state === 'failed' ? PROMPT_PALETTE.ERROR : PROMPT_PALETTE.WARMUP;
  if (procWarmup.sweeping !== false) {
    warmup += chalk.hex(color)(` [proc ${PROC_STATE_LABELS[state]}: ${procProgress_format(procWarmup.loaded, procWarmup.total ?? 0)}]`);
  }
  const feeds = procWarmup.feeds ?? (procWarmup.feed ? [procWarmup.feed] : []);
  for (const feed of feeds) {
    const feedIdText: string = String(feed.id);
    warmup += feed.failed !== undefined
      ? chalk.hex(PROMPT_PALETTE.ERROR)(` [feed ${feedIdText} indexing: FAILED at ${procProgress_format(feed.loaded, feed.total)}]`)
      : chalk.hex(PROMPT_PALETTE.WARMUP)(` [feed ${feedIdText} indexing: ${procProgress_format(feed.loaded, feed.total)}]`);
  }
  if (procWarmup.roster !== undefined) {
    warmup += chalk.hex(PROMPT_PALETTE.WARMUP)(` [roster: ${procWarmup.roster === 'full' ? 'full walk' : 'delta'}]`);
  }
  if (procWarmup.arrived && procWarmup.arrived.length > 0) {
    warmup += chalk.hex(PROMPT_PALETTE.WARMUP)(feedArrivals_format(procWarmup.arrived));
  }
  return warmup;
}

/**
 * Formats all warm-up, failure, and open-question suffixes for the default prompt.
 *
 * @param ctx - Prompt context.
 * @returns The combined warm-up suffix string.
 */
function warmupSuffix_render(ctx: PromptContext): string {
  let warmup: string = ctx.procWarmup ? procWarmupSuffix_render(ctx.procWarmup) : '';
  if (ctx.warmupPending && ctx.warmupPending.length > 0) {
    warmup += chalk.hex(PROMPT_PALETTE.WARMUP)(warmupPending_format(ctx.warmupPending));
  }
  if (ctx.warmupFailures && ctx.warmupFailures.length > 0) {
    warmup += chalk.hex(PROMPT_PALETTE.ERROR)(warmupFailures_format(ctx.warmupFailures));
  }
  if (ctx.questions !== undefined && ctx.questions > 0) {
    warmup += chalk.hex(PROMPT_PALETTE.HOSTCTL.bg)(` [? ${String(ctx.questions)} waiting]`);
  }
  return warmup;
}

/**
 * Default single-line prompt theme with smart path truncation.
 */
export class ThemeDefault implements PromptTheme {
  render(ctx: PromptContext): string {
    const limit: number = Math.floor(ctx.terminalWidth * FILL_RATIO);
    const wire: ReadonlyArray<PromptSegment> = ctx.segments ?? [];
    if (wire.length > 0) return wireSegments_render(ctx, wire, limit);
    const modePrefix: string = ctx.physicalMode
      ? chalk.hex(PROMPT_PALETTE.PHYSICAL.bg)('[PHYSICAL] ')
      : '';

    // Compute fixed visible length: modePrefix + user + '@' + uri + ':' + '$ '
    const fixedVisible: number = ansi_width(modePrefix) + ctx.user.length + 1 + ctx.uri.length + 1 + 2;
    const pathBudget: number = limit - fixedVisible;
    const displayPath: string = homePath_abbreviate(ctx.cwd, ctx.user);
    const path: string = path_truncate(displayPath, pathBudget);

    const glyphColor: HexColor = statusColor_get(ctx.lastExitCode);
    const glyph: string = chalk.hex(glyphColor)('$ ');
    const warmup: string = warmupSuffix_render(ctx);
    return (
      modePrefix +
      chalk.hex(PROMPT_PALETTE.USER.bg)(ctx.user) +
      '@' +
      chalk.hex(PROMPT_PALETTE.HOST.bg)(ctx.uri) +
      ':' +
      chalk.hex(PROMPT_PALETTE.DIR.bg)(path) +
      warmup +
      glyph
    );
  }
}
