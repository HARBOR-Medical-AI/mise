/**
 * @file PACS retrieve engine: fire, watch, confirm.
 *
 * The single implementation of "make DICOM series land in CUBE and know when
 * they have": synthetic query+retrieve firing with bounded concurrency and
 * per-step retry, a LONK WebSocket watch with stall/timeout/no-activity
 * detection, storage-side confirmation across registration lag, and an
 * optional refire loop for unconfirmed series. Both consumers (the `pull`
 * builtin in brasa and the PACS VFS provider's `cp`) previously solved this
 * independently — LONK push versus 5-second polling — with different
 * semantics; this module is the convergence (docs/code-audit-2026-08.adoc,
 * decisions section).
 *
 * The engine is presentation-free: progress is reported through the
 * {@link RetrieveWatchEvents} callbacks and consumers render it however their
 * surface renders (structured sink progress, plain console lines).
 *
 * @module
 */
import WebSocket from 'ws';
import {
  pacsQueries_create,
  pacsRetrieve_create,
  seriesStorage_resolve,
  retry_untilValue,
  downloadToken_create,
  type DownloadToken,
  type PACSQueryCreateData,
  type PACSRetrieveRecord,
  type SeriesStorageState,
  type Result,
  type Client,
} from '@fnndsc/cumin';

import { retrieveProgress_classify, type RetrieveProgressStatus, type RetrieveTask, type RetrieveWatchEvents } from './task.js';

export * from './task.js';

/** Concurrent retrieve creations; more overloads CUBE and loses retrieves. */
const FIRE_CONCURRENCY: number = 4;
/** Retry attempts for one retrieve creation, with backoff between them. */
const FIRE_ATTEMPTS: number = 3;
const FIRE_BACKOFF_MS: readonly number[] = [250, 500];
/**
 * Reconnection attempts for a dropped LONK socket.
 *
 * A long retrieve gives a socket more chances to die, which is why a large
 * study failed where a small one did not. The retrieves are unaffected by the
 * loss, so reconnecting resumes reporting rather than repeating work.
 */
const WATCH_RECONNECT_ATTEMPTS: number = 3;

const STALL_TIMEOUT_MS: number = 30_000;
// A hospital PACS can take most of a minute to begin sending, more when
// several series are queued: fifteen seconds called many a series lost
// that was simply waiting its turn.
const NO_ACTIVITY_TIMEOUT_MS: number = 60_000;
// With someone to ask, the question comes sooner and repeats: twenty
// seconds of silence, CUBE checked, then "keep waiting?".
const ASK_AFTER_MS: number = 20_000;
const SERIES_TIMEOUT_MS: number = 5 * 60 * 1_000;
const CHECKER_INTERVAL_MS: number = 2_000;

/**
 * Marks tasks whose series are already fully registered in CUBE as pulled,
 * so firing skips them. This is what makes a retrieve idempotent: re-running
 * the same request after a partial failure fetches only the missing series.
 *
 * @param tasks - All tasks; complete ones are mutated to pulled.
 * @returns How many tasks were marked complete and skipped.
 */
export async function retrieveTasks_skipComplete(tasks: RetrieveTask[]): Promise<number> {
  let skipped: number = 0;
  await Promise.all(tasks.map(async (task: RetrieveTask): Promise<void> => {
    const stateResult: Result<SeriesStorageState> = await seriesStorage_resolve(task.seriesUID);
    if (!stateResult.ok) return;
    const state: SeriesStorageState = stateResult.value;
    if (task.expectedFiles > 0 && state.fileCount >= task.expectedFiles && state.folderPath !== null) {
      task.status = 'pulled';
      task.lonkConfirmed = true;
      task.actualFiles = state.fileCount;
      task.cubePathDir = state.folderPath;
      skipped++;
    }
  }));
  return skipped;
}

/**
 * Creates a synthetic PACSQuery + PACSRetrieve for a single series, with
 * bounded retry: creation failures during a server brown-out are permanent
 * data loss for the run (nothing ever retrieves), so each series gets a few
 * attempts before it is declared unfired.
 *
 * @param task - The task to fire (mutated: syntheticQueryId, retrieveId, startTime, status).
 * @param pacsserver - Resolved PACS server ID string.
 */
