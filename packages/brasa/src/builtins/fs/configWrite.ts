/**
 * @file `config write <cfs-path> <base64>` — writes small configuration
 * documents into the user's CUBE home.
 *
 * The durable layer (AEGIS: config-in-CFS) stores per-user surface state —
 * argus desktops, prompt choices — as files under `~/.config/...` on CFS.
 * Surfaces hold no upload credentials of their own, so the write travels
 * the session: content arrives base64-encoded and is written, decoded, by
 * the one proved write the edit-in-place flow uses (salsa's `file_write`):
 * a fresh document is created, an existing one replaced with the original
 * kept until the new bytes are at its name, and anything else (a folder,
 * two holders, a proof that could not be made) refused with the write's own
 * reason. The document is written where the store keeps its path
 * (`storePath_resolve`).
 *
 * Declared in one record (`configCommand`): one subcommand, `write`, with a
 * CFS path and the content as a word.
 *
 * Key components:
 * - configCommand: the declaration.
 * - builtin_config: the declaration run over words already split.
 *
 * Typical usage:
 * ```ts
 * await builtin_config(['write', '~/.config/argus/desktops/quad.desk', 'dmlldyBmaWxlcwo=']);
 * ```
 *
 * Dependencies: salsa's proved write; the session's listing cache.
 *
 * @module
 */
import { posix } from 'path';

import type { HolderClient } from '@fnndsc/cumin';
import { errorStack } from '@fnndsc/fond';
import { envelope_error, envelope_ok, type CommandEnvelope } from '@fnndsc/menu';
import { file_write, fileWrite_bind } from '@fnndsc/salsa';
import chalk from 'chalk';

import { command_declare, type CommandArguments, type CommandGrammar, type SubcommandArguments } from '../../core/commandDeclaration.js';
import { declaredCommand_run } from '../../core/commandParse.js';
import { listingCache_get } from '../../core/filesystem.js';
import { exitCode_set } from '../../core/handlerRun.js';
import { path_resolve, storePath_resolve } from '../utils.js';
import { writeReport_take, writeWarnings_render, type WriteReport } from './writeReport.js';

/** A config document is a note, not a dataset. */
const CONFIG_WRITE_LIMIT: number = 256 * 1024;

/** What a `config` line may hold: `write`, a CFS path, and the document as base64. */
const CONFIG_GRAMMAR = {
  subcommands: {
    write: {
      summary: 'Write a configuration document',
      operands: [
        { name: 'path', kind: 'cfsPath', summary: 'Where the document goes in ChRIS' },
        { name: 'content', kind: 'word', summary: 'The document, base64-encoded' },
      ],
    },
  },
} as const satisfies CommandGrammar;

/**
 * `config write <path> <content>`: the declaration.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [configCommand] }, 'backend');
 * ```
 */
export const configCommand = command_declare({
  name: 'config',
  grammar: CONFIG_GRAMMAR,
  help: {
    summary: "Write a small configuration document into the user's CUBE home",
    description: 'Write a small configuration document into the user\'s CUBE home (the durable layer: argus desktops, surface preferences). Reads travel the ordinary cat. Documents are notes, not datasets: 256KB limit.',
    category: 'Files',
    examples: [
      'config write ~/.config/argus/desktops/quad.desk dmlldyBmaWxlcwo=   # a saved argus desktop',
      'cat ~/.config/argus/desktops/quad.desk                             # reading one back',
    ],
  },
  handler: async (args: CommandArguments<typeof CONFIG_GRAMMAR>): Promise<CommandEnvelope> => configWrite_run(args),
});

/**
 * `config` over words already split: the declaration's parse and handler.
 *
 * @param args - The words after `config`.
 * @returns The subcommand's envelope, or the refusal of a bad line.
 */
export async function builtin_config(args: string[]): Promise<CommandEnvelope> {
  return declaredCommand_run(configCommand, args);
}

/**
 * Runs `config write <path> <base64>`.
 *
 * @param args - The line, parsed.
 * @returns An envelope reporting the written path.
 */
async function configWrite_run(args: SubcommandArguments<typeof CONFIG_GRAMMAR, 'write'>): Promise<CommandEnvelope> {
  const rawPath: string = args.operands.path;
  const content: Uint8Array = Buffer.from(args.operands.content, 'base64');
  if (content.length > CONFIG_WRITE_LIMIT) {
    exitCode_set(1);
    return envelope_error('', undefined, 'config write: a config document is a note, not a dataset (256KB limit).\n');
  }

  // Bound before the operand is resolved: the write goes to the client the
  // path was resolved through, or, once the connection changed, nowhere.
  const bound: HolderClient | undefined = await fileWrite_bind();
  const shown: string = await path_resolve(rawPath);
  const remotePath: string = await storePath_resolve(rawPath);
  // One proved write, for a fresh document and an existing one alike: an
  // upload onto a held name would store a renamed sibling and leave the
  // document as it was.
  const mark: number = errorStack.checkpoint_mark();
  const written: boolean = await file_write(remotePath, new Blob([Uint8Array.from(content)]), bound);
  // The reason is the write's newest error, never a warning left after it; every warning is said, on success too.
  const report: WriteReport = writeReport_take(mark);
  const warned: string = writeWarnings_render('config write', report.warnings);
  // The folder's listing is stale by both its names, written or not: a write stages and moves files in it.
  listingCache_get().cache_invalidate?.(posix.dirname(remotePath));
  listingCache_get().cache_invalidate?.(posix.dirname(shown));
  if (!written) {
    exitCode_set(1);
    return envelope_error('', undefined, `config write: ${shown} was not written: ${report.reason ?? `Could not write ${remotePath}`}\n${warned}`);
  }
  return envelope_ok(`${chalk.green('[+]')} wrote ${shown} (${content.length} bytes)\n${warned}`);
}
