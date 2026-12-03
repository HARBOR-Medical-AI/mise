/**
 * @file ChRIS Feed Management
 *
 * This module provides classes for managing ChRIS feeds.
 * It includes the `ChRISFeedGroup` for collection operations and `ChRISFeed` for individual feed operations,
 * particularly creation from directories using the 'pl-dircopy' plugin.
 *
 * @module
 */

import {
  listData_get,
  itemData_get,
  resource_call,
  resource_invoke,
  DATA_CARRIER_SHAPE,
  type Client,
  type ListResource,
  type PluginInstance,
  type Feed,
  type CommentList,
  type Note,
  type Comment,
  shape_build,
  type Shape,
} from "../chrisapi/adapter.js";
import { chrisConnection } from "../connect/chrisConnection.js";
import type { HolderClient } from "../io/holderClient.js";
import {
  SimpleRecord,
  resourceFields_get,
} from "../resources/chrisResources.js";
import { ChRISResourceGroup } from "../resources/chrisResourceGroup.js";
import { ChRISPlugin } from "../plugins/chrisPlugins.js";
import { collectionPage_wrap, listPages_drain, type ListPage } from "../chrisapi/contract.js";
import {
  QueryHits,
  keyPairParams_apply,
  ChRISObjectParams,
} from "../utils/keypair.js";
import { errorStack } from "../error/errorStack.js";
import { procCache_get } from "../cache/procCache.js";
import { Result, Ok, Err } from "../utils/result.js";

/**
 * Group handler for ChRIS feeds.
 */
export class ChRISFeedGroup extends ChRISResourceGroup {
  constructor() {
    super("Feeds", "getFeeds");
  }
}

/** Minimal feed identity used by command specifier resolution. */
export interface FeedRecord {
  id: number;
  name: string;
  [key: string]: unknown;
}

/** A feed where it is told from others: its id is used as a number, its name compared and shown as text. */
const FEED_RECORD_SHAPE: Shape<FeedRecord> = shape_build<FeedRecord>('a feed')(['id', 'number'], ['name', 'string']);

/** A row of a feed's user permissions. */
interface UserPermissionRow {
  /** Who holds the permission; read through a conversion. */
  username?: string | null;
}

/** A row of a feed's user permissions: an object, the name read through a check of its own. */
const USER_PERMISSION_SHAPE: Shape<UserPermissionRow> = shape_build<UserPermissionRow>('a feed permission')(
  ['username', 'string?|null'],
);

/**
 * Class for managing individual ChRIS feeds.
 */
export class ChRISFeed {
  constructor() {
    // Client is fetched lazily
  }

  /**
   * Retrieves the ChRIS client instance asynchronously.
   * @returns A Promise resolving to the Client instance or null.
   */
  async client_get(): Promise<Client | null> {
    // Asked of the connection each time, never kept: the connection knows who is connected now, and whose
    // client a `sudo` scope is running under.
    return chrisConnection.client_get();
  }

  error_parse(error: unknown, activity?: string): null {
    if (error instanceof Error) {
      errorStack.stack_push("error", `Error ${activity}: ${error.message}`);
    } else {
      errorStack.stack_push("error", `An unknown error occurred while ${activity}`);
    }
    return null;
  }

  async feedDetail_getFromPluginInstance(
    pluginInstance: PluginInstance | null,
    detailSpec: string[]
  ): Promise<SimpleRecord | null> {
    if (!pluginInstance) {
      return null;
    }
    const feed: Feed | null = await pluginInstance.getFeed();
    if (!feed) {
      return null;
    }
    const feedDetail: SimpleRecord | null = resourceFields_get(
      feed,
      detailSpec
    );
    if (!feedDetail) {
      return null;
    }
    feedDetail.pluginInstance = pluginInstance;
    return feedDetail;
  }

