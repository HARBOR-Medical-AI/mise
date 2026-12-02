/**
 * @file Explicit, scoped elevation for shell commands: `sudo`.
 *
 * The host surface owns credential input; the backend owns what elevation
 * means (ChRIS: a temporary administrator CUBE client). No elevated
 * credential is saved or becomes ambient after the nested command completes.
 *
 * @module
 */

import chalk from 'chalk';
import { backendInstalled_get, type Backend } from './backend.js';
import { shellArguments_slice } from '../lib/parser.js';
import { surface_get } from './surface.js';
import { envelope_error, type CommandEnvelope } from '@fnndsc/menu';
import { exitCode_set } from './handlerRun.js';

/** Execution seam used by `sudo` to run its nested command. */
export type ElevatedCommandRunner = (command: string, args: string[]) => Promise<CommandEnvelope>;

/**
 * Detects an authorization failure suitable for an explicit elevation hint.
 *
 * @param message - User-facing failure returned by CUBE.
 * @returns True when the failure denotes missing authorization.
 */
export function authorizationFailure_is(message: string): boolean {
  return /\b(?:401|403)\b|unauthorized|forbidden|permission denied|do not have permission|admin credentials required|administrator privileges/i.test(message);
}

/**
 * Builds the one-line, copyable rerun hint for an elevation-eligible command.
 *
 * @param command - Command name without an existing `sudo` prefix.
 * @param args - Already-tokenized command arguments.
 * @returns A user-facing rerun hint.
 */
export function sudoHint_build(command: string, args: string[]): string {
  return `Try: ${chalk.cyan(`sudo ${[command, ...args].join(' ')}`)}\n`;
}

/**
 * Runs the command nested below `sudo` with a temporary elevated CUBE client.
 *
 * @param args - Nested command name followed by its arguments.
 * @param run - Dispatch seam for the nested command.
 * @returns The nested command result, or an elevation/input error envelope.
 */
export async function sudoCommand_run(
  args: string[],
  run: ElevatedCommandRunner,
): Promise<CommandEnvelope> {
  const command: string | undefined = args[0];
  const commandArgs: string[] = shellArguments_slice(args, 1);
  if (!command) {
    exitCode_set(1);
    return envelope_error('', undefined, `${chalk.red('Usage: sudo <command> [arguments...]')}\n`);
  }
  if (command === 'sudo') {
    exitCode_set(1);
    return envelope_error('', undefined, `${chalk.red('sudo: nested elevation is not supported.')}\n`);
  }

  const elevate: Backend['elevate'] = backendInstalled_get()?.elevate;
  if (elevate === undefined) {
    exitCode_set(1);
    return envelope_error('', undefined, `${chalk.red('sudo: this session has no administrator to become.')}\n`);
  }

  const surface = surface_get();
  if (!surface.capabilities.hiddenInput) {
    exitCode_set(1);
    return envelope_error('', undefined, `${chalk.red('sudo: this surface cannot securely collect administrator credentials.')}\n`);
  }

  // A failure is said as what failed: the asking, the signing in, or the command run as the administrator.
  let stage: SudoStage = 'asking';
  let username: string = '';
  try {
    username = await surface.prompt({ message: 'Administrator username: ' });
    const password: string = await surface.prompt({ message: 'Administrator password: ', hidden: true });
    if (!username || !password) {
      exitCode_set(1);
      return envelope_error('', undefined, `${chalk.red('sudo: administrator credentials cannot be empty.')}\n`);
    }
    stage = 'signing in';
    return await elevate({ username, password }, async (): Promise<CommandEnvelope> => {
      stage = 'running';
      return await run(command, commandArgs);
    });
  } catch (error: unknown) {
    exitCode_set(1);
    const message: string = error instanceof Error ? error.message : String(error);
    return envelope_error('', undefined, `${chalk.red(sudoFailure_say(stage, username, command, message))}\n`);
  }
}

/** Where a `sudo` was when it failed: asking for the credentials, signing in with them, or running the command. */
type SudoStage = 'asking' | 'signing in' | 'running';

/**
 * Says a `sudo` failure as what failed: only a sign-in that failed is the
 * credentials' to answer for, and even then the reason says which (a
 * refusal, an untrusted certificate, an unreachable CUBE).
 *
 * @param stage - Where the `sudo` was.
 * @param username - Who it was signing in as.
 * @param command - The command it was to run.
 * @param message - What failed, in its own words.
 * @returns The line to say.
 *
 * @example
 * ```ts
 * sudoFailure_say('running', 'admin', 'group', 'boom'); // 'sudo group: boom'
 * ```
 */
function sudoFailure_say(stage: SudoStage, username: string, command: string, message: string): string {
  if (stage === 'signing in') return `sudo: could not sign in as ${username}: ${message}`;
  if (stage === 'running') return `sudo ${command}: ${message}`;
  return `sudo: ${message}`;
}
