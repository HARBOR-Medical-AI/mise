/**
 * @file PACS VFS Provider.
 *
 * Implements virtual file browser directories and sequential synthetic PACS retrieves.
 *
 * @module
 */

import { errno_words, vfs_fail, vfs_failFromStack, vfs_ok, vfsOutcome_convertFromResult, type VfsErrno, type VfsOutcome } from '@fnndsc/fond';
import { Result, Ok, Err, errorStack, identityCache_usable, identityEpoch_get, chrisConnection, chrisContext, Context, PACSQueryDecodedResult, PACSServer, seriesStorage_resolve, runtimeOutput_data, runtimeOutput_err, queryIndex_get, queryIndex_sweep, seriesStorage_resolveMany, type QueryIndex, type SeriesStorageFilter, type QueryIndexEntry, type SeriesStorageState, type StackMessage, type Client } from "@fnndsc/cumin";

import { files_copyTree } from "../../files/copy.js";
import { copyFolder_prove, copyFolder_settle, type FolderSettled } from "../../files/copyFolder.js";
import { listedRow_name } from "../../files/listing.js";
import { destination_isWithin } from "../../files/move.js";
import { retrieveTask_make, retrieve_fireAndWatch, retrieveTasks_skipComplete, type RetrieveTask, type RetrieveWatchEvents } from "../../retrieve/watch.js";
import { VFSProvider, VFSItem, CpOptions } from "../provider.js";
import { vfsItems_sort } from "../sort.js";
import {
  tag_extractValue,
  path_normalize,
  queryId_extractFromFolder,
  queryFolderName_build,
  folderUID_get,
  studies_extractFromDecoded,
  series_extractFromStudy,
  study_findByUID,
  series_findByUID,
  cpSrc_parse,
} from "./pacsHelpers.js";

import {
  pacsServers_list,
  pacsQuery_resultDecode,
} from "../../pacs/index.js";
import path from "path";
import chalk from "chalk";
import { pacsVfs_read, pacsVfs_readBinary } from "./pacs_content.js";



type SortOptions = { sort?: "name" | "size" | "date" | "owner"; reverse?: boolean };













function pacsRoot_list(): Result<VFSItem[]> {
  return Ok([{ name: "queries", type: "vfs", size: 0, owner: "root", date: new Date().toISOString() }]);
}

/**
 * Lists the query log: every query this identity has asked, not a page of them.
 *
 * The log used to be the first hundred records CUBE returned, which on a
 * working CUBE is a small fraction of them — an operator looking for a query
 * they knew they had run simply could not see it. A listing shows what is
 * there (#401).
 *
 * Served from the query index, which holds the whole log and is filled by a
 * background sweep. A cold index falls back to sweeping now: slower, but
 * complete, and it warms the index for everything after.
 *
 * @param options - Sort and order.
 * @returns Every stored query as a folder.
 */
async function queries_list(options?: SortOptions): Promise<Result<VFSItem[]>> {
  const index: QueryIndex = queryIndex_get();
  if (index.size_get() === 0) {
    // Nothing held yet: fill it rather than show a page of the log and
    // call it the log.
    await queryIndex_sweep();
  }
  const items: VFSItem[] = index.entries_all().map((entry: QueryIndexEntry): VFSItem => ({
    name: queryFolderName_build({
      queryId: String(entry.queryId),
      queryObj: entry.criteria,
      title: "query",
      username: entry.owner || undefined,
      hasResult: entry.hasResult,
    }),
    type: "dir",
    size: 0,
    owner: entry.owner || "system",
    date: entry.answeredAt,
  }));
  return Ok(vfsItems_sort(items, options?.sort, options?.reverse));
}

function studies_list(studies: Record<string, unknown>[], options?: SortOptions): Result<VFSItem[]> {
  const items: VFSItem[] = studies.map((studyObj: Record<string, unknown>, idx: number): VFSItem => {
    const rawUID: unknown = studyObj.StudyInstanceUID || studyObj.uid;
    const studyUID: string = tag_extractValue(rawUID || `study_${idx}`);
    const studyDesc: string = tag_extractValue(studyObj.StudyDescription || "NoDescription");
    return {
      name: `Study_${studyUID}_${studyDesc.replace(/[\s/]/g, "_")}`,
      type: "dir",
      size: 0,
      owner: "system",
      date: "",
    };
  });
  return Ok(vfsItems_sort(items, options?.sort, options?.reverse));
}

