/**
 * @file Acting on one thing CUBE holds at a path, by how it was proved, never by finding it again.
 *
 * A destructive act is decided on a whole listing of the parent, and the row
 * that listing gave is the thing acted on, by its id, at CUBE's own address
 * for that id (`./holderRequest.js`): a folder at `filebrowser/<id>/`, a
 * file at `userfiles/<id>/`, a link at `filebrowser/linkfiles/<id>/`, each
 * below the API root the client was made with. No address a listing or a
 * search gave is asked, a row whose address names anything else is refused
 * unasked, and no request follows a redirect. Nothing here lists a parent,
 * and nothing looks an id up in the last page of a collection.
 *
 * Whether an act is done is asked the same way, of the thing itself: its
 * own address answering 404. A search is never the evidence, since CUBE
 * filters what it finds by who may see it. A replacement at the same name
 * is a different thing, and is left alone. Whether a folder is empty is
 * asked of its own three collections, by its id, never of a path.
 *
 * An answer about an item is one item, of that id, at a usable path, or it
 * is no answer. A request that changes anything and gets no reply has been
 * asked and is not known: a delete says so (`unanswered`), and a move asks
 * where the item is before it says anything. A 502, 503 or 504 to such a
 * request leaves its outcome unknown, just as no reply does, and nothing is
 * asked again; the words then say what CUBE answered.
 *
 * All of it is done on one client (`HolderClient`, `./holderClient.js`):
 * the one the proof was made with, which is asked to be still the
 * session's immediately before each request that changes anything.
 *
 * Key components:
 * - ActGuard: the row's address, and the question asked before a change.
 * - folder_deleteById, folder_pathById, folder_moveById, folder_isEmptyById: a folder, by id.
 * - link_deleteById: a link, at CUBE's address for its id.
 * - file_deleteById, file_locate, file_moveById: a file, by id.
 * - holder_isGone: whether the thing a delete was asked of is gone.
 * - DeleteAnswer: what a delete came to: accepted, unanswered, or (a folder) absent.
 *
 * Typical usage:
 * ```ts
 * const asked: Result<DeleteAnswer> = await folder_deleteById(client, 7, { current_is: async () => true });
 * ```
 *
 * Dependencies: `./holderRequest.js` (CUBE's addresses and one request
 * there) and cumin's error stack, where a failure's reason is left.
 *
 * @module
 */

import {
  answerItem_read,
  answerList_read,
  answerRefusal_read,
  cube_ask,
  folderListUrl_build,
  itemHref_matches,
  itemHref_refusal,
  itemStatus_probe,
  itemUrl_build,
  refusalWords_read,
  type CubeAnswer,
  type FolderList,
  type ListPage,
  type StoreHolder,
} from "./holderRequest.js";
import type { Client } from "../chrisapi/adapter.js";
import { errorStack } from "../error/errorStack.js";
import { Err, Ok, type Result } from "../utils/result.js";

export { itemHref_matches, itemHref_refusal, itemStatus_probe, itemUrl_build, type StoreHolder, type StoreKind } from "./holderRequest.js";

/** The status CUBE answers for a resource that is not there. */
const HTTP_NOT_FOUND: number = 404;

/** The status CUBE answers for a resource that is there. */
const HTTP_OK: number = 200;

/** The status CUBE answers a request it read and refused for what it carried. */
const HTTP_BAD_REQUEST: number = 400;

/**
 * The statuses a gateway in front of CUBE, or CUBE itself, answers when the
 * request's own outcome did not come back (502, 503, 504). A change asked
 * of CUBE and answered so may have been done: it is followed as no reply
 * is, never taken for a refusal, and said as the status it was.
 */
