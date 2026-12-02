/**
 * @file A series' badge on the PACS pane: the state a pull's progress leaves it in, the words and the fill it shows, whether it is in flight or at fault, and the registry that keeps every badge of a series painted alike across the panes that draw it.
 *
 * Key components:
 * - `BadgeState`, `badgeText_compose`, `badge_paint`: a badge's state, its words, its paint.
 * - `seriesBadge_build`, `seriesTraits_build`: a series' badge and its columns, for any pane that lists series.
 *
 * Typical usage:
 * ```ts
 * badge_paint(badge, state);
 * ```
 *
 * Dependencies: the listing's progress (`roster/row.ts`); the pane's pulls (`badges.ts`) drive it.
 *
 * @module
 */
import { type PacsSeries } from '@fnndsc/menu';

import { progressCell_build, type ListingProgress, type ListingTrait } from '../roster/row.js';

/**
 * What a series' badge is currently saying.
 *
 * @example
 * ```ts
 * const held: BadgeState | undefined = this.badges.badgeStates.get(series.seriesUID);
 * ```
 */
export interface BadgeState {
  status: string;
  current?: number;
  total?: number;
  /** Why it ended badly, when the kernel said (shown on hover, and in the console's summary). */
  reason?: string;
}

/**
 * Badge text for the states that read the same whatever was counted. A pull
 * that ended without its files reads by what did arrive, which
 * {@link badgeText_compose} says.
 */
export const BADGE_TEXT: Readonly<Record<string, string>> = {
  running: 'RETRIEVING',
  done: '✓ PULLED',
  error: '✗ ERROR',
  queued: 'QUEUED',
  idle: 'NOT RETRIEVED',
};

/** What a series reads when its pull ended and none of its files came. */
export const NOT_RECEIVED_TEXT: string = 'NOT RECEIVED';

/** Why a series was settled by its pull's end rather than by its own last word. */
export const PULL_ENDED_REASON: string = 'the pull ended without saying what became of this series';

/**
 * Whether a pull is in flight for a series: asked for and waiting its turn,
 * or being sent. A bar moves for these two states and for no other, since
 * motion on a row says something is still coming.
 *
 * @param state - The series' state.
 * @returns True while the pull is queued or running.
 *
 * @example
 * ```ts
 * badge_checkIsInFlight({ status: 'queued' }); // true
 * badge_checkIsInFlight({ status: 'unconfirmed' }); // false
 * ```
 */
export function badge_checkIsInFlight(state: BadgeState): boolean {
  return state.status === 'running' || state.status === 'queued';
}

/**
 * The words a series reads once its pull has ended without its files.
 *
 * Each says what was seen, never more: none of the files came (`NOT
 * RECEIVED`), some came and then stopped (`STOPPED AT 12/40`), they came for
 * too long without ending (`TIMED OUT AT 12/40`), the watch lost sight of a
 * series that was arriving (`? UNCONFIRMED 12/40`), or the retrieve failed
 * (`✗ ERROR`). The tick belongs to files in CUBE alone.
 *
 * @param state - The series' state, which is not in flight and not done.
 * @returns The badge's text. A status with no words of its own reads as its
 *   name in capitals.
 *
 * @example
 * ```ts
 * badgeText_compose({ status: 'unconfirmed', current: 0, total: 1 }); // 'NOT RECEIVED'
 * badgeText_compose({ status: 'stalled', current: 12, total: 40 }); // 'STOPPED AT 12/40'
 * ```
 */
export function badgeText_compose(state: BadgeState): string {
  const received: number = state.current ?? 0;
  const counted: string = state.total !== undefined && state.total > 0 ? `${received}/${state.total}` : String(received);
  switch (state.status) {
    case 'unconfirmed': return received === 0 ? NOT_RECEIVED_TEXT : `? UNCONFIRMED ${counted}`;
    case 'stalled': return received === 0 ? NOT_RECEIVED_TEXT : `STOPPED AT ${counted}`;
    case 'timeout': return received === 0 ? NOT_RECEIVED_TEXT : `TIMED OUT AT ${counted}`;
    default: return BADGE_TEXT[state.status] ?? state.status.toUpperCase();
  }
}

