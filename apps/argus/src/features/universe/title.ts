/**
 * @file The title and bar of the universe pane: where the space stands (warming, asking, whole, a feed descended, a cluster, a replay) painted on the title, the standing state on the bar, and a pill's answer held there a moment before the standing state returns. Built and held by the panel; reached through its face.
 *
 * Key components:
 * `UniverseTitle`: the title painted, the bar's note held.
 *
 * Typical usage:
 * ```ts
 * this.titling.title_paint();
 * ```
 *
 * Dependencies: the panel's face (`UniverseFace`).
 *
 * @module
 */
import type { UniverseFace } from './face.js';
import { shapeWords_brief, shape_derive, type LandedFeed } from './space.js';
import type { SceneNode } from '../../scene/chrisSpace.js';
import { barState_clear, barState_set, type BarState } from '../roster/bar.js';

/** How long a pill's answer holds the bar before the standing state returns. */
const NOTE_HOLD_MS: number = 4000;

/**
 * The universe pane's title and bar: where the space stands, painted, and a pill's answer held on the bar a moment.
 *
 * @example
 * ```ts
 * private readonly titling: UniverseTitle = new UniverseTitle(this.face);
 * ```
 */
export class UniverseTitle {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: UniverseFace) {}

  /** The timer of a pill's answer holding the bar, while one does. */
  private noteTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Titles the pane and sets its standing state when an entered feed is on
   * stage.
   *
   * @param inside - The entered feed state.
   */
  private insideTitle_paint(inside: NonNullable<UniverseFace['inside']>): void {
    const jobs: number = inside.entered.nodes.reduce((sum: number, node: SceneNode): number => sum + (node.count ?? 1), 0);
    this.face.title.textContent = `UNIVERSE — INSIDE FEED ${String(inside.feedId)} · ${inside.title} · ${jobs.toLocaleString('en-US')} JOBS`;
    // Whether what is drawn is current: LIVE while sampled, SETTLED once
    // it can no longer change, STALE when the last sample failed.
    this.state_stand(this.face.liveState === 'stale' ? 'stale' : 'live', this.face.liveState === null ? 'INSIDE' : `INSIDE · ${this.face.liveState.toUpperCase()}`);
  }

  /**
   * Titles the pane and sets its standing state for the top-level space (whole
   * or index warming), then updates the replay pill if a replay is active.
   */
  private topSpaceTitle_paint(): void {
    const figure: string = `${String(this.face.landed.size())} FEEDS · ${String(this.face.landed.shapes())} SHAPES`;
    const warmingSuffix: string = this.face.warming.length > 0 ? ` · ${this.face.warming}` : ' · INDEX WARMING';
    this.face.title.textContent = this.face.whole ? `UNIVERSE — ${figure}` : `UNIVERSE — ${figure}${warmingSuffix}`;
    this.state_stand(this.face.whole ? 'settled' : 'wait', this.face.whole ? 'WHOLE' : 'LANDING');
    if (this.face.scene.replay_state() !== null) this.face.replay.replay_paint();
  }

  /**
   * Titles the space with what it holds and, while warming, how far the index is.
   *
   * @example
   * ```ts
   * this.face.titling.title_paint();
   * ```
   */
  public title_paint(): void {
    if (this.face.entering !== null && this.face.inside === null) {
      const feed: LandedFeed | undefined = this.face.landed.get(this.face.entering);
      this.face.title.textContent = `UNIVERSE — ENTERING FEED ${this.face.entering}${feed !== undefined && feed.title.length > 0 ? ` · ${feed.title}` : ''} …`;
      this.state_stand('wait', 'ASKING');
      return;
    }
    if (this.face.inside !== null) {
      this.insideTitle_paint(this.face.inside);
      return;
    }
    if (this.face.cluster !== null) {
      const count: number = this.face.landed.all().filter((feed: LandedFeed): boolean => shape_derive(feed) === this.face.cluster?.shape).length;
      // The bar is not the place for eleven plugin names: the first few and
      // the count, the whole shape on the halo's tip.
      this.face.title.textContent = `UNIVERSE — SHAPE ${shapeWords_brief(this.face.cluster.shape)} · ${count} FEED${count === 1 ? '' : 'S'}`;
      this.state_stand('live', 'CLUSTER');
      return;
    }
    if (this.face.asking && !this.face.shown) {
      // Nothing has been told yet: say that, not "0 FEEDS", which reads
      // as an empty lab.
      this.face.title.textContent = 'UNIVERSE — ASKING THE SESSION …';
      this.state_stand('wait', 'ASKING');
      return;
    }
    this.topSpaceTitle_paint();
  }

  /**
   * A frame pill's answer, on the pane's own bar for a moment — not in
   * the console, which carries only what was typed or asked there (AEGIS:
   * a-pill-answers-on-its-own-bar). The standing state returns after.
   *
   * @param line - The answer.
   *
   * @example
   * ```ts
   * if (state === null) this.titling.bar_note(this.replay.replay_start(1));
   * ```
   */
  public bar_note(line: string): void {
    if (this.face.state === null) return;
    if (this.noteTimer !== null) clearTimeout(this.noteTimer);
    this.noteTimer = null;
    barState_set(this.face.state, 'note', line);
    this.noteTimer = setTimeout((): void => {
      this.noteTimer = null;
      barState_clear(this.face.state, 'note');
      this.title_paint();
    }, NOTE_HOLD_MS);
  }

  /**
   * Writes the bar's standing state. While a pill's answer holds the bar,
   * the standing state waits: the note's timer repaints when it lets go.
   *
   * @param cls - The state class (`state-live`, `state-wait`, ...).
   * @param text - The standing readout.
   *
   * @example
   * ```ts
   * this.face.titling.state_stand('live', day);
   * ```
   */
  public state_stand(cls: BarState, text: string): void {
    if (this.face.state === null) return;
    if (this.noteTimer !== null) return;
    barState_set(this.face.state, cls, text);
  }
}
