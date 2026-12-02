/**
 * @file The live watch of the feed in view (docs/aegis.adoc): the session asked to watch the feed shown, the watch let go when it is left, and what the watch says of it on the pane's bar. Built and held by the DAG panel; reached through its face.
 *
 * Key components:
 * `DagWatch`: the live watch of the feed in view.
 *
 * Typical usage:
 * ```ts
 * this.watch.watch_open(model.feedId);
 * ```
 *
 * Dependencies: the panel's face (`DagFace`).
 *
 * @module
 */
import type { WatchState } from '@fnndsc/menu';

import type { DagFace } from './face.js';
import { barState_set } from '../roster/bar.js';

/**
 * The feed in view, watched live: the watch opened and let go, and its state on the pane's bar.
 *
 * @example
 * ```ts
 * private readonly watch: DagWatch = new DagWatch(this.face);
 * ```
 */
export class DagWatch {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: DagFace) {}

  /** The feed this pane currently holds a watch on. */
  private watchedFeedId: number | null = null;

  /** The watched feed's last reported liveness. */
  private liveState: WatchState | null = null;

  /**
   * Holds the pane's watch on the feed it shows, releasing any other.
   *
   * @param feedId - The feed now on stage.
   *
   * @example
   * ```ts
   * this.watch.watch_open(model.feedId);
   * ```
   */
  public watch_open(feedId: number): void {
    if (this.watchedFeedId === feedId) return;
    this.watch_release();
    this.watchedFeedId = feedId;
    this.liveState_show(null);
    this.face.handlers.watch_set?.(`/proc/jobs/feed_${feedId}`, true);
  }

  /**
   * Releases the pane's watch, if any.
   *
   * @example
   * ```ts
   * this.watch.watch_release();
   * ```
   */
  public watch_release(): void {
    if (this.watchedFeedId === null) return;
    this.face.handlers.watch_set?.(`/proc/jobs/feed_${this.watchedFeedId}`, false);
    this.watchedFeedId = null;
    this.liveState_show(null);
  }

  private liveState_show(state: WatchState | null): void {
    this.liveState = state;
    if (this.face.stateSpan === null) return;
    if (state === null) {
      barState_set(this.face.stateSpan, null, this.face.canvas.style.display !== 'none' ? '' : undefined);
      return;
    }
    barState_set(this.face.stateSpan, state, state.toUpperCase());
  }

  /** The watched feed's last reported liveness (null before any report). */
  private liveState_get(): WatchState | null {
    return this.liveState;
  }

  /**
   * A watched subject's liveness changed. Only the feed on stage is this
   * pane's business.
   *
   * @param subject - The watched subject address.
   * @param state - Its reported state.
   *
   * @example
   * ```ts
   * this.watch.watched_observe(...args);
   * ```
   */
  public watched_observe(subject: string, state: WatchState): void {
    const match: RegExpMatchArray | null = /feed_(\d+)$/.exec(subject);
    // Only a watch this pane still holds is its business: the daemon also
    // answers an unwatch with the subject's state, and a pane that just
    // left the feed must not paint that answer.
    if (!match || Number(match[1]) !== this.watchedFeedId) return;
    this.liveState_show(state);
  }
}
