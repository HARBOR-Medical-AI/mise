/**
 * @file The destination a move or a copy was not given, and one that must be a folder.
 *
 * A value-taking flag given no value asks for it (#442). A required
 * OPERAND is the same sentence with the same answer: `mv foo` names what to
 * move and not where to put it, and erroring with a usage line — what it
 * did before — tells an operator something they already know instead of
 * asking them the one thing they have not said.
 *
 * What the ask carries is what makes it answerable without typing a path
 * from scratch: it opens where the source already lives, and offers the
 * source's own name, so a rename is a rename rather than a transcription.
 *
 * Several sources, or a target directory, go into one folder: that folder
 * is proved once, before anything is moved or copied, and anything else
 * there refuses the whole command.
 *
 * Key components:
 * - destination_ask, destination_missing, operands_fix: the destination asked for.
 * - targetFolder_prove: the destination proved one folder, or why not.
 *
 * Typical usage:
 * ```ts
 * const refused: string | null = await targetFolder_prove(dispatcher, 'cp', '/home/ada/docs', '/home/ada/docs');
 * ```
 *
 * Dependencies: the session's filesystem (fond's dispatcher) and the
 * question asked of the operator.
 *
 * @module
 */

import { errno_words, vfs_fail, type HolderProof, type VFSDispatcher, type VfsOutcome } from '@fnndsc/fond';

import { holderKind_isFolder, holders_say } from './entries.js';

/** What a verb needs said about the destination it is asking for. */
export interface DestinationAsk {
  /** The verb asking, for the message and for its refusal. */
  verb: string;
  /** The word the committing control should read. */
  commit: string;
  /** The sources the destination is for. */
  sources: string[];
  /**
   * Whether the answer must be a DIRECTORY. Several sources always want
   * one; a single source wants one too when the caller said `-t`, which
   * names a target directory rather than a new name.
   */
  wantsDirectory?: boolean;
}

/**
 * Asks where the sources should go.
 *
 * Several sources want a DIRECTORY — that is what `mv a b c <dir>` means in
 * a shell — and one wants a path, offered as its own name so the ordinary
 * case is a rename. The anchor is the first source's own folder: a fact,
 * never a directory invented for the occasion.
 *
 * The answer comes back absolute, resolved against the directory the
 * session stood in when it asked: while the question is open other commands
 * run, and a `cd` among them must not move where a relative answer lands.
 *
 * @param ask - The verb, its committing word, and the sources.
 * @returns The destination the operator gave, absolute, or '' when they abandoned it.
 */
export async function destination_ask(ask: DestinationAsk): Promise<string> {
  const { path_resolve } = await import('../utils.js');
  const { repl_questionPath } = await import('../../core/question.js');
  const first: string = ask.sources[0] ?? '';
  const resolved: string = await path_resolve(first);
  // Where the session stands now, before the question lets anything move it.
  const here: string = await path_resolve('.');
  const cut: number = resolved.lastIndexOf('/');
  const folder: string = cut <= 0 ? '/' : resolved.slice(0, cut);
  const name: string = resolved.slice(cut + 1);
  const many: boolean = ask.sources.length > 1 || ask.wantsDirectory === true;
  try {
    const answer: string = await repl_questionPath(
      many
        ? `Where should ${ask.sources.length === 1 ? name : `these ${ask.sources.length}`} go? `
        : `Where should ${name} go? `,
      {
        // Where to look: the folder the source is already in. Nothing is
        // OFFERED — the only name this verb could propose is the source's
        // own, and answering with it moves a file onto itself. A surface
        // that browses composes its own answer from where it lands.
        anchor: folder,
        wantsDirectory: many,
      },
      ask.commit,
    );
    const given: string = answer.trim();
    if (given === '') return '';
    if (given.startsWith('/') || given.startsWith('~')) return await path_resolve(given);
    return await path_resolve(`${here === '/' ? '' : here}/${given}`);
  } catch {
    // A refused or abandoned ask is not a failure to describe: the operator
    // was asked and chose not to say.
    return '';
  }
}

/**
 * The refusal a verb gives when its destination was never named.
 *
 * Returned rather than pushed on the error stack: the caller renders it
 * into the envelope, and a message reported twice reads as two failures.
 *
 * @param verb - The verb that asked.
 * @returns The message, for an error envelope.
 */
export function destination_missing(verb: string): string {
  return `${verb}: no destination given; nothing ${verb === 'cp' ? 'copied' : 'moved'}.`;
}

/**
 * Fixes operands to absolute paths before a question is asked, so the
 * answer acts on what the operator named and not on what those names mean
 * after another command moved the session. An operand that does not resolve
 * is kept as given; the verb reports it in its place.
 *
 * @param operands - The operands as typed.
 * @returns The operands, absolute where they resolve.
 */
export async function operands_fix(operands: string[]): Promise<string[]> {
  const { path_resolve } = await import('../utils.js');
  const fixed: string[] = [];
  for (const operand of operands) {
    try {
      fixed.push(await path_resolve(operand));
    } catch {
      fixed.push(operand);
    }
  }
  return fixed;
}

/**
 * The proof of what holds a target, a proof that threw taken as one that
 * failed (`EIO`, with its words): a target never proved is never a folder.
 *
 * @param dispatcher - The session's filesystem.
 * @param destStore - The target where the store keeps it.
 * @returns The proof, or why none was made.
 */
async function targetProof_take(dispatcher: VFSDispatcher, destStore: string): Promise<VfsOutcome<HolderProof>> {
  try {
    return await dispatcher.holder_prove(destStore);
  } catch (error: unknown) {
    return vfs_fail('EIO', `could not be proved a folder (${error instanceof Error ? error.message : String(error)})`);
  }
}

/**
 * Proves the folder several sources, or a target directory, go into: one
 * folder (or a mount point), on the proof of the mount that owns it. A
 * mount that does not take entries into a folder (`intoFolder_offered`), or
 * offers no proof, refuses the command as a whole, as does anything else
 * there: nothing, a file or a link, several holders, or a proof that failed.
 *
 * @param dispatcher - The session's filesystem.
 * @param verb - `cp` or `mv`, for the words.
 * @param destStore - The destination where the store keeps it.
 * @param destPath - The destination as the session names it, for the words.
 * @returns Null when it is one folder; else the refusal, naming it and why.
 *
 * @example
 * ```ts
 * const refused: string | null = await targetFolder_prove(dispatcher, 'mv', '/home/ada/c', '/home/ada/c');
 * ```
 */
export async function targetFolder_prove(dispatcher: VFSDispatcher, verb: 'cp' | 'mv', destStore: string, destPath: string): Promise<string | null> {
  const nothing: string = `nothing was ${verb === 'cp' ? 'copied' : 'moved'}`;
  if (!dispatcher.intoFolder_offered(destStore) || !dispatcher.holderProof_offered(destStore)) {
    return `${verb}: target '${destPath}': its mount does not take entries into a folder; ${nothing}`;
  }
  const proof: VfsOutcome<HolderProof> = await targetProof_take(dispatcher, destStore);
  if (proof.ok && proof.value.kind === 'held' && holderKind_isFolder(proof.value.holder)) return null;
  const why: string = !proof.ok ? proof.reason ?? errno_words(proof.errno)
    : proof.value.kind === 'absent' ? errno_words('ENOENT')
      : proof.value.kind === 'ambiguous' ? `${holders_say(proof.value.holders)} share it` : errno_words('ENOTDIR');
  return `${verb}: target '${destPath}': ${why}; ${nothing}`;
}