async function task_fire(task: RetrieveTask, pacsserver: string): Promise<void> {
  const fired: { queryId: number; retrieveId: number } | null = await retry_untilValue(
    FIRE_ATTEMPTS,
    FIRE_BACKOFF_MS,
    async (): Promise<{ queryId: number; retrieveId: number } | null> => {
      const queryData: PACSQueryCreateData = {
        // CUBE rejects duplicate query titles per user; a timestamp keeps
        // re-pull titles unique.
        title: `pull_${task.seriesUID}_${Date.now().toString(36)}`,
        query: JSON.stringify({
          SeriesInstanceUID: task.seriesUID,
          StudyInstanceUID: task.studyUID,
        }),
        execute: false,
      };
      const queryResult = await pacsQueries_create(pacsserver, queryData);
      if (!queryResult.ok) return null;
      const retrieveResult = await pacsRetrieve_create(queryResult.value.id);
      if (!retrieveResult.ok) return null;
      return { queryId: queryResult.value.id, retrieveId: (retrieveResult.value as PACSRetrieveRecord).id };
    },
  );

  if (fired === null) {
    task.status = 'unfired';
    task.reason = `the retrieve could not be started: CUBE refused the query or the retrieve ${FIRE_ATTEMPTS} times`;
    return;
  }
  task.syntheticQueryId = fired.queryId;
  task.retrieveId = fired.retrieveId;
  task.startTime = Date.now();
}

/**
 * Fires retrieves with bounded concurrency, so a large study does not
 * stampede CUBE with parallel creations (the overload that loses retrieves
 * in the first place).
 *
 * @param tasks - Tasks to fire.
 * @param pacsserver - Resolved PACS server identifier.
 */
async function tasks_fireBounded(tasks: RetrieveTask[], pacsserver: string): Promise<void> {
  let next: number = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const task: RetrieveTask = tasks[next++];
      await task_fire(task, pacsserver);
    }
  };
  await Promise.all(Array.from({ length: Math.min(FIRE_CONCURRENCY, tasks.length) }, () => worker()));
}

/**
 * Fires retrieves for tasks (bounded, retried) without watching: the
 * fire-and-exit path (`pull --nowait`). Tasks that could not fire are left
 * in the `unfired` state.
 *
 * @param tasks - Tasks to fire.
 * @param pacsserver - Resolved PACS server identifier.
 */
export async function retrieveTasks_fire(tasks: RetrieveTask[], pacsserver: string): Promise<void> {
  await tasks_fireBounded(tasks, pacsserver);
}

/**
 * Constructs a LONK WebSocket URL from a download token response.
 *
 * @param tokenUrl - The download token resource URL.
 * @param token - The actual download token string.
 * @returns WebSocket URL for the LONK endpoint.
 */
