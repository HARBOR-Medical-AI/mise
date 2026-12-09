/**
 * @file Why a shared feed's folder will not open: the feed is shared, its folder is not.
 *
 * CUBE grants a feed and the folder that holds its files by two separate
 * permissions. Sharing a feed normally grants both, but a share can hold
 * the first without the second: the feed then answers, its graph and its
 * nodes list, and every path under its folder looks absent, because CUBE's
 * folder search hides what it refuses. The refusal is only spoken by the
 * folder's own address, which answers 403. This module asks the two
 * questions that tell such a refusal from an absence.
 *
 * Key components:
 * - FeedShareRefusal: the feed shared, the folder it holds its files in refused.
 * - FeedPath: a feed and the identity whose feeds folder holds it.
 * - feedPath_read: the feed a path under someone's `feeds/feed_<id>` belongs to.
 * - feedFolder_refusal: whether CUBE refuses the folder of a feed it shows.
 *
 * Typical usage:
 * ```ts
 * const refused: FeedShareRefusal | null = await feedFolder_refusal(client, '/home/ada/feeds/feed_7/pl-dircopy_9/data');
 * if (refused !== null) say(feedShareRefusal_say(refused));
 * ```
 *
 * Dependencies: `./holderRequest.js` (one request to CUBE's own address)
 * and the adapter's API root. Asked only on a failure path: a listing that
 * found nothing pays two requests to learn why.
 *
 * @module
 */

import { cube_ask, itemFields_read, itemHref_matches, itemStatus_probe, type CubeAnswer } from "./holderRequest.js";
import { apiRoot_read, type Client } from "../chrisapi/adapter.js";

/** The status CUBE answers for an item the identity may not see. */
const HTTP_FORBIDDEN: number = 403;

/** The status CUBE answers for an item it gives. */
const HTTP_OK: number = 200;

/** A path under an identity's feeds: its owner and the feed's id. */
const FEED_PATH: RegExp = /^\/?home\/([^/]+)\/feeds\/feed_(\d+)(?:\/|$)/;

/** A folder's address on CUBE: its id is the last part. */
const FOLDER_HREF: RegExp = /\/filebrowser\/(\d+)\/$/;

/**
 * A feed CUBE shows this identity, whose folder it refuses.
 *
 * @example
 * ```ts
 * const refused: FeedShareRefusal = { feedId: 7, feedName: 'study', owner: 'ada', folderId: 70 };
 * ```
 */
export interface FeedShareRefusal {
  /** The feed's id. */
  readonly feedId: number;
  /** The feed's name, as its owner gave it. */
  readonly feedName: string;
  /** Who owns the feed. */
  readonly owner: string;
  /** The id of the folder CUBE refuses. */
  readonly folderId: number;
}

/**
 * The feed a path is under, and whose feeds folder holds it.
 *
 * @example
 * ```ts
 * const feed: FeedPath = { owner: 'ada', feedId: 7 };
 * ```
 */
export interface FeedPath {
  /** The identity whose feeds folder holds the feed. */
  readonly owner: string;
  /** The feed's id. */
  readonly feedId: number;
}

/**
 * The feed a path belongs to, when it is under an identity's `feeds/feed_<id>`.
 *
 * @param target - An absolute CUBE path.
 * @returns The feed's id and the identity whose feeds folder holds it, or null.
 *
 * @example
 * ```ts
 * feedPath_read('/home/ada/feeds/feed_7/pl-dircopy_9/data'); // { owner: 'ada', feedId: 7 }
 * ```
 */
export function feedPath_read(target: string): FeedPath | null {
  const match: RegExpMatchArray | null = target.match(FEED_PATH);
  const feedId: number = Number(match?.[2]);
  if (match === null || !Number.isSafeInteger(feedId) || feedId <= 0) return null;
  return { owner: match[1], feedId };
}

/**
 * The one item a collection+json answer carries.
 *
 * @param body - The answer's body.
 * @returns The item, or undefined when it carries none, or more than one.
 */