  async createFromDirs(
    dirs: string,
    feedParams: ChRISObjectParams
  ): Promise<SimpleRecord | null> {
    const client: Client | null = await this.client_get();
    if (!client) {
      console.error(
        "Could not access ChRIS. Have you connected with the 'connect' command?"
      );
      return null;
    }
    let pluginInstance: PluginInstance;
    try {
      const chrisPlugin: ChRISPlugin = new ChRISPlugin();
      const pluginList: QueryHits | null = await chrisPlugin.pluginIDs_get(
        "pl-dircopy"
      );
      if (!pluginList) {
        errorStack.stack_push(
          "error",
          "pl-dircopy was not found! No feeds can be created."
        );
        return null;
      }
      const pluginID: number = pluginList.hits[0] as number;
      const { params, ...structuredParams } = feedParams;
      const createParams: Record<string, unknown> = keyPairParams_apply(
        { dir: dirs, ...structuredParams },
        typeof params === "string" ? params : undefined
      );
      pluginInstance = await client.createPluginInstance(
        pluginID,
        createParams as ChRISObjectParams & { previous_id: 0 }
      );
    } catch (error: unknown) {
      return this.error_parse(error, "creating feed");
    }
    return await this.feedDetail_getFromPluginInstance(pluginInstance, [
      "id",
      "name",
      "owner_username",
    ]);
  }
}

/**
 * Resolves a feed from a numeric ID, `feed_N` directory name, exact title, or
 * unambiguous title search.
 *
 * @param specifier - Feed ID, VFS directory name, title, or title fragment.
 * @returns The resolved feed identity, or Err when absent or ambiguous.
 */
export async function feed_resolve(specifier: string): Promise<Result<FeedRecord>> {
  const directMatch: RegExpMatchArray | null = specifier.match(/^(?:feed_)?(\d+)$/);
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'Not connected to ChRIS. Cannot resolve feed.');
    return Err();
  }

  try {
    if (directMatch) {
      const feedID: number = parseInt(directMatch[1], 10);
      const feed: Feed | null = await client.getFeed(feedID);
      const record: FeedRecord | null = itemData_get(feed, FEED_RECORD_SHAPE);
      if (record) return Ok(record);
      errorStack.stack_push('error', `Feed with ID ${feedID} not found.`);
      return Err();
    }

    const matches: FeedRecord[] = await listPages_drain(
      async (offset: number, limit: number): Promise<ListPage<FeedRecord>> => {
        const list: ListResource = await client.getFeeds({ name: specifier, limit, offset });
        return collectionPage_wrap(list, listData_get(list, FEED_RECORD_SHAPE));
      },
    );
    const exact: FeedRecord[] = matches.filter((feed: FeedRecord): boolean => feed.name === specifier);
    const candidates: FeedRecord[] = exact.length > 0 ? exact : matches;
    if (candidates.length === 1) return Ok(candidates[0]);
    if (candidates.length === 0) {
      errorStack.stack_push('error', `No feed matching '${specifier}'.`);
      return Err();
    }

    const choices: string = candidates
      .map((feed: FeedRecord): string => `${feed.id} (${feed.name})`)
      .join(', ');
    errorStack.stack_push(
      'error',
      `Ambiguous feed '${specifier}': ${choices}. Use an ID or full unique title.`,
    );
    return Err();
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `feed_resolve: ${msg}`);
    return Err();
  }
}

/**
 * Makes a feed public by feed ID.
 *
 * Retrieves the feed resource and calls its makePublic() method to change
 * the feed's visibility to public.
 *
 * @param feedId - The numeric ID of the feed to make public.
 * @returns A Result containing true on success, or an error.
 *
 * @example
 * ```typescript
 * const result = await feed_makePublic(123);
 * if (result.ok) {
 *   console.log("Feed is now public");
 * }
 * ```
 */