const GATEWAY_SILENCES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * What an act is checked against before it is asked: the address the row
 * carried (refused unless it is CUBE's own), and whether the client is still
 * the session's, asked immediately before the request.
 *
 * @example
 * ```ts
 * const guard: ActGuard = { href: 'https://cube/api/v1/filebrowser/7/', current_is: async () => true };
 * ```
 */
export interface ActGuard {
  /** The address the item's row carried; null or absent when it carried none. */
  readonly href?: string | null;
  /** Whether the client is still the session's, so the act may be asked; false stops it, unasked. */
  readonly current_is?: () => Promise<boolean>;
}

/**
 * One request that changes an item: its method, and a PUT's fields.
 *
 * @example
 * ```ts
 * const asked: ActRequest = { method: 'PUT', template: { path: '/home/ada/new' } };
 * ```
 */
interface ActRequest {
  /** `PUT` or `DELETE`. */
  readonly method: "PUT" | "DELETE";
  /** A PUT's fields. */
  readonly template?: Readonly<Record<string, string>>;
}

/**
 * Where a folder is moved from and to.
 *
 * @example
 * ```ts
 * const places: FolderPlaces = { from: '/home/ada/old', to: '/home/ada/new' };
 * ```
 */
export interface FolderPlaces {
  /** The path it was proved at. */
  readonly from: string;
  /** Its new path. */
  readonly to: string;
}

/**
 * Whether an answer is CUBE accepting what was asked.
 *
 * @param answer - The answer, or none.
 * @returns True for a 2xx.
 */
function answer_accepts(answer: CubeAnswer | null): boolean {
  return answer !== null && answer.status >= 200 && answer.status < 300;
}

/**
 * Whether an answer to a change leaves what was done unknown: none came,
 * or a 502, 503 or 504 did.
 *
 * @param answer - The answer, or none.
 * @returns True when the change may or may not have been made.
 */
function answer_isUnknown(answer: CubeAnswer | null): boolean {
  return answer === null || GATEWAY_SILENCES.has(answer.status);
}

/**
 * What CUBE answered, in words.
 *
 * @param answer - The answer, or none.
 * @returns `CUBE answered 403: …`, or that it could not be asked.
 */
function answer_say(answer: CubeAnswer | null): string {
  if (answer === null) return "CUBE could not be asked, or did not answer in time";
  const words: string = refusalWords_read(answer.body);
  return words === "" ? `CUBE answered ${String(answer.status)}` : `CUBE answered ${String(answer.status)}: ${words}`;
}

/**
 * What a delete CUBE was asked came to: `accepted` (a 2xx), `unanswered`
 * (asked, and no reply came: it may have been done), or, for a folder,
 * `absent` (CUBE has no folder of that id). A definite refusal is Err.
 *
 * @example
 * ```ts
 * const said: DeleteAnswer = 'unanswered';
 * ```
 */
export type DeleteAnswer = "accepted" | "unanswered" | "absent";

/**
 * A store path with a leading slash, as a proof spells it: every step a
 * name, none empty, `.` or `..`.
 *
 * @param raw - The path as CUBE sent it.
 * @returns The path, or null when CUBE sent none usable.
 */
function storePath_spell(raw: unknown): string | null {
  if (typeof raw !== "string" || raw === "") return null;
  const spelled: string = raw.startsWith("/") ? raw : `/${raw}`;
  const steps: string[] = spelled.slice(1).split("/");
  return steps.every((step: string): boolean => step !== "" && step !== "." && step !== "..") ? spelled : null;
}

/**
 * What a delete's answer comes to.
 *
 * @param asked - The request, as {@link act_request} answered it.
 * @param failed - The words a refusal opens with.
 * @param notFound - What a 404 is: null for `absent`, else the refusal's words (the generic ones when not given).
 * @returns The delete's answer; Err for a definite refusal, or when nothing was asked (the reason stacked).
 */
function delete_settle(asked: Result<CubeAnswer | null>, failed: string, notFound?: string | null): Result<DeleteAnswer> {
  if (!asked.ok) return Err<DeleteAnswer>();
  const answer: CubeAnswer | null = asked.value;
  if (answer === null || answer_isUnknown(answer)) return Ok("unanswered");
  if (answer_accepts(answer)) return Ok("accepted");
  const missing: boolean = answer.status === HTTP_NOT_FOUND;
  if (missing && notFound === null) return Ok("absent");
  errorStack.stack_push("error", missing && typeof notFound === "string" ? notFound : `${failed}: ${answer_say(answer)}`);
  return Err<DeleteAnswer>();
}

/**
 * One request that changes an item, asked only when the item's row named
 * CUBE's own address for it and, immediately before, the client is still
 * the session's.
 *
 * @param client - The client.
 * @param holder - The item.
 * @param act - The act, for the words (`delete`, `move`).
 * @param guard - The row's address and the question before the request.
 * @param asked - The method, and a PUT's fields.
 * @returns What CUBE answered (null when no answer came; a 502, 503 or 504
 *   is returned as it came, and leaves what was done unknown,
 *   {@link answer_isUnknown}); Err when nothing was asked (the reason stacked).
 */
async function act_request(client: Client, holder: StoreHolder, act: string, guard: ActGuard, asked: ActRequest): Promise<Result<CubeAnswer | null>> {
  const refusal: string | null = itemHref_refusal(client, holder, act);
  const url: string | null = itemUrl_build(client, holder.kind, holder.id);
  if (refusal !== null || url === null) {
    errorStack.stack_push("error", refusal ?? `Did not ${act} item ID ${String(holder.id)}: nothing was asked`);
    return Err<CubeAnswer | null>();
  }
  if (guard.current_is !== undefined && !await guard.current_is()) {
    errorStack.stack_push("error", `Did not ${act} ${holder.kind === "dir" ? "folder" : holder.kind} ID ${String(holder.id)}: the connection to CUBE changed after it was proved; nothing was asked`);
    return Err<CubeAnswer | null>();
  }
  return Ok(await cube_ask(client, url, asked.method, asked.template === undefined ? {} : { template: asked.template }));
}

/**
 * Asks CUBE to delete a folder, named by its id. CUBE accepts the request
 * (202) and removes the folder after; whether it is gone is a later
 * question ({@link holder_isGone}).
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @param guard - Its row's address, and the question asked before the request.
 * @returns `accepted`, `unanswered` (asked, no reply), or `absent` (CUBE has
 *   no folder of that id); Err when CUBE refused or nothing was asked (the
 *   reason stacked).
 *
 * @example
 * ```ts
 * const asked: Result<DeleteAnswer> = await folder_deleteById(client, 7);
 * ```
 */
export async function folder_deleteById(client: Client, id: number, guard: ActGuard = {}): Promise<Result<DeleteAnswer>> {
  const asked: Result<CubeAnswer | null> = await act_request(client, { kind: "dir", id, href: guard.href ?? null }, "delete", guard, { method: "DELETE" });
  return delete_settle(asked, `Failed to delete folder ID ${String(id)}`, null);
}

/** What an item's own address answered, and the path it names there. */
interface PlaceAnswer {
  /** The answer; null when none came. */
  readonly answer: CubeAnswer | null;
  /** The path its answer names, for an answer about that id; null otherwise. */
  readonly at: string | null;
}

/**
 * Where an item is now, asked at its own address: the path field its
 * answer names, for an answer that is one item, its id that id as a
 * number, its path usable. Any other answer names no place.
 *
 * @param client - The connected client.
 * @param kind - A folder (its `path`) or a file (its `fname`).
 * @param id - Its id.
 * @returns The answer, and the path it names.
 */
async function itemPlace_ask(client: Client, kind: "dir" | "file", id: number): Promise<PlaceAnswer> {
  const url: string | null = itemUrl_build(client, kind, id);
  const answer: CubeAnswer | null = url === null ? null : await cube_ask(client, url, "GET");
  const fields: Record<string, unknown> | null = answer?.status === HTTP_OK ? answerItem_read(answer.body) : null;
  if (fields === null || fields.id !== id) return { answer, at: null };
  return { answer, at: storePath_spell(kind === "dir" ? fields.path : fields.fname) };
}

/**
 * Where a folder, named by its id, is now, asked at its own address.
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @returns Its path with a leading slash; null when no folder has the id;
 *   Err when CUBE could not be asked or named no path (the reason stacked).
 *
 * @example
 * ```ts
 * const at: Result<string | null> = await folder_pathById(client, 7);
 * ```
 */
export async function folder_pathById(client: Client, id: number): Promise<Result<string | null>> {
  const place: PlaceAnswer = await itemPlace_ask(client, "dir", id);
  if (place.answer?.status === HTTP_NOT_FOUND) return Ok(null);
  if (place.at !== null) return Ok(place.at);
  errorStack.stack_push("error", place.answer?.status === HTTP_OK ? `Could not learn where folder ID ${String(id)} is: CUBE's answer is not that one folder at a usable path` : `Could not learn where folder ID ${String(id)} is: ${answer_say(place.answer)}`);
  return Err<string | null>();
}

/**
 * Moves (renames) a folder, named by its id, from the path it was proved
 * at: the folder the id names now is asked where it is, and moved only
 * when that is still the proved path.
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @param places - The path it was proved at, and its new path.
 * @param guard - Its row's address, and the question asked before the request.
 * @returns Ok(true) when CUBE accepted the move (or gave no reply, and the
 *   folder is then seen at the new path), Ok(false) when no folder has that
 *   id (nothing was asked), Err when it is no longer at the proved path,
 *   CUBE refused, or a move with no reply is not seen done (what was found
 *   stacked).
 *
 * @example
 * ```ts
 * const moved: Result<boolean> = await folder_moveById(client, 7, { from: '/home/ada/old', to: '/home/ada/archive' });
 * ```
 */
export async function folder_moveById(client: Client, id: number, places: FolderPlaces, guard: ActGuard = {}): Promise<Result<boolean>> {
  const at: Result<string | null> = await folder_pathById(client, id);
  if (!at.ok) return Err<boolean>();
  if (at.value === null) return Ok(false);
  if (at.value !== places.from) {
    errorStack.stack_push("error", `Did not move folder ID ${String(id)}: it was proved at ${places.from}, and CUBE says it is at ${at.value}`);
    return Err<boolean>();
  }
  const asked: Result<CubeAnswer | null> = await act_request(client, { kind: "dir", id, href: guard.href ?? null }, "move", guard, { method: "PUT", template: { path: places.to } });
  if (!asked.ok) return Err<boolean>();
  if (answer_isUnknown(asked.value)) return moveUnanswered_settle(client, "dir", id, places.to, asked.value);
  if (answer_accepts(asked.value)) return Ok(true);
  errorStack.stack_push("error", `Failed to move folder ID ${String(id)} to ${places.to}: ${answer_say(asked.value)}`);
  return Err<boolean>();
}

/**
 * Asks CUBE to delete a link file, at CUBE's own address for its id. A row
 * whose `href` names any other address is refused, and nothing is asked.
 *
 * @param client - The connected client.
 * @param id - The link's id.
 * @param guard - Its row's address (checked, never asked), and the question asked before the request.
 * @returns `accepted`, or `unanswered` (asked, no reply); Err when CUBE
 *   refused or nothing was asked (the reason stacked).
 *
 * @example
 * ```ts
 * const asked: Result<DeleteAnswer> = await link_deleteById(client, 5, { href: 'https://cube/api/v1/filebrowser/linkfiles/5/' });
 * ```
 */
export async function link_deleteById(client: Client, id: number, guard: ActGuard = {}): Promise<Result<DeleteAnswer>> {
  const asked: Result<CubeAnswer | null> = await act_request(client, { kind: "link", id, href: guard.href ?? null }, "delete", guard, { method: "DELETE" });
  return delete_settle(asked, `Failed to delete link ID ${String(id)}`);
}

/**
 * Deletes one file by its id, at CUBE's own address for it, without
 * listing anything.
 *
 * @param client - The connected client.
 * @param id - The file's id.
 * @param guard - Its row's address, and the question asked before the request.
 * @returns `accepted`, or `unanswered` (asked, no reply); Err when no file
 *   has the id, CUBE refused, or nothing was asked (the reason stacked).
 *
 * @example
 * ```ts
 * const asked: Result<DeleteAnswer> = await file_deleteById(client, 41);
 * ```
 */
export async function file_deleteById(client: Client, id: number, guard: ActGuard = {}): Promise<Result<DeleteAnswer>> {
  const asked: Result<CubeAnswer | null> = await act_request(client, { kind: "file", id, href: guard.href ?? null }, "delete", guard, { method: "DELETE" });
  return delete_settle(asked, `Failed to delete file ID ${String(id)}`, `File not found with ID ${String(id)}`);
}

/**
 * Where a file is now, asked of CUBE at the file's own address.
 *
 * @param client - The connected client.
 * @param id - The file's id.
 * @returns The file's path with a leading slash; null when CUBE says the
 *   file is not there (404); Err when CUBE could not be asked or would not
 *   say, which is neither (the reason stacked).
 *
 * @example
 * ```ts
 * const where: Result<string | null> = await file_locate(client, 41);
 * ```
 */
export async function file_locate(client: Client, id: number): Promise<Result<string | null>> {
  const place: PlaceAnswer = await itemPlace_ask(client, "file", id);
  if (place.answer?.status === HTTP_NOT_FOUND) return Ok(null);
  if (place.at !== null) return Ok(place.at);
  const status: number | undefined = place.answer?.status;
  const why: string = status === HTTP_OK ? ": CUBE's answer is not that one file at a usable path" : status === undefined ? "" : ` (HTTP ${String(status)})`;
  errorStack.stack_push("error", `Could not learn where file ID ${String(id)} is${why}`);
  return Err<string | null>();
}

/** The rename field current CUBEs read. */
const CURRENT_RENAME_FIELD: string = "upload_path";

/** The older rename field, which a CUBE that wants it names as missing. */
const LEGACY_RENAME_FIELD: string = "path";

/**
 * What a CUBE that reads the older field says when a rename did not carry
 * it. CUBE's serializers raise this, under `non_field_errors`, when an
 * update names neither `public` nor the rename field they read: "At least
 * one of the fields 'public' or 'path' must be provided."
 */
const LEGACY_FIELD_MISSING: RegExp = /At least one of the fields 'public' or 'path' must be provided/;

/**
 * What CUBE's serializers say of a field they require and did not get: the
 * whole message, since CUBE writes path names into its other refusals and
 * a folder may be called `required`.
 */
const FIELD_REQUIRED: string = "This field is required.";

/**
 * The messages a refusal carries under one key.
 *
 * @param said - What the refusal says.
 * @param key - The key.
 * @returns Its messages as text; none when the key is absent.
 */
function refusalMessages_read(said: object, key: string): string[] {
  const under: unknown = Reflect.get(said, key);
  if (under === undefined || under === null) return [];
  return (Array.isArray(under) ? under : [under]).map((one: unknown): string => String(one));
}

/**
 * Whether a rename was refused because CUBE does not read the field it was
 * spelt with.
 *
 * Only then is the other spelling worth a request: CUBE read this one and
 * did nothing with it. Two answers are that evidence and nothing else is:
 * CUBE's own sentence that neither `public` nor `path` was provided, or
 * the field `path` reported as required. A 400 about the value of either
 * field (a name that is not valid, a destination that is held) is CUBE
 * knowing the field and refusing the move; it would refuse it again.
 *
 * @param answer - What CUBE answered the first request, or none.
 * @returns True for an HTTP 400 that says the older field was not sent.
 */
function fieldRefusal_detect(answer: CubeAnswer | null): boolean {
  if (answer?.status !== HTTP_BAD_REQUEST) return false;
  const said: unknown = answerRefusal_read(answer.body);
  if (typeof said === "string") return LEGACY_FIELD_MISSING.test(said);
  if (said === null || typeof said !== "object") return false;
  if (refusalMessages_read(said, "non_field_errors").some((one: string): boolean => LEGACY_FIELD_MISSING.test(one))) return true;
  return refusalMessages_read(said, LEGACY_RENAME_FIELD).some((one: string): boolean => one.trim() === FIELD_REQUIRED);
}

/**
 * Moves (renames) a file by its id, at CUBE's own address for it.
 *
 * The rename field drifted across CUBE versions: newer servers take
 * `upload_path`, older ones `path` (chrisapi types neither). The current
 * name is tried first. The older one is tried only when CUBE answered the
 * first request and refused it as a field it does not read: a request whose
 * reply was lost may have moved the file, and one refused for another
 * reason will be refused again, so a second write then would be a move
 * nobody checked. A request with no reply is asked where the file is, and
 * that is the answer. Before the second request the caller's recheck is
 * asked, and then, immediately before it, the guard's question.
 *
 * @param client - The connected client.
 * @param id - The file's id.
 * @param destPath - The target path including filename.
 * @param recheck - Asked before the second spelling is tried, when given:
 *   whether the move may still be made. False stops the move.
 * @param guard - Its row's address, and the question asked before each request.
 * @returns Ok(true) when CUBE accepted the move, or gave no reply and the
 *   file is then seen at `destPath`; Err otherwise, which does not say the
 *   file stayed where it was.
 *
 * @example
 * ```ts
 * const moved: Result<boolean> = await file_moveById(client, 41, '/home/ada/b.txt');
 * ```
 */
export async function file_moveById(client: Client, id: number, destPath: string, recheck?: () => Promise<boolean>, guard: ActGuard = {}): Promise<Result<boolean>> {
  const holder: StoreHolder = { kind: "file", id, href: guard.href ?? null };
  const first: Result<CubeAnswer | null> = await act_request(client, holder, "move", guard, { method: "PUT", template: { [CURRENT_RENAME_FIELD]: destPath } });
  if (!first.ok) return Err<boolean>();
  let last: CubeAnswer | null = first.value;
  if (fieldRefusal_detect(first.value)) {
    if (recheck !== undefined && !await recheck()) {
      errorStack.stack_push("error", `Did not move file ID ${String(id)} to ${destPath}: the place could not be shown free a second time`);
      return Err<boolean>();
    }
    const second: Result<CubeAnswer | null> = await act_request(client, holder, "move", guard, { method: "PUT", template: { [LEGACY_RENAME_FIELD]: destPath } });
    if (!second.ok) return Err<boolean>();
    last = second.value;
  }
  if (answer_isUnknown(last)) return moveUnanswered_settle(client, "file", id, destPath, last);
  if (answer_accepts(last)) return Ok(true);
  errorStack.stack_push("error", `Failed to move file ID ${String(id)} to ${destPath}: ${answer_say(last)}`);
  return Err<boolean>();
}

/**
 * A move that was asked and got no reply, or a 502, 503 or 504: it may have
 * happened, so the item is asked where it is, and that is the answer.
 *
 * @param client - The connected client.
 * @param kind - A folder or a file.
 * @param id - Its id.
 * @param to - Where it was to go.
 * @param answer - What CUBE answered the move, when anything came.
 * @returns Ok(true) when it is seen there; Err otherwise, naming what CUBE answered and what was found.
 */
async function moveUnanswered_settle(client: Client, kind: "dir" | "file", id: number, to: string, answer: CubeAnswer | null): Promise<Result<boolean>> {
  const word: string = kind === "dir" ? "folder" : "file";
  const at: Result<string | null> = kind === "dir" ? await folder_pathById(client, id) : await file_locate(client, id);
  if (at.ok && at.value === to) return Ok(true);
  const found: string = !at.ok ? "where it is now could not be learned" : at.value === null ? `CUBE has no ${word} of that id now` : `CUBE says it is at ${at.value}`;
  const said: string = answer === null ? "CUBE gave no reply" : `CUBE answered ${String(answer.status)}`;
  errorStack.stack_push("error", `The move of ${word} ID ${String(id)} to ${to} was asked and ${said}: ${found}`);
  return Err<boolean>();
}

/**
 * What an item's status says of it.
 *
 * @param status - The status.
 * @returns Ok(true) on 404, Ok(false) on 200, Err on anything else.
 */
function status_settle(status: number | null): Result<boolean> {
  if (status === HTTP_NOT_FOUND) return Ok(true);
  return status === HTTP_OK ? Ok(false) : Err<boolean>();
}

/**
 * Whether the thing a delete was asked of is gone, asked of that thing
 * alone: CUBE's own address for its id answering 404 is gone, 200 is
 * there. A refusal, any other status, or no answer says neither; a search
 * is never asked, since CUBE filters what it finds by who may see it. A
 * thing whose row's address is not CUBE's is not asked.
 *
 * @param client - The connected client.
 * @param holder - The thing deleted, as its proof named it.
 * @param signal - Ends the question early, when given.
 * @returns Ok(true) when it is gone, Ok(false) when it is still there, Err
 *   when CUBE gave no answer that says either (nothing is stacked: a caller
 *   that asks again decides what an unanswered question comes to).
 *
 * @example
 * ```ts
 * const gone: Result<boolean> = await holder_isGone(client, { kind: 'file', id: 41, href: null });
 * ```
 */
export async function holder_isGone(client: Client, holder: StoreHolder, signal?: AbortSignal): Promise<Result<boolean>> {
  if (holder.href !== null && !itemHref_matches(client, holder.kind, holder.id, holder.href)) return Err<boolean>();
  return status_settle(await itemStatus_probe(client, holder.kind, holder.id, signal));
}

/** A folder's three collections, each in an operator's word. */
const FOLDER_LISTS: ReadonlyArray<readonly [FolderList, string]> = [["children", "folders"], ["files", "files"], ["linkfiles", "links"]];

/**
 * Why a folder's collection could not be read: an answer that was fine but
 * not a list, or what CUBE answered (or that it did not).
 *
 * @param answer - CUBE's answer to the ask, or null when none came.
 * @returns The reason, in words.
 */
function folderListUnread_say(answer: CubeAnswer | null): string {
  return answer?.status === HTTP_OK ? "the answer is not a list" : answer_say(answer);
}

/**
 * The count CUBE gave for a folder's collection, in words.
 *
 * @param total - The count, or null when CUBE gave none.
 * @returns The count, or "nothing".
 */
function folderListCount_say(total: number | null): string {
  return total === null ? "nothing" : String(total);
}

/**
 * Whether a folder, named by its id, holds nothing: each of its own three
 * collections, asked at its own address, must answer whole. A row in any
 * is not empty; no rows with a count of zero and no next page is empty;
 * anything else (a refusal, no answer, no count, a count above the rows)
 * leaves the question open.
 *
 * @param client - The connected client.
 * @param id - The folder's id.
 * @returns Ok(true) empty, Ok(false) not; Err when the question stays open (the reason stacked).
 *
 * @example
 * ```ts
 * const empty: Result<boolean> = await folder_isEmptyById(client, 7);
 * ```
 */
export async function folder_isEmptyById(client: Client, id: number): Promise<Result<boolean>> {
  for (const [list, word] of FOLDER_LISTS) {
    const url: string | null = folderListUrl_build(client, id, list);
    const answer: CubeAnswer | null = url === null ? null : await cube_ask(client, url, "GET");
    const page: ListPage | null = answer?.status === HTTP_OK ? answerList_read(answer.body) : null;
    if (page === null) {
      errorStack.stack_push("error", `Cannot tell whether folder ID ${String(id)} is empty: its ${word} could not be read (${folderListUnread_say(answer)})`);
      return Err<boolean>();
    }
    if (page.items.length > 0) return Ok(false);
    if (page.more || page.total !== 0) {
      errorStack.stack_push("error", `Cannot tell whether folder ID ${String(id)} is empty: its ${word} were not all read (CUBE counts ${folderListCount_say(page.total)} and sent 0)`);
      return Err<boolean>();
    }
  }
  return Ok(true);
}