function series_list(seriesArr: Record<string, unknown>[], options?: SortOptions): Result<VFSItem[]> {
  const items: VFSItem[] = seriesArr.map((seriesObj: Record<string, unknown>, idx: number): VFSItem => {
    const rawUID: unknown = seriesObj.SeriesInstanceUID || seriesObj.uid;
    const seriesUID: string = tag_extractValue(rawUID || `series_${idx}`);
    const seriesDesc: string = tag_extractValue(seriesObj.SeriesDescription || "NoDescription");
    return {
      name: `Series_${seriesUID}_${seriesDesc.replace(/[\s/]/g, "_")}`,
      type: "dir",
      size: 0,
      owner: "system",
      date: "",
    };
  });
  return Ok(vfsItems_sort(items, options?.sort, options?.reverse));
}

function seriesFiles_list(seriesObj: Record<string, unknown>): Result<VFSItem[]> {
  return Ok([
    { name: "metadata.json", type: "file", size: JSON.stringify(seriesObj).length, owner: "system", date: "" },
    { name: "image_slices.dcm", type: "file", size: 0, owner: "system", date: "" },
  ]);
}

/**
 * Lists a series folder of a study: its virtual files, or no such
 * directory when the study holds no series of the folder's UID.
 *
 * @param effectivePath - The folder's path, for the words.
 * @param seriesArr - The study's series.
 * @param seriesFolder - The series folder's name (`Series_<uid>_<desc>`).
 * @param studyUID - The study's UID, for the words.
 * @returns The series' files, or an error with the reason stacked.
 */
function seriesFolder_list(effectivePath: string, seriesArr: Record<string, unknown>[], seriesFolder: string, studyUID: string): Result<VFSItem[]> {
  const seriesUID: string = folderUID_get(seriesFolder, "Series");
  const seriesObj: Record<string, unknown> | undefined = series_findByUID(seriesArr, seriesUID);
  if (!seriesObj) {
    errorStack.stack_push("error", `'${effectivePath}': No such series in study ${studyUID}.`);
    return Err();
  }
  return seriesFiles_list(seriesObj);
}


function seriesToRetrieve_build(
  decoded: PACSQueryDecodedResult,
  studyUID: string,
  seriesUID: string | undefined,
  src: string
): Result<{ uid: string; description: string; expectedFiles: number }[]> {
  const studies: Record<string, unknown>[] = studies_extractFromDecoded(decoded.json);
  const studyObj: Record<string, unknown> | undefined = study_findByUID(studies, studyUID);
  if (!studyObj) {
    errorStack.stack_push("error", `cp: Study with UID ${studyUID} not found in query results.`);
    return Err();
  }

  const seriesArray: Record<string, unknown>[] = series_extractFromStudy(studyObj);
  const seriesToRetrieve: { uid: string; description: string; expectedFiles: number }[] = [];
  const expectedCount_extract = (obj: Record<string, unknown> | undefined): number =>
    Number(tag_extractValue(obj?.NumberOfSeriesRelatedInstances ?? 0)) || 0;

  if (seriesUID) {
    const seriesObj: Record<string, unknown> | undefined = series_findByUID(seriesArray, seriesUID);
    const desc: string = seriesObj ? tag_extractValue(seriesObj.SeriesDescription || "Series") : "Series";
    seriesToRetrieve.push({ uid: seriesUID, description: desc, expectedFiles: expectedCount_extract(seriesObj) });
  } else {
    for (const s of seriesArray) {
      const sUID: string = tag_extractValue(s.SeriesInstanceUID || s.uid);
      if (sUID) {
        seriesToRetrieve.push({ uid: sUID, description: tag_extractValue(s.SeriesDescription || "Series"), expectedFiles: expectedCount_extract(s) });
      }
    }
  }

  if (seriesToRetrieve.length === 0) {
    errorStack.stack_push("error", `cp: No series found to retrieve from '${src}'`);
    return Err();
  }

  return Ok(seriesToRetrieve);
}