function lonkWsUrl_build(tokenUrl: string, token: string): string {
  return tokenUrl
    .replace(/^http(s?):\/\//, (_m: string, s: string) => `ws${s}://`)
    .replace(/v1\/downloadtokens\/\d+\//, `v1/pacs/ws/?token=${token}`);
}

/** Tells a surface how a task stands; the status is read off the task when not given. */
type TaskEmit = (task: RetrieveTask, status?: RetrieveProgressStatus) => void;

/**
 * Opens a LONK socket and subscribes it to the series given.
 *
 * A reconnect subscribes only what is still in flight: the retrieves are
 * already running on the server, so re-firing them would duplicate work that
 * was never lost.
 *
 * @param lonkUrl - The LONK WebSocket URL.
 * @param subscribe - The series to subscribe.
 * @returns The open socket.
 */
async function lonkSocket_open(lonkUrl: string, subscribe: RetrieveTask[]): Promise<WebSocket> {
  const socket: WebSocket = new WebSocket(lonkUrl);
  await new Promise<void>((openResolve: () => void, openReject: (err: Error) => void) => {
    socket.once('open', openResolve);
    socket.once('error', (err: Error) => openReject(err));
  });
  for (const t of subscribe) {
    socket.send(JSON.stringify({ SeriesInstanceUID: t.seriesUID, pacs_name: t.pacsName, action: 'subscribe' }));
  }
  return socket;
}

/**
 * Whether a task's retrieve is over, one way or another.
 *
 * @param t - The task.
 * @returns True when it reached a terminal state.
 */
function task_isSettled(t: RetrieveTask): boolean {
  return t.status === 'pulled' || t.status === 'error' || t.status === 'unfired' || t.status === 'stalled' || t.status === 'timeout' || t.status === 'unconfirmed';
}

/**
 * One watch over a set of fired series: its LONK socket (replaced when it
 * dies, up to a budget), when it last saw life from the PACS, whether the
 * operator is being asked, and the checker that judges the series. It
 * settles once every fired series is terminal, or once it stops looking.
 */
class LonkWatch {
  /** The socket the watch listens on now. */
  private ws: WebSocket;
  /** Whether the watch has ended. */
  private resolved: boolean = false;
  /** How many more times a dead socket is replaced. */
  private reconnectsLeft: number = WATCH_RECONNECT_ATTEMPTS;
  /**
   * When this watch last saw life from the PACS, on ANY of its series.
   * Quiet is a property of the watch, not of each series: a PACS busy
   * sending the first series has not gone silent on the ten queued behind
   * it, and they cannot report files they have not been sent yet.
   */
  private lastActivityAt: number = 0;
  /**
   * When the PACS last sent anything. A yes to "keep waiting?" restarts the
   * clock above, which times the next question; it does not make the PACS
   * any less silent, and this is the silence the question says.
   */
  private quietSince: number = 0;
  /** While the operator is being asked, the silence rule holds its tongue. */
  private asking: boolean = false;
  /** The checker's timer, while the watch runs. */
  private checker: NodeJS.Timeout | null = null;
  /** Settles the watch's promise. */
  private watch_settle: () => void = (): void => undefined;
  /** Every task, by series. */
  private readonly taskByUID: Map<string, RetrieveTask>;

  /**
   * @param socket - The socket already open and subscribed.
   * @param tasks - Every task, fired or not.
   * @param fired - The tasks whose retrieve was fired.
   * @param lonkUrl - The LONK URL, for a replacement socket.
   * @param events - Progress callbacks.
   * @param emit - Tells a surface how a task stands.
   */
  constructor(
    socket: WebSocket,
    tasks: RetrieveTask[],
    private readonly fired: RetrieveTask[],
    private readonly lonkUrl: string,
    private readonly events: RetrieveWatchEvents,
    private readonly emit: TaskEmit,
  ) {
    this.ws = socket;
    this.taskByUID = new Map(tasks.map((t: RetrieveTask): [string, RetrieveTask] => [t.seriesUID, t]));
  }

  /**
   * Watches until every fired series is terminal, or the watch stops looking.
   *
   * @returns Once the watch has ended.
   */
  public watch_run(): Promise<void> {
    return new Promise<void>((resolve: () => void) => {
      this.watch_settle = resolve;
      this.lastActivityAt = Date.now();
      this.quietSince = this.lastActivityAt;
      this.checker = setInterval((): void => { this.checker_tick(); }, CHECKER_INTERVAL_MS);
      this.socket_listen();
    });
  }

  /** Ends the watch: the checker stops, the socket closes, the promise settles. */
  private watch_end(): void {
    if (this.resolved) return;
    this.resolved = true;
    if (this.checker !== null) clearInterval(this.checker);
    try { this.ws.close(); } catch { /* best-effort socket cleanup */ }
    this.watch_settle();
  }

  /**
   * The series this watch is still waiting on.
   *
   * @returns The fired tasks pending or pulling.
   */
  private inFlight_list(): RetrieveTask[] {
    return this.fired.filter((t: RetrieveTask) => t.status === 'pending' || t.status === 'pulling');
  }

  /**
   * Replaces a dead socket, or gives up and records what is unknown.
   *
   * A LONK socket carries no state a client cannot rebuild: the retrieves run
   * on the server regardless, and a fresh subscription resumes reporting on
   * them. Only when reconnection is exhausted does the watch admit it stopped
   * looking — and even then it says so rather than calling the retrieves
   * failed.
   */
  private socket_replace(): void {
    if (this.resolved) return;
    const remaining: RetrieveTask[] = this.inFlight_list();
    if (remaining.length === 0) {
      this.watch_end();
      return;
    }
    if (this.reconnectsLeft <= 0) {
      for (const t of remaining) {
        t.status = 'unconfirmed';
        t.endCause = 'watchLost';
        this.emit(t, 'unconfirmed');
      }
      this.watch_end();
      return;
    }
    this.reconnectsLeft -= 1;
    this.events.reconnect?.(WATCH_RECONNECT_ATTEMPTS - this.reconnectsLeft, WATCH_RECONNECT_ATTEMPTS, remaining.length);
    void lonkSocket_open(this.lonkUrl, remaining)
      .then((replacement: WebSocket): void => {
        if (this.resolved) {
          try { replacement.close(); } catch { /* the watch already ended */ }
          return;
        }
        this.ws = replacement;
        // A reconnection is a new view, not new silence: charging the
        // gap to the PACS would declare the study dead on reconnect.
        this.lastActivityAt = Date.now();
        this.quietSince = this.lastActivityAt;
        this.socket_listen();
      })
      .catch((): void => { this.socket_replace(); });
  }

  /** One pass of the checker: judges every series still open, ends the watch when none is, else may ask. */
  private checker_tick(): void {
    const now: number = Date.now();
    let allTerminal: boolean = true;
    for (const t of this.fired) {
      if (task_isSettled(t)) continue;
      allTerminal = false;
      this.task_judge(t, now);
    }
    if (allTerminal) { this.watch_end(); return; }
    this.silence_ask(now);
  }

  /**
   * Judges one open series by its own evidence and the watch's silence.
   *
   * @param t - The series.
   * @param now - The checker's clock.
   */
  private task_judge(t: RetrieveTask, now: number): void {
    // A series that began and then stopped is stalled on its own
    // evidence: it was being sent, and it no longer is.
    if (t.actualFiles > 0 && now - t.lastProgressTime > STALL_TIMEOUT_MS) {
      t.status = 'stalled';
      this.emit(t, 'stalled');
      return;
    }
    // The long stop: a series that trickles and never ends. Counted
    // from its first file, never from the fire, so waiting a turn in a
    // large study costs a series nothing.
    if (t.firstFileTime > 0 && now - t.firstFileTime > SERIES_TIMEOUT_MS) {
      t.status = 'timeout';
      this.emit(t, 'timeout');
      return;
    }
    // Nothing has arrived for this series. That is evidence of a lost
    // retrieve only when nothing has arrived for ANY of them. Charged
    // per series from its own fire time, this declared every series
    // after the first few dead fifteen seconds into any study large
    // enough that the PACS served them in turn.
    if (this.events.stillWaiting === undefined && t.startTime > 0 && t.actualFiles === 0 && now - this.lastActivityAt > NO_ACTIVITY_TIMEOUT_MS) {
      t.status = 'pulled';
      t.lonkConfirmed = false;
      t.endCause = 'pacsSilent';
      this.emit(t, 'unconfirmed');
    }
  }

  /**
   * With someone to ask: after a short silence, CUBE first (a series may
   * have landed unseen), then the operator decides whether to keep waiting
   * for the rest.
   *
   * @param now - The checker's clock.
   */
  private silence_ask(now: number): void {
    const question_ask = this.events.stillWaiting;
    if (question_ask === undefined || this.asking || now - this.lastActivityAt <= ASK_AFTER_MS) return;
    const silent: RetrieveTask[] = this.fired.filter((t: RetrieveTask) => t.status === 'pending' && t.startTime > 0 && t.actualFiles === 0);
    if (silent.length === 0) return;
    this.asking = true;
    void this.silence_question(silent, question_ask);
  }

  /**
   * Asks CUBE whether the silent series landed, then the operator whether
   * to keep waiting for those that did not; a no ends them unconfirmed.
   *
   * @param silent - The series the PACS has sent nothing of.
   * @param ask - The operator's question.
   */
  private async silence_question(silent: RetrieveTask[], ask: NonNullable<RetrieveWatchEvents['stillWaiting']>): Promise<void> {
    const silenceStart: number = this.lastActivityAt;
    await Promise.all(silent.map(async (t: RetrieveTask): Promise<void> => {
      const stateResult: Result<SeriesStorageState> = await seriesStorage_resolve(t.seriesUID);
      if (stateResult.ok && stateResult.value.folderPath !== null && t.status === 'pending') {
        t.status = 'pulled';
        t.lonkConfirmed = true;
        t.cubePathDir = stateResult.value.folderPath;
        t.actualFiles = stateResult.value.fileCount;
        this.emit(t, 'done');
      }
    }));
    const waiting: RetrieveTask[] = silent.filter((t: RetrieveTask) => t.status === 'pending');
    // Files arrived while CUBE was asked: the question is moot.
    if (waiting.length === 0 || this.lastActivityAt !== silenceStart || this.resolved) { this.asking = false; return; }
    const keep: boolean = await ask(waiting, Math.round((Date.now() - this.quietSince) / 1000)).catch((): boolean => false);
    if (this.resolved) return;
    if (keep || this.lastActivityAt !== silenceStart) {
      this.lastActivityAt = Date.now();
    } else {
      for (const t of waiting) {
        if (t.status !== 'pending') continue;
        t.status = 'unconfirmed';
        t.reason = 'stopped waiting: the PACS had sent nothing and CUBE had none of it';
        t.endCause = 'pacsSilent';
        this.emit(t, 'unconfirmed');
      }
    }
    this.asking = false;
  }

  /**
   * Applies one LONK frame to its series: a file count, the end, or the
   * receiver's error. Any frame from the PACS is life on the watch.
   *
   * @param data - The frame.
   */
  private frame_apply(data: WebSocket.RawData): void {
    try {
      const outer: Record<string, unknown> = JSON.parse(data.toString()) as Record<string, unknown>;
      const seriesUID: string | undefined = outer.SeriesInstanceUID as string | undefined;
      const message: Record<string, unknown> | undefined = outer.message as Record<string, unknown> | undefined;
      if (!seriesUID || !message) return;

      const t: RetrieveTask | undefined = this.taskByUID.get(seriesUID);
      if (!t) return;

      this.lastActivityAt = Date.now();
      this.quietSince = this.lastActivityAt;
      this.taskMessage_apply(t, message);
    } catch {
      // Deliberate absorption: a malformed LONK frame carries no correlation
      // to fail; the checker's stall/timeout guards still bound the watch.
    }
  }

  /**
   * Applies one LONK message to its series: a file count, the end, or the
   * receiver's error; a message that says none of these changes nothing.
   *
   * @param t - The series the frame named.
   * @param message - The frame's message.
   */
  private taskMessage_apply(t: RetrieveTask, message: Record<string, unknown>): void {
    if ('ndicom' in message && typeof message.ndicom === 'number') {
      const n: number = message.ndicom;
      t.actualFiles = n;
      t.lastProgressFiles = n;
      t.lastProgressTime = Date.now();
      if (t.firstFileTime === 0 && n > 0) t.firstFileTime = t.lastProgressTime;
      if (t.status === 'pending') t.status = 'pulling';
      this.emit(t, 'running');
    } else if ('done' in message && message.done === true) {
      t.status = 'pulled';
      t.lonkConfirmed = true;
      if (t.actualFiles < t.expectedFiles) t.actualFiles = t.expectedFiles;
      this.emit(t, 'done');
    } else if ('error' in message && typeof message.error === 'string') {
      t.status = 'error';
      t.reason = `the receiver could not store a file: ${message.error}`;
      this.emit(t, 'error');
    }
  }

  /** Attaches this watch's handlers to whichever socket is current. */
  private socket_listen(): void {
    this.ws.on('message', (data: WebSocket.RawData) => { this.frame_apply(data); });
    // A dead socket is a lost view, not a lost retrieve: reconnect and keep
    // watching. Only when that fails repeatedly does the watch stop, and even
    // then it records what it no longer knows rather than declaring failure.
    this.ws.on('error', () => { this.socket_replace(); });
    this.ws.on('close', () => { this.socket_replace(); });
  }
}

/**
 * Opens a LONK WebSocket, fires retrieves for the tasks, and blocks until
 * every task reaches a terminal state. Mutates each task's status,
 * actualFiles, and lonkConfirmed; reports progress through the events.
 *
 * @param tasks - Tasks to subscribe, fire, and watch.
 * @param pacsserver - Resolved PACS server identifier.
 * @param client - Authenticated ChRIS API client (for the LONK token).
 * @param events - Progress callbacks.
 * @param phase - Phase tag passed through to task events.
 * @returns Number of tasks whose retrieve could not be fired.
 */
export async function retrieve_fireAndWatch(
  tasks: RetrieveTask[],
  pacsserver: string,
  client: Client,
  events: RetrieveWatchEvents = {},
  phase: 'watching' | 'retrying' = 'watching',
): Promise<number> {
  const task_emit: TaskEmit = (task: RetrieveTask, status?: RetrieveProgressStatus): void => {
    events.task?.(task, status ?? retrieveProgress_classify(task), phase);
  };

  const downloadToken: DownloadToken = await downloadToken_create(client);
  const lonkUrl: string = lonkWsUrl_build(downloadToken.url, downloadToken.token);
  const ws: WebSocket = await lonkSocket_open(lonkUrl, tasks);

  await tasks_fireBounded(tasks, pacsserver);

  const fired: RetrieveTask[] = tasks.filter((t: RetrieveTask) => t.status !== 'unfired');
  const firingErrors: number = tasks.length - fired.length;

  if (fired.length === 0) {
    for (const t of tasks) {
      if (t.status === 'unfired') task_emit(t, 'error');
    }
    ws.close();
    return firingErrors;
  }

  for (const t of tasks) {
    task_emit(t, t.status === 'unfired' ? 'error' : 'running');
  }

  await new LonkWatch(ws, tasks, fired, lonkUrl, events, task_emit).watch_run();
  return firingErrors;
}

/**
 * Whether the watch did not see a series end: it ended pulled without a
 * confirmation, or unconfirmed. Both are "we did not see the end", and CUBE
 * is the only thing that knows.
 *
 * @param t - The series.
 * @returns True when CUBE must be asked about it.
 */
function task_isUnseen(t: RetrieveTask): boolean {
  return (t.status === 'pulled' && !t.lonkConfirmed) || t.status === 'unconfirmed';
}

/**
 * Asks CUBE about each candidate; a series found there arrived, whatever
 * the watch managed to see.
 *
 * @param tasks - The series to ask about (mutated when found).
 * @param events - Progress callbacks.
 */
async function retrieveStorage_ask(tasks: RetrieveTask[], events: RetrieveWatchEvents): Promise<void> {
  await Promise.all(tasks.map(async (t: RetrieveTask): Promise<void> => {
    const stateResult: Result<SeriesStorageState> = await seriesStorage_resolve(t.seriesUID);
    if (stateResult.ok && stateResult.value.folderPath !== null) {
      t.lonkConfirmed = true;
      t.cubePathDir = stateResult.value.folderPath;
      // A series found in CUBE arrived, whatever the watch managed to see.
      t.status = 'pulled';
      t.actualFiles = stateResult.value.fileCount;
      events.task?.(t, 'done', 'retrying');
    }
  }));
}

/**
 * Sets a series back to pending for a refire, with nothing of its last
 * watch left on it, and says so.
 *
 * @param t - The series (mutated).
 * @param events - Progress callbacks.
 */
function retryTask_reset(t: RetrieveTask, events: RetrieveWatchEvents): void {
  t.status = 'pending';
  t.actualFiles = 0;
  t.lastProgressFiles = 0;
  t.lastProgressTime = Date.now();
  t.firstFileTime = 0;
  t.startTime = 0;
  t.lonkConfirmed = false;
  t.syntheticQueryId = null;
  t.retrieveId = null;
  delete t.endCause;
  events.task?.(t, 'running', 'retrying');
}

/**
 * Ends a series CUBE still does not have after the confirm loop: an error
 * when it was fired again, else unconfirmed with its cause and reason.
 *
 * @param t - The series (mutated).
 * @param refired - Whether any refire round ran.
 * @param retryMax - The refire rounds allowed, for the words.
 * @param silent - The series the PACS sent nothing of.
 * @param events - Progress callbacks.
 */
function retryTask_end(t: RetrieveTask, refired: boolean, retryMax: number, silent: Set<RetrieveTask>, events: RetrieveWatchEvents): void {
  if (refired) {
    // Fired again and still nowhere in CUBE: that is a failure observed.
    t.status = 'error';
    delete t.endCause;
    t.reason = `nothing reached CUBE after ${retryMax} more ${retryMax === 1 ? 'try' : 'tries'}`;
    events.task?.(t, 'error', 'retrying');
  } else {
    // Not seen to finish and not in CUBE yet: unknown, not failed. A
    // PACS slow to begin keeps sending after the watch ends.
    t.status = 'unconfirmed';
    t.endCause ??= silent.has(t) ? 'pacsSilent' : 'watchLost';
    t.reason ??= silent.has(t)
      ? `the PACS sent nothing for ${NO_ACTIVITY_TIMEOUT_MS / 1_000} s and CUBE has none of it`
      : 'the watch ended before any file arrived; the PACS may still be sending (check with pacs status)';
    events.task?.(t, 'unconfirmed', 'retrying');
  }
}

/**
 * Confirms unconfirmed series against CUBE storage and refires the rest, up
 * to `retryMax` rounds; series still unconfirmed afterwards are marked
 * errored. This closes the gap between a lost LONK confirmation (cosmetic)
 * and a retrieve that genuinely never delivered (real loss).
 *
 * @param allTasks - All tasks from the initial watch.
 * @param retryMax - Maximum refire rounds.
 * @param pacsserver - The PACS server identifier.
 * @param client - The connected ChRIS client.
 * @param events - Progress callbacks.
 * @returns The number of additional firing errors incurred.
 */
export async function retrieve_confirmLoop(
  allTasks: RetrieveTask[],
  retryMax: number,
  pacsserver: string,
  client: Client,
  events: RetrieveWatchEvents = {},
): Promise<number> {
  let extraFiringErrors: number = 0;
  // A series the watch lost sight of is a candidate for exactly the same
  // treatment as one whose confirmation went missing: ask CUBE.
  let retryCandidates: RetrieveTask[] = allTasks.filter(task_isUnseen);
  // The series the watch gave up on because the PACS sent nothing at all,
  // as distinct from the ones it lost sight of: each ends differently in
  // words.
  const silent: Set<RetrieveTask> = new Set(
    retryCandidates.filter((t: RetrieveTask) => t.status === 'pulled' && t.actualFiles === 0),
  );

  // CUBE is asked at least once, whatever the retry count: with no retries
  // the loop below never ran, and every series the watch had not seen
  // finish was declared an error unasked, while its files were landing.
  await retrieveStorage_ask(retryCandidates, events);
  retryCandidates = retryCandidates.filter((t: RetrieveTask) => !t.lonkConfirmed);

  let refired: boolean = false;
  for (let attempt: number = 1; attempt <= retryMax && retryCandidates.length > 0; attempt++) {
    events.retryRound?.(attempt, retryMax, retryCandidates.length);
    refired = true;

    for (const t of retryCandidates) {
      retryTask_reset(t, events);
    }

    extraFiringErrors += await retrieve_fireAndWatch(retryCandidates, pacsserver, client, events, 'retrying');

    retryCandidates = retryCandidates.filter(task_isUnseen);
    await retrieveStorage_ask(retryCandidates, events);
    retryCandidates = retryCandidates.filter((t: RetrieveTask) => !t.lonkConfirmed);
  }

  for (const t of retryCandidates) {
    retryTask_end(t, refired, retryMax, silent, events);
  }
  return extraFiringErrors;
}
