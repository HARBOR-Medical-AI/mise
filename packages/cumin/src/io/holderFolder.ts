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
 * - folder_openById: a folder a whole listing named, read by its id.
 * - FolderPosted: what a folder post came to (made, there already, or there with its maker unknown).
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
 * A folder known by its id (a row of a whole listing gave it), its listings
 * read whole by that id on the client: never found again by a path.
 *
 * @param client - The client.
 * @param id - The folder's id.
 * @returns The folder.
 *
 * @example
 * ```ts
 * const rows: FilteredResourceData = await folder_openById(client, 70).listing_readWhole('files');
 * ```
 */
export function folder_openById(client: Client, id: number): FreshFolder {
  return freshFolder_make(client, id);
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

/** The first status of a server's error: an answer that does not say what was done. */
const HTTP_SERVER_ERROR: number = 500;

/**
 * What a folder post came to: `made` (CUBE's answer names that one folder),
 * `existed` (CUBE refused it as already there), or `present` (the post was
 * sent and its answer said nothing, and a folder is at the path now: who
 * made it, this post or another, is not known).
 *
 * @example
 * ```ts
 * const posted: FolderPosted = 'present';
 * ```
 */
export type FolderPosted = "made" | "existed" | "present";

/** The SDK's list of folders, which a new folder is posted to. */
type SdkFolders = Awaited<ReturnType<Client["getFileBrowserFolders"]>>;

/**
 * The response an SDK error carries, when CUBE answered.
 *
 * @param error - What the request threw.
 * @returns The response, or undefined when none came.
 */
function errorResponse_read(error: unknown): object | undefined {
  const response: unknown = error !== null && typeof error === "object" ? Reflect.get(error, "response") : undefined;
  return response !== null && typeof response === "object" ? response : undefined;
}

/**
 * Whether a refused folder post says the folder is already there: a 400
 * whose `path` field's first message says so.
 *
 * @param error - What the post threw.
 * @returns True for CUBE's "already exists".
 */
function folderExists_detect(error: unknown): boolean {
  const response: object | undefined = errorResponse_read(error);
  if (response === undefined || Reflect.get(response, "status") !== HTTP_BAD_REQUEST) return false;
  const data: unknown = Reflect.get(response, "data");
  const said: unknown = data !== null && typeof data === "object" ? Reflect.get(data, "path") : undefined;
  const first: unknown = Array.isArray(said) ? said[0] : undefined;
  return typeof first === "string" && first.includes("already exists");
}

/**
 * What a post that threw says of what was done: nothing known, for a
 * server's error (5xx) or a request sent with no reply; null for an answer
 * that refused it, and for an error raised before anything was sent (the
 * SDK's own error then carries a null request and a null response).
 *
 * @param error - What the post threw.
 * @returns `CUBE answered 503` or `CUBE gave no reply`; null for a refusal or nothing sent.
 */
function postUnknown_say(error: unknown): string | null {
  const response: object | undefined = errorResponse_read(error);
  if (response === undefined) {
    const request: unknown = error !== null && typeof error === "object" ? Reflect.get(error, "request") : undefined;
    return request !== undefined && request !== null ? "CUBE gave no reply" : null;
  }
  const status: unknown = Reflect.get(response, "status");
  return typeof status === "number" && status >= HTTP_SERVER_ERROR ? `CUBE answered ${String(status)}` : null;
}

/**
 * Whether the answer to a folder post names the folder made: exactly one
 * item, its id a positive whole number, its path the one asked.
 *
 * @param response - What the post resolved to.
 * @param folderPath - The path asked.
 * @returns True only for such an answer.
 */
function folderMade_read(response: unknown, folderPath: string): boolean {
  const data: unknown = response !== null && typeof response === "object" ? Reflect.get(response, "data") : undefined;
  if (!Array.isArray(data) || data.length !== 1) return false;
  const made: unknown = data[0];
  const id: unknown = made !== null && typeof made === "object" ? Reflect.get(made, "id") : undefined;
  const at: unknown = made !== null && typeof made === "object" ? Reflect.get(made, "path") : undefined;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 && typeof at === "string" && folderPath_bare(at) === folderPath_bare(folderPath);
}

/**
 * A folder post whose outcome is not known: settled by a fresh proof of
 * the path, on the same client. A folder there is `present`, never `made`:
 * its being there does not say this post made it. Anything else is an
 * error that says what was found.
 *
 * @param client - The client the post was made on.
 * @param folderPath - The folder's path.
 * @param said - What CUBE answered, in words.
 * @returns Ok('present') when a folder is there; Err otherwise (the reason stacked).
 */
async function folderPostUnknown_settle(client: Client, folderPath: string, said: string): Promise<Result<FolderPosted>> {
  const opened: FolderOpening = await folder_openFresh(client, folderPath);
  if (opened.kind === "found") return Ok<FolderPosted>("present");
  const found: string = opened.kind === "missing" ? "no folder is there now" : opened.reason;
  errorStack.stack_push("error", `The folder ${folderPath} was asked to be made and ${said}: ${found}`);
  return Err<FolderPosted>();
}

/**
 * Asks CUBE, on the client given, to make a folder at a path. CUBE makes
 * the folder's missing parents with it, and answers a folder already there
 * with a refusal that says so. The guard is asked after the folder list is
 * read and immediately before the post; false posts nothing. A post whose
 * outcome is not known (a server's error, or a request sent with no reply)
 * is settled by a fresh proof of the path on the same client; an error
 * raised before the request was sent is an error, and nothing is asked.
 *
 * @param client - The client.
 * @param folderPath - The folder's path.
 * @param stillCurrent - Whether the client is still the session's, asked immediately before the post.
 * @returns Ok('made') when CUBE's answer names exactly that one folder,
 *   Ok('existed') when CUBE says it is already there, Ok('present') when
 *   the answer said nothing and a folder is found there after; Err
 *   otherwise (the reason stacked).
 *
 * @example
 * ```ts
 * const made: Result<FolderPosted> = await folder_post(client, '/home/ada/new');
 * ```
 */
export async function folder_post(client: Client, folderPath: string, stillCurrent?: () => Promise<boolean>): Promise<Result<FolderPosted>> {
  let folders: SdkFolders;
  try {
    folders = await client.getFileBrowserFolders();
  } catch (error: unknown) {
    errorStack.stack_push("error", `Did not make the folder ${folderPath}: CUBE's list of folders could not be read (${error instanceof Error ? error.message : String(error)}); nothing was asked`);
    return Err<FolderPosted>();
  }
  if (stillCurrent !== undefined && !await stillCurrent()) {
    errorStack.stack_push("error", `Did not make the folder ${folderPath}: the connection to CUBE changed after the place was proved; nothing was asked`);
    return Err<FolderPosted>();
  }
  try {
    if (folderMade_read(await folders.post({ path: folderPath }), folderPath)) return Ok<FolderPosted>("made");
    errorStack.stack_push("error", `Failed to create folder: ${folderPath}. CUBE's answer does not name that one folder.`);
    return Err<FolderPosted>();
  } catch (error: unknown) {
    if (folderExists_detect(error)) {
      errorStack.stack_push("warning", `Folder '${folderPath}' already exists.`);
      return Ok<FolderPosted>("existed");
    }
    const unknown: string | null = postUnknown_say(error);
    if (unknown !== null) return folderPostUnknown_settle(client, folderPath, unknown);
    const errorMessage: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Error creating folder '${folderPath}': ${errorMessage}`);
    return Err<FolderPosted>();
  }
}
