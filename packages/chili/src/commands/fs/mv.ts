/**
 * @file Move command logic.
 *
 * Performs server-side moves (renames) for files and directories through
 * salsa's `files_move`, the one layer that proves a move's operands and
 * names it: into an existing folder, or a destination written with a
 * trailing slash, the entry keeps its name. Nothing here lists a folder,
 * decides what kind a path is, or joins a name.
 *
 * Key components:
 * - MvOptions: reserved for flags.
 * - files_mv: move one path to another.
 *
 * Typical usage:
 * ```ts
 * const moved: boolean = await files_mv('a.txt', 'archive/');
 * ```
 *
 * Dependencies: salsa's `files_move`, and the CLI's path resolution.
 *
 * @module
 */
import { files_move as salsa_files_move } from "@fnndsc/salsa";
import { path_resolveChrisFs } from "../../utils/cli.js";

/**
 * Options for the move (mv) operation.
 */
export interface MvOptions {
  // Reserved for future flags (e.g., force, interactive)
}

/**
 * Moves a file or directory: both paths handed to salsa as written, the
 * destination's trailing slash kept.
 *
 * @param src - Source path.
 * @param dest - Destination path.
 * @returns Promise<boolean> success; the reason for a failure is on the error stack.
 *
 * @example
 * ```ts
 * const moved: boolean = await files_mv('old.txt', 'new.txt');
 * ```
 */
export async function files_mv(src: string, dest: string): Promise<boolean> {
  const srcPath: string = await path_resolveChrisFs(src, { entry: true });
  const destPath: string = await path_resolveChrisFs(dest, { entry: !dest.endsWith("/") });
  const intoFolder: boolean = dest.endsWith("/") && !destPath.endsWith("/");
  return await salsa_files_move(srcPath, intoFolder ? `${destPath}/` : destPath);
}
