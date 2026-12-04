/**
 * @file The runner: a backend's long jobs, started, kept and stopped by the
 * core (docs/stratus.adoc, D10).
 *
 * A job is an async function the backend hands in, given a context to
 * report progress, write its log, keep what it must remember, and hear a
 * stop. The runner keeps each job's record and whole log under the
 * session's state folder, so a job outlives the command that started it and
 * every surface; a job whose work runs elsewhere (a cloud's own job, an
 * installer's poll) is picked up again after a restart through its source's
 * `resume`. Each source is a task source, so `/proc/<source>` and the tiles
 * show its jobs as they show any task.
 *
 * Starting a job needs the `tasks` tier: the surface the engine runs under
 * says whether its operator granted it, and the runner refuses without it,
 * so no backend starts a job past that door. Stopping is gentle: `kill`
 * aborts the job's signal and the job ends when its current operation does;
 * it is never forced.
 *
 * A job's record is `<source>/<id>.json`, written whole by fond's one
 * writer; each run of a job writes its own log, `<source>/logs/<run>.log`,
 * which the record names (`log`). A restart makes a new run: its record is
 * saved first (the one commit), and only once that commit is confirmed on
 * disk is the previous run's log removed, by the exact name the replaced
 * record gave it. Nothing else is ever removed: no sweep at start, and a
 * record or log that does not read is left as it is. A record written before
 * runs were named reads its log at `<source>/<id>.log`.
 *
 * @module
 */
import { randomBytes } from 'crypto';
import { EventEmitter } from 'events';
// The module object, read at each call, so a test's spy on a removal sees the runner.
import fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { recordFile_write, type RecordWrite } from '@fnndsc/fond';
import { envelope_ok, taskState_isOver, type Task, type TaskProgress, type TaskState } from '@fnndsc/menu';
import { ambient_publish } from './ambient.js';
import { aside_await, surface_get } from './surface.js';
import type { TaskSource } from './backend.js';

/** The model a job's end travels as, on the ambient channel. */
export const JOB_MODEL_KIND: string = 'tasks.job';

/** How many of a job's last log lines its task carries as `logTail`. */
export const JOB_LOG_TAIL_LINES: number = 20;

/**
 * What the runner keeps of one job, on disk and in memory.
 *
 * @property id - Its name in its source, a path segment.
 * @property source - The source's id: the job is `/proc/<source>/<id>`.
 * @property label - What an operator reads it as.
 * @property state - Where it stands.
 * @property progress - How far it has come, when it says.
 * @property started - When it started, ISO 8601.
 * @property ended - When it ended, ISO 8601.
 * @property data - What the job asked to remember (a cloud job's id), read back by `resume`.
 * @property outcome - Its last word: why it failed, or how it ended.
 */
export interface JobRecord {
  id: string;
  source: string;
  label: string;
  state: TaskState;
  progress?: TaskProgress;
  started: string;
  ended?: string;
  data: Record<string, unknown>;
  outcome?: string;
  /** This run's log, `logs/<log>.log` beside the record; absent on a record written before runs were named. */
  log?: string;
}

/** What a running job is handed. */
export interface JobContext {
  /** Aborted when an operator asks the job to stop; the job ends when its current operation does. */
  readonly signal: AbortSignal;
  /** What the job remembered so far (all of it again, after a restart). */
  readonly data: Readonly<Record<string, unknown>>;
  /** Says how far it has come. */
  progress_set(progress: TaskProgress): void;
  /** Writes one line to its log. */
  log_write(line: string): void;
  /** Remembers one value across a restart. */
  data_set(key: string, value: unknown): void;
}

/** A job's work: resolves when done, throws when failed; resolving after its signal aborted is a cancel. */
export type JobRun = (context: JobContext) => Promise<void>;

/**
 * One kind of job a backend runs (stratus: a cluster's build steps).
 *
 * @property id - Its name, and its folder: `/proc/<id>`.
 * @property label - What an operator reads it as.
 * @property resume - Picks a job that was running when the session ended up
 *   again, from its record: the work to go on with, or null when it cannot
 *   go on (it is then marked failed, saying so).
 * @property ungated - Starting one needs no tier: its work is the session's
 *   own lines, which the operator may run anyway (a joblet).
 * @property interrupted - What a job that cannot go on after a restart says.
 * @property notice - The line every surface (or the job's own, `data.origin`)
 *   hears when a job ends; the job's path and state when absent.
 */