/**
 * Whether a series' pull ended in a fault: none of its files came (`NOT
 * RECEIVED`), they began and stopped (`STOPPED AT 12/40`), they came too long
 * without ending (`TIMED OUT AT 12/40`), or the retrieve failed (`✗ ERROR`).
 * A fault is drawn in the surface's alert hue and carries its own PULL. A
 * series the watch lost sight of while its files were arriving (`?
 * UNCONFIRMED 12/40`) is not one: its files may still be coming.
 *
 * @param state - The series' state.
 * @returns True for an end that left the series without its files.
 *
 * @example
 * ```ts
 * badge_checkIsFault({ status: 'unconfirmed', current: 0, total: 1 }); // true
 * badge_checkIsFault({ status: 'unconfirmed', current: 12, total: 40 }); // false
 * ```
 */
export function badge_checkIsFault(state: BadgeState): boolean {
  switch (state.status) {
    case 'error':
    case 'stalled':
    case 'timeout': return true;
    case 'unconfirmed': return (state.current ?? 0) === 0;
    default: return false;
  }
}

/**
 * What a series still in flight becomes when its pull ends without a last
 * word on it: ended, with whatever count it had reached, and a reason.
 *
 * @param held - The series' state when the pull's end arrived.
 * @param reason - Why it ended: the pull's own error when it had one.
 * @returns The ended state, or null when the series was not in flight and
 *   its own last word stands.
 *
 * @example
 * ```ts
 * badgeState_settle({ status: 'queued' }); // { status: 'unconfirmed', current: 0, reason: '…' }
 * badgeState_settle({ status: 'queued' }, 'the pull could not start: no PACS'); // reason is the pull's
 * badgeState_settle({ status: 'done', total: 40 }); // null
 * ```
 */
export function badgeState_settle(held: BadgeState, reason: string = PULL_ENDED_REASON): BadgeState | null {
  if (!badge_checkIsInFlight(held)) return null;
  return {
    status: 'unconfirmed',
    current: held.current ?? 0,
    ...(held.total !== undefined ? { total: held.total } : {}),
    reason,
  };
}

/**
 * Every badge element on stage for a series, wherever it is shown.
 *
 * A cohort is a REFLECTION of the same truth, not a copy of it: the series
 * pulled from the PACS listing is the series in the cohort, so a retrieve
 * has to move both. Keyed by UID and holding a set, because the same
 * series legitimately appears in more than one pane at once; disconnected
 * elements are dropped as they are found rather than tracked.
 */
export const badgeElements: Map<string, Set<HTMLElement>> = new Map();

/**
 * Registers a badge so the wire's progress repaints it.
 *
 * @param seriesUID - The series it belongs to.
 * @param badge - The element.
 *
 * @example
 * ```ts
 * badgeElement_register(series.seriesUID, badge);
 * ```
 */
export function badgeElement_register(seriesUID: string, badge: HTMLElement): void {
  const held: Set<HTMLElement> = badgeElements.get(seriesUID) ?? new Set();
  held.add(badge);
  badgeElements.set(seriesUID, held);
}

/**
 * The last state the wire reported per series. A row built after the pull
 * — the cohort rebuilt by SAVE, a listing redrawn — asks here, so a series
 * pulled a minute ago does not come back reading NOT RETRIEVED.
 */
export const badgeStateLast: Map<string, BadgeState> = new Map();

/**
 * Paints a badge from what its series is doing.
 *
 * Done is a FULL BAR with the count beside it, the same drawing a series
 * already in CUBE gets when the answer arrives: it used to be the word
 * PULLED alone, so a series the operator had just watched fill read unlike
 * the one above it that had been home all along.
 *
 * A pull that ended without its files is one statement with no bar, its
 * reason on the badge's title: only a pull in flight has a bar that moves.
 *
 * @param badge - The badge element.
 * @param state - The series' state.
 *
 * @example
 * ```ts
 * badge_paint(badge, { status: 'unconfirmed', current: 0, total: 1, reason: 'the PACS sent nothing' });
 * badge.textContent; // 'NOT RECEIVED'
 * ```
 */
