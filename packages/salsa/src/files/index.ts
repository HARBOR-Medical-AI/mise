/**
 * @file File group resolution and content dispatch across file source types.
 *
 * @module
 */

import { vfsOutcome_convertToResult } from '@fnndsc/fond';
import * as path from 'path';
import {
  ChRISEmbeddedResourceGroup,
  objContext_create,
  chrisContext,
  Context,
  errorStack,
  chrisIO,
  ListOptions,
  FilteredResourceData,
  Result,
  Ok,
  Err,
  type HolderClient,
  type WholeWalk,
} from "@fnndsc/cumin";
import { ChrisPathNode } from "@fnndsc/cumin";
import { fileContent_getPipeline, fileContent_getPipelineBinary } from './pipeline_content';
import { fileContent_getRegular, fileContent_getRegularBinary, fileContent_getRegularStream } from './regular_content';
import { fileContent_getPACS, fileContent_getPACSBinary } from './pacs_content';
import type { RemovalOutcome } from './removal.js';
import { vfsDispatcher } from '../vfs/dispatcher.js';

export { files_listRecursive, files_listRecursiveChecked, listedRow_name, storePath_bare, type CheckedListing, type FsItem, type ListedRow, type RefusedRow } from './listing.js';
export { file_place, files_create, files_mkdir, files_touch, path_mkdir, path_mkdirTree, type PlaceOptions, type PlaceReceipt } from './create.js';
export { files_copy, files_copyRecursively, path_copy, sourceTree_walk, type SourceEntry, type SourceFolder } from './copy.js';
export { UploadPlan, uploadPlan_make, type UploadConfirm } from './upload.js';

/**
 * Determines whether a given ChRIS path refers to a directory.
 *
 * @param targetPath - The absolute ChRIS path to check.
 * @returns Promise resolving to true if the path is a directory, false otherwise.
 */
export async function files_path_isDirectory(targetPath: string): Promise<boolean> {
  const parent: string = path.posix.dirname(targetPath);
  const name: string = path.posix.basename(targetPath);
  const results: FilteredResourceData | null = await files_listAll({ limit: 1000, offset: 0 }, "dirs", parent);

  if (!results || !results.tableData) {
    return false;
  }

  return results.tableData.some((entry: { path?: string, fname?: string }) => {
    const candidate: string = entry.path || entry.fname || "";
    return candidate === targetPath || path.posix.basename(candidate) === name;
  });
}

/**
 * Uploads a local file or directory to ChRIS recursively.
 *
 * @param localPath - The local filesystem path.
 * @param remotePath - The ChRIS destination path.
 * @returns Promise<boolean> success.
 */
export async function files_uploadPath(localPath: string, remotePath: string): Promise<boolean> {
  return await chrisIO.uploadLocalPath(localPath, remotePath);
}

/** What holds a CUBE path: folders, files and links may each hold the same one. */
export type PathHolder = 'dir' | 'file' | 'link';

/**
 * Interface for file sharing options.
 */
export interface FileShareOptions {
  is_public?: boolean;
  // Define options for sharing files
  // e.g., userId: number, permission: 'read' | 'write'
  [key: string]: unknown;
}

/**
 * Creates a ChRISEmbeddedResourceGroup for a specific asset type (files, links, dirs).
 * This function encapsulates the logic from `FileController.handler_create`.
 *
 * @param assetName - The type of asset ('files', 'links', 'dirs').
 * @param path - Optional ChRIS path. Defaults to current folder context.
 * @returns A Promise resolving to a ChRISEmbeddedResourceGroup instance, or null on error.
 */
