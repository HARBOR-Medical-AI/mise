/**
 * @file A folder found at a path now, on one client, and its listings read whole by its id.
 *
 * The session keeps a memo of folder lookups by path, and a memo can be
 * stale: the folder a path named when it was filled may have been replaced
 * by another at that path since. A listing made for showing may use it; a
 * proof that an act will destroy or overwrite on may not. Here the folder
 * at a path is asked of CUBE now, on the client given (never through the
 * memo), and each of its three collections is then read by that id, at
 * CUBE's own address for it, every page, through cumin's whole walk.
 *
 * Key components:
 * - FolderAsset: which of a folder's three listings (`dirs`, `files`, `links`).
 * - FreshFolder: the folder found, and its listings read whole by its id.
 * - FolderOpening: found, missing (no folder at the path for this client), or refused.
 * - folder_openFresh: find the folder at a path now.
 * - folder_post: ask CUBE to make a folder (and its missing parents) at a path.
 *
 * Typical usage:
 * ```ts
 * const opened: FolderOpening = await folder_openFresh(client, '/home/ada');
 * if (opened.kind === 'found') rows = await opened.folder.listing_readWhole('files');
 * ```
 *
 * Dependencies: `./holderRequest.js` (CUBE's addresses and one request
 * there), the adapter's page wrapper, and cumin's resource walk
 * (`resources_getWhole`). Paths are absolute CUBE paths.
 *
 * @module
 */

import { cube_ask, folderListUrl_build, folderSearchUrl_build, itemFields_read, answerList_read, type CubeAnswer, type FolderList, type ListPage } from "./holderRequest.js";
import { listResource_wrap, type Client, type ListResource } from "../chrisapi/adapter.js";
import { errorStack } from "../error/errorStack.js";
import { ChRISResource, type FilteredResourceData, type ListOptions } from "../resources/chrisResources.js";
import { Err, Ok, type Result } from "../utils/result.js";

/** Which of a folder's three listings. */
export type FolderAsset = "dirs" | "files" | "links";

/** Each listing's collection below the folder's address, and its word. */
const ASSET_LISTS: Readonly<Record<FolderAsset, readonly [FolderList, string]>> = {
  dirs: ["children", "Directories"],
  files: ["files", "Files"],
  links: ["linkfiles", "Links"],
};

/** The rows a page asks for: the whole walk's own page size. */
const PAGE_ROWS: number = 100;

/** The status CUBE answers for a resource that is there. */
const HTTP_OK: number = 200;

/**
 * A folder found at a path now, and its listings read by its id.
 *
 * @example
 * ```ts
 * const data: FilteredResourceData = await folder.listing_readWhole('dirs');
 * ```
 */
export interface FreshFolder {
  /** The folder's id in CUBE. */
  readonly id: number;
  /**
   * One of its listings, every page, each row with its own address.
   *
   * @throws {Error} When a page could not be read, or is not a whole list (the walk's own words).
   */
  listing_readWhole(asset: FolderAsset): Promise<FilteredResourceData>;
}

/** One folder is at the path, found now. */
interface FolderFound {
  /** The opening's kind. */
  readonly kind: "found";
  /** The folder. */
  readonly folder: FreshFolder;
}

/** No folder is at the path that this client may see: a whole, empty answer. */
interface FolderMissing {
  /** The opening's kind. */
  readonly kind: "missing";
}

/** CUBE would not say which folder is at the path. */
interface FolderRefused {
  /** The opening's kind. */
  readonly kind: "refused";
  /** Why, in words. */
  readonly reason: string;
}

/**
 * The folder at a path, found now.
 *
 * @example
 * ```ts
 * const opened: FolderOpening = { kind: 'missing' };
 * ```
 */
export type FolderOpening = FolderFound | FolderMissing | FolderRefused;

/**
 * A path as CUBE spells a folder's, for comparing: no slash at either end.
 *
 * @param raw - The path.
 * @returns It, without its end slashes.
 */
function folderPath_bare(raw: string): string {
  return raw.replace(/^\/+|\/+$/g, "");
}

/**
 * One page of one of a folder's collections, asked at CUBE's own address
 * for it, held as the SDK holds a page.
 *
 * @param client - The client.
 * @param id - The folder's id.
 * @param asset - Which listing.
 * @param params - The page the walk asks for.
 * @returns The page.
 * @throws {Error} When no answer came, CUBE refused, or the answer is no collection.
 */
async function folderPage_get(client: Client, id: number, asset: FolderAsset, params: ListOptions): Promise<ListResource> {
  const [list, word]: readonly [FolderList, string] = ASSET_LISTS[asset];
  const url: string | null = folderListUrl_build(client, id, list, { limit: params.limit ?? PAGE_ROWS, offset: params.offset ?? 0 });
  const answer: CubeAnswer | null = url === null ? null : await cube_ask(client, url, "GET");
  if (url === null || answer === null) throw new Error(`${word}: CUBE could not be asked for folder ID ${String(id)}, or did not answer in time`);
  if (answer.status !== HTTP_OK) throw new Error(`${word}: CUBE answered ${String(answer.status)} for folder ID ${String(id)}`);
  const collection: unknown = answer.body !== null && typeof answer.body === "object" ? Reflect.get(answer.body, "collection") : null;
  if (collection === null || typeof collection !== "object") throw new Error(`${word}: CUBE's answer for folder ID ${String(id)} is not a list`);
  return listResource_wrap(url, client, collection);
}