export interface JobSource {
  readonly id: string;
  readonly label: string;
  readonly resume?: (record: JobRecord) => JobRun | null;
  readonly ungated?: boolean;
  readonly interrupted?: string;
  readonly notice?: (record: JobRecord) => string;
}

/** Why a job did not start. */
export class JobRefusal extends Error {
  /**
   * @param message - The refusal, as the operator reads it.
   */
  constructor(message: string) {
    super(message);
    this.name = 'JobRefusal';
  }
}

/** What `kill` did. */
export type JobStopResult = 'stopping' | 'already-stopping' | 'not-running' | 'unknown';

/** One job in memory: its record, its log tail, and its stop. */
interface JobEntry {
  record: JobRecord;
  tail: string[];
  controller?: AbortController;
  done?: Promise<JobRecord>;
}

/**
 * The folder the runner keeps a backend's jobs in:
 * `$XDG_STATE_HOME/<backend>/jobs` (`~/.local/state` when unset).
 *
 * @param backendId - The backend's id.
 * @param env - The environment.
 * @returns The folder.
 */
export function jobsRoot_derive(backendId: string, env: NodeJS.ProcessEnv = process.env): string {
  const state: string = env['XDG_STATE_HOME'] || path.join(os.homedir(), '.local', 'state');
  return path.join(state, backendId, 'jobs');
}

/** The folder each source keeps its runs' logs in, beside the records. */
const LOGS_FOLDER: string = 'logs';

/** A run's name: what its log is called, fresh for each start. */
const RUN_NAME: RegExp = /^[0-9a-f]{16}$/;

/** A job's id: one path segment, never `.` or `..`, never a separator. */
const JOB_ID: RegExp = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Where a job's log is, as its record names it.
 *
 * @param root - The runner's folder.
 * @param record - The job's record.
 * @returns The log's path: the run's; for a record written before runs were named (no `log` at all), `<id>.log`;
 * null when its `log` is not a run's name, a log the runner neither reads, writes nor removes.
 */
function logPath_derive(root: string, record: JobRecord): string | null {
  if (record.log === undefined) return path.join(root, record.source, `${record.id}.log`);
  return typeof record.log === 'string' && RUN_NAME.test(record.log) ? path.join(root, record.source, LOGS_FOLDER, `${record.log}.log`) : null;
}

/**
 * Opens a run's log for appending: a log this call creates (`ax`) is set to
 * 0600 through its descriptor, whatever the umask; one already there is
 * opened as it stands, its mode left alone.
 *
 * @param file - The log's path.
 * @returns The open descriptor, for the caller to close.
 * @throws {Error} When the log can be neither created nor opened for appending.
 */
function logFile_open(file: string): number {
  // Created only when not there (`ax`, so one made meanwhile refuses rather than being taken for this call's).
  const fresh: boolean = !fs.existsSync(file);
  const fd: number = fs.openSync(file, fresh ? 'ax' : 'a', 0o600);
  if (!fresh) return fd;
  try {
    fs.fchmodSync(fd, 0o600);
  } catch (error: unknown) {
    fs.closeSync(fd);
    throw error;
  }
  return fd;
}

/**
 * Whether a record read back from `<source>/<id>.json` is that job's: its
 * source the folder it was found in, its id the file's name, its log (when
 * it names one) text. Any other is no job of this runner's, and its files are
 * left as they are.
 *
 * @param value - What the file held.
 * @param source - The folder's source.
 * @param id - The file's name, without `.json`.
 * @returns Whether it is that job's record.
 */
function record_fits(value: unknown, source: string, id: string): value is JobRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record: Partial<JobRecord> = value;
  return record.source === source && record.id === id && (record.log === undefined || typeof record.log === 'string');
}

/** A log that read: its lines (none for a log not yet written). */
interface LogLines {
  /** Its lines. */
  readonly lines: string[];
}

/** A log that did not read: why, never the empty log it is not. */
interface LogUnread {
  /** Why it did not read (the system's code). */
  readonly unread: string;
}

/** A log read back: its lines, or why it did not read. */
type LogRead = LogLines | LogUnread;

/**
 * The line a log that did not read stands as, in its tail and when served.
 *
 * @param why - Why it did not read.
 * @returns The line.
 */
function logUnread_say(why: string): string {
  return `(its log did not read: ${why})`;
}

/** The runner: every job source of one session. */
export class JobRunner {
  private readonly entries: Map<string, JobEntry> = new Map();
  private readonly events: EventEmitter = new EventEmitter();

