/**
 * @file A plugin lit in the universe: the feeds that ran it lit, the camera framing them, its facts on the plate, and the data graph's hubs (a hub lit with what it holds). Built and held by the panel; reached through its face.
 *
 * Key components:
 * `UniversePlugins`: a plugin lit, its facts, the data hubs.
 *
 * Typical usage:
 * ```ts
 * this.plugins.plugin_light(name);
 * ```
 *
 * Dependencies: the panel's face (`UniverseFace`).
 *
 * @module
 */
import { dataGraph_build, dataHubKey_parse, dataPath_build, descriptionGroups_build } from './dataSpace.js';
import type { UniverseFace } from './face.js';
import { type LandedFeed, pluginTip_render } from './space.js';
import type { SceneGraph, SceneNode } from '../../scene/chrisSpace.js';

/** How long the camera takes to reach a molecule, and to frame its feed. */
export const DESCENT_MS: number = 650;

/**
 * A plugin lit in the universe: the feeds that ran it, its facts, and the data graph's hubs.
 *
 * @example
 * ```ts
 * private readonly plugins: UniversePlugins = new UniversePlugins(this.face);
 * ```
 */
export class UniversePlugins {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: UniverseFace) {}

  /**
   * No DATA hub is lit: the arrangement changes.
   *
   * @example
   * ```ts
   * this.plugins.hub_clear();
   * ```
   */
  public hub_clear(): void {
    this.litHub = null;
  }

  /**
   * A DATA hub pressed: lit, or out when it was lit.
   *
   * @param hub - The hub.
   *
   * @example
   * ```ts
   * this.plugins.hub_toggle(hub);
   * ```
   */
  public hub_toggle(hub: string): void {
    this.litHub = this.litHub === hub ? null : hub;
  }

  /** The plugin whose stages are lit across the sky, or null. */
  public lit: string | null = null;

  /** DATA's hubs as last drawn: labels and feed counts, for the tips. */
  public dataHubs: Map<string, { label: string; feeds: number }> = new Map();

  /** The DATA hub whose feeds are lit, by its path key, or null. */
  public litHub: string | null = null;

  /**
   * Lights one plugin's stages across the sky — its star and every stage
   * that ran it as drawn, the rest faint, nothing moved — and says what it
   * is on the facts overlay; null puts it out.
   *
   * @param plugin - The plugin, or null.
   *
   * @example
   * ```ts
   * if (this.plugins.lit !== null) this.plugins.plugin_light(null);
   * ```
   */
  public plugin_light(plugin: string | null): void {
    this.lit = plugin;
    if (plugin === null) this.face.facts_clear();
    else this.pluginFacts_show(plugin);
    if (this.face.shown && this.face.inside === null && this.face.cluster === null) this.face.space_paint(false, 'hold');
  }

  /**
   * Frames the stages a plugin ran: the camera flown to hold their bulk.
   *
   * @param plugin - The plugin.
   *
   * @example
   * ```ts
   * if (plugin !== null) this.plugins.plugin_frame(plugin);
   * ```
   */
  public plugin_frame(plugin: string): void {
    if (this.lit !== plugin) this.plugin_light(plugin);
    const ids: string[] = [];
    for (const feed of this.face.landed.all()) {
      feed.groups.forEach((group, index: number): void => {
        if (group.plugin === plugin) ids.push(`feed:${feed.id}:${index}`);
      });
    }
    if (ids.length === 0 || this.face.scene.moving()) return;
    this.face.scene.frame(ids, DESCENT_MS, undefined, 0.9);
  }

  /** A lit plugin's facts and its verb, on the field's overlay. */
  private pluginFacts_show(plugin: string): void {
    if (this.face.facts === null) return;
    this.face.facts.replaceChildren();
    const tip: string = pluginTip_render(`plugin:${plugin}`, this.face.landed) ?? plugin;
    const [, feeds = '', errored = ''] = tip.split(' · ');
    for (const [label, value] of [['PLUGIN', plugin], ['FEEDS', feeds.replace(/ feeds?$/, '')], ['ERRORED', errored.replace(/ errored$/, '')]] as Array<[string, string]>) {
      const row: HTMLDivElement = document.createElement('div');
      row.className = 'telemetry-row';
      const name: HTMLSpanElement = document.createElement('span');
      name.className = 'telemetry-label';
      name.textContent = label;
      const figure: HTMLSpanElement = document.createElement('span');
      figure.className = 'telemetry-value';
      figure.textContent = value;
      row.append(name, figure);
      this.face.facts.append(row);
    }
    // The plugin's verb rides its facts: a control lives where it acts.
    const verbs: HTMLDivElement = document.createElement('div');
    verbs.className = 'universe-node-verbs';
    const open: HTMLButtonElement = document.createElement('button');
    open.className = 'pacs-capsule universe-plugin-open';
    open.textContent = 'OPEN IN /BIN';
    open.title = 'the plugin in the files browser: its one-node graph, its parameters';
    open.addEventListener('click', (): void => this.face.handlers.plugin_open?.(plugin));
    verbs.append(open);
    this.face.facts.append(verbs);
    this.face.facts.hidden = false;
  }

  /**
   * DATA's graph for this paint: the hubs kept for the tips, and with a hub
   * lit, every feed not beneath it faint (the hubs stay, and pressable).
   *
   * @example
   * ```ts
   * : this.arrangement === 'data' ? this.plugins.dataGraph_paint()
   * ```
   */
  public dataGraph_paint(): SceneGraph {
    const { graph, hubs } = dataGraph_build(this.face.landed.all(), this.face.scale);
    this.dataHubs = hubs;
    const lit: string | null = this.litHub;
    if (lit === null) return graph;
    const groupOf = descriptionGroups_build(this.face.landed.all().map((feed: LandedFeed): string | undefined => feed.data?.seriesDescription).filter((d: string | undefined): d is string => d !== undefined));
    const beneath: Set<number> = new Set(this.face.landed.all()
      .filter((feed: LandedFeed): boolean => dataPath_build(feed, groupOf).some((step): boolean => step.key === lit))
      .map((feed: LandedFeed): number => feed.id));
    return { nodes: graph.nodes.map((node: SceneNode): SceneNode => {
      if (dataHubKey_parse(node.id) !== null) return node;
      const feed: RegExpMatchArray | null = node.id.match(/^feed:(\d+):/);
      return feed !== null && beneath.has(Number(feed[1])) ? node : { ...node, dim: true };
    }) };
  }
}