async function pacsServer_resolve(): Promise<Result<string>> {
  const fromContext: string | null = await chrisContext.current_get(Context.PACSserver);
  if (fromContext) return Ok(fromContext);

  const serversResult: Result<PACSServer[]> = await pacsServers_list();
  if (serversResult.ok && serversResult.value.length > 0) {
    return Ok(String(serversResult.value[0].id));
  }
  errorStack.stack_push("error", "cp: No PACS server available or configured in context.");
  return Err();
}

/** One series a copy retrieves. */
interface SeriesPlanned {
  /** Its UID, as the query decoded it. */
  uid: string;
  /** Its description. */
  description: string;
  /** How many files it holds, as the query counted them. */
  expectedFiles: number;
}

/** Where a copy puts its series, and how it was asked. */
interface SeriesLanding {
  /** The destination folder. */
  dest: string;
  /** Whether a folder is required there, and the check of each path written. */
  options: CpOptions;
}

/** What a copy out of PACS has done so far, series by series. */
interface SeriesTally {
  /** The series in the plan. */
  readonly total: number;
  /** Series begun. */
  begun: number;
  /** Series retrieved into CUBE, or found there whole. */
  retrieved: number;
  /** Series whose copy into the destination began. */
  copiesBegun: number;
  /** Series copied whole into the destination. */
  copied: number;
  /** Set once the destination is no longer one folder: nothing more is retrieved. */
  destinationLost: boolean;
}

/** The study a series belongs to, and the PACS server it is retrieved from. */
interface SeriesStudy {
  /** The study's UID. */
  uid: string;
  /** The PACS server. */
  server: string;
}

/**
 * The folder a series lands in under a copy's destination, named from its
 * decoded UID and description.
 *
 * @param item - The series.
 * @returns `Series_<uid>_<desc>`, whitespace and slashes in the description made `_`.
 */
function seriesFolder_name(item: SeriesPlanned): string {
  return `Series_${item.uid}_${item.description.replace(/[\s/]/g, "_")}`;
}

/**
 * Checks every series name of a copy's plan before anything is retrieved:
 * each must be one name directly under the destination (no `/`, no NUL,
 * not empty, `.` or `..`), the rule every listing row is held to.
 *
 * @param plan - The series to retrieve.
 * @param dest - The destination folder.
 * @returns True when every name is one; false otherwise (the first refused, stacked).
 */
function seriesNames_check(plan: readonly SeriesPlanned[], dest: string): boolean {
  for (const item of plan) {
    const name: string = seriesFolder_name(item);
    if (listedRow_name(dest, `${dest}/${name}`) !== name) {
      errorStack.stack_push("error", `cp: the series ${JSON.stringify(item.uid)} would be named ${JSON.stringify(name)}, which is not one name directly in ${dest}: nothing was retrieved or copied`);
      return false;
    }
  }
  return true;
}

/**
 * A refusal of a copy's destination, said as nothing retrieved or copied.
 *
 * @param dest - The destination.
 * @param errno - Why it is no folder to copy into, as an errno.
 * @param reason - Why, in words, when the refusal gave them.
 * @returns The refusal, its errno kept.
 */
function destinationFolder_refuse(dest: string, errno: VfsErrno, reason: string | undefined): VfsOutcome<never> {
  return vfs_fail(errno, `cp: ${reason ?? `${dest} is not a folder to copy into`}: nothing was retrieved or copied`);
}

/**
 * Refuses a copy that would put a series inside the folder CUBE already
 * registered it in (a series registered at /home/ada/A copied to
 * /home/ada/A/out): the study's registered series are read once and each
 * one's own path under the destination checked, both paths resolved as
 * the copy resolves them, before the destination is made or anything
 * retrieved. A register that could not be read proves nothing here; why
 * is answered for {@link destination_ready} to judge.
 *
 * @param plan - The series to retrieve.
 * @param studyUID - Their study.
 * @param dest - The destination.
 * @returns Null when the register was read and no registered series would be copied into itself; why it could not be read; else `EINVAL` and why.
 */
