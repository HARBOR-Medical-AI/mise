/**
 * @file The view modes of the RUNS pane's feed graph (docs/aegis.adoc, a-feed-has-one-view): what the node size measures and what the hue says, recalled for the feed shown, applied to the scene, and drawn on the pane's strip with the hue's legend. Built and held by the DAG panel; reached through its face.
 *
 * Key components:
 * `DagModes`: the graph's metric and hue.
 *
 * Typical usage:
 * ```ts
 * this.modes.feedModes_recall(model.feedId);
 * ```
 *
 * Dependencies: the panel's face (`DagFace`).
 *
 * @module
 */
import type { FeedDagModel } from '@fnndsc/menu';

import type { DagFace } from './face.js';
import type { HueMode, MetricMode } from '../../scene/feedGraph.js';
import { feedHueLegend_build, type FeedModes, type FeedVerb } from '../feed/view.js';

/**
 * The feed graph's view modes: its metric and its hue, recalled for the feed shown, applied to the scene and rendered on the strip.
 *
 * @example
 * ```ts
 * private readonly modes: DagModes = new DagModes(this.face);
 * ```
 */
export class DagModes {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: DagFace) {}

  /**
   * The modes the view remembers for this device, taken when the pane is made.
   *
   * @param metric - What the node size measures.
   * @param hue - What the hue says.
   *
   * @example
   * ```ts
   * this.modes.modes_set(this.feedView.modes_get().metric, this.feedView.modes_get().hue);
   * ```
   */
  public modes_set(metric: MetricMode, hue: HueMode): void {
    this.metricMode = metric;
    this.hueMode = hue;
  }

  /**
   * The compute hue has its answer: it reads no longer.
   *
   * @example
   * ```ts
   * if (anyCompute) this.modes.rereading_end();
   * ```
   */
  public rereading_end(): void {
    this.computeRereading = false;
  }

  /** What scales a molecule node: execution wall time, or output bytes. */
  public metricMode: MetricMode = 'time';

  /** What colors a node: its status, or the compute resource it ran on. */
  public hueMode: HueMode = 'status';

  /** True while a re-read for compute is in flight. */
  public computeRereading: boolean = false;

  /** The feed modes as this pane last put them on its scene. */
  private modesApplied: FeedModes | null = null;

  /**
   * Puts on the scene the feed modes that moved since this pane last applied
   * them (strategy, projection, draw, pulse, census, gravity).
   *
   * @param was - The modes as last applied, or null before the first recall.
   * @param kept - The modes just recalled.
   */
  private sceneModes_sync(was: FeedModes | null, kept: FeedModes): void {
    if (was === null || was.strategy !== kept.strategy) this.face.scene.strategy_set(kept.strategy);
    if (was === null || was.projection !== kept.projection) this.face.scene.projection_set(kept.projection);
    if (was === null || was.draw !== kept.draw) this.face.scene.draw_set(kept.draw);
    if (was === null || was.pulse !== kept.pulse) this.face.scene.waveLoop_set(kept.pulse);
    if (was === null || was.census !== kept.census) this.face.scene.census_set(kept.census);
    if (was === null || was.gravity !== kept.gravity) this.face.scene.physics_set({ gravity: kept.gravity });
  }

  /**
   * Whether recalling `kept` after `was` moved a mode that redraws the feed
   * (metric, hue, or draw).
   *
   * @param was - The modes as last applied, or null before the first recall.
   * @param kept - The modes just recalled.
   * @returns True when a redrawing mode moved.
   */
  private feedRedraw_moved(was: FeedModes | null, kept: FeedModes): boolean {
    if (was === null) return false;
    return was.metric !== kept.metric || was.hue !== kept.hue || was.draw !== kept.draw;
  }

  /**
   * Takes the device's remembered feed modes and puts on the scene what
   * moved since this pane last applied them (the other door may have turned
   * one): nothing that held is re-applied, so an unchanged view never relays out.
   *
   * @returns Whether anything that redraws the feed moved (metric, hue, draw).
   *
   * @example
   * ```ts
   * this.modes.feedModes_recall();
   * ```
   */
  public feedModes_recall(): boolean {
    const kept: FeedModes = this.face.feedView.recall();
    const was: FeedModes | null = this.modesApplied;
    this.modesApplied = kept;
    this.sceneModes_sync(was, kept);
    this.metricMode = kept.metric;
    this.hueMode = kept.hue;
    this.modes_render();
    return this.feedRedraw_moved(was, kept);
  }

  /**
   * Whether turning on the compute hue requires asking the session to re-read
   * the shown feed's compute facts.
   *
   * @returns True when compute is selected on a visible feed whose compute facts are not yet known.
   */
  private computeReread_needed(): boolean {
    return this.hueMode === 'compute' && !this.face.computeKnown && this.face.shownFeedId !== null && this.face.canvas.style.display !== 'none';
  }

  /**
   * Applies one feed-view mode the frame turned: a scene call, or a redraw
   * of the feed for the metric and the hue.
   *
   * @param verb - The mode.
   * @param modes - The modes as they now stand.
   *
   * @example
   * ```ts
   * changed: (verb: FeedVerb, modes: FeedModes): void => this.modes.feedMode_apply(verb, modes),
   * ```
   */
  public feedMode_apply(verb: FeedVerb, modes: FeedModes): void {
    this.modesApplied = modes;
    switch (verb) {
      case 'strategy': this.face.scene.strategy_set(modes.strategy); break;
      case 'projection': this.face.scene.projection_set(modes.projection); break;
      case 'draw':
        this.face.scene.draw_set(modes.draw);
        // Solid follows the draw style; the tubes stay.
        if (this.face.lastModel !== null) this.face.graph_show(this.face.lastModel, false);
        break;
      case 'pulse': this.face.scene.waveLoop_set(modes.pulse); break;
      case 'census': this.face.scene.census_set(modes.census); break;
      case 'gravity': this.face.scene.physics_set({ gravity: modes.gravity }); break;
      case 'metric':
        this.metricMode = modes.metric;
        if (this.face.lastModel !== null) this.face.graph_show(this.face.lastModel, false);
        break;
      case 'hue':
        this.hueMode = modes.hue;
        if (this.face.lastModel !== null) this.face.graph_show(this.face.lastModel, false);
        // A feed restored from an older checkpoint may predate the cache's
        // knowledge of compute: asking for the hue is the operator's consent
        // to re-read the feed's nodes once, and the legend says so meanwhile.
        if (this.computeReread_needed()) {
          this.computeRereading = true;
          this.face.handlers.command_run(`proc refresh ${this.face.shownFeedId}`);
          this.face.feed_refresh();
        }
        break;
    }
    this.modes_render();
  }

  /**
   * Builds the compute legend span that travels on the bar under COMPUTE hue:
   * a swatch per resource, or a parenthetical note when none is reported yet.
   *
   * @param hasLeadingWords - Whether non-default mode words precede the legend.
   * @returns The legend span.
   */
  private computeLegend_build(hasLeadingWords: boolean): HTMLSpanElement {
    const legend: HTMLSpanElement = document.createElement('span');
    legend.className = 'pane-legend';
    legend.append(document.createTextNode(hasLeadingWords ? ' · COMPUTE' : 'COMPUTE'));
    for (const [resource, hue] of this.face.hueLegend) {
      const swatch: HTMLSpanElement = document.createElement('span');
      swatch.className = 'legend-swatch';
      swatch.style.backgroundColor = hue;
      const name: HTMLSpanElement = document.createElement('span');
      name.textContent = resource;
      legend.append(document.createTextNode(' '), swatch, name);
    }
    if (this.face.hueLegend.size === 0) {
      legend.append(document.createTextNode(this.computeRereading ? ' (re-reading the feed\u2026)' : ' (none reported)'));
    }
    return legend;
  }

  /**
   * The bar's mode readout: every display mode that is not the default,
   * so state stays legible with the mode frame retracted — and nothing
   * at rest (the dark cockpit annunciates nothing at rest).
   *
   * @example
   * ```ts
   * this.modes_render();
   * ```
   */
  public modes_render(): void {
    if (this.face.modeSpan === null) return;
    const parts: string[] = [];
    if (this.face.scene.strategy_get() !== 'ranked') parts.push('MOLECULE');
    if (this.face.scene.projection_get() !== '3d') parts.push('2D');
    if (this.metricMode !== 'time') parts.push('SIZE');
    if (this.face.scene.census_get()) parts.push('CENSUS');
    if (this.face.scene.waveLoop_get()) parts.push('PULSE');
    if (this.face.scene.physics_get().gravity) parts.push('GRAVITY');
    this.face.modeSpan.replaceChildren(document.createTextNode(parts.join(' · ')));
    if (this.hueMode === 'compute') {
      // The legend travels with the mode: a swatch per resource on the bar.
      this.face.modeSpan.appendChild(this.computeLegend_build(parts.length > 0));
    }
  }

  /**
   * Assigns a hue per distinct compute resource in the model, from the
   * frame's own cycle, in order of first appearance; `mixed` groups wear
   * the unknown grey.
   *
   * @param model - The model on stage.
   * @returns Resource → CSS color.
   *
   * @example
   * ```ts
   * this.hueLegend = this.modes.hueLegend_build(model);
   * ```
   */
  public hueLegend_build(model: FeedDagModel): Map<string, string> {
    return feedHueLegend_build(model);
  }
}