export async function feed_makePublic(feedId: number): Promise<Result<boolean>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push("error", "Not connected to ChRIS. Cannot make feed public.");
    return Err();
  }

  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push("error", `Feed with ID ${feedId} not found.`);
      return Err();
    }

    await feed.makePublic();
    return Ok(true);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to make feed ${feedId} public: ${msg}`);
    return Err();
  }
}

/**
 * Makes a feed private by feed ID.
 *
 * Retrieves the feed resource and calls its makeUnpublic() method to change
 * the feed's visibility to private (unpublish it).
 *
 * @param feedId - The numeric ID of the feed to make private.
 * @returns A Result containing true on success, or an error.
 *
 * @example
 * ```typescript
 * const result = await feed_makePrivate(123);
 * if (result.ok) {
 *   console.log("Feed is now private");
 * }
 * ```
 */
export async function feed_makePrivate(feedId: number): Promise<Result<boolean>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push("error", "Not connected to ChRIS. Cannot make feed private.");
    return Err();
  }

  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push("error", `Feed with ID ${feedId} not found.`);
      return Err();
    }

    await feed.makeUnpublic();
    return Ok(true);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to make feed ${feedId} private: ${msg}`);
    return Err();
  }
}

/**
 * Deletes a feed by feed ID.
 *
 * Retrieves the feed resource and calls its delete() method to permanently
 * remove the feed from ChRIS.
 *
 * @param feedId - The numeric ID of the feed to delete.
 * @returns A Result containing true on success, or an error.
 *
 * @example
 * ```typescript
 * const result = await feed_delete(123);
 * if (result.ok) {
 *   console.log("Feed deleted successfully");
 * }
 * ```
 */
/**
 * Grants another identity access to a feed.
 *
 * Sharing is a kernel capability, not a surface's private errand: a
 * capability that lives only in one caller's REST call is invisible to
 * every other surface and untested by this package's suite.
 *
 * @param feedId - The feed to share.
 * @param username - The identity to share it with.
 * @returns True when CUBE recorded the grant.
 */
export async function feed_share(feedId: number, username: string): Promise<Result<boolean>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push("error", "Not connected to ChRIS. Cannot share feed.");
    return Err();
  }

  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push("error", `Feed with ID ${feedId} not found.`);
      return Err();
    }
    // Through the licensed seam, not a cast at the call site: a boundary
    // the adapter owns is a boundary one file cannot quietly widen.
    await resource_invoke(feed, 'addUserPermission', username);
    return Ok(true);
  } catch (error: unknown) {
    const message: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to share feed ${feedId} with ${username}: ${message}`);
    return Err();
  }
}

/**
 * The usernames a page of feed permissions grants, in page order; a row
 * with an empty or absent username is left out.
 *
 * @param rows - A page of the feed's user permissions.
 * @returns The usernames.
 */
function permissionRows_name(rows: UserPermissionRow[]): string[] {
  const names: string[] = [];
  for (const row of rows) {
    const name: string = String(row.username ?? '');
    if (name !== '') names.push(name);
  }
  return names;
}

/**
 * Lists the identities a feed is shared with.
 *
 * @param feedId - The feed to inspect.
 * @returns The usernames granted access, owner excluded by CUBE.
 */
export async function feedShares_list(feedId: number): Promise<Result<string[]>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push("error", "Not connected to ChRIS. Cannot list feed shares.");
    return Err();
  }

  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push("error", `Feed with ID ${feedId} not found.`);
      return Err();
    }
    // Every grant, not the first hundred: `getfacl` answers "who holds this
    // feed", and a hundredth name is not a natural place for that answer to
    // stop (#401).
    const names: string[] = [];
    const pageSize: number = 100;
    for (let offset: number = 0; ; offset += pageSize) {
      const permissions = await resource_call(
        feed, DATA_CARRIER_SHAPE, 'getUserPermissions', { limit: pageSize, offset },
      );
      const rows: UserPermissionRow[] = listData_get(permissions, USER_PERMISSION_SHAPE);
      for (const name of permissionRows_name(rows)) names.push(name);
      if (rows.length < pageSize) break;
    }
    return Ok(names);
  } catch (error: unknown) {
    const message: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to list shares for feed ${feedId}: ${message}`);
    return Err();
  }
}