async function seriesIntoSelf_refuse(plan: readonly SeriesPlanned[], studyUID: string, dest: string): Promise<VfsOutcome<string | null>> {
  const byStudy: SeriesStorageFilter = {};
  byStudy.StudyInstanceUID = studyUID;
  const mark: number = errorStack.checkpoint_mark();
  const registered: Result<Map<string, SeriesStorageState>> = await seriesStorage_resolveMany([byStudy], { counts: false });
  const said: string = errorStack.checkpoint_drain(mark)
    .map((note: StackMessage): string => note.message.replace(/^\[[^\]]*\]\s*\|\s*/, '').trim())
    .filter((line: string): boolean => line.length > 0)
    .join('; ');
  if (!registered.ok) return vfs_ok(said.length > 0 ? said : 'CUBE gave no reason');
  for (const item of plan) {
    const folder: string | null | undefined = registered.value.get(item.uid)?.folderPath;
    if (folder === null || folder === undefined) continue;
    const source: string = path.posix.resolve("/", folder);
    const final: string = path.posix.resolve("/", dest, seriesFolder_name(item));
    if (destination_isWithin(source, final)) return vfs_fail('EINVAL', `cp: cannot copy ${source} to ${final}: a destination inside what is copied: nothing was retrieved or copied`);
  }
  return vfs_ok(null);
}

/**
 * Settles a copy's destination before anything is retrieved. Every series
 * lands in its own folder under it, so it is a folder whatever was asked:
 * one that must be a folder already is proved one; otherwise one absent,
 * directly in a folder, is made ({@link copyFolder_settle}).
 *
 * @param dest - The destination, as the dispatcher resolved it.
 * @param options - Whether it must be a folder already, and the check of each path written.
 * @returns Done when one folder is there; else its errno and why.
 */
async function destinationFolder_settle(dest: string, options: CpOptions): Promise<VfsOutcome<FolderSettled>> {
  if (options.intoFolder === true) {
    const proved: VfsOutcome = await copyFolder_prove(dest);
    return proved.ok ? vfs_ok('held') : destinationFolder_refuse(dest, proved.errno, proved.reason);
  }
  const settled: VfsOutcome<FolderSettled> = await copyFolder_settle(dest, options);
  return settled.ok ? settled : destinationFolder_refuse(dest, settled.errno, settled.reason);
}

/**
 * Readies a copy's destination before anything is retrieved: no series
 * CUBE already holds may be copied into itself, then the destination is
 * settled one folder ({@link destinationFolder_settle}). When the register
 * could not be read the copy is refused whole, whatever the destination,
 * since it cannot tell the destination is outside every series' own folder.
 *
 * @param plan - The series to retrieve.
 * @param studyUID - Their study.
 * @param dest - The destination.
 * @param options - Whether it must be a folder already, and the check of each path written.
 * @returns Whether the folder was there or made for the copy; else its errno and why.
 */
async function destination_ready(plan: readonly SeriesPlanned[], studyUID: string, dest: string, options: CpOptions): Promise<VfsOutcome<FolderSettled>> {
  const unread: VfsOutcome<string | null> = await seriesIntoSelf_refuse(plan, studyUID, dest);
  if (!unread.ok) return unread;
  if (unread.value !== null) return vfs_fail('EIO', `cp: cannot check that ${dest} is outside the series' own folders (the register could not be read: ${unread.value}); try again: nothing was retrieved or copied`);
  return destinationFolder_settle(dest, options);
}

/**
 * A failed copy's words, when the destination was made for it and no
 * series went into it whole: the folder is left, and said to be. Only
 * what this copy did is said; another writer may have put something there.
 *
 * @param dest - The destination.
 * @param failed - The copy's first refusal.
 * @param tally - What the copy did.
 * @returns The refusal, saying what became of the folder made for it.
 */
function madeFolder_say(dest: string, failed: VfsOutcome, tally: SeriesTally): VfsOutcome {
  if (failed.ok || tally.copied > 0 || tally.destinationLost) return failed;
  const left: string = tally.copiesBegun === 0 ? ', and this copy wrote nothing there' : ', and this copy wrote no series there whole';
  return vfs_fail(failed.errno, `${failed.reason ?? errno_words(failed.errno)}; ${dest} was made for this copy${left}`);
}