export function badge_paint(badge: HTMLElement, state: BadgeState): void {
  badge.replaceChildren();
  badge.dataset['state'] = state.status;
  delete badge.dataset['fault'];
  if (state.reason !== undefined) badge.title = state.reason;
  else badge.removeAttribute('title');
  const note: HTMLSpanElement = document.createElement('span');
  note.className = 'pacs-badge-note';

  if (state.status === 'idle') {
    note.textContent = BADGE_TEXT['idle'] ?? 'NOT RETRIEVED';
    badge.append(progressCell_build({ done: 0, total: 0 }), note);
    return;
  }
  if (state.status === 'done') {
    const bar: HTMLSpanElement = document.createElement('span');
    bar.className = 'pacs-bar-full';
    note.textContent = state.total !== undefined && state.total > 0 ? `✓ ${state.total} IN CUBE` : '✓ IN CUBE';
    badge.append(bar, note);
    return;
  }
  if (!badge_checkIsInFlight(state)) {
    note.textContent = badgeText_compose(state);
    if (badge_checkIsFault(state)) badge.dataset['fault'] = '';
    badge.append(note);
    return;
  }
  // A running pull shows how far it has got, not just that it is going.
  // Without a total there is no fraction to draw, and before the first file
  // there is nothing to fill: the bar paces instead — still motion, still
  // honest about knowing no better. (A fired pull says its total at once,
  // so a waiting series drew a still, empty bar that read as stuck.)
  const counted: string = state.total !== undefined ? ` ${state.current ?? 0}/${state.total}` : '';
  const fraction: number | null = badgeFraction_compute(state);
  const track: HTMLSpanElement = document.createElement('span');
  track.className = fraction === null ? 'pacs-bar pacs-bar-pacing' : 'pacs-bar';
  const fill: HTMLSpanElement = document.createElement('span');
  fill.className = 'pacs-bar-fill';
  if (fraction !== null) fill.style.width = `${Math.round(fraction * 100)}%`;
  track.appendChild(fill);
  note.textContent = state.status === 'queued'
    ? (BADGE_TEXT['queued'] ?? 'QUEUED')
    : `${BADGE_TEXT['running']}${counted}`;
  badge.append(track, note);
}

/**
 * How full a pull's bar is, or null when it should pace: queued, no total
 * to divide by, or fired and waiting on its first file.
 *
 * @param state - The series' state.
 * @returns The fraction, 0..1, or null to pace.
 *
 * @example
 * ```ts
 * const fraction: number | null = badgeFraction_compute(state);
 * ```
 */
export function badgeFraction_compute(state: BadgeState): number | null {
  if (state.status === 'queued' || state.total === undefined || state.total === 0 || (state.current ?? 0) === 0) return null;
  return Math.min(1, (state.current ?? 0) / state.total);
}

/**
 * Whether an answer finding a series home in CUBE outranks what the wire
 * last said of it: it does over a pull that ended badly (the files arrived,
 * whatever the watch saw), never over one still in flight.
 *
 * @param series - The series as the answer has it.
 * @param held - What the wire last said.
 * @returns True when the answer's word stands.
 *
 * @example
 * ```ts
 * if (held !== undefined && answer_outranksBadge(series, held)) {
 * ```
 */
export function answer_outranksBadge(series: Pick<PacsSeries, 'pulled'>, held: BadgeState): boolean {
  return series.pulled === true && held.status !== 'done' && held.status !== 'running' && held.status !== 'queued';
}

export function badgeElements_paint(seriesUID: string, paint: (badge: HTMLElement) => void): void {
  const held: Set<HTMLElement> | undefined = badgeElements.get(seriesUID);
  if (held === undefined) return;
  for (const badge of [...held]) {
    if (!badge.isConnected) { held.delete(badge); continue; }
    paint(badge);
  }
  if (held.size === 0) badgeElements.delete(seriesUID);
}