export async function feed_delete(feedId: number): Promise<Result<boolean>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push("error", "Not connected to ChRIS. Cannot delete feed.");
    return Err();
  }

  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push("error", `Feed with ID ${feedId} not found.`);
      return Err();
    }

    await feed.delete();
    // The session's own index forgets it at once: a roster read from the
    // cache must not go on listing a feed this session just removed (it did,
    // until a later sweep happened to notice, and a verb on that row then
    // met "feed not found").
    procCache_get().feed_remove(feedId);
    return Ok(true);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to delete feed ${feedId}: ${msg}`);
    return Err();
  }
}

/**
 * Retrieves a feed resource by feed ID.
 *
 * Returns the raw Feed object from chrisapi for advanced operations that
 * are not covered by the other cumin feed functions.
 *
 * @param feedId - The numeric ID of the feed to retrieve.
 * @returns A Result containing the Feed resource, or an error.
 *
 * @example
 * ```typescript
 * const result = await feed_get(123);
 * if (result.ok) {
 *   const feed: Feed = result.value;
 *   // Perform advanced operations with the feed
 * }
 * ```
 */
/**
 * Represents a feed's note (singleton per feed).
 */
export interface FeedNote {
  title: string;
  content: string;
}

/**
 * Represents a single feed comment.
 */
export interface FeedComment {
  id: number;
  title: string;
  content: string;
  owner_username: string;
}

/** A feed's note as CUBE answers it: either field may be missing or null, and is text when it is there. */
interface FeedNoteWire {
  /** The note's title. */
  title?: string | null;
  /** The note's body. */
  content?: string | null;
}

/** A feed note on the wire; a missing or null field is read as empty text by the reader. */
const FEED_NOTE_SHAPE: Shape<FeedNoteWire> = shape_build<FeedNoteWire>('a feed note')(['title', 'string?|null'], ['content', 'string?|null']);

/** A comment on a feed: its id is shown and its owner's name padded as text. */
const FEED_COMMENT_SHAPE: Shape<FeedComment> = shape_build<FeedComment>('a feed comment')(['id', 'number'], ['owner_username', 'string']);

/**
 * Fetches the note for a feed.
 *
 * @param feedId - Feed ID.
 * @returns Result containing the note's title and content.
 */
export async function feedNote_get(feedId: number): Promise<Result<FeedNote>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'Not connected to ChRIS.');
    return Err();
  }
  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push('error', `Feed ${feedId} not found.`);
      return Err();
    }
    const note: Note = await feed.getNote();
    const data: FeedNoteWire | null = itemData_get(note, FEED_NOTE_SHAPE);
    return Ok({ title: data?.title ?? '', content: data?.content ?? '' });
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `Failed to get note for feed ${feedId}: ${msg}`);
    return Err();
  }
}

/**
 * Updates the note for a feed. Given the binding the note was read under,
 * the feed and its note are looked up on that client, and the binding is
 * asked to be still the session's after the lookups, immediately before
 * the note is changed: a connection that changed refuses the update, and
 * nothing is asked.
 *
 * @param feedId - Feed ID.
 * @param data - Partial note data to update (title and/or content).
 * @param bound - The binding the note was read under; the session's client now when not given.
 * @returns Result containing true on success.
 */
export async function feedNote_update(
  feedId: number,
  data: { title?: string; content?: string },
  bound?: HolderClient,
): Promise<Result<boolean>> {
  const client: Client | null = bound?.client ?? await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'Not connected to ChRIS.');
    return Err();
  }
  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push('error', `Feed ${feedId} not found.`);
      return Err();
    }
    const note: Note = await feed.getNote();
    if (bound !== undefined && !await bound.current_is()) {
      errorStack.stack_push('error', `Did not save the note of feed ${String(feedId)}: the connection to CUBE changed after the note was read; nothing was asked`);
      return Err();
    }
    await note.put(data);
    return Ok(true);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `Failed to update note for feed ${feedId}: ${msg}`);
    return Err();
  }
}

/**
 * Lists all comments on a feed.
 *
 * @param feedId - Feed ID.
 * @returns Result containing array of comments.
 */
export async function feedComments_list(feedId: number): Promise<Result<FeedComment[]>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'Not connected to ChRIS.');
    return Err();
  }
  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push('error', `Feed ${feedId} not found.`);
      return Err();
    }
    const comments: FeedComment[] = await listPages_drain(
      async (offset: number, limit: number): Promise<ListPage<FeedComment>> => {
        const commentList: CommentList = await feed.getComments({ limit, offset });
        return collectionPage_wrap(commentList, listData_get(commentList, FEED_COMMENT_SHAPE));
      },
    );
    return Ok(comments);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `Failed to list comments for feed ${feedId}: ${msg}`);
    return Err();
  }
}

/**
 * Creates a new comment on a feed.
 *
 * @param feedId - Feed ID.
 * @param data - Comment title and content.
 * @returns Result containing the created comment.
 */
export async function feedComment_create(
  feedId: number,
  data: { title?: string; content?: string }
): Promise<Result<FeedComment>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'Not connected to ChRIS.');
    return Err();
  }
  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push('error', `Feed ${feedId} not found.`);
      return Err();
    }
    const commentList: CommentList = await feed.getComments({ limit: 1 });
    const created: CommentList = await commentList.post(data);
    const createdData: FeedComment | undefined = listData_get(created, FEED_COMMENT_SHAPE)[0];
    return Ok(createdData ?? { id: 0, title: data.title ?? '', content: data.content ?? '', owner_username: '' });
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `Failed to create comment on feed ${feedId}: ${msg}`);
    return Err();
  }
}

/**
 * Deletes a comment from a feed.
 *
 * @param feedId - Feed ID.
 * @param commentId - Comment ID to delete.
 * @returns Result containing true on success.
 */
export async function feedComment_delete(feedId: number, commentId: number): Promise<Result<boolean>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'Not connected to ChRIS.');
    return Err();
  }
  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push('error', `Feed ${feedId} not found.`);
      return Err();
    }
    const comment: Comment | null = await feed.getComment(commentId);
    if (!comment) {
      errorStack.stack_push('error', `Comment ${commentId} not found on feed ${feedId}.`);
      return Err();
    }
    await comment.delete();
    return Ok(true);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `Failed to delete comment ${commentId}: ${msg}`);
    return Err();
  }
}

/**
 * Updates a comment on a feed.
 *
 * @param feedId - Feed ID.
 * @param commentId - Comment ID to update.
 * @param data - Partial comment data to update.
 * @returns Result containing true on success.
 */
export async function feedComment_update(
  feedId: number,
  commentId: number,
  data: { title?: string; content?: string }
): Promise<Result<boolean>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'Not connected to ChRIS.');
    return Err();
  }
  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push('error', `Feed ${feedId} not found.`);
      return Err();
    }
    const comment: Comment | null = await feed.getComment(commentId);
    if (!comment) {
      errorStack.stack_push('error', `Comment ${commentId} not found on feed ${feedId}.`);
      return Err();
    }
    await comment.put(data);
    return Ok(true);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `Failed to update comment ${commentId}: ${msg}`);
    return Err();
  }
}

/**
 * Fetches a feed by its ID.
 *
 * @param feedId - The feed ID.
 * @returns Result wrapping the Feed, or Err on failure.
 */
export async function feed_get(feedId: number): Promise<Result<Feed>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push("error", "Not connected to ChRIS. Cannot retrieve feed.");
    return Err();
  }

  try {
    const feed: Feed | null = await client.getFeed(feedId);
    if (!feed) {
      errorStack.stack_push("error", `Feed with ID ${feedId} not found.`);
      return Err();
    }

    return Ok(feed);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to retrieve feed ${feedId}: ${msg}`);
    return Err();
  }
}
