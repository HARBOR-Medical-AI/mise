/**
 * @file What a proved write left on the error stack: why it failed, and what it left behind.
 *
 * salsa's `file_write` leaves its reason as an error, and then may leave
 * warnings after it: a staged or set-aside copy (`.name.mise-old-…`) it
 * could not remove. The newest message is then a warning, and taking it for
 * the reason hides the reason. Here the two are told apart: the reason is
 * the newest error, and every warning is said beside it, on success too, so
 * a hidden copy left behind is named.
 *
 * Key components:
 * - WriteReport: the reason and the warnings.
 * - writeReport_take: drain what a write left since a mark.
 * - writeWarnings_render: the warnings as lines for the operator.
 *
 * Typical usage:
 * ```ts
 * const mark: number = errorStack.checkpoint_mark();
 * const written: boolean = await file_write(target, blob);
 * const report: WriteReport = writeReport_take(mark);
 * ```
 *
 * Dependencies: fond's error stack.
 *
 * @module
 */
import { errorStack, type StackMessage } from '@fnndsc/fond';
import chalk from 'chalk';

/**
 * What a write left on the error stack.
 *
 * @example
 * ```ts
 * const report: WriteReport = { reason: 'Could not write /a: …', warnings: ['The new content was left at /a/.x.mise-new-1'] };
 * ```
 */
export interface WriteReport {
  /** Why it failed: the newest error it left; absent when it left none. */
  readonly reason?: string;
  /** Every warning it left, oldest first. */
  readonly warnings: readonly string[];
}

/**
 * A stacked message's words, without the stack's own prefix.
 *
 * @param message - The message.
 * @returns Its words.
 */
function message_words(message: StackMessage): string {
  return message.message.replace(/^\[[^\]]*\]\s*\|\s*/, '');
}

/**
 * Takes what a write left on the error stack since a mark: off the stack,
 * the newest error as the reason, and every warning.
 *
 * @param mark - The stack's mark from before the write.
 * @returns The report.
 *
 * @example
 * ```ts
 * const report: WriteReport = writeReport_take(mark);
 * ```
 */
export function writeReport_take(mark: number): WriteReport {
  const left: StackMessage[] = errorStack.checkpoint_drain(mark);
  const reason: StackMessage | undefined = left.filter((message: StackMessage): boolean => message.type === 'error').at(-1);
  const warnings: string[] = left.filter((message: StackMessage): boolean => message.type === 'warning').map(message_words);
  return reason === undefined ? { warnings } : { reason: message_words(reason), warnings };
}

/**
 * A write's warnings as lines for the operator, each under the command's name.
 *
 * @param command - The command, for the lines (`edit`, `config write`).
 * @param warnings - The warnings.
 * @returns One line each, ending in a newline; empty when there are none.
 *
 * @example
 * ```ts
 * writeWarnings_render('edit', ['The old content was left at /a/.x.mise-old-1']);
 * ```
 */
export function writeWarnings_render(command: string, warnings: readonly string[]): string {
  return warnings.map((warning: string): string => `${chalk.yellow(`${command}: warning: ${warning}`)}\n`).join('');
}
