/**
 * @file Asking the user to confirm before a transfer goes ahead.
 *
 * Key components:
 * - prompt_confirmOrThrow: ask on the terminal, or refuse where none can answer.
 *
 * Typical usage:
 * ```ts
 * await prompt_confirmOrThrow('Download 3 files?');
 * ```
 *
 * Dependencies: Node's `readline`.
 *
 * @module
 */

import readline from "readline";

/**
 * Prompts the user for confirmation. Throws if declined or if prompt cannot be shown (non-TTY) without force.
 *
 * @param message - The confirmation message to display.
 */
export async function prompt_confirmOrThrow(message: string): Promise<void> {
  if (!process.stdout.isTTY) {
    throw new Error(`${message} Use --force to skip confirmation.`);
  }

  const rl: readline.Interface = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const question = (q: string): Promise<string> =>
    new Promise((resolve) => rl.question(q, resolve));

  const answer: string = (await question(`${message} `)).trim().toLowerCase();
  rl.close();

  if (answer !== "y" && answer !== "yes") {
    throw new Error("Operation cancelled by user.");
  }
}
