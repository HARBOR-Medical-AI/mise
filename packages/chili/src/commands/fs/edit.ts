/**
 * @file File edit-in-place: new content put at a path by salsa's proved replace.
 *
 * The content is staged beside the file, the old file set aside, the new one
 * moved onto the name, and only then the old one removed (salsa's
 * `file_write`), so the original survives every failure on the way: a store
 * that refuses, a removal it accepts and does not finish, a move whose reply
 * is lost. Nothing is deleted before the new content is at the name.
 *
 * @module
 */
import { errorStack } from '@fnndsc/cumin';
import { file_write } from '@fnndsc/salsa';

/**
 * Result of an edit operation.
 */
export interface EditResult {
  success: boolean;
  error?: string;
}

/**
 * Puts new content at a ChRIS file's path, keeping the original until the
 * new content is in place.
 *
 * @param chrisPath - The resolved ChRIS path of the file to replace.
 * @param content - The new content.
 * @returns EditResult indicating success, or failure with the reason (the
 *   original then still at the path, or at a path the reason names).
 *
 * @example
 * ```ts
 * const saved: EditResult = await file_replaceContent('/home/ada/notes.txt', 'second draft\n');
 * ```
 */
export async function file_replaceContent(chrisPath: string, content: string | Uint8Array): Promise<EditResult> {
  const mark: number = errorStack.checkpoint_mark();
  const bytes: Blob = new Blob([typeof content === 'string' ? content : Uint8Array.from(content)]);
  if (await file_write(chrisPath, bytes)) return { success: true };
  const said: string | undefined = errorStack.stack_pop()?.message.replace(/^\[[^\]]*\]\s*\|\s*/, '');
  errorStack.checkpoint_drain(mark);
  return { success: false, error: said ?? `Could not write ${chrisPath}` };
}