/**
 * Retrieves one series into CUBE, unless it is there already, and finds
 * the folder CUBE registered it in.
 *
 * @param seriesItem - The series.
 * @param studyUID - Its study.
 * @param pacsserver - The PACS server.
 * @returns The folder's absolute path, or null (said).
 */
async function series_retrieve(seriesItem: SeriesPlanned, studyUID: string, pacsserver: string): Promise<string | null> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    runtimeOutput_err(`${chalk.red("  ✗ Not connected to ChRIS.")}\n`);
    return null;
  }
  // One retrieve engine for cp and pull alike: bounded, retried firing plus
  // the LONK watch. The decode's instance count enables the idempotency
  // skip: a series already fully registered in CUBE is copied without refiring.
  const task: RetrieveTask = retrieveTask_make({ label: seriesItem.description, seriesUID: seriesItem.uid, studyUID, pacsName: pacsserver, expectedFiles: seriesItem.expectedFiles });
  if (await retrieveTasks_skipComplete([task]) === 0) {
    const events: RetrieveWatchEvents = {
      task: (t: RetrieveTask, status: string): void => {
        if (status === 'running' && t.actualFiles > 0) runtimeOutput_data(`${chalk.gray(`     ${t.actualFiles} file(s) received...`)}\n`);
        else if (status === 'error') runtimeOutput_err(`${chalk.red("  ✗ PACS retrieve reported an error.")}\n`);
        else if (status === 'stalled' || status === 'timeout') runtimeOutput_err(`${chalk.red(`  ✗ PACS retrieve ${status}.`)}\n`);
      },
    };
    runtimeOutput_data(`${chalk.gray("  -> Firing PACS retrieve and watching progress...")}\n`);
    if (await retrieve_fireAndWatch([task], pacsserver, client, events) > 0) {
      runtimeOutput_err(`${chalk.red(`  ✗ Retrieve could not be fired for series ${seriesItem.uid}.`)}\n`);
      return null;
    }
    if (task.status !== 'pulled') return null;
  }
  runtimeOutput_data(`${chalk.gray("  -> Finding folder path on ChRIS storage...")}\n`);
  let folderPath: string | null = task.cubePathDir;
  if (folderPath === null) {
    const stateResult: Result<SeriesStorageState> = await seriesStorage_resolve(seriesItem.uid, { attempts: 4, delayMs: 2_000 });
    folderPath = stateResult.ok ? stateResult.value.folderPath : null;
  }
  if (!folderPath) {
    runtimeOutput_err(`${chalk.red(`  ✗ No registered folder path found for series UID ${seriesItem.uid}`)}\n`);
    return null;
  }
  return folderPath.startsWith("/") ? folderPath : "/" + folderPath;
}

/**
 * The refusal of a copy whose destination is no longer one folder once a
 * series was retrieved: what was retrieved and copied before it is said,
 * and nothing more is retrieved.
 *
 * @param dest - The destination.
 * @param refused - Why it is no folder to copy into now.
 * @param tally - What the copy has done so far, marked lost.
 * @returns The refusal, its errno kept.
 */
function destinationFolder_lose(dest: string, refused: VfsOutcome, tally: SeriesTally): VfsOutcome {
  if (refused.ok) return refused;
  tally.destinationLost = true;
  const copied: string = tally.copied === 0 ? 'none' : String(tally.copied);
  const rest: string = tally.begun < tally.total ? '; the rest not retrieved' : '';
  return vfs_fail(refused.errno, `cp: ${refused.reason ?? `${dest} is not a folder to copy into`} once the retrieve began: ${String(tally.retrieved)} of ${String(tally.total)} series retrieved, ${copied} copied${rest}`);
}

/**
 * Retrieves one series and copies it into its own folder under the
 * destination, create-only. The destination is proved one folder again
 * just before the copy into it; one lost meanwhile is said with what was
 * retrieved and copied.
 *
 * @param seriesItem - The series.
 * @param study - Its study's UID, and the PACS server.
 * @param landing - The destination and the copy's options.
 * @param tally - What the copy has done so far, counted on.
 * @returns Done when it was copied whole; else the errno and why.
 */