export async function files_getGroup(
  assetName: string,
  path?: string
): Promise<ChRISEmbeddedResourceGroup<ChrisPathNode> | null> {
  if (!path) {
    const fileContext: string | null = await chrisContext.current_get(
      Context.ChRISfolder
    );
    path = fileContext ? fileContext : "/";
  }

  // A projection path (/proc, /net/pacs, /etc, /usr/share, or an ancestor of
  // one) has no CUBE folder of files behind it: its provider lists it. Asking
  // cumin to build a folder context for it cannot succeed, and a path walk
  // that visits every ancestor — `cd` resolving a /proc job's links, a
  // listing probing parents — turns that failure into a wall of identical
  // errors. The group a projection would answer with is no group at all.
  if (vfsDispatcher.path_isVirtual(path)) {
    return null;
  }

  let chrisFileSystemGroup: ChRISEmbeddedResourceGroup<ChrisPathNode> | null = null;

  try {
    switch (assetName) {
      case "files":
        chrisFileSystemGroup = (await objContext_create(
          "ChRISFilesContext",
          `folder:${path}`
        )) as ChRISEmbeddedResourceGroup<ChrisPathNode>;
        break;
      case "links":
        chrisFileSystemGroup = (await objContext_create(
          "ChRISLinksContext",
          `folder:${path}`
        )) as ChRISEmbeddedResourceGroup<ChrisPathNode>;
        break;
      case "dirs":
        chrisFileSystemGroup = (await objContext_create(
          "ChRISDirsContext",
          `folder:${path}`
        )) as ChRISEmbeddedResourceGroup<ChrisPathNode>;
        break;
      default:
        errorStack.stack_push("error", `Unsupported asset type: ${assetName}`);
        return null;
    }

    if (!chrisFileSystemGroup) {
      errorStack.stack_push("error", `Failed to initialize ChRIS context for ${assetName} at ${path}`);
      return null;
    }
  } catch (error: unknown) {
    errorStack.stack_push("error", `Error creating ChRISEmbeddedResourceGroup for ${assetName}: ${error}`);
    return null;
  }

  return chrisFileSystemGroup;
}

/**
 * List files, links, or directories based on options.
 *
 * @param options - Search and pagination options.
 * @param assetName - The type of asset to list ('files', 'links', 'dirs').
 * @param path - Optional ChRIS path. Defaults to current folder context.
 * @returns A Promise resolving to FilteredResourceData or null.
 */
export async function files_list(options: ListOptions, assetName: string = "files", path?: string): Promise<FilteredResourceData | null> {
  const group: ChRISEmbeddedResourceGroup<ChrisPathNode> | null = await files_getGroup(assetName, path);
  if (!group) {
    return null;
  }
  return await group.asset.resources_listAndFilterByOptions(options);
}

/**
 * List *all* files, links, or directories by automatically handling pagination.
 *
 * @param options - Search options (limit and offset will be managed internally).
 * @param assetName - The type of asset to list ('files', 'links', 'dirs').
 * @param path - Optional ChRIS path. Defaults to current folder context.
 * @returns A Promise resolving to FilteredResourceData containing all matching assets, or null.
 */
export async function files_listAll(options: ListOptions, assetName: string = "files", path?: string): Promise<FilteredResourceData | null> {
  const outcome: ListingOutcome = await files_listOutcome(options, assetName, path);
  if (outcome.kind === "refused") throw outcome.error;
  return outcome.kind === "listing" ? outcome.data : null;
}

/**
 * What a listing attempt came back as.
 *
 * `files_listAll` answers `null` for three different things — an empty
 * folder, a folder that is not there, and a folder the server would not
 * describe — and nothing above it can behave correctly on one word that
 * means all three (#462). This says which.
 */
export type ListingOutcome =
  /** The folder answered, with these entries (possibly none of them). */
  | { kind: "listing"; data: FilteredResourceData }
  /** The folder answered and holds nothing of this kind. */
  | { kind: "empty" }
  /** No such folder, or no context to resolve one against. */
  | { kind: "missing" }
  /** The folder exists as far as anyone knows; the server would not say. */
  | { kind: "refused"; error: Error };

/**
 * Lists files, links or directories, saying which of the three answers it got.
 *
 * The typed complement to {@link files_listAll}: same walk, same options, but
 * an empty folder, a missing one and a refusal are told apart. A caller that
 * renders a listing must use this — "nothing here" and "I could not read it"
 * look identical to an operator otherwise, and only one of them is true.
 *
 * @param options - Search options (limit and offset are managed internally).
 * @param assetName - The type of asset to list ('files', 'links', 'dirs').
 * @param path - Optional ChRIS path. Defaults to current folder context.
 * @returns Which answer the folder gave.
 */
