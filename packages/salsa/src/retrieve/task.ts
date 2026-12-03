/**
 * @file The PACS retrieve engine's task model: one series being retrieved,
 * its lifecycle states, what a consumer is told of its progress, and the
 * callbacks it is told through.
 *
 * Key components:
 * - RetrieveTask: runtime state for one series retrieve.
 * - RetrieveWatchEvents: consumer callbacks for engine progress.
 * - retrieveTask_make: a fresh, pending task.
 * - retrieveProgress_classify: a task's state as a consumer renders it.
 *
 * Typical usage:
 * ```ts
 * const task: RetrieveTask = retrieveTask_make({ label: 'T1', seriesUID: '1.2.3', studyUID: '1.2', pacsName: 'AET', expectedFiles: 2 });
 * retrieveProgress_classify(task); // 'running'
 * ```
 *
 * Dependencies: none. The engine in `watch.ts` fires, watches and
 * confirms these tasks.
 *
 * @module
 */
/**
 * Lifecycle states of one series retrieve.
 *
 * `unconfirmed` is the state of a series the client stopped watching before it
 * could see the end. It is not a failure: the PACS keeps pushing and CUBE keeps
 * registering after a watch ends, so the retrieve is very likely still running
 * or already done. Reporting such a series as `error` claims knowledge the
 * client does not have, and a caller that treats it as failure will tell an
 * operator that nothing arrived while the files land behind them.
 */
export type RetrieveStatus =
  | 'pending' | 'pulling' | 'pulled' | 'stalled' | 'timeout' | 'error' | 'unfired' | 'unconfirmed';

/** Progress classification reported to event consumers. */
export type RetrieveProgressStatus = 'running' | 'done' | 'unconfirmed' | 'error' | 'stalled' | 'timeout';

/**
 * Why a series ended `unconfirmed`, as a fact a surface can choose its words
 * by: the PACS sent nothing of it while it was waited on (`pacsSilent`), or
 * the watch on CUBE's progress was lost while it was in flight
 * (`watchLost`). The first is a series nothing is known to be coming for;
 * the second is one whose files may still be arriving.
 *
 * @example
 * ```ts
 * const cause: RetrieveEndCause = 'pacsSilent';
 * ```
 */
export type RetrieveEndCause = 'pacsSilent' | 'watchLost';

/**
 * Runtime state for a single series being retrieved.
 *
 * @property label - Display label for progress and summaries.
 * @property seriesUID - DICOM SeriesInstanceUID.
 * @property studyUID - DICOM StudyInstanceUID.
 * @property pacsName - PACS identifier (`pacs_name` for LONK subscriptions).
 * @property expectedFiles - File count from the originating query decode.
 * @property syntheticQueryId - ID of the per-series synthetic PACSQuery.
 * @property retrieveId - ID of the PACSRetrieve created for it.
 * @property status - Current lifecycle status.
 * @property actualFiles - Most recent file count from LONK progress updates.
 * @property lastProgressFiles - `actualFiles` at the last progress tick (stall detection).
 * @property lastProgressTime - Timestamp of the last progress tick.
 * @property firstFileTime - When this series' first file arrived; 0 while it
 *   is still waiting its turn. The long stop counts from here, so a series
 *   queued behind a dozen others is not charged for the wait.
 * @property startTime - Timestamp when the retrieve was fired.
 * @property lonkConfirmed - True only after an explicit LONK `done` or a storage confirmation.
 * @property cubePathDir - CUBE folder the series landed in (resolved post-pull).
 * @property reason - Why a series ended badly, in words a surface can show
 *   (an ERROR that cannot say why is the defect this field closes).
 * @property endCause - Why a series ended `unconfirmed`; absent for any
 *   other end.
 */
export interface RetrieveTask {
  label: string;
  seriesUID: string;
  studyUID: string;
  pacsName: string;
  expectedFiles: number;
  syntheticQueryId: number | null;
  retrieveId: number | null;
  status: RetrieveStatus;
  actualFiles: number;
  lastProgressFiles: number;
  lastProgressTime: number;
  firstFileTime: number;
  startTime: number;
  lonkConfirmed: boolean;
  cubePathDir: string | null;
  reason?: string;
  endCause?: RetrieveEndCause;
}

/** Consumer callbacks for engine progress. */
export interface RetrieveWatchEvents {
  /** One series changed state or progressed. */
  task?: (task: RetrieveTask, status: RetrieveProgressStatus, phase: 'watching' | 'retrying') => void;
  /** A refire round for unconfirmed series is starting. */
  retryRound?: (attempt: number, retryMax: number, count: number) => void;
  /**
   * The watch socket dropped and is being reopened. Reported because a silent
   * reconnection during a long pull looks identical to a stall.
   */
  reconnect?: (attempt: number, maxAttempts: number, watching: number) => void;
  /**
   * The PACS has sent nothing for a while and CUBE does not have these
   * series either: whether to keep waiting. A surface that can be asked
   * answers it (the operator decides, never a timer). A caller with nobody
   * to ask (a script, a line in the background) leaves this out: the watch
   * waits its longer window and calls the silent series unconfirmed.
   *
   * @param waiting - The series still waiting on a first file.
   * @param waitedS - How long the PACS has been silent, in seconds: the whole
   *   silence, however many times the answer was to keep waiting.
   * @returns True to keep waiting another window.
   */
  stillWaiting?: (waiting: RetrieveTask[], waitedS: number) => Promise<boolean>;
}


/**
 * Builds a fresh retrieve task from series identity facts.
 *
 * @param info - Label, UIDs, PACS name, and expected file count.
 * @returns A pending task ready for {@link retrieve_fireAndWatch}.
 */
export function retrieveTask_make(info: {
  label: string;
  seriesUID: string;
  studyUID: string;
  pacsName: string;
  expectedFiles: number;
}): RetrieveTask {
  return {
    ...info,
    syntheticQueryId: null,
    retrieveId: null,
    status: 'pending',
    actualFiles: 0,
    lastProgressFiles: 0,
    lastProgressTime: Date.now(),
    firstFileTime: 0,
    startTime: 0,
    lonkConfirmed: false,
    cubePathDir: null,
  };
}

/**
 * Classifies a task's state for progress reporting.
 *
 * @param task - The task to classify.
 * @returns The progress status consumers render.
 */
export function retrieveProgress_classify(task: RetrieveTask): RetrieveProgressStatus {
  if (task.status === 'pulled') return task.lonkConfirmed ? 'done' : 'unconfirmed';
  if (task.status === 'pending' || task.status === 'pulling') return 'running';
  if (task.status === 'unfired') return 'error';
  return task.status;
}