export function seriesBadge_build(series: PacsSeries): HTMLElement {
  const badge: HTMLSpanElement = document.createElement('span');
  badge.className = 'pacs-badge';
  if (series.pulled === true) {
    const bar: HTMLSpanElement = document.createElement('span');
    bar.className = 'pacs-bar-full';
    const note: HTMLSpanElement = document.createElement('span');
    note.className = 'pacs-badge-note';
    note.textContent = series.pulledFiles !== undefined ? `✓ ${series.pulledFiles} IN CUBE` : '✓ IN CUBE';
    badge.append(bar, note);
    badge.dataset['state'] = 'done';
    return badge;
  }
  // Nothing asked of it yet: a dim track rather than an empty cell, which
  // would read as a column that does not apply here.
  const track: HTMLSpanElement = document.createElement('span');
  track.className = 'pacs-bar';
  const note: HTMLSpanElement = document.createElement('span');
  note.className = 'pacs-badge-note';
  note.textContent = 'NOT RETRIEVED';
  badge.append(track, note);
  badge.dataset['state'] = 'idle';
  // Registered wherever it stands: a cohort's row moves with the pull the
  // same as the answer's row does, because they are the same series — and
  // a row built after the pull reads what the pull last said.
  badgeElement_register(series.seriesUID, badge);
  const last: BadgeState | undefined = badgeStateLast.get(series.seriesUID);
  if (last !== undefined) badge_paint(badge, last);
  return badge;
}

/**
 * What a series row shows, wherever it is shown.
 *
 * @param series_of - Reads the series out of the pane's own row type.
 * @param badge_of - Builds the STATE cell; the PACS pane's registers its
 *   badge for live progress, a cohort's paints the state it can see.
 * @returns The traits, in cap order.
 *
 * @example
 * ```ts
 * return seriesTraits_build<SeriesRow>(
 * ```
 */
export function seriesTraits_build<T>(
  series_of: (row: T) => PacsSeries,
  badge_of: (series: PacsSeries) => HTMLElement,
): Array<ListingTrait<T>> {
  return [
    {
      key: 'series',
      label: 'SERIES',
      className: 'pacs-series-desc',
      width: '35.5em',
      cell: (row: T): string => series_of(row).description ?? '',
    },
    {
      key: 'state',
      label: 'STATE',
      className: 'pacs-badge',
      width: '1fr',
      cell: (row: T): HTMLElement => badge_of(series_of(row)),
      compare: (row: T): string => (series_of(row).pulled === true ? 'done' : 'idle'),
    },
    {
      key: 'modality',
      label: 'MODALITY',
      className: 'pacs-series-modality',
      width: '4em',
      cell: (row: T): string => series_of(row).modality,
    },
    {
      key: 'files',
      label: 'FILES',
      className: 'pacs-series-files',
      width: '6em',
      cell: (row: T): string => {
        const count: number | undefined = series_of(row).fileCount;
        return count !== undefined ? `${count} FILES` : '';
      },
      compare: (row: T): number => series_of(row).fileCount ?? -1,
    },
  ];
}

/**
 * What a series' progress is before anything has been asked of it.
 *
 * @example
 * ```ts
 * this.badges.seriesProgress.set(series.seriesUID, progress_deriveFromSeries(series));
 * ```
 */
export function progress_deriveFromSeries(series: PacsSeries): ListingProgress {
  const held: number = series.pulledFiles ?? 0;
  const total: number = Math.max(series.fileCount ?? 0, held);
  if (series.pulled === true) return { done: total, total };
  return { done: held, total };
}

/**
 * What a wire state says about progress.
 *
 * A terminal state settles the bar at whatever total was known: a finished
 * retrieve that never reported a count still reads as finished, not as
 * nothing scheduled.
 *
 * @param state - The badge state just recorded.
 * @param known - What was known before, whose total stands when the wire
 *   sends none.
 * @returns The series' progress.
 *
 * @example
 * ```ts
 * this.seriesProgress.set(seriesUID, progress_deriveFromState(state, this.seriesProgress.get(seriesUID)));
 * ```
 */
export function progress_deriveFromState(state: BadgeState, known: ListingProgress | undefined): ListingProgress {
  const total: number = state.total ?? known?.total ?? 0;
  if (state.status === 'error') return { done: state.current ?? known?.done ?? 0, total, failed: true };
  if (state.status === 'done') return { done: total, total };
  return { done: state.current ?? known?.done ?? 0, total };
}
