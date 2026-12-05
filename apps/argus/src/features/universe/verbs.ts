/**
 * @file The universe's verbs, as the console speaks them (docs/aegis.adoc: the argus language): enter and back, a node, the state, a plugin, replay, layout, draw, regrow, captions, density, physics, view, cluster and open, each doing what the pane's own controls do and answering in words. Built and held by the panel; reached through its face.
 *
 * Key components:
 * `UniverseVerbs`: the console's verbs over the universe.
 *
 * Typical usage:
 * ```ts
 * return this.verbs.verbs_get();
 * ```
 *
 * Dependencies: the panel's face (`UniverseFace`).
 *
 * @module
 */
import type { UniverseFace } from './face.js';
import { shapeWords_format, shape_derive, type LandedFeed, pluginTip_render } from './space.js';
import type { PhysicsTerms } from '../../scene/chrisSpace.js';

/**
 * The universe's verbs at the console: each a sentence (`universe enter`, `universe layout`, …) doing what the pane's controls do.
 *
 * @example
 * ```ts
 * private readonly verbs: UniverseVerbs = new UniverseVerbs(this.face);
 * ```
 */
export class UniverseVerbs {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: UniverseFace) {}

  /**
   * The console's verbs on this pane: `universe enter <feed>`, `universe
   * back`, `universe open`. A surface can be asked what it can be pressed.
   *
   * @param verb - The verb.
   * @param args - Its words.
   * @returns What happened, for the console.
   */
  /**
   * The verbs the console addresses the universe with, by name.
   *
   * @example
   * ```ts
   * const run: ((args: string[]) => string) | undefined = this.verbs.verbs_get()[verb];
   * ```
   */
  public verbs_get(): Readonly<Record<string, (args: string[]) => string>> {
    return {
      enter: (args: string[]): string => this.verb_enter(args),
      node: (args: string[]): string => this.verb_node(args),
      state: (): string => this.verb_state(),
      plugin: (args: string[]): string => this.verb_plugin(args),
      replay: (args: string[]): string => this.verb_replay(args),
      layout: (args: string[]): string => this.verb_layout(args),
      draw: (args: string[]): string => this.verb_draw(args),
      regrow: (): string => this.verb_regrow(),
      captions: (args: string[]): string => this.verb_captions(args),
      density: (args: string[]): string => this.verb_density(args),
      physics: (args: string[]): string => this.verb_physics(args),
      view: (args: string[]): string => this.verb_view(args),
      cluster: (args: string[]): string => this.verb_cluster(args),
      back: (): string => this.verb_back(),
      open: (): string => this.verb_open(),
    };
  }

  /** `universe enter`. */
  private verb_enter(args: string[]): string {
      const feedId: number = parseInt(args[0] ?? '', 10);
      if (!Number.isFinite(feedId)) return 'universe enter <feed id>';
      if (this.face.landed.get(feedId) === undefined) return `universe enter: feed ${feedId} has not landed here`;
      if (this.face.inside !== null) return `universe enter: already inside feed ${this.face.inside.feedId}; universe back first`;
      this.face.space_descend(feedId);
      return `entering feed ${feedId}`;
  }

  /** `universe node`. */
  private verb_node(args: string[]): string {
      const instanceID: number = parseInt(args[0] ?? '', 10);
      if (!Number.isFinite(instanceID)) return 'universe node <instance id>: fly into the entered feed\'s node that hosts it';
      if (this.face.inside === null) return 'universe node: not inside a feed (universe enter <feed> first)';
      return this.face.node_flyTo(instanceID) ? `flying into instance ${instanceID}` : `universe node: no node of feed ${this.face.inside.feedId} hosts instance ${instanceID}`;
  }

  /** `universe state`. */
  private verb_state(): string {
      // A surface can be asked what it holds: the draw, the kept choices,
      // and whether the entered feed's nodes are solid or stars.
      const scene: Record<string, unknown> = this.face.scene.state_get();
      const kept: string | null = (() => {
        const key: string | null = this.face.settingsKey_get();
        try { return key === null || this.face.store === undefined ? null : this.face.store.getItem(key); } catch { return null; }
      })();
      return [
        `universe: ${this.face.inside !== null ? `inside feed ${this.face.inside.feedId}` : this.face.cluster !== null ? 'in a cluster' : 'the whole space'}; view ${this.face.view}, scale ${this.face.scale}, density ${this.face.density}`,
        `scene: ${Object.entries(scene).map(([k, v]): string => `${k}=${String(v)}`).join(' ')}`,
        `kept settings: ${kept ?? '(none)'}`,
        `lit: ${this.face.plugins.lit ?? 'none'}`,
        `captions: ${this.face.captions ? 'on' : 'off'}`,
        `session layout: ${(() => { const kept = this.face.memory.sessionPlaces.get(this.face.memory.sessionLayoutName_derive(this.face.arrangement)); return kept === undefined ? 'not asked' : kept === null ? 'none kept' : `${kept} places kept`; })()}`,
        `replay: ${(() => { const r = this.face.scene.replay_state(); return r === null ? 'none' : `${r.playing ? 'playing' : 'paused'} at ${new Date(r.at).toISOString().slice(0, 10)} of ${new Date(r.span[0]).toISOString().slice(0, 10)}..${new Date(r.span[1]).toISOString().slice(0, 10)}`; })()}`,
      ].join('\n');
  }

  /** `universe plugin`. */
  private verb_plugin(args: string[]): string {
      const name: string = args[0] ?? '';
      if (name === '' ) return 'universe plugin <name> | off';
      if (this.face.arrangement !== 'constellations' || this.face.inside !== null || this.face.cluster !== null) return 'universe plugin: the CONSTELLATIONS layout only (universe layout constellations)';
      if (name.toLowerCase() === 'off') { this.face.plugins.plugin_light(null); return 'no plugin lit'; }
      if (!this.face.landed.all().some((feed: LandedFeed): boolean => feed.groups.some((group): boolean => group.plugin === name))) return `universe plugin: no feed here ran ${name}`;
      this.face.plugins.plugin_light(name);
      return pluginTip_render(`plugin:${name}`, this.face.landed) ?? name;
  }

  /**
   * Seeks an active replay to the date argument in `args[1]` (`YYYY-MM-DD`) and pauses it there.
   *
   * @param args - The command arguments after `universe replay`.
   * @returns What happened, for the console.
   */
  private replay_seekAt(args: ReadonlyArray<string>): string {
    if (this.face.scene.replay_state() === null) return 'universe replay: none is running (universe replay first)';
    const at: number = Date.parse(args[1] ?? '');
    if (!Number.isFinite(at)) return 'universe replay at <YYYY-MM-DD>';
    this.face.scene.replay_pause();
    this.face.scene.replay_seek(at);
    this.face.replay.replay_paint();
    return `replay at ${new Date(this.face.scene.replay_state()?.at ?? at).toISOString().slice(0, 10)}`;
  }

  /** `universe replay`. */
  private verb_replay(args: string[]): string {
    const word: string = (args[0] ?? '').toLowerCase();
    if (word === 'stop') {
      if (this.face.scene.replay_state() === null) return 'universe replay: none is running';
      this.face.replay.replay_end();
      return 'replay stopped; the space is whole';
    }
    if (word === 'pause') {
      if (this.face.scene.replay_state() === null) return 'universe replay: none is running';
      this.face.scene.replay_pause();
      this.face.replay.replay_paint();
      return 'replay paused';
    }
    if (word === 'at') {
      return this.replay_seekAt(args);
    }
    const speed: number = word === '' ? 1 : Number(word);
    if (!Number.isFinite(speed) || speed <= 0) return 'universe replay [speed] | pause | stop | at <YYYY-MM-DD>';
    if (this.face.scene.replay_state() !== null) {
      this.face.scene.replay_play(speed);
      this.face.replay.replay_paint();
      return `replaying at ×${String(speed)}`;
    }
    return this.face.replay.replay_start(speed);
  }

  /** `universe layout`. */
  private verb_layout(args: string[]): string {
      const wanted: string = (args[0] ?? '').toLowerCase();
      if (wanted !== 'galaxy' && wanted !== 'spokes' && wanted !== 'clumps' && wanted !== 'constellations' && wanted !== 'data' && wanted !== 'accretion') return 'universe layout galaxy|spokes|clumps|constellations|data|accretion';
      return this.face.arrangement_set(wanted);
  }

  /** `universe draw`. */
  private verb_draw(args: string[]): string {
      const wanted: string = (args[0] ?? '').toLowerCase();
      if (wanted !== 'stars' && wanted !== 'spheres') return 'universe draw stars|spheres';
      return this.face.draw_set(wanted);
  }

  /** `universe regrow`. */
  private verb_regrow(): string {
      // A coral keeps what has grown, and a removed feed leaves its gap:
      // regrowing forgets the kept places and grows the space afresh.
      if (this.face.arrangement !== 'accretion' || this.face.inside !== null || this.face.cluster !== null) return 'universe regrow: the ACCRETION layout only (universe layout accretion)';
      this.face.replay.replay_end();
      const key: string | null = this.face.memory.positionsKey_derive('accretion');
      try { if (key !== null) this.face.store?.setItem(key, '{}'); } catch { /* a refused store forgets nothing; the space still regrows */ }
      this.face.space_paint(true, 'full');
      return 'the space regrown from its first feed';
  }

  /** `universe captions`. */
  private verb_captions(args: string[]): string {
      const wanted: string = (args[0] ?? '').toLowerCase();
      if (wanted !== 'on' && wanted !== 'off') return 'universe captions on|off';
      return this.face.captions_set(wanted === 'on');
  }

  /** `universe density`. */
  private verb_density(args: string[]): string {
      const wanted: string = (args[0] ?? '').toLowerCase();
      if (wanted !== 'shape' && wanted !== 'census') return 'universe density shape|census';
      return this.face.density_set(wanted);
  }

  /** `universe physics`. */
  private verb_physics(args: string[]): string {
      const term: string = (args[0] ?? '').toLowerCase();
      if (term === 'reset') return this.face.physics_reset();
      if (!['charge', 'link', 'collide', 'gravity'].includes(term)) return 'universe physics charge|link|collide|gravity [on|off] | reset';
      const on: boolean = (args[1] ?? 'on').toLowerCase() !== 'off';
      return this.face.physics_set(term as keyof PhysicsTerms, on);
  }

  /** `universe view`. */
  private verb_view(args: string[]): string {
      const wanted: string = (args[0] ?? '').toLowerCase();
      if (wanted !== 'feeds' && wanted !== 'shapes') return 'universe view feeds|shapes';
      if (this.face.inside !== null || this.face.cluster !== null) return 'universe view: climb out first (universe back)';
      this.face.view_set(wanted);
      return wanted === 'feeds' ? 'every feed its own molecule' : 'the shapes folded, one molecule each';
  }

  /** `universe cluster`. */
  private verb_cluster(args: string[]): string {
      const feedId: number = parseInt(args[0] ?? '', 10);
      const feed: LandedFeed | undefined = Number.isFinite(feedId) ? this.face.landed.get(feedId) : undefined;
      if (feed === undefined) return 'universe cluster <feed id>: the cluster of a feed that landed here';
      if (this.face.inside !== null) return `universe cluster: inside feed ${this.face.inside.feedId}; universe back first`;
      this.face.cluster_enter(shape_derive(feed));
      return `viewing the cluster of feed ${feedId}: ${shapeWords_format(shape_derive(feed))}`;
  }

  /** `universe back`. */
  private verb_back(): string {
      if (this.face.inside === null && this.face.cluster === null) return 'universe back: not inside a feed or a cluster';
      this.face.space_ascend();
      return 'climbing out';
  }

  /** `universe open`. */
  private verb_open(): string {
      if (this.face.inside === null) return 'universe open: not inside a feed';
      this.face.handlers.feed_open?.(this.face.inside.feedId);
      return `opening feed ${this.face.inside.feedId}`;
  }
}
