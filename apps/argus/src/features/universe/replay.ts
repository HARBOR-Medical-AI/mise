/**
 * @file REPLAY in the universe: the lab's history drawn day by day over the scene, the pill saying the day shown, ended by a press or by any other draw. Built and held by the panel; reached through its face.
 *
 * Key components:
 * `UniverseReplay`: the history, day by day.
 *
 * Typical usage:
 * ```ts
 * this.replay.replay_end();
 * ```
 *
 * Dependencies: the panel's face (`UniverseFace`).
 *
 * @module
 */
import type { UniverseFace } from './face.js';

/**
 * The universe's replay: the lab's history drawn day by day, its pill saying the day.
 *
 * @example
 * ```ts
 * private readonly replay: UniverseReplay = new UniverseReplay(this.face);
 * ```
 */
export class UniverseReplay {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: UniverseFace) {}

  /**
   * The pane's REPLAY pill, when its mount has one.
   *
   * @param pill - The pill, or null.
   *
   * @example
   * ```ts
   * this.replay.pill_take(mount.replayPill ?? null);
   * ```
   */
  public pill_take(pill: HTMLElement | null): void {
    this.replayPill = pill;
  }

  /** The REPLAY block, painted with the replay's state. */
  public replayPill: HTMLElement | null = null;

  /** The day the readout last showed, so it repaints once a day of history, not once a frame. */
  private replayDay: string = '';

  /**
   * Checks whether the universe stands in the top-level FEEDS / SHAPE / STARS
   * view where a history replay can run.
   *
   * @returns A refusal line when replay is unavailable here, or null when ready.
   */
  private replay_refusal(): string | null {
    if (this.face.inside !== null || this.face.cluster !== null) return 'universe replay: climb out first (universe back)';
    if (this.face.view !== 'feeds') return 'universe replay: the FEEDS view only (universe view feeds)';
    if (this.face.density !== 'shape') return 'universe replay: SHAPE density only (universe density shape)';
    if (this.face.drawMode !== 'stars') return 'universe replay: it draws stars (universe draw stars)';
    return null;
  }

  /**
   * Starts a replay: every feed hidden until the day it was made, then
   * shown with a flash where it stands now, the camera untouched. Only the
   * whole space, feed by feed, as stars: a replay of a folded shape or a
   * census would reveal something no feed was.
   *
   * @param speed - 1 crosses the whole history in thirty seconds.
   * @returns What happened, in words.
   *
   * @example
   * ```ts
   * if (state === null) this.titling.bar_note(this.replay.replay_start(1));
   * ```
   */
  public replay_start(speed: number): string {
    const refused: string | null = this.replay_refusal();
    if (refused !== null) return refused;
    const made: Map<number, number> = new Map();
    for (const feed of this.face.landed.all()) {
      const at: number = Date.parse(feed.createdAt ?? '');
      if (Number.isFinite(at)) made.set(feed.id, at);
    }
    if (made.size === 0) return 'universe replay: the session does not say when its feeds were made (a daemon from before the replay: restart it)';
    const arrivals: Map<string, number> = new Map();
    for (const id of Object.keys(this.face.scene.positions_get())) {
      const feed: RegExpMatchArray | null = id.match(/^feed:(\d+):/);
      const at: number | undefined = feed === null ? undefined : made.get(Number(feed[1]));
      if (at !== undefined) arrivals.set(id, at);
    }
    this.face.facts_clear();
    this.replayDay = '';
    this.face.scene.replay_begin(arrivals, speed);
    this.replay_paint();
    const state = this.face.scene.replay_state();
    const from: string = new Date(state?.span[0] ?? 0).toISOString().slice(0, 10);
    const to: string = new Date(state?.span[1] ?? 0).toISOString().slice(0, 10);
    return `replaying ${made.size} feeds, ${from} to ${to}, at ×${speed} (universe replay pause | stop | at <date>; Esc stops)`;
  }

  /**
   * Ends a replay, if one runs: the space shown whole again.
   *
   * @example
   * ```ts
   * this.replay.replay_end();
   * ```
   */
  public replay_end(): void {
    if (this.face.scene.replay_state() === null) return;
    this.face.scene.replay_stop();
    this.replayDay = '';
    this.face.titling.title_paint();
    this.replay_paint();
  }

  /**
   * Paints the replay on the frame and the bar: the block names its state
   * (REPLAY at rest, PLAYING, PAUSED, REPLAYED at the end) and the bar's
   * readout the day the history has reached, repainted once a day.
   *
   * @example
   * ```ts
   * this.replay_paint();
   * ```
   */
  public replay_paint(): void {
    const state = this.face.scene.replay_state();
    if (this.replayPill !== null) {
      const done: boolean = state !== null && !state.playing && state.at >= state.span[1];
      this.replayPill.textContent = state === null ? 'REPLAY' : state.playing ? 'PLAYING' : done ? 'REPLAYED' : 'PAUSED';
      this.replayPill.classList.toggle('rail-off', state === null);
    }
    if (state === null || this.face.state === null) return;
    const day: string = `${state.playing ? 'REPLAY' : 'PAUSED'} ${new Date(state.at).toISOString().slice(0, 10)}`;
    if (day === this.replayDay) return;
    this.replayDay = day;
    this.face.titling.state_stand('live', day);
  }
}