  /**
   * @param root - The folder its records and logs live in.
   * @param sources - The backend's job sources.
   * @param allowed - Whether starting a job is allowed now (the `tasks` tier).
   */
  constructor(
    private readonly root: string,
    private readonly sources: ReadonlyArray<JobSource>,
    private readonly allowed: () => boolean = (): boolean => surface_get().capabilities.tasks === true,
  ) {
    this.events.setMaxListeners(0);
    for (const source of sources) this.records_load(source.id);
  }

  /**
   * A job source by id.
   *
   * @param id - Its id.
   * @returns It, or undefined.
   */
  private source_find(id: string): JobSource | undefined {
    return this.sources.find((candidate: JobSource): boolean => candidate.id === id);
  }

  /**
   * A job's key in the map.
   *
   * @param source - Its source's id.
   * @param id - Its id.
   * @returns The key.
   */
  private key_format(source: string, id: string): string {
    return `${source}/${id}`;
  }

  /**
   * A source's folder, or its logs folder, made when missing.
   *
   * @param source - Its id.
   * @param logs - Its logs folder rather than the source's.
   * @returns The folder.
   */
  private folder_make(source: string, logs: boolean = false): string {
    const folder: string = logs ? path.join(this.root, source, LOGS_FOLDER) : path.join(this.root, source);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    return folder;
  }

  /**
   * Reads a source's records back from disk.
   *
   * @param source - Its id.
   */
  private records_load(source: string): void {
    const folder: string = path.join(this.root, source);
    if (!fs.existsSync(folder)) return;
    for (const name of fs.readdirSync(folder).filter((file: string): boolean => file.endsWith('.json'))) {
      const id: string = name.slice(0, -'.json'.length);
      if (!JOB_ID.test(id)) continue;
      let value: unknown;
      try {
        value = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf-8'));
      } catch {
        // A torn record is no job; the next start of that id replaces it.
        continue;
      }
      // A record naming another source or id is no job of this folder's: never loaded, so nothing is read or removed by it.
      if (!record_fits(value, source, id)) continue;
      const read: LogRead = this.logLines_read(value);
      const tail: string[] = 'lines' in read ? read.lines.slice(-JOB_LOG_TAIL_LINES) : [logUnread_say(read.unread)];
      this.entries.set(this.key_format(source, id), { record: value, tail });
    }
  }

  /**
   * A job's log, as lines: the one its record names.
   *
   * @param record - The job's record.
   * @returns The lines (none when the run wrote none), or why the log did not read: never removed for it.
   */
  private logLines_read(record: JobRecord): LogRead {
    const file: string | null = logPath_derive(this.root, record);
    if (file === null) return { unread: 'its record names no run log' };
    try {
      return { lines: fs.readFileSync(file, 'utf-8').split('\n').filter((line: string): boolean => line !== '') };
    } catch (error: unknown) {
      const code: unknown = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      // A log not there is a run that wrote nothing; any other failure is said, not taken for an empty log.
      return code === 'ENOENT' ? { lines: [] } : { unread: typeof code === 'string' ? code : 'an error' };
    }
  }

  /**
   * Makes a run's log ready to be written: its folder made and the file itself opened for appending (created empty
   * when new), so a log with nowhere to go (a logs folder that is not writable, a file in its place) is known before
   * anything depends on it. A log this call creates is given 0600 through its descriptor, so no umask leaves it
   * unwritable; a log already there (a run picked up again) keeps its mode. A record whose log names no run has none
   * to prepare.
   *
   * @param record - The job's record.
   * @throws {Error} When the folder cannot be made or the log cannot be opened for appending.
   */
  private runLog_prepare(record: JobRecord): void {
    const file: string | null = logPath_derive(this.root, record);
    if (file === null) return;
    this.folder_make(record.source, record.log !== undefined);
    const fd: number = logFile_open(file);
    fs.closeSync(fd);
  }

  /**
   * Saves a job's record, by fond's one writer.
   *
   * @param entry - The job.
   * @returns Whether the save is confirmed on disk.
   */
  private record_save(entry: JobEntry): RecordWrite {
    return recordFile_write(path.join(this.folder_make(entry.record.source), `${entry.record.id}.json`), `${JSON.stringify(entry.record, null, 2)}\n`);
  }