async function series_retrieveAndCopy(seriesItem: SeriesPlanned, study: SeriesStudy, landing: SeriesLanding, tally: SeriesTally): Promise<VfsOutcome> {
  tally.begun++;
  runtimeOutput_data(`${chalk.cyan(`\n[PACS Retrieve ${String(tally.begun)}/${String(tally.total)}] Processing series: ${seriesItem.description} (${seriesItem.uid})...`)}\n`);
  const absoluteFolderPath: string | null = await series_retrieve(seriesItem, study.uid, study.server);
  if (absoluteFolderPath === null) return vfs_failFromStack('EIO');
  tally.retrieved++;
  const proved: VfsOutcome = await copyFolder_prove(landing.dest);
  if (!proved.ok) return destinationFolder_lose(landing.dest, proved, tally);
  const targetSeriesFolder: string = path.posix.join(landing.dest, seriesFolder_name(seriesItem));
  runtimeOutput_data(`${chalk.gray(`  -> Copying series files to '${targetSeriesFolder}'...`)}\n`);
  tally.copiesBegun++;
  // store-path: the folder CUBE registered for the series, into a destination `cp` resolved (storePath_resolve, both ends).
  const copied: VfsOutcome = await files_copyTree(absoluteFolderPath, targetSeriesFolder, landing.options);
  if (!copied.ok) {
    runtimeOutput_err(`${chalk.red(`  ✗ Recursive copy failed from '${absoluteFolderPath}' to '${targetSeriesFolder}'`)}\n`);
    // A copy that failed because the destination went is that loss: said
    // as one, and nothing more retrieved.
    const still: VfsOutcome = await copyFolder_prove(landing.dest);
    return still.ok ? copied : destinationFolder_lose(landing.dest, still, tally);
  }
  tally.copied++;
  runtimeOutput_data(`${chalk.green(`  ✓ Series '${seriesItem.description}' copied successfully.`)}\n`);
  return copied;
}

/**
 * Virtual PACS Search results VFS provider.
 */
export class PacsVfsProvider implements VFSProvider {
  /** Prefix matches /net/pacs and subdirectories. */
  prefix = "/net/pacs";

  /** A copy out of PACS into a feed's folder is a pull: the one copy across mounts that is offered. */
  readonly copiesOut: boolean = true;

  /** A copy proves the destination one folder before the retrieve (made when nothing is there, unless one must be there already), and again before it copies. */
  readonly intoFolderOffered: boolean = true;

  /**
   * Cache for decoded PACS query results to avoid redundant API hits.
   *
   * Contract (see docs/code-audit-2026-08.adoc, cache inventory): only a
   * settled result — one carrying a structured `json` payload — is cached,
   * since a query's payload is written once and never mutates afterwards; a
   * payload-less decode (query still running, or empty) is re-fetched on the
   * next access. The cache is size-bounded so a long-lived daemon does not
   * grow it monotonically; eviction is oldest-inserted-first, which for
   * monotonically increasing query ids approximates least-recently-created.
   *
   * A query id names a query on one CUBE, as one identity asked it: the
   * cache holds what the identity connected at {@link queryCacheEpoch}
   * was answered, and is emptied the first time it is used under another.
   * Work done as another user (`sudo`), or begun under an identity since
   * replaced, neither reads it nor fills it.
   */
  private _queryCache: Map<number, PACSQueryDecodedResult> = new Map<number, PACSQueryDecodedResult>();

  /** The identity epoch the query cache's entries were fetched under. */
  private queryCacheEpoch: number = identityEpoch_get();

  /** Upper bound on cached decoded query results. */
  private static readonly QUERY_CACHE_MAX: number = 100;

