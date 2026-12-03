/**
 * @file The PACS pane's pulls (docs/aegis.adoc): a series or a study pressed into a pull line (the real UID kept in the pane, a stand-in shown under ANON), each series' badge following the pull's progress by that real UID, and a pull's end said in words that never name what ANON withholds. Built and held by the panel; reached through its face.
 *
 * Key components:
 * `PacsBadges`: pull presses, badge states by real UID, and a pull's end in words.
 *
 * Typical usage:
 * ```ts
 * this.badges.progress_observe(message);
 * ```
 *
 * Dependencies: the pane's face (`face.ts`), the badge and pull-end modules.
 *
 * @module
 */
import { ansi_strip } from '@fnndsc/menu';
import type { PacsSeries, WireEnvelope } from '@fnndsc/menu';

import { type BadgeState, badge_checkIsInFlight, badgeText_compose, badge_checkIsFault, badgeState_settle, badgeElement_register, badgeStateLast, badge_paint, badgeElements_paint, progress_deriveFromState } from './badge.js';
import type { PacsFace } from './face.js';
import { JOBLETS_SOURCE, type JobEnd, jobEnd_parse, pullEndReason_derive, jobletLine_derive, pullLine_compose, type PullPress, PULL_LINE_HIDDEN } from './pullEnd.js';
import { seriesVerbs_offered, seriesPulled_mark } from './series.js';
import type { ProgressMessage } from '../../calypso/client.js';
import type { ListingProgress } from '../roster/row.js';
import { PACS_SERIES_ROSTER, verbRule_get } from '../roster/verbs.js';

/**
 * The PACS pane's pulls: what a press sends, how each series' badge follows its pull, and how a pull's end is said.
 *
 * @example
 * ```ts
 * private readonly badges: PacsBadges = new PacsBadges(this.face);
 * ```
 */