  /**
   * Adds a line to a job's log, on disk and in its tail, and tells anyone following; a failed write to disk is
   * no failure of the job.
   *
   * @param entry - The job.
   * @param line - The line.
   */
  private log_append(entry: JobEntry, line: string): void {
    const stamped: string = `${new Date().toISOString().slice(11, 19)} ${line}`;
    const file: string | null = logPath_derive(this.root, entry.record);
    try {
      // The folder was made before the run's record was committed; a log that cannot be written never stops the job's record.
      if (file !== null) fs.appendFileSync(file, `${stamped}\n`, { mode: 0o600 });
    } catch {
      // The line is still in the tail and heard by anyone following.
    }
    entry.tail.push(stamped);
    if (entry.tail.length > JOB_LOG_TAIL_LINES) entry.tail.shift();
    this.events.emit(`log:${this.key_format(entry.record.source, entry.record.id)}`, stamped);
  }

  /**
   * Runs a job's work to its end and records how it ended.
   *
   * @param entry - The job.
   * @param run - Its work.
   * @returns Its record at the end.
   */
  private async work_run(entry: JobEntry, run: JobRun): Promise<JobRecord> {
    const controller: AbortController = new AbortController();
    entry.controller = controller;
    const context: JobContext = {
      signal: controller.signal,
      data: entry.record.data,
      progress_set: (progress: TaskProgress): void => { entry.record.progress = progress; this.record_save(entry); },
      log_write: (line: string): void => { this.log_append(entry, line); },
      data_set: (key: string, value: unknown): void => { entry.record.data[key] = value; this.record_save(entry); },
    };
    try {
      await run(context);
      entry.record.state = controller.signal.aborted ? 'cancelled' : 'done';
      entry.record.outcome = controller.signal.aborted ? 'stopped when asked' : 'done';
    } catch (error: unknown) {
      entry.record.state = controller.signal.aborted ? 'cancelled' : 'failed';
      entry.record.outcome = error instanceof Error ? error.message : String(error);
      this.log_append(entry, `${entry.record.state}: ${entry.record.outcome}`);
    }
    entry.record.ended = new Date().toISOString();
    delete entry.controller;
    this.record_save(entry);
    this.events.emit(`end:${this.key_format(entry.record.source, entry.record.id)}`, entry.record);
    // Every surface hears a job end, as it hears a chime: a line and its
    // model. A job that names the surface it was started on tells it alone.
    const source: JobSource | undefined = this.source_find(entry.record.source);
    const notice: string = source?.notice?.(entry.record)
      ?? `/proc/${entry.record.source}/${entry.record.id}: ${entry.record.state}${entry.record.state === 'done' ? '' : ` (${entry.record.outcome ?? ''})`}`;
    const origin: unknown = entry.record.data.origin;
    ambient_publish({
      kind: 'envelope',
      envelope: envelope_ok(`${notice}\n`, { kind: JOB_MODEL_KIND, data: { ...entry.record } }),
      ...(typeof origin === 'string' ? { origin } : {}),
    });
    return entry.record;
  }

  /**
   * Starts a job.
   *
   * @param source - Its source's id.
   * @param id - Its id (a path segment); a job of that id that has ended is replaced.
   * @param label - What an operator reads it as.
   * @param run - Its work.
   * @param data - What it starts out remembering.
   * @returns Its record as it starts; `finished` resolves with its record at the end.
   * @throws JobRefusal - Without the `tasks` tier, for an unknown source, or while that id still runs.
   */
  job_start(source: string, id: string, label: string, run: JobRun, data: Record<string, unknown> = {}): { record: JobRecord; finished: Promise<JobRecord> } {
    const kind: JobSource | undefined = this.source_find(source);
    if (kind === undefined) throw new JobRefusal(`${id}: no task source ${source}`);
    if (kind.ungated !== true && !this.allowed()) throw new JobRefusal(`${id}: Operation not permitted: starting a task needs the tasks tier (calypso --host-control tasks)`);
    if (!JOB_ID.test(id)) throw new JobRefusal(`${id}: a task's name is letters, digits, '.', '_' and '-'`);
    const existing: JobEntry | undefined = this.entries.get(this.key_format(source, id));
    if (existing !== undefined && !taskState_isOver(existing.record.state)) throw new JobRefusal(`${id}: already running (/proc/${source}/${id})`);
    // A new run, its own log: the record saved first is the one commit, and nothing is removed before it.
    const entry: JobEntry = { record: { id, source, label, state: 'running', started: new Date().toISOString(), data: { ...data }, log: randomBytes(8).toString('hex') }, tail: [] };
    let saved: RecordWrite;
    try {
      // Its log is made writable first: a start whose log has nowhere to go is refused before anything is committed,
      // the record and log it would replace untouched.
      this.runLog_prepare(entry.record);
      saved = this.record_save(entry);
    } catch (error: unknown) {
      throw new JobRefusal(`${id}: its record could not be saved (${error instanceof Error ? error.message : String(error)}); nothing was started, and the job it would replace is as it was`);
    }
    this.entries.set(this.key_format(source, id), entry);
    if (existing !== undefined) this.previousLog_retire(existing.record, saved);
    entry.done = this.work_run(entry, run);
    return { record: { ...entry.record }, finished: entry.done };
  }

