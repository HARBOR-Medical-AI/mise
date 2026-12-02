/**
 * @file Surface command interception.
 *
 * A few commands are purely frontend-local: they configure how *this* terminal
 * renders and produce no engine output. `prompt` (theme selection) is the
 * canonical case — a remote client themes its own prompt, so the engine, which
 * may be a shared daemon, must never own it. The CLI surface handles these
 * itself and delegates everything else to the engine.
 *
 * @module
 */

import type { BrasaEngine, LineOptions } from '@fnndsc/brasa';
import type { CommandEnvelope } from '@fnndsc/cumin';
import chalk from 'chalk';
import { builtin_prompt } from '../builtins/sys/prompt.js';

/** Commands the CLI surface runs locally and never forwards to the engine. */
const SURFACE_COMMANDS: Record<string, (args: string[]) => Promise<void>> = {
  prompt: builtin_prompt,
  // The terminal is this surface's: `clear` empties its screen and its
  // scrollback, as clear(1) does (Ctrl-L clears the screen alone).
  clear: async (): Promise<void> => { process.stdout.write('\u001b[H\u001b[2J\u001b[3J'); },
};

/**
 * Runs a command line, intercepting surface-local commands before the engine.
 *
 * @param engine - The engine that executes non-surface commands.
 * @param line - The raw command line.
 * @param options - How the engine runs the line (`ended` hears its exit status); a surface command ignores them.
 * @returns The engine's envelopes, or an empty list for a surface command.
 */
export async function surfaceLine_execute(engine: BrasaEngine, line: string, options?: LineOptions): Promise<CommandEnvelope[]> {
  const tokens: string[] = line.trim().split(/\s+/);
  const handler: ((args: string[]) => Promise<void>) | undefined = SURFACE_COMMANDS[tokens[0]];
  if (handler !== undefined) {
    await handler(tokens.slice(1));
    return [];
  }
  return engine.line_execute(line, options);
}

/**
 * Executes an interactive line without allowing an engine rejection to escape
 * the readline event callback and terminate the ChELL process.
 *
 * Script and one-shot callers continue to use {@link surfaceLine_execute} so
 * they can apply their own stop-on-error policy.
 *
 * @param engine - The local or remote engine to execute through.
 * @param line - The raw interactive command line.
 * @returns The engine envelopes, or one error envelope when execution rejects.
 */
export async function surfaceLine_executeSafely(engine: BrasaEngine, line: string): Promise<CommandEnvelope[]> {
  try {
    return await surfaceLine_execute(engine, line);
  } catch (error: unknown) {
    const message: string = error instanceof Error ? error.message : String(error);
    process.exitCode = 1;
    console.error(chalk.red(`Command error: ${message}`));
    return [{ status: 'error', rendered: '' }];
  }
}