function answerOne_read(body: unknown): unknown {
  const collection: unknown = body !== null && typeof body === "object" ? Reflect.get(body, "collection") : undefined;
  const items: unknown = collection !== null && typeof collection === "object" ? Reflect.get(collection, "items") : undefined;
  return Array.isArray(items) && items.length === 1 ? items[0] : undefined;
}

/**
 * The address an item gives for a relation.
 *
 * @param item - The item, as a collection carries it.
 * @param rel - The relation (`folder`).
 * @returns The address, or null when the item gives none.
 */
function itemLink_read(item: unknown, rel: string): string | null {
  const links: unknown = item !== null && typeof item === "object" ? Reflect.get(item, "links") : undefined;
  if (!Array.isArray(links)) return null;
  const found: unknown = links.find((link: unknown): boolean => link !== null && typeof link === "object" && Reflect.get(link, "rel") === rel);
  const href: unknown = found !== null && typeof found === "object" ? Reflect.get(found, "href") : undefined;
  return typeof href === "string" ? href : null;
}

/**
 * The feed's own answer, when CUBE gives it to this identity.
 *
 * @param client - The client.
 * @param feedId - The feed's id.
 * @returns The answer, or null when the feed is not given (or no root, or no answer).
 */
async function feedAnswer_get(client: Client, feedId: number): Promise<CubeAnswer | null> {
  const root: URL | null = apiRoot_read(client);
  if (root === null) return null;
  const answer: CubeAnswer | null = await cube_ask(client, new URL(`${String(feedId)}/`, root).href, "GET");
  return answer !== null && answer.status === HTTP_OK ? answer : null;
}

/**
 * Whether CUBE shows this identity a feed and refuses it the folder the
 * feed keeps its files in. Two questions: the feed itself (shown, or this
 * is no share at all), then the folder at the address the feed names for
 * it, accepted only when it is CUBE's own address for a folder. Only a 403
 * there is a refusal; anything else (the folder given, gone, no answer) is
 * not this, and null.
 *
 * @param client - The client the listing failed on.
 * @param target - The path that would not list.
 * @returns The refusal, or null when the path is not under a feed or the feed's folder is not refused.
 *
 * @example
 * ```ts
 * const refused: FeedShareRefusal | null = await feedFolder_refusal(client, '/home/ada/feeds/feed_7/pl-dircopy_9/data');
 * ```
 */
export async function feedFolder_refusal(client: Client, target: string): Promise<FeedShareRefusal | null> {
  const feed: FeedPath | null = feedPath_read(target);
  if (feed === null) return null;
  const answer: CubeAnswer | null = await feedAnswer_get(client, feed.feedId);
  if (answer === null) return null;
  const item: unknown = answerOne_read(answer.body);
  const href: string | null = itemLink_read(item, "folder");
  const folderId: number = Number(href?.match(FOLDER_HREF)?.[1]);
  if (href === null || !Number.isSafeInteger(folderId) || !itemHref_matches(client, "dir", folderId, href)) return null;
  if ((await itemStatus_probe(client, "dir", folderId)) !== HTTP_FORBIDDEN) return null;
  const fields: Record<string, unknown> | null = itemFields_read(item);
  const owner: unknown = fields?.owner_username;
  const name: unknown = fields?.name;
  return { feedId: feed.feedId, feedName: typeof name === "string" ? name : "", owner: typeof owner === "string" ? owner : feed.owner, folderId };
}

/**
 * A refused share in the shell's words: POSIX's "Permission denied", then
 * what is shared and what is not, and who can mend it.
 *
 * @param refused - The refusal.
 * @returns The words.
 *
 * @example
 * ```ts
 * feedShareRefusal_say(refused); // 'Permission denied: feed_7 "study" is shared with you by ada, but CUBE refuses its folder (filebrowser 70); ada can share it again'
 * ```
 */
export function feedShareRefusal_say(refused: FeedShareRefusal): string {
  const named: string = refused.feedName === "" ? "" : ` "${refused.feedName}"`;
  return `Permission denied: feed_${String(refused.feedId)}${named} is shared with you by ${refused.owner}, but CUBE refuses its folder (filebrowser ${String(refused.folderId)}); ${refused.owner} can share it again`;
}