export class PacsBadges {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: PacsFace) {}

  public readonly badgeStates: Map<string, BadgeState> = new Map();

  /** The series each pull in flight has reported on, by the pull's command id. */
  private readonly pullSeries: Map<string, Set<string>> = new Map();

  /** The pulls pressed here that have not ended, oldest first. */
  private readonly pullPresses: PullPress[] = [];

  /** The badges this pane built for its own rows: the ones a fault's PULL rides. */
  private readonly ownBadges: WeakSet<HTMLElement> = new WeakSet();

  /** Per-series progress, seeded from the model and driven by the wire. */
  public readonly seriesProgress: Map<string, ListingProgress> = new Map();

  /**
   * Drives the per-series badges and the level progress from typed
   * retrieve progress.
   *
   * @param message - A progress message; pull messages carry the series UID.
   *
   * @example
   * ```ts
   * this.badges.progress_observe(...args);
   * ```
   */
  public progress_observe(message: ProgressMessage): void {
    if (message.operation !== 'pull') return;
    if (message.itemId === undefined) {
      this.pullEnd_observe(message);
      return;
    }
    // Per-series messages stay in the 'watching' phase for their whole
    // life; the terminal states arrive in `status`, so that is the truth
    // the badge follows.
    const status: string = message.status ?? 'running';
    const state: BadgeState = { status };
    if (message.current !== undefined) state.current = message.current;
    if (message.total !== undefined) state.total = message.total;
    if (message.reason !== undefined) state.reason = this.reason_screen(message.reason);
    const followed: Set<string> = this.pullSeries.get(message.id) ?? new Set();
    followed.add(message.itemId);
    this.pullSeries.set(message.id, followed);
    this.end_note(message.itemId, state);
    this.badgeState_set(message.itemId, state);
    // A retrieve that finished has changed what the row can do. Repaint it
    // now rather than waiting for the operator to ask the same question
    // again, which is what the verbs used to require. The folder, when the
    // kernel names it, is what puts IMAGE on the row.
    if (status === 'done' && this.face.model !== null
      && seriesPulled_mark(this.face.model, message.itemId, message.current ?? message.total, message.path)) {
      this.face.results_repaint();
    }
  }

  /**
   * Takes a pull's own end: the message that carries no series.
   *
   * Every series a pull followed has its own last word by then. One the
   * pane still holds as in flight has not, and nothing further will come
   * for it, so it is settled as ended here: a bar never moves for a pull
   * that is over.
   *
   * @param message - A pull progress message with no series.
   */
  private pullEnd_observe(message: ProgressMessage): void {
    if (message.phase !== 'complete' && message.phase !== 'failed') return;
    const followed: Set<string> | undefined = this.pullSeries.get(message.id);
    if (followed === undefined) return;
    this.pullSeries.delete(message.id);
    for (const seriesUID of followed) {
      const held: BadgeState | undefined = this.badgeStates.get(seriesUID);
      const settled: BadgeState | null = held === undefined ? null : badgeState_settle(held);
      if (settled === null) continue;
      this.end_note(seriesUID, settled);
      this.badgeState_set(seriesUID, settled);
    }
  }

  /**
   * Says in the console why a series' pull ended without its files, once:
   * a badge's title is out of reach of a finger, and the reason is the
   * operator's next move.
   *
   * @param seriesUID - The series.
   * @param state - The state about to be recorded for it.
   */
  private end_note(seriesUID: string, state: BadgeState): void {
    if (state.reason === undefined || state.status === 'done' || badge_checkIsInFlight(state)) return;
    const held: BadgeState | undefined = this.badgeStates.get(seriesUID);
    if (held !== undefined && held.status === state.status && held.reason === state.reason) return;
    this.face.handlers.note(`pull: ${this.series_describe(seriesUID)}: ${badgeText_compose(state)}, ${state.reason}`);
  }

  /**
   * Records what a series is doing, repaints its badge, and re-sums the
   * study it belongs to.
   *
   * The record is what survives a re-render: sorting the listing rebuilds
   * every badge, and a badge rebuilt from nothing would forget a retrieve
   * still in flight.
   *
   * @param seriesUID - The series.
   * @param state - What it is doing now.
   *
   * @example
   * ```ts
   * this.badges.badgeState_set(series.seriesUID, { status: 'done', ...(series.pulledFiles !== undefined ? { total: series.pulledFiles } : {}) });
   * ```
   */
  public badgeState_set(seriesUID: string, state: BadgeState): void {
    this.badgeStates.set(seriesUID, state);
    badgeStateLast.set(seriesUID, state);
    this.seriesProgress.set(seriesUID, progress_deriveFromState(state, this.seriesProgress.get(seriesUID)));
    // Every badge for this series, in every pane showing it.
    badgeElements_paint(seriesUID, (badge: HTMLElement): void => this.badge_paint(badge, state, seriesUID));
    for (const [key, track] of this.face.studyTracks) {
      if (track.uids.includes(seriesUID)) this.face.columns.studyTrack_paint(key);
    }
    for (const [key, track] of this.face.patientTracks) {
      if (track.uids.includes(seriesUID)) this.face.columns.patientTrack_paint(key);
    }
  }

  /**
   * Builds a series' STATE cell.
   *
   * @param series - The series.
   * @returns The badge element, registered so the wire can repaint it.
   *
   * @example
   * ```ts
   * (series: PacsSeries): HTMLElement => this.face.badges.badge_build(series),
   * ```
   */
  public badge_build(series: PacsSeries): HTMLElement {
    const badge: HTMLSpanElement = document.createElement('span');
    badge.className = 'pacs-badge';
    if (series.pulled === true) {
      // Already home: a filled bar says so, and the action is gather, not pull.
      const bar: HTMLSpanElement = document.createElement('span');
      bar.className = 'pacs-bar-full';
      const note: HTMLSpanElement = document.createElement('span');
      note.className = 'pacs-badge-note';
      note.textContent = series.pulledFiles !== undefined
        ? `✓ ${series.pulledFiles} IN CUBE`
        : '✓ IN CUBE';
      badge.append(bar, note);
      badge.dataset['state'] = 'done';
      return badge;
    }
    badgeElement_register(series.seriesUID, badge);
    this.ownBadges.add(badge);
    // A series nothing has been asked of still gets a track, dimmed. An
    // empty cell reads as a column that does not apply here; a dim track
    // reads as nothing has happened yet, which is the truth.
    this.badge_paint(badge, this.badgeStates.get(series.seriesUID) ?? { status: 'idle' }, series.seriesUID);
    return badge;
  }

  /**
   * Paints a badge from what its series is doing (the module's painter),
   * and gives a fault on one of this pane's own rows its PULL.
   *
   * The fault is the row's news and PULL its way on, so the two stand
   * together: the row's verbs are in the frame's row zone, a reach away
   * from the row, and a NOT RECEIVED read as quietly as a row in progress.
   * The capsule is the row's own PULL, offered only where that is. A
   * cohort's row of the same series is painted but given no PULL: the
   * cohort pulls its own way.
   *
   * @param badge - The badge element.
   * @param state - The series' state.
   * @param seriesUID - The series.
   */
  private badge_paint(badge: HTMLElement, state: BadgeState, seriesUID: string): void {
    badge_paint(badge, state);
    if (!this.ownBadges.has(badge) || !badge_checkIsFault(state)) return;
    const series: PacsSeries | undefined = this.series_find(seriesUID);
    if (series === undefined || series.vfsPath === undefined || !seriesVerbs_offered(series).pull) return;
    const capsule: HTMLButtonElement = document.createElement('button');
    capsule.className = 'listing-action';
    capsule.textContent = verbRule_get(PACS_SERIES_ROSTER, 'pull').label({ inCube: false, folderKnown: false, addressable: true });
    capsule.title = 'Pull this series again';
    capsule.addEventListener('click', (event: Event): void => {
      // The row's own activation is a different gesture from its verb.
      event.stopPropagation();
      this.seriesPull_press(series);
    });
    badge.append(capsule);
  }

  /**
   * The series the answer holds under a UID.
   *
   * @param seriesUID - The series.
   * @returns It, or undefined when the answer on stage does not hold it.
   */
  private series_find(seriesUID: string): PacsSeries | undefined {
    for (const study of this.face.model?.studies ?? []) {
      const found: PacsSeries | undefined = study.series.find((series: PacsSeries): boolean => series.seriesUID === seriesUID);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /**
   * Pulls one series: its row's PULL, and a fault's.
   *
   * @param series - The series.
   *
   * @example
   * ```ts
   * this.badges.seriesPull_press(...args);
   * ```
   */
  public seriesPull_press(series: PacsSeries): void {
    if (series.vfsPath === undefined) return;
    this.pull_press([series.vfsPath], [series.seriesUID]);
  }

  /**
   * Sends a pull the operator pressed for and queues its series, and holds
   * the press until the pull ends so that every series it queued is given
   * an end.
   *
   * A pull is a joblet (#1273): the press answers at once with its start,
   * and the pull's end is the session's notice of the joblet's end. A pull
   * refused at its start, or one that ended before it said a word of a
   * series (a CUBE error, no PACS chosen, a `kill`), would otherwise leave
   * that series QUEUED with its bar pacing, for good.
   *
   * @param paths - What to pull: the VFS paths of a study or of series.
   * @param seriesUIDs - The series it queues.
   *
   * @example
   * ```ts
   * this.face.badges.pull_press(
   * ```
   */
  public pull_press(paths: ReadonlyArray<string>, seriesUIDs: ReadonlyArray<string>): void {
    const line: string = pullLine_compose(paths);
    // A fetch, not a choice: the badges queue, the cohort is untouched.
    for (const seriesUID of seriesUIDs) this.badgeState_set(seriesUID, { status: 'queued' });
    const press: PullPress = { line: jobletLine_derive(line), seriesUIDs: new Set(seriesUIDs) };
    this.pullPresses.push(press);
    // Under ANON the console says a series was asked for, never its path.
    void this.face.handlers.pull_run(line, this.private_is() ? PULL_LINE_HIDDEN : line).then(
      (envelopes: ReadonlyArray<WireEnvelope>): void => {
        const refused: WireEnvelope | undefined = envelopes.find((envelope: WireEnvelope): boolean => envelope.status === 'error');
        if (refused === undefined) return;
        const said: string = ansi_strip(`${refused.renderedErr ?? ''}${refused.rendered}`).trim();
        this.press_end(press, `the pull could not start: ${said !== '' ? said : 'the session refused it'}`);
      },
      (error: unknown): void => {
        this.press_end(press, `the pull could not start: ${error instanceof Error ? error.message : String(error)}`);
      },
    );
  }

  /**
   * Takes a job's end: when it is the joblet of a pull pressed here, every
   * series that press queued is given an end.
   *
   * @param envelope - The session's notice of a job's end (`tasks.job`).
   *
   * @example
   * ```ts
   * panel.jobEnd_observe({ status: 'ok', rendered: '[1]+ Failed (exit 1): no PACS\n', model: { kind: 'tasks.job', data: { source: 'joblets', label: 'pull /q', state: 'failed', outcome: 'no PACS' } } });
   * ```
   */
  public jobEnd_observe(envelope: WireEnvelope): void {
    const end: JobEnd | null = jobEnd_parse(envelope);
    if (end === null || end.source !== JOBLETS_SOURCE) return;
    // Two presses of one line are two joblets of the same series; whichever
    // ends first stands for the older press, since both queued the same rows.
    const press: PullPress | undefined = this.pullPresses.find((held: PullPress): boolean => held.line === end.label);
    if (press === undefined) return;
    this.press_end(press, pullEndReason_derive(end));
  }

  /**
   * Ends a press: every series it queued that is still in flight, and that
   * no later press still open has queued, is settled with the reason.
   *
   * @param press - The press.
   * @param reason - Why its series ended: the pull's own error when it had one.
   */
  private press_end(press: PullPress, reason: string): void {
    const shown: string = this.reason_screen(reason);
    const at: number = this.pullPresses.indexOf(press);
    if (at < 0) return;
    this.pullPresses.splice(at, 1);
    for (const seriesUID of press.seriesUIDs) {
      if (this.pullPresses.some((open: PullPress): boolean => open.seriesUIDs.has(seriesUID))) continue;
      const held: BadgeState | undefined = this.badgeStates.get(seriesUID);
      const settled: BadgeState | null = held === undefined ? null : badgeState_settle(held, shown);
      if (settled === null) continue;
      this.end_note(seriesUID, settled);
      this.badgeState_set(seriesUID, settled);
    }
    this.face.shownActs.shownPull_render();
  }

  /**
   * Whether what the pane says is screen-safe: the pill is on, or the answer
   * on stage was asked with `--anon`.
   *
   * @returns True when it is.
   */
  private private_is(): boolean {
    return this.face.anon || this.face.answered?.options.has('anon') === true;
  }

  /**
   * A reason a pull gave, as the pane says it: under ANON, fixed words, for
   * a reason may quote the path or the UID it was about.
   *
   * @param reason - The reason.
   * @returns It, or the fixed words.
   */
  private reason_screen(reason: string): string {
    return this.private_is() ? 'the reason is withheld under ANON' : reason;
  }

  /**
   * A series as the pane's notes name it: under ANON by its stand-in, else by
   * its description when it has one.
   *
   * @param seriesUID - The series' real UID.
   * @returns Its name.
   */
  private series_describe(seriesUID: string): string {
    if (this.private_is()) return this.face.uidsShown.get(seriesUID) ?? 'a series';
    const found: PacsSeries | undefined = this.series_find(seriesUID);
    return found !== undefined && found.description !== '' ? found.description : seriesUID;
  }
}