  /**
   * Removes the log of the run a new one replaced, by the exact name its record gave it, once the new record's
   * commit is confirmed on disk. An unconfirmed commit keeps it (the old record may be what a restart finds); a
   * removal that fails is no failure of the start: the log stays, and nothing else is ever removed for it.
   *
   * @param replaced - The record the new run replaced.
   * @param saved - The new record's save.
   */
  private previousLog_retire(replaced: JobRecord, saved: RecordWrite): void {
    const file: string | null = logPath_derive(this.root, replaced);
    // A log its record names no run of, or one that does not read, is not known to be the runner's: kept.
    if (!saved.durable || file === null || 'unread' in this.logLines_read(replaced)) return;
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // Left as it is: a stale log is harmless, and only this exact name was ever the runner's to remove.
    }
  }

  /**
   * Picks up the jobs that were running when the session last ended: each
   * source's `resume` gives the work to go on with, or the job is marked
   * failed, saying why. Run once, after the surface is installed.
   *
   * @returns How many went on.
   */
  jobs_resume(): number {
    let resumed: number = 0;
    for (const entry of this.entries.values()) {
      if (taskState_isOver(entry.record.state) || entry.controller !== undefined) continue;
      const source: JobSource | undefined = this.sources.find((candidate: JobSource): boolean => candidate.id === entry.record.source);
      const run: JobRun | null = source?.resume?.(entry.record) ?? null;
      if (run === null || (source?.ungated !== true && !this.allowed())) {
        entry.record.state = 'failed';
        entry.record.ended = new Date().toISOString();
        entry.record.outcome = run === null
          ? source?.interrupted ?? 'interrupted: the session ended while it ran, and it cannot be picked up again'
          : 'interrupted: the session restarted without the tasks tier';
        this.log_append(entry, `failed: ${entry.record.outcome}`);
        this.record_save(entry);
        continue;
      }
      try {
        // A run picked up again may find its logs folder gone: made again, so its lines are kept.
        this.runLog_prepare(entry.record);
      } catch {
        // Its lines still reach its tail and anyone following.
      }
      this.log_append(entry, 'picked up again after a restart');
      entry.done = this.work_run(entry, run);
      resumed++;
    }
    return resumed;
  }

  /**
   * Asks a running job to stop.
   *
   * @param source - Its source.
   * @param id - Its id.
   * @returns What happened.
   */
  job_stop(source: string, id: string): JobStopResult {
    const entry: JobEntry | undefined = this.entries.get(this.key_format(source, id));
    if (entry === undefined) return 'unknown';
    if (entry.controller === undefined) return 'not-running';
    if (entry.controller.signal.aborted) return 'already-stopping';
    this.log_append(entry, 'asked to stop; it ends when its current operation does');
    entry.controller.abort();
    return 'stopping';
  }

  /**
   * One job's record.
   *
   * @param source - Its source.
   * @param id - Its id.
   * @returns A copy, or undefined.
   */
  job_get(source: string, id: string): JobRecord | undefined {
    const entry: JobEntry | undefined = this.entries.get(this.key_format(source, id));
    return entry === undefined ? undefined : { ...entry.record, data: { ...entry.record.data } };
  }

  /**
   * Every job, or one source's.
   *
   * @param source - A source's id; absent, all.
   * @returns Copies of their records, newest first.
   */
  jobs_list(source?: string): JobRecord[] {
    return [...this.entries.values()]
      .filter((entry: JobEntry): boolean => source === undefined || entry.record.source === source)
      .map((entry: JobEntry): JobRecord => ({ ...entry.record, data: { ...entry.record.data } }))
      .sort((a: JobRecord, b: JobRecord): number => b.started.localeCompare(a.started));
  }

  /**
   * Follows a job, as `tail -f` does: its last lines kept in memory first,
   * then each new one, then its end.
   *
   * @param source - Its source.
   * @param id - Its id.
   * @param onLine - Hears each new line.
   * @param signal - Stops following (the job goes on).
   * @returns Its record at the end, or at the moment following stopped.
   */
  job_follow(source: string, id: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<JobRecord | undefined> {
    const key: string = this.key_format(source, id);
    const entry: JobEntry | undefined = this.entries.get(key);
    if (entry === undefined) return Promise.resolve(undefined);
    for (const line of entry.tail) onLine(line);
    if (taskState_isOver(entry.record.state)) return Promise.resolve({ ...entry.record });
    // A follow asked to stop before it began (a STOP between a question's answer and the job's start) ends at once.
    if (signal?.aborted === true) return Promise.resolve({ ...entry.record });
    return new Promise((resolve: (record: JobRecord) => void): void => {
      const line_hear = (line: string): void => onLine(line);
      const finish = (): void => {
        this.events.off(`log:${key}`, line_hear);
        this.events.off(`end:${key}`, finish);
        signal?.removeEventListener('abort', finish);
        resolve({ ...entry.record });
      };
      this.events.on(`log:${key}`, line_hear);
      this.events.on(`end:${key}`, finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }

  /**
   * Follows a job as {@link job_follow} does, but out of the session's turn
   * between its lines: a follow is waiting, not working, so other lines run
   * while the job is quiet (a pane's reads among them). Each line heard is
   * given to `onLine` once the follower has its turn again.
   *
   * @param source - Its source.
   * @param id - Its id.
   * @param onLine - Hears each line, in the follower's turn.
   * @param signal - Stops following (the job goes on).
   * @returns Its record at the end, or at the moment following stopped.
   */
  async job_followAside(source: string, id: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<JobRecord | undefined> {
    const heard: string[] = [];
    let wake: (() => void) | null = null;
    const nudge = (): void => { const woken: (() => void) | null = wake; wake = null; woken?.(); };
    let over: boolean = false;
    let ended: JobRecord | undefined;
    void this.job_follow(source, id, (line: string): void => { heard.push(line); nudge(); }, signal).then((record: JobRecord | undefined): void => {
      ended = record;
      over = true;
      nudge();
    });
    for (;;) {
      while (heard.length > 0) onLine(heard.shift() as string);
      if (over) return ended;
      await aside_await(new Promise<void>((resolve: () => void): void => {
        wake = resolve;
        if (heard.length > 0 || over) nudge();
      }));
    }
  }

  /**
   * A job's log, whole.
   *
   * @param source - Its source.
   * @param id - Its id.
   * @returns The log, or null when there is none.
   */
  log_read(source: string, id: string): string | null {
    const entry: JobEntry | undefined = this.entries.get(this.key_format(source, id));
    if (entry === undefined) return null;
    const read: LogRead = this.logLines_read(entry.record);
    return 'lines' in read ? read.lines.map((line: string): string => `${line}\n`).join('') : `${logUnread_say(read.unread)}\n`;
  }

  /**
   * The job sources as task sources, for `/proc` and the tiles.
   *
   * @returns One task source per job source.
   */
  taskSources_get(): TaskSource[] {
    return this.sources.map((source: JobSource): TaskSource => ({
      id: source.id,
      label: source.label,
      list: async (): Promise<Task[]> => this.jobs_list(source.id).map((record: JobRecord): Task => this.task_build(record)),
      log: async (id: string): Promise<string | null> => this.log_read(source.id, id),
    }));
  }

  /**
   * A job as a task.
   *
   * @param record - Its record.
   * @returns The task.
   */
  private task_build(record: JobRecord): Task {
    const entry: JobEntry | undefined = this.entries.get(this.key_format(record.source, record.id));
    return {
      id: record.id,
      label: record.label,
      state: record.state,
      ...(record.progress !== undefined ? { progress: record.progress } : {}),
      started: record.started,
      ...(record.ended !== undefined ? { ended: record.ended } : {}),
      ...(entry !== undefined && entry.tail.length > 0 ? { logTail: entry.tail.map((line: string): string => `${line}\n`).join('') } : {}),
    };
  }
}

let installed: JobRunner | null = null;

/**
 * Installs the session's runner.
 *
 * @param runner - The runner, or null to remove it.
 */
export function runner_install(runner: JobRunner | null): void {
  installed = runner;
}

/**
 * The session's runner.
 *
 * @returns It, or null when the backend runs no jobs.
 */
export function runner_get(): JobRunner | null {
  return installed;
}