export async function files_listOutcome(
  options: ListOptions,
  assetName: string = "files",
  path?: string,
): Promise<ListingOutcome> {
  const group: ChRISEmbeddedResourceGroup<ChrisPathNode> | null = await files_getGroup(assetName, path);
  if (!group) {
    return { kind: "missing" };
  }
  try {
    const data: FilteredResourceData | null = await group.asset.resources_getAll(options);
    if (data === null || !data.tableData) return { kind: "empty" };
    return { kind: "listing", data };
  } catch (error: unknown) {
    return { kind: "refused", error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/**
 * Lists every file, link or directory of a folder, or says it could not.
 *
 * The strict counterpart of {@link files_listOutcome}, for an act that
 * destroys or overwrites on the strength of what a folder holds. That
 * listing is made for showing: a page it cannot read ends its walk with the
 * rows it has, and an answer that is no list at all reads as `empty`. Here
 * the whole collection is walked (cumin's `resources_getWhole`), and a page
 * that could not be fetched, is not a list, or carries no items is `refused`.
 *
 * @param assetName - The type of asset to list ('files', 'links', 'dirs').
 * @param path - The absolute ChRIS path of the folder.
 * @param walk - `hrefs`: keep each row's own address, as `href`.
 * @returns `listing` with every row (and `incomplete` when the server's
 *   count says rows are missing, even with none in hand), `empty` when the
 *   folder answered in full and holds none of this kind, `missing` when no
 *   listing could be made for the path, `refused` when the walk failed.
 *
 * @example
 * ```ts
 * const files: ListingOutcome = await files_listWhole('files', '/home/ada/uploads');
 * const proved: boolean = files.kind === 'listing' || files.kind === 'empty';
 * ```
 */
export async function files_listWhole(assetName: string, path: string, walk: WholeWalk = {}): Promise<ListingOutcome> {
  const group: ChRISEmbeddedResourceGroup<ChrisPathNode> | null = await files_getGroup(assetName, path);
  if (!group) {
    return { kind: "missing" };
  }
  try {
    const data: FilteredResourceData = await group.asset.resources_getWhole(undefined, walk);
    // A walk the server's own count calls short is never "empty": it is
    // answered as the listing it is, its `incomplete` there to be read.
    if (data.incomplete !== undefined) return { kind: "listing", data };
    return data.tableData.length === 0 ? { kind: "empty" } : { kind: "listing", data };
  } catch (error: unknown) {
    return { kind: "refused", error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/**
 * Get the list of available fields for files, links, or directories.
 *
 * @param assetName - The type of asset ('files', 'links', 'dirs').
 * @returns A Promise resolving to an array of field names or null.
 */
export async function fileFields_get(assetName: string = "files"): Promise<string[] | null> {
  const group: ChRISEmbeddedResourceGroup<ChrisPathNode> | null = await files_getGroup(assetName);
  if (!group) {
    return null;
  }
  const results = await group.asset.resourceFields_get();
  return results ? results.fields : null;
}

/**
 * Deletes a file, link, or directory by its ID, at CUBE's own address for
 * it, and waits to see it gone: done only once it answers that it is gone
 * (`holder_remove`). Nothing is listed to find it.
 *
 * @param id - The ID of the asset to delete.
 * @param assetName - The type of asset ('files', 'links', 'dirs').
 * @returns True when it was seen gone; false otherwise, with the reason on
 *   the error stack (a delete accepted and not seen done is false).
 *
 * @example
 * ```ts
 * const removed: boolean = await files_delete(41, 'files');
 * ```
 */
export async function files_delete(id: number, assetName: string = "files"): Promise<boolean> {
  const kind: PathHolder | undefined = ({ files: 'file', links: 'link', dirs: 'dir' } as const satisfies Record<string, PathHolder>)[assetName as 'files' | 'links' | 'dirs'];
  if (kind === undefined) {
    errorStack.stack_push("error", `Unsupported asset type: ${assetName}`);
    return false;
  }
  const bound: Result<HolderClient> = await chrisIO.holderClient_bind();
  if (!bound.ok) return false;
  const { holder_remove } = await import('./removal.js');
  const removed: RemovalOutcome = await holder_remove(bound.value, { kind, id, href: null }, `${assetName} ID ${String(id)}`);
  if (removed.kind === 'removed') return true;
  errorStack.stack_push("error", removed.kind === 'unconfirmed' ? removed.reason : removed.kind === 'refused' ? removed.reason ?? `Cannot remove ${assetName} ID ${String(id)}: ${removed.errno}` : `Cannot remove ${assetName} ID ${String(id)}`);
  return false;
}

/**
 * Creates a ChRISEmbeddedResourceGroup for a single file.
 * This function encapsulates the logic from `FileController.member_create`.
 *
 * @param path - The ChRIS path to the file.
 * @returns A Promise resolving to a ChRISEmbeddedResourceGroup instance, or null on error.
 */
export async function files_getSingle(
  path: string
): Promise<ChRISEmbeddedResourceGroup<ChrisPathNode> | null> {
  let chrisFilesGroup: ChRISEmbeddedResourceGroup<ChrisPathNode> | null = null;
  try {
    chrisFilesGroup = (await objContext_create(
      "ChRISFilesContext",
      `folder:${path}`
    )) as ChRISEmbeddedResourceGroup<ChrisPathNode>;

    if (!chrisFilesGroup) {
      errorStack.stack_push("error", `Failed to create ChRISFilesContext for path: ${path}`);
      return null;
    }
  } catch (error: unknown) {
    errorStack.stack_push("error", `Error creating ChRISFilesContext for path ${path}: ${error}`);
    return null;
  }
  return chrisFilesGroup;
}


/**
 * Answers that a file cannot be shared by its id from here.
 *
 * Sharing by file id is not offered: permissions are set through `setfacl`.
 * This says so, and shares nothing.
 *
 * @param fileId - The ID of the file asked about.
 * @param _options - The sharing options asked for; none is acted on.
 * @returns Always false, with the reason on the error stack.
 */
export async function files_share(fileId: number, _options: FileShareOptions): Promise<boolean> {
  errorStack.stack_push("error", `Sharing file ${fileId} by its id is not offered here: nothing was shared. Permissions are set with setfacl.`);
  return false;
}

/**
 * Retrieves the content of a file by its path.
 *
 * Router function that delegates to specialized handlers based on path type.
 *
 * @param filePath - The full ChRIS path to the file.
 * @returns A Result containing the content string or error.
 */
export async function fileContent_get(filePath: string): Promise<Result<string>> {
  const provider = vfsDispatcher.provider_get(filePath);
  if (provider && provider.prefix !== '') {
    return vfsOutcome_convertToResult(await vfsDispatcher.read(filePath), 'read', filePath);
  }
  if (filePath.startsWith('/PIPELINES/')) {
    return fileContent_getPipeline(filePath);
  }
  if (filePath.startsWith('/SERVICES/PACS/')) {
    return fileContent_getPACS(filePath);
  }
  return fileContent_getRegular(filePath);
}

/**
 * Retrieves the binary content of a file by its path.
 *
 * Router function that delegates to specialized handlers based on path type.
 * Returns raw Buffer instead of converting to UTF-8 string.
 *
 * @param filePath - The full ChRIS path to the file.
 * @returns A Result containing the content Buffer or error.
 */
export async function fileContent_getBinary(filePath: string): Promise<Result<Buffer>> {
  const provider = vfsDispatcher.provider_get(filePath);
  if (provider && provider.prefix !== '') {
    return vfsOutcome_convertToResult(await vfsDispatcher.readBinary(filePath), 'readBinary', filePath);
  }
  if (filePath.startsWith('/PIPELINES/')) {
    return fileContent_getPipelineBinary(filePath);
  }
  if (filePath.startsWith('/SERVICES/PACS/')) {
    return fileContent_getPACSBinary(filePath);
  }
  return fileContent_getRegularBinary(filePath);
}

/**
 * Retrieves the binary content of a file by its path as a stream/blob.
 *
 * Router function that delegates to specialized handlers based on path type.
 *
 * @param filePath - The full ChRIS path to the file.
 * @returns A Result containing the stream/blob and metadata or error.
 */
export async function fileContent_getBinaryStream(
  filePath: string
): Promise<Result<{ stream: unknown; size?: number; filename?: string }>> {
  const provider = vfsDispatcher.provider_get(filePath);
  if (provider && provider.prefix !== '') {
    const res: Result<Buffer> = vfsOutcome_convertToResult(await vfsDispatcher.readBinary(filePath), 'readBinary', filePath);
    return res.ok ? Ok({ stream: res.value, size: res.value.length }) : Err();
  }
  if (filePath.startsWith('/PIPELINES/')) {
    return fileContent_getPipelineBinary(filePath).then((res: Result<Buffer>) => {
      if (res.ok) {
        return Ok({ stream: res.value, size: res.value.length });
      }
      return Err();
    });
  }
  if (filePath.startsWith('/SERVICES/PACS/')) {
    return fileContent_getPACSBinary(filePath).then((res: Result<Buffer>) => {
      if (res.ok) {
        return Ok({ stream: res.value, size: res.value.length });
      }
      return Err();
    });
  }
  return fileContent_getRegularStream(filePath);
}