  /**
   * Fetches the decoded query result, leveraging a cache to prevent redundant API calls.
   *
   * Public so a verb that reads one series' facts out of an answer the
   * operator just listed (`gather add`) takes them from this cache rather
   * than asking CUBE again.
   *
   * @param queryId - The ID of the PACS query to decode.
   * @returns Promise resolving to the decoded PACS query result, or null if fetch fails.
   */
  public async queryResult_fetch(queryId: number): Promise<PACSQueryDecodedResult | null> {
    const began: number = identityEpoch_get();
    const cached: PACSQueryDecodedResult | undefined = this.queryCache_follow()?.get(queryId);
    if (cached) {
      return cached;
    }

    const decodedResult: Result<PACSQueryDecodedResult> = await pacsQuery_resultDecode(queryId);
    if (!decodedResult.ok || !decodedResult.value) {
      return null;
    }

    // Cache settled results only: a decode without a structured payload may
    // be a still-running query whose payload arrives later, and caching it
    // would pin the empty view for the life of the process.
    // And only when the identity it was asked as is still the one connected.
    const cache: Map<number, PACSQueryDecodedResult> | null = began === identityEpoch_get() ? this.queryCache_follow() : null;
    if (cache !== null && decodedResult.value.json !== undefined && decodedResult.value.json !== null) {
      if (cache.size >= PacsVfsProvider.QUERY_CACHE_MAX) {
        const oldest: number | undefined = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(queryId, decodedResult.value);
    }
    return decodedResult.value;
  }

  /**
   * The query cache as the work now running may use it: emptied first when
   * the identity has changed since it was filled.
   *
   * @returns The cache, or null for work done as another user or begun under an identity since replaced.
   */
  private queryCache_follow(): Map<number, PACSQueryDecodedResult> | null {
    if (!identityCache_usable()) return null;
    if (this.queryCacheEpoch !== identityEpoch_get()) {
      this._queryCache.clear();
      this.queryCacheEpoch = identityEpoch_get();
    }
    return this._queryCache;
  }

  /**
   * Lazily lists virtual directory contents under `/net/pacs`.
   */
  async list(
    pathStr: string,
    options?: SortOptions
  ): Promise<Result<VFSItem[]>> {
    try {
      const effectivePath: string = path_normalize(pathStr);

      if (effectivePath === "/net/pacs") return pacsRoot_list();
      if (effectivePath === "/net/pacs/queries") return queries_list(options);

      const parts: string[] = effectivePath.split("/").filter(Boolean);

      if (parts.length >= 3 && parts[2] !== "queries") {
        errorStack.stack_push("error", `'${effectivePath}': No such virtual directory. Valid paths under /net/pacs: /net/pacs/queries`);
        return Err();
      }

      const queryFolder: string = parts[3];
      if (!queryFolder) return Ok([]);

      const queryId: number = queryId_extractFromFolder(queryFolder);
      if (Number.isNaN(queryId)) {
        errorStack.stack_push("error", `'${effectivePath}': No such virtual directory. Use 'ls /net/pacs/queries' to see available queries.`);
        return Err();
      }

      const decoded: PACSQueryDecodedResult | null = await this.queryResult_fetch(queryId);
      if (!decoded?.json) {
        errorStack.stack_push("error", `PACS query ${queryId} has no structured study/series result payload.`);
        return Err();
      }

      const studies: Record<string, unknown>[] = studies_extractFromDecoded(decoded.json);

      if (parts.length === 4) return studies_list(studies, options);

      const studyUID: string = folderUID_get(parts[4], "Study");
      const studyObj: Record<string, unknown> | undefined = study_findByUID(studies, studyUID);
      // A missing UID is "no such directory", never an empty one: rendering
      // not-found as an empty listing hides typos and stale paths entirely.
      if (!studyObj) {
        errorStack.stack_push("error", `'${effectivePath}': No such study in query ${queryId}. Use 'ls' on the query directory to see available studies.`);
        return Err();
      }

      const seriesArr: Record<string, unknown>[] = series_extractFromStudy(studyObj);

      if (parts.length === 5) return series_list(seriesArr, options);

      if (parts.length === 6) return seriesFolder_list(effectivePath, seriesArr, parts[5], studyUID);

      return Ok([]);
    } catch (error: unknown) {
      const msg: string = error instanceof Error ? error.message : String(error);
      errorStack.stack_push("error", `PACS VFS list failed: ${msg}`);
      return Err();
    }
  }

  /** @inheritdoc */
  async cp(src: string, dest: string, options: CpOptions): Promise<VfsOutcome> {
    // A series is copied out, into a folder of CUBE's; never into this mount, whatever asks.
    const at: string = path.posix.resolve("/", dest);
    if (at === this.prefix || at.startsWith(`${this.prefix}/`)) {
      return vfs_fail("EXDEV", `cp: ${dest} is in the PACS mount: a series is copied only into a folder of CUBE's, and nothing was retrieved`);
    }
    return this.copy_run(src, dest, options);
  }

  /**
   * Triggers sequential synthetic PACS pulls and copies each series into
   * its own folder under the destination. The whole plan's names are
   * checked first, and the destination settled one folder (made when
   * nothing is there, directly in a folder, unless one must be there
   * already), before anything is retrieved.
   *
   * @param src - Source PACS absolute virtual path.
   * @param dest - Destination native feed folder.
   * @param options - Whether the destination must be a folder already, and the check of each path written.
   * @returns Done when every series was copied; else the first refusal's
   *   errno and why, or, when the destination was lost once the retrieve
   *   began, that loss and what was retrieved and copied before it.
   */
  private async copy_run(src: string, dest: string, options: CpOptions): Promise<VfsOutcome> {
    try {
      const parsedResult: Result<{ studyUID: string; seriesUID?: string; queryId: number }> = cpSrc_parse(src);
      if (!parsedResult.ok) return vfs_failFromStack('EIO');
      const { studyUID, seriesUID, queryId } = parsedResult.value;

      const decoded: PACSQueryDecodedResult | null = await this.queryResult_fetch(queryId);
      if (!decoded?.json) return vfs_fail('EIO', `cp: Failed to decode query results for query ID ${queryId}`);

      const seriesResult: Result<SeriesPlanned[]> = seriesToRetrieve_build(decoded, studyUID, seriesUID, src);
      if (!seriesResult.ok || !seriesNames_check(seriesResult.value, dest)) return vfs_failFromStack('EIO');
      const seriesToRetrieve: SeriesPlanned[] = seriesResult.value;

      const serverResult: Result<string> = await pacsServer_resolve();
      if (!serverResult.ok) return vfs_failFromStack('EIO');
      const settled: VfsOutcome<FolderSettled> = await destination_ready(seriesToRetrieve, studyUID, dest, options);
      if (!settled.ok) return settled;

      runtimeOutput_data(`${chalk.cyan(`[PACS Retrieve] Initiating sequential gather of ${seriesToRetrieve.length} series...`)}\n`);

      let first: VfsOutcome = vfs_ok(true);
      const tally: SeriesTally = { total: seriesToRetrieve.length, begun: 0, retrieved: 0, copiesBegun: 0, copied: 0, destinationLost: false };
      for (const seriesItem of seriesToRetrieve) {
        const copied: VfsOutcome = await series_retrieveAndCopy(seriesItem, { uid: studyUID, server: serverResult.value }, { dest, options }, tally);
        if (!copied.ok && first.ok) first = copied;
        if (tally.destinationLost) return copied;
      }
      return settled.value === 'made' ? madeFolder_say(dest, first, tally) : first;
    } catch (error: unknown) {
      const msg: string = error instanceof Error ? error.message : String(error);
      return vfs_fail('EIO', `PACS cp failed: ${msg}`);
    }
  }

  /** @inheritdoc */
  async read(pathStr: string): Promise<VfsOutcome<string>> {
    return vfsOutcome_convertFromResult(await this.text_read(pathStr), 'ENOENT');
  }

  /**
   * Reads virtual file content under '/net/pacs'.
   *
   * @param pathStr - The absolute virtual path of the file to read.
   * @returns Promise resolving to a Result containing the file contents as a string.
   */
  private async text_read(pathStr: string): Promise<Result<string>> {
    return pacsVfs_read(pathStr, (queryId: number) => this.queryResult_fetch(queryId));
  }

  /** @inheritdoc */
  async readBinary(pathStr: string): Promise<VfsOutcome<Buffer>> {
    return vfsOutcome_convertFromResult(await this.bytes_read(pathStr), 'ENOENT');
  }

  /**
   * Reads virtual file binary content under '/net/pacs'.
   *
   * @param pathStr - The absolute virtual path of the file to read.
   * @returns Promise resolving to a Result containing the file contents as a Buffer.
   */
  private async bytes_read(pathStr: string): Promise<Result<Buffer>> {
    return pacsVfs_readBinary(pathStr, (queryId: number) => this.queryResult_fetch(queryId));
  }
}
