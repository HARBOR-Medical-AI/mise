/**
 * @file A local file or folder walked for an upload, each file handed to the caller's store.
 *
 * The walk posts nothing itself: every file's content goes to the store the
 * caller gives, at the ChRIS path it lands at. A folder lands under the
 * destination by its own name, as `cp -r` puts it, and every file and
 * folder below it under its own name once: `study/series/scan.txt`
 * uploaded to `/dest` lands at `/dest/study/series/scan.txt`. Nothing is
 * placed anywhere but below the destination: a name that is empty, `.`,
 * `..` or holds a slash refuses what it names, so a folder is handed here
 * by its path resolved (salsa's `files_uploadPath` resolves it).
 *
 * Key components:
 * - LocalFileStore: stores one local file's content at its ChRIS path.
 * - localPath_upload: walk a local file or folder, handing each file to the store.
 *
 * Typical usage:
 * ```ts
 * const stored: boolean = await localPath_upload(provider, '/tmp/study', '/home/ada', store);
 * ```
 *
 * Dependencies: a local `IStorageProvider` and cumin's error stack, where a
 * failure's reason is left.
 *
 * @module
 */

import type { IStorageProvider } from "./io.js";
import { errorStack } from "../error/errorStack.js";

/**
 * Stores one local file's content at its ChRIS path, for {@link localPath_upload}.
 *
 * @example
 * ```ts
 * const store: LocalFileStore = async (content: Blob, target: string): Promise<boolean> => plan_store(target, content);
 * ```
 */
export type LocalFileStore = (content: Blob, target: string) => Promise<boolean>;

/**
 * A path one name further down, the folder's spelling kept as written (a
 * local `link/..` is not folded, so a child is read where its folder was
 * listed): a ChRIS path, or a local one.
 *
 * @param folder - The folder, as written.
 * @param name - The name in it, one entry (no slash, not `.` or `..`).
 * @returns The joined path, one slash between.
 */
function path_joinOne(folder: string, name: string): string {
  return folder.endsWith('/') ? folder + name : `${folder}/${name}`;
}

/**
 * Whether a name is one entry below a folder: not empty, not `.` or `..`,
 * and with no slash in it.
 *
 * @param name - The name.
 * @returns True when it lands below the folder it is joined to.
 */
function name_isBelow(name: string): boolean {
  return name.length > 0 && name !== "." && name !== ".." && !name.includes("/");
}

/**
 * Says a local entry whose name would land outside the destination.
 *
 * @param localPath - The local file or folder.
 * @param folder - The ChRIS folder it would land in.
 * @returns False, the walk's answer for it.
 */
function placeOutside_say(localPath: string, folder: string): false {
  errorStack.stack_push("error", `Not uploaded: ${localPath} has no name that lands below ${folder}`);
  return false;
}

/**
 * Says why a walk could not go on at a local path.
 *
 * @param localPath - The local file or folder.
 * @param error - What was thrown.
 * @returns False, the walk's answer for it.
 */
function walkFailure_say(localPath: string, error: unknown): false {
  errorStack.stack_push("error", `Recursive upload failed for ${localPath}: ${error instanceof Error ? error.message : String(error)}`);
  return false;
}

/**
 * Hands a local file or folder to the store, landing at exactly the ChRIS
 * path given: a file there, a folder's entries each under it by its own name.
 *
 * @param provider - The local storage.
 * @param localPath - The local file or folder.
 * @param target - The ChRIS path it lands at.
 * @param store - Stores one file's content at its ChRIS path.
 * @param folder - Whether it is a folder, when that is known already.
 * @returns True when every file was stored; false otherwise (stacked): one
 *   that failed does not stop its siblings.
 */
async function localTree_store(provider: IStorageProvider, localPath: string, target: string, store: LocalFileStore, folder?: boolean): Promise<boolean> {
  try {
    if (!(folder ?? await provider.isDirectory(localPath))) {
      const content: ArrayBuffer | null = await provider.readBinary(localPath);
      if (!content) {
        errorStack.stack_push("error", `Failed to read local file: ${localPath}`);
        return false;
      }
      return await store(new Blob([content]), target);
    }
    let stored: boolean = true;
    for (const entry of await provider.readdir(localPath)) {
      const child: string = path_joinOne(localPath, entry);
      if (!name_isBelow(entry)) stored = placeOutside_say(child, target);
      else if (!await localTree_store(provider, child, path_joinOne(target, entry), store)) stored = false;
    }
    return stored;
  } catch (error: unknown) {
    return walkFailure_say(localPath, error);
  }
}

/**
 * Walks a local file or folder for an upload, each file handed to the
 * caller's store (never posted here). A folder lands under the destination
 * by its own name (`cp -r`), a file at the destination path itself. A
 * folder with no name of its own below the destination (the root, or one
 * written `old/..` or `..`, not resolved) is refused and said: it is never
 * placed beside or above the destination.
 *
 * @param provider - The local storage.
 * @param localPath - The local file or folder, read as written.
 * @param remotePath - The ChRIS destination.
 * @param store - Stores one file's content at its ChRIS path; false (its reason stacked) when it did not.
 * @param folderName - The name a folder lands under, when the caller found
 *   it (its real path's last name); null when its contents land in the
 *   destination itself; left out, the last name of `localPath`.
 * @returns True when every file was stored; false otherwise, with the reasons on the error stack.
 *
 * @example
 * ```ts
 * const stored: boolean = await localPath_upload(provider, '/tmp/study', '/home/ada', store);
 * ```
 */
export async function localPath_upload(provider: IStorageProvider, localPath: string, remotePath: string, store: LocalFileStore, folderName?: string | null): Promise<boolean> {
  let folder: boolean;
  try {
    folder = await provider.isDirectory(localPath);
  } catch (error: unknown) {
    return walkFailure_say(localPath, error);
  }
  if (!folder) return localTree_store(provider, localPath, remotePath, store, false);
  if (folderName === null) return localTree_store(provider, localPath, remotePath, store, true);
  const name: string = folderName ?? provider.basename(localPath);
  if (!name_isBelow(name)) return placeOutside_say(localPath, remotePath);
  return localTree_store(provider, localPath, path_joinOne(remotePath, name), store, true);
}
