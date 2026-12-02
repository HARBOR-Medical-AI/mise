/**
 * @file A login with a password given on the command line or asked for at
 * boot: the uplink's spinner, the connected row, then the session's context.
 *
 * The row says what the login did: `Connected` once CUBE has issued the
 * session a token and the identity is written, `Connection failed` when it
 * refused or issued none. The context is read after the row, so a failed
 * read is said as itself, never as a failed login.
 *
 * Key components:
 * - passwordLogin_run: the login, its row, then the context.
 *
 * Typical usage:
 * ```ts
 * const context: Result<SingleContext> = await passwordLogin_run(user, url, password, true, boot);
 * ```
 *
 * Dependencies: brasa's password login and context read, and its spinner.
 *
 * @module
 */
import { sessionContext_get, sessionWithPassword_connect, spinner, type SingleContext, type StartupWarmupReporter } from '@fnndsc/brasa';
import { Err, Ok, type Result } from '@fnndsc/fond';
import chalk from 'chalk';

/**
 * Logs in with a password and reads the session's context.
 *
 * @param user - The CUBE username.
 * @param url - The CUBE API base.
 * @param password - The password.
 * @param verbose - Whether to print the established line (not in `-c` or a script).
 * @param boot - The boot readout, or null when there is none.
 * @returns The connected session's context, or Err when the login failed.
 * @throws {Error} When the context cannot be read after a login that succeeded.
 *
 * @example
 * ```ts
 * const context: Result<SingleContext> = await passwordLogin_run('chris', url, password, true, boot);
 * ```
 */
export async function passwordLogin_run(
  user: string,
  url: string,
  password: string,
  verbose: boolean,
  boot: Pick<StartupWarmupReporter, 'row_log'> | null,
): Promise<Result<SingleContext>> {
  spinner.start(`Establishing uplink to ${url}`);
  try {
    await sessionWithPassword_connect(user, url, password);
  } catch (error: unknown) {
    spinner.stop();
    const errorMessage: string = error instanceof Error ? error.message : String(error);
    console.error(chalk.red(`[!] Connection failed: ${errorMessage}`));
    boot?.row_log('fail', 'Connect', errorMessage);
    return Err();
  }
  spinner.stop();
  if (verbose) console.log(chalk.green('[+] Connection established.'));
  boot?.row_log('ok', 'Connect', `Connected to ${url}`);
  return Ok(await sessionContext_get());
}
