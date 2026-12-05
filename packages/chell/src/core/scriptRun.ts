/**
 * @file Running a chell script file: as a manifest, through `play`.
 *
 * A script and a manifest are one format (kernel lines, `#` comments, an
 * optional `@` header) with one runner, so a script stops at its first
 * refused line as a manifest does, says which, and exits non-zero.
 *
 * Key components:
 * - script_execute: run a script file and answer the status its play ended with.
 *
 * Typical usage:
 * ```ts
 * process.exit(await script_execute(engine, 'flow.chell'));
 * ```
 *
 * Dependencies: the engine's `play`, reached through the surface's dispatch.
 *
 * @module
 */

import { existsSync, realpathSync } from 'fs';

import { hostFile_prove, hostFiles_take, type BrasaEngine } from '@fnndsc/brasa';
import { path_quote } from '@fnndsc/menu';
import chalk from 'chalk';

import { surfaceLine_execute } from './surfaceDispatch.js';

/**
 * Runs a chell script file through `play`, and answers the status its line
 * ended with, heard as the line ends: what runs after it (a joblet settling
 * while the run's checkpoint is flushed) never changes the file's exit.
 * `-e` asked for exactly that and is still accepted. A shebang first line
 * is a comment.
 *
 * The path is the host's: it is made canonical (`realpathSync`) here after
 * existence is verified, so a path containing a symlink and `..` proves and
 * plays the exact physical file opened on disk rather than a lexical sibling,
 * and `play` finds the file beside the engine rather than a CFS file that
 * happens to share its name.
 *
 * @param engine - The engine that runs the play.
 * @param scriptPath - Path to the script file, on this host.
 * @returns The status the script's run ended with; 1 when there is no such file.
 *
 * @example
 * ```ts
 * process.exit(await script_execute(engine, 'flow.chell'));
 * ```
 */
export async function script_execute(engine: BrasaEngine, scriptPath: string): Promise<number> {
  if (!existsSync(scriptPath)) {
    console.error(chalk.red(`Error: Script file not found: ${scriptPath}`));
    return 1;
  }
  const absolute: string = realpathSync.native(scriptPath);
  hostFile_prove(absolute);
  let scriptExit: number = 0;
  const scriptExit_hear: (code: number) => void = (code: number): void => { scriptExit = code; };
  try {
    await surfaceLine_execute(engine, `play ${path_quote(absolute)}`, { ended: scriptExit_hear });
  } finally {
    hostFiles_take(absolute);
  }
  return scriptExit;
}
