/**
 * @file How a pull ends, as the PACS pane reads it: the job's end parsed from its envelope, the reason it says, the pull line a press sends, and the series UID a pulled folder's name carries.
 *
 * Key components:
 * - `jobEnd_parse`, `pullEndReason_derive`: a pull job's end and what it says.
 * - `pullLine_compose`, `seriesUid_read`: the line a press sends, the UID a folder carries.
 *
 * Typical usage:
 * ```ts
 * const end = jobEnd_parse(envelope);
 * ```
 *
 * Dependencies: `@fnndsc/menu`'s envelopes and quoting; the pane's pulls (`badges.ts`) use it.
 *
 * @module
 */
import { type WireEnvelope, arg_quote } from '@fnndsc/menu';

import { PULL_ENDED_REASON } from './badge.js';

/** The model a session's notice of a job's end carries (brasa's `JOB_MODEL_KIND`). */
export const JOB_MODEL_KIND: string = 'tasks.job';

/** The jobs a line sent to the background runs as (brasa's `JOBLETS_SOURCE_ID`). */
export const JOBLETS_SOURCE: string = 'joblets';

/**
 * A job's end as the session announces it (`tasks.job`), as far as a pull's
 * press reads it.
 *
 * @example
 * ```ts
 * const end: JobEnd = { source: 'joblets', label: 'pull /net/pacs/q', state: 'failed', outcome: 'exit 1' };
 * ```
 */
export interface JobEnd {
  /** The kind of job: `joblets` for a line sent to the background. */
  readonly source: string;
  /** What ran: a joblet's line, without its `&`. */
  readonly label: string;
  /** How it ended: `done`, `failed` or `cancelled`. */
  readonly state: string;
  /** Its last word: the error a failed line ended with. */
  readonly outcome?: string;
}

/**
 * Reads a job's end out of a session notice.
 *
 * @param envelope - An ambient envelope.
 * @returns The end, or null when the envelope is not a job's end.
 *
 * @example
 * ```ts
 * jobEnd_parse({ status: 'ok', rendered: '[1]+ Done  pull /q\n', model: { kind: 'tasks.job', data: { source: 'joblets', label: 'pull /q', state: 'done' } } });
 * // { source: 'joblets', label: 'pull /q', state: 'done' }
 * ```
 */
export function jobEnd_parse(envelope: WireEnvelope): JobEnd | null {
  if (envelope.model?.kind !== JOB_MODEL_KIND) return null;
  const data: unknown = envelope.model.data;
  if (typeof data !== 'object' || data === null) return null;
  const record: Record<string, unknown> = data as Record<string, unknown>;
  const { source, label, state, outcome } = record;
  if (typeof source !== 'string' || typeof label !== 'string' || typeof state !== 'string') return null;
  return { source, label, state, ...(typeof outcome === 'string' ? { outcome } : {}) };
}

/**
 * Why the series a pull queued ended, from how the pull's joblet ended: the
 * pull's own error when it failed.
 *
 * @param end - The joblet's end.
 * @returns The reason each series still in flight is settled with.
 *
 * @example
 * ```ts
 * pullEndReason_derive({ source: 'joblets', label: 'pull /q', state: 'failed', outcome: 'pull: no PACS server chosen' });
 * // 'the pull failed: pull: no PACS server chosen'
 * ```
 */
export function pullEndReason_derive(end: JobEnd): string {
  if (end.state === 'failed') return `the pull failed: ${end.outcome ?? 'it gave no reason'}`;
  if (end.state === 'cancelled') return 'the pull was stopped before it said what became of this series';
  return PULL_ENDED_REASON;
}

/**
 * The line a joblet runs for a background line: without its `&`, as the
 * session records it and names it when it ends.
 *
 * @param line - The line as sent (`pull "/net/pacs/…" &`).
 * @returns The joblet's line.
 *
 * @example
 * ```ts
 * const press: PullPress = { line: jobletLine_derive(line), seriesUIDs: new Set(seriesUIDs) };
 * ```
 */
export function jobletLine_derive(line: string): string {
  return line.trimEnd().replace(/&$/, '').trim();
}

/**
 * The line a PULL sends: every path quoted as one word, then `&`, since a
 * retrieve runs as a joblet (#1273). A series' path carries its description,
 * which holds spaces, quotes and `$` as often as not (`SAG T1`).
 *
 * @param paths - The VFS paths to pull.
 * @returns The line.
 *
 * @example
 * ```ts
 * pullLine_compose(['/net/pacs/queries/q_qid:7/study/SAG T1']); // "pull '/net/pacs/queries/q_qid:7/study/SAG T1' &"
 * ```
 */
export function pullLine_compose(paths: ReadonlyArray<string>): string {
  return `pull ${paths.map((path: string): string => arg_quote(path)).join(' ')} &`;
}

/**
 * A pull pressed for in this pane, held from the press to its end.
 *
 * @example
 * ```ts
 * private readonly pullPresses: PullPress[] = [];
 * ```
 */
export interface PullPress {
  /** The joblet's line, as the session names it when it ends. */
  readonly line: string;
  /** The series the press queued. */
  readonly seriesUIDs: ReadonlySet<string>;
}

/** A pull's console line as shown while ANON is on: it names no series. */
export const PULL_LINE_HIDDEN: string = 'pull ‹anonymised series› &';

/** The series folder of a PACS answer's path: `Series_<UID>_<description>`. */
export const SERIES_FOLDER: RegExp = /\/Series_([^_/]+)_[^/]*$/;

/**
 * A series' real UID, read from the path its row acts on.
 *
 * @param vfsPath - The series' path, when it has one.
 * @returns The UID, or null when the path names none.
 *
 * @example
 * ```ts
 * const real: string | null = seriesUid_read(series.vfsPath);
 * ```
 */
export function seriesUid_read(vfsPath: string | undefined): string | null {
  return vfsPath === undefined ? null : (SERIES_FOLDER.exec(vfsPath)?.[1] ?? null);
}
