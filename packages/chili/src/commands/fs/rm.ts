/**
 * @file Implements the core logic for the `rm` command in the ChRIS CLI.
 *
 * What a path holds is decided by salsa's removal, the one every removal
 * shares (`path_remove`): proved on whole listings of the parent, the holder
 * removed by its id or address, and confirmed gone. Nothing here reads a
 * listing, finds an id, or decides what kind a path is. Behind brasa's
 * `edit` and `config write`, and chili's own `rm`.
 *
 * Key components:
 * - RmOptions, RmResult: what `rm` is asked, and what it came to.
 * - files_rm: remove one path.
 *
 * Typical usage:
 * ```ts
 * const result: RmResult = await files_rm('/home/ada/old.txt', { force: true });
 * ```
 *
 * Dependencies: salsa's `path_remove`, and the CLI's path resolution.
 *
 * @module
 */
import { errno_words } from "@fnndsc/fond";
import { path_remove, type RemovalOutcome } from "@fnndsc/salsa";

import { chiliRun_fail } from "../../screen/output.js";
import { path_resolveChrisFs } from "../../utils/cli.js";

/**
 * Options for the remove (rm) operation.
 */
export interface RmOptions {
  recursive?: boolean;
  force?: boolean;
}

/**
 * Result of a remove (rm) operation.
 */
export interface RmResult {
  success: boolean;
  path: string;
  type: 'file' | 'dir' | 'link' | null;
  error?: string;
  /** CUBE accepted the removal, and it was not seen done: not counted as removed. */
  unconfirmed?: boolean;
}

/**
 * What a removal's outcome is, as `rm` reports it.
 *
 * @param removed - The outcome.
 * @param resolvedPath - The path removed.
 * @param options - `force` makes a proved absence a success.
 * @returns The result.
 */
function rmResult_derive(removed: RemovalOutcome, resolvedPath: string, options: RmOptions): RmResult {
  if (removed.kind === 'removed') return { success: true, path: resolvedPath, type: removed.holder.kind };
  if (removed.kind === 'absent') {
    // POSIX rm -f: an operand proved not there is not an error, which is
    // what makes "remove any leftover, then recreate" scripts idempotent.
    return options.force === true
      ? { success: true, path: resolvedPath, type: null }
      : { success: false, path: resolvedPath, type: null, error: `No such file or directory: ${resolvedPath}` };
  }
  if (removed.kind === 'unconfirmed') {
    return { success: false, path: resolvedPath, type: removed.holder.kind, error: removed.reason, unconfirmed: true };
  }
  const type: 'file' | 'dir' | 'link' | null = removed.holder?.kind ?? null;
  if (removed.errno === 'EISDIR') {
    return { success: false, path: resolvedPath, type, error: `Cannot remove directory '${resolvedPath}': is a directory (use -r for recursive delete)` };
  }
  return { success: false, path: resolvedPath, type, error: removed.reason ?? `Cannot remove '${resolvedPath}': ${errno_words(removed.errno)}` };
}

/**
 * Core logic for the 'rm' command: a file or a link, or with `recursive` a
 * folder and all it holds, on proof of which it is.
 *
 * @param targetPath - The path to delete.
 * @param options - Options including recursive and force flags.
 * @returns A Promise resolving to RmResult.
 *
 * @example
 * ```ts
 * const result: RmResult = await files_rm('scratch', { recursive: true });
 * ```
 */
export async function files_rm(targetPath: string, options: RmOptions = {}): Promise<RmResult> {
  try {
    const resolvedPath: string = await path_resolveChrisFs(targetPath, {});
    const removed: RemovalOutcome = await path_remove(resolvedPath, options.recursive === true ? 'any' : 'entry');
    return rmResult_derive(removed, resolvedPath, options);
  } catch (error: unknown) {
    const errorMsg: string = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      path: targetPath,
      type: null,
      error: errorMsg
    };
  }
}

/**
 * Ends the running command non-zero when a removal failed, or CUBE accepted
 * it and was not seen to finish it: what `chefs rm` exits with.
 *
 * @param result - What the removal came to.
 * @returns The result, as given.
 *
 * @example
 * ```ts
 * chiliLog(rm_render(rmResult_settle(await files_rm('scratch', { recursive: true }))));
 * ```
 */
export function rmResult_settle(result: RmResult): RmResult {
  if (!result.success || result.unconfirmed === true) chiliRun_fail();
  return result;
}
