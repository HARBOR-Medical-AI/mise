/**
 * @file A suite runs a builtin over words already split, the way the shell
 * does: through the command's declaration, its parse and its handler.
 *
 * The parse is imported when the words are run, not when this file loads, so
 * a suite's module mocks are in place before any of the shell is loaded.
 */
import type { CommandEnvelope } from '@fnndsc/menu';
import type { CommandDeclaration } from '../../src/core/commandDeclaration.js';

/**
 * A command's declaration, run over words.
 *
 * @param declaration - The command (`lsCommand`).
 * @returns What runs it over the words after its name.
 *
 * @example
 * ```ts
 * const ls_words = words_run(lsCommand);
 * await ls_words(['-l', 'docs']);
 * ```
 */
export function words_run(declaration: CommandDeclaration): (args?: string[]) => Promise<CommandEnvelope> {
  return async (args: string[] = []): Promise<CommandEnvelope> => {
    const { declaredCommand_run } = await import('../../src/core/commandParse.js');
    return declaredCommand_run(declaration, args);
  };
}