/**
 * The folder found, its listings walked whole by its id on the client.
 *
 * @param client - The client.
 * @param id - The folder's id.
 * @returns The folder.
 */
function freshFolder_make(client: Client, id: number): FreshFolder {
  return {
    id,
    listing_readWhole: async (asset: FolderAsset): Promise<FilteredResourceData> => {
      const resource: ChRISResource = new ChRISResource();
      resource.binding_applyGet(null, async (params: ListOptions): Promise<ListResource> => folderPage_get(client, id, asset, params), ASSET_LISTS[asset][1]);
      return resource.resources_getWhole(undefined, { hrefs: true });
    },
  };
}

/**
 * The one folder a search's page names at a path: exactly one row, its id
 * a positive whole number, its path the one asked.
 *
 * @param page - The search's page.
 * @param folderPath - The path asked.
 * @returns The id, or the refusal's words.
 */
function searchRow_read(page: ListPage, folderPath: string): number | string {
  if (page.items.length !== 1) return `CUBE names ${String(page.items.length)} folders at ${folderPath}`;
  const fields: Record<string, unknown> | null = itemFields_read(page.items[0]);
  const id: unknown = fields?.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return `the folder CUBE names at ${folderPath} has no usable id`;
  const at: unknown = fields?.path;
  if (typeof at !== "string" || folderPath_bare(at) !== folderPath_bare(folderPath)) return `the folder CUBE names for ${folderPath} is at ${typeof at === "string" ? at : "no path"}`;
  return id;
}

/**
 * Finds the folder at a path now, on the client given: CUBE's search for
 * that path, asked at its own address, never the session's memo of
 * lookups. One folder at the path is found; a whole, empty answer is
 * missing (no folder there this client may see); anything else (no
 * answer, a refusal, a page not whole, several folders, a row of another
 * path or no usable id) is refused.
 *
 * @param client - The client.
 * @param folderPath - The folder's path.
 * @returns What was found.
 *
 * @example
 * ```ts
 * const opened: FolderOpening = await folder_openFresh(client, '/home/ada');
 * ```
 */
export async function folder_openFresh(client: Client, folderPath: string): Promise<FolderOpening> {
  const url: string | null = folderSearchUrl_build(client, folderPath);
  const answer: CubeAnswer | null = url === null ? null : await cube_ask(client, url, "GET");
  if (answer === null) return { kind: "refused", reason: `the folder at ${folderPath} could not be asked for, or CUBE did not answer in time` };
  if (answer.status !== HTTP_OK) return { kind: "refused", reason: `CUBE answered ${String(answer.status)} when asked for the folder at ${folderPath}` };
  const page: ListPage | null = answerList_read(answer.body);
  if (page === null) return { kind: "refused", reason: `CUBE's answer for the folder at ${folderPath} is not a list` };
  if (page.items.length === 0 && !page.more && (page.total === null || page.total === 0)) return { kind: "missing" };
  if (page.more || (page.total !== null && page.total !== page.items.length)) return { kind: "refused", reason: `CUBE's answer for the folder at ${folderPath} was not whole` };
  const found: number | string = searchRow_read(page, folderPath);
  return typeof found === "string" ? { kind: "refused", reason: found } : { kind: "found", folder: freshFolder_make(client, found) };
}

/** The status CUBE answers a request it read and refused for what it carried. */
const HTTP_BAD_REQUEST: number = 400;

/**
 * Whether a refused folder post says the folder is already there: a 400
 * whose `path` field's first message says so.
 *
 * @param error - What the post threw.
 * @returns True for CUBE's "already exists".
 */
function folderExists_detect(error: unknown): boolean {
  const response: unknown = error !== null && typeof error === "object" ? Reflect.get(error, "response") : undefined;
  if (response === null || typeof response !== "object" || Reflect.get(response, "status") !== HTTP_BAD_REQUEST) return false;
  const data: unknown = Reflect.get(response, "data");
  const said: unknown = data !== null && typeof data === "object" ? Reflect.get(data, "path") : undefined;
  const first: unknown = Array.isArray(said) ? said[0] : undefined;
  return typeof first === "string" && first.includes("already exists");
}

/**
 * Asks CUBE, on the client given, to make a folder at a path. CUBE makes
 * the folder's missing parents with it, and answers a folder already there
 * with a refusal that says so.
 *
 * @param client - The client.
 * @param folderPath - The folder's path.
 * @returns Ok(true) when CUBE made it, Ok(false) when CUBE says it is
 *   already there; Err otherwise (the reason stacked).
 *
 * @example
 * ```ts
 * const made: Result<boolean> = await folder_post(client, '/home/ada/new');
 * ```
 */
export async function folder_post(client: Client, folderPath: string): Promise<Result<boolean>> {
  try {
    const response: unknown = await (await client.getFileBrowserFolders()).post({ path: folderPath });
    if (response !== null && typeof response === "object" && Reflect.get(response, "data") !== undefined) return Ok(true);
    errorStack.stack_push("error", `Failed to create folder: ${folderPath}. No data in response.`);
    return Err<boolean>();
  } catch (error: unknown) {
    if (folderExists_detect(error)) {
      errorStack.stack_push("warning", `Folder '${folderPath}' already exists.`);
      return Ok(false);
    }
    const errorMessage: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Error creating folder '${folderPath}': ${errorMessage}`);
    return Err<boolean>();
  }
}
