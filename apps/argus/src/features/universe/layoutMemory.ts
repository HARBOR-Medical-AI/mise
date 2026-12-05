/**
 * @file The universe's remembered layouts: the positions the nodes were left at, kept on this device per view and arrangement (recalled to seed a draw, written a moment after they settle), and a layout kept with the session by name (put when it settles, taken when the session offers one, waited for when it is still being written). Built and held by the panel; reached through its face.
 *
 * Key components:
 * `UniverseLayoutMemory`: positions kept per view, layouts kept with the session.
 *
 * Typical usage:
 * ```ts
 * this.memory.remember_later();
 * ```
 *
 * Dependencies: the panel's face (`UniverseFace`).
 *
 * @module
 */
import { arg_quote } from '@fnndsc/menu';

import type { UniverseFace, Arrangement } from './face.js';
import { storedPositions_parse } from './space.js';
import { PHYSICS_DEFAULT, type PhysicsTerms } from '../../scene/chrisSpace.js';

/** The least time between two writes of remembered positions. */
const REMEMBER_MS: number = 3000;

/** How often the pane asks the session how far it has come. */
const SESSION_WAIT_ASK_MS: number = 1500;

/** How long the pane waits for the session to lay a layout out before settling it here. */
const SESSION_WAIT_MS: number = 180_000;

/**
 * Whether the settle's terms are the ones every browser starts with (and the
 * session lays out with): charge, links, collisions and gravity all on.
 *
 * @param physics - The terms.
 * @returns Whether they are.
 */
function physics_isDefault(physics: PhysicsTerms): boolean {
  const standard: PhysicsTerms = { ...PHYSICS_DEFAULT, gravity: true };
  return physics.charge === standard.charge && physics.link === standard.link && physics.collide === standard.collide && physics.gravity === standard.gravity;
}

/**
 * A cheap fingerprint of a set of places: how many, and a weighted sum.
 * Tells a settle that moved nothing from one that moved something.
 *
 * @param positions - The places.
 * @returns The fingerprint.
 */
function placesSignature_compute(positions: Record<string, [number, number, number]>): string {
  let sum: number = 0;
  for (const at of Object.values(positions)) sum += at[0] * 1.3 + at[1] * 1.7 + at[2] * 1.9;
  return `${Object.keys(positions).length}:${sum.toFixed(2)}`;
}

/**
 * Where the universe's nodes were left: kept on this device per view and arrangement, and with the session by name.
 *
 * @example
 * ```ts
 * private readonly memory: UniverseLayoutMemory = new UniverseLayoutMemory(this.face);
 * ```
 */
export class UniverseLayoutMemory {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: UniverseFace) {}

  public rememberTimer: number | null = null;

  /** What was last put to the session, per layout: a settle that moved nothing puts nothing. */
  private putSignatures: Map<string, string> = new Map();

  /** How many places the session keeps, per layout, as last heard or put; absent when unknown. */
  public sessionPlaces: Map<string, number | null> = new Map();

  /** The layout the pane waits for the session to lay out, and until when; null when it waits for none. */
  private sessionWait: { name: string; until: number; timer: number | null } | null = null;

  /** Seeds the next settle from the remembered positions, if any. */
  /**
   * Where an arrangement's positions are kept: a galaxy under the key the
   * universe always used, each other arrangement beside it, and the folded
   * shapes of each apart from every feed's.
   *
   * @example
   * ```ts
   * const key: string | null = this.positionsKey_derive(arrangement);
   * ```
   */
  public positionsKey_derive(arrangement: Arrangement): string | null {
    if (this.face.storeKey === null) return null;
    // The folded shapes are other nodes: kept beside every feed's places, never over them.
    const key: string = arrangement === 'galaxy' ? this.face.storeKey : `${this.face.storeKey}.${arrangement}`;
    return this.face.view === 'shapes' ? `${key}.shapes` : key;
  }

  /**
   * The positions kept for an arrangement, or none.
   *
   * @example
   * ```ts
   * if (arrangement === undefined || this.positions_recalled(arrangement) !== undefined) return;
   * ```
   */
  public positions_recalled(arrangement: Arrangement): Record<string, [number, number, number]> | undefined {
    const key: string | null = this.positionsKey_derive(arrangement);
    if (this.face.store === undefined || key === null) return undefined;
    try {
      const positions = storedPositions_parse(this.face.store.getItem(key));
      return Object.keys(positions).length > 0 ? positions : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * @returns Whether any positions were remembered and seeded.
   *
   * @example
   * ```ts
   * this.memory.seed_recall();
   * ```
   */
  public seed_recall(): boolean {
    const key: string | null = this.positionsKey_derive(this.face.arrangement);
    if (this.face.store === undefined || key === null) return false;
    const positions = storedPositions_parse(this.face.store.getItem(key));
    if (Object.keys(positions).length === 0) return false;
    this.face.scene.positions_seed(positions);
    return true;
  }

  public remember_later(): void {
    if (this.rememberTimer !== null) return;
    this.rememberTimer = window.setTimeout((): void => {
      this.rememberTimer = null;
      this.remember_now();
    }, REMEMBER_MS);
  }

  /**
   * Writes where the molecules stand, for the next visit.
   *
   * @example
   * ```ts
   * this.remember_now();
   * ```
   */
  public remember_now(): void {
    if (this.face.store === undefined || this.face.storeKey === null || !this.face.shown) return;
    // Kept only as the view on stage: a remember timer set under SHAPES and
    // firing after FEEDS is back once filed the folded shapes as the galaxy,
    // for this browser and for the session's copy.
    if (!this.positions_matchView(this.face.scene.positions_get())) return;
    try {
      // The positions are the panel's arrangement's (DATA settles as the scene's hubs).
      const key: string | null = this.positionsKey_derive(this.face.arrangement);
      if (key !== null) this.face.store.setItem(key, JSON.stringify(this.face.scene.positions_get()));
    } catch {
      // A full or refused store forgets; the space still draws.
    }
    this.sessionLayout_put();
  }

  /**
   * Whether a set of places is the view on stage's: folded stages under
   * SHAPES, every feed's own under FEEDS.
   *
   * @param positions - The places.
   * @returns Whether they are.
   */
  private positions_matchView(positions: Record<string, [number, number, number]>): boolean {
    const ids: string[] = Object.keys(positions);
    const folded: boolean = ids.some((id: string): boolean => id.startsWith('fold:'));
    const feeds: boolean = ids.some((id: string): boolean => id.startsWith('feed:'));
    return this.face.view === 'shapes' ? folded && !feeds : !folded;
  }

  /**
   * The name the session keeps a layout under: the arrangement, with the
   * folded shapes (other nodes) and spheres alike (other radii) kept apart.
   *
   * @example
   * ```ts
   * .find((a: Arrangement): boolean => this.sessionLayoutName_derive(a) === name);
   * ```
   */
  public sessionLayoutName_derive(arrangement: Arrangement): string {
    // Spheres all alike are other radii, so other places: kept apart from JOBS, which the session lays out itself.
    return `${arrangement}${this.face.view === 'shapes' ? '-shapes' : ''}${this.face.scale === 'feeds' ? '-alike' : ''}`;
  }

  /**
   * Stores the session's positions for `arrangement` on this device and seeds
   * the scene when `arrangement` is the top-level space currently on stage.
   *
   * @param name - The session layout name.
   * @param arrangement - The matched arrangement.
   * @param positions - The places from the session.
   * @param waited - Whether this browser was waiting on the session's layout.
   */
  private sessionPositions_storeAndSeed(
    name: string,
    arrangement: Arrangement,
    positions: Record<string, [number, number, number]>,
    waited: boolean,
  ): void {
    const key: string | null = this.positionsKey_derive(arrangement);
    if (key === null || this.face.store === undefined) return;
    try {
      this.face.store.setItem(key, JSON.stringify(positions));
    } catch {
      return;
    }
    this.putSignatures.set(name, placesSignature_compute(positions));
    // Taken for the layout on stage, under a space already drawn (a settle
    // of this browser's own under way): seeded and painted again, holding
    // what the session placed so only what is new since settles. A space
    // not yet on stage seeds from the store when it arrives.
    if (arrangement === this.face.arrangement && this.face.shown && this.face.inside === null && this.face.cluster === null && this.face.entering === null) {
      this.face.scene.positions_seed(positions);
      this.face.space_paint(waited, 'new');
    }
  }

  /**
   * Takes the session's copy of a layout: kept here when this browser
   * keeps none of its own, so the next settle holds it and only what is new
   * since settles. A browser that has its own keeps it.
   *
   * @param name - The layout the session answered for.
   * @param positions - Its places, or null when it keeps none.
   *
   * @example
   * ```ts
   * if (layout.success) this.memory.sessionLayout_take(layout.data.name, layout.data.positions, layout.data.laying ?? null);
   * ```
   */
  public sessionLayout_take(name: string, positions: Record<string, [number, number, number]> | null, laying: { nodes: number; fraction: number } | null = null): void {
    // What the session keeps is never less than this browser put there.
    if (positions !== null || !this.sessionPlaces.has(name)) this.sessionPlaces.set(name, positions === null ? null : Object.keys(positions).length);
    if (positions === null && laying !== null) {
      this.sessionWait_hold(name, laying);
      return;
    }
    const waited: boolean = this.sessionWait?.name === name;
    if (waited) this.sessionWait_end();
    if (positions === null || this.face.store === undefined) {
      // The session laid nothing out after all: this browser settles the space itself.
      if (waited && this.face.shown) this.face.space_paint(true, 'full');
      return;
    }
    const arrangement: Arrangement | undefined = (['galaxy', 'spokes', 'clumps', 'constellations', 'data', 'accretion'] as const)
      .find((a: Arrangement): boolean => this.sessionLayoutName_derive(a) === name);
    if (arrangement === undefined || this.positions_recalled(arrangement) !== undefined) return;
    this.sessionPositions_storeAndSeed(name, arrangement, positions, waited);
  }

  /**
   * Waits for the session laying a layout out, showing its progress, rather
   * than settling the same space again here: asked again every moment until
   * the places come, and given up on after {@link SESSION_WAIT_MS}.
   *
   * @param name - The layout the session is laying out.
   * @param laying - How far it has come.
   */
  private sessionWait_hold(name: string, laying: { nodes: number; fraction: number }): void {
    if (name !== this.sessionLayoutName_derive(this.face.arrangement) || this.positions_recalled(this.face.arrangement) !== undefined) return;
    const until: number = this.sessionWait?.name === name ? this.sessionWait.until : Date.now() + SESSION_WAIT_MS;
    if (this.sessionWait?.timer !== undefined && this.sessionWait?.timer !== null) window.clearTimeout(this.sessionWait.timer);
    if (Date.now() >= until) {
      this.sessionWait_end();
      if (this.face.shown) this.face.space_paint(true, 'full');
      return;
    }
    this.face.wait.show(`LAYING OUT ${laying.nodes.toLocaleString('en-US')} SPHERES · THE SESSION`, laying.fraction);
    const timer: number = window.setTimeout((): void => { this.face.handlers.command_run(`proc layout ${name}`); }, SESSION_WAIT_ASK_MS);
    this.sessionWait = { name, until, timer };
  }

  /** Stops waiting for the session. */
  private sessionWait_end(): void {
    if (this.sessionWait?.timer !== undefined && this.sessionWait?.timer !== null) window.clearTimeout(this.sessionWait.timer);
    this.sessionWait = null;
    this.face.wait.hide();
  }

  /**
   * Whether the pane waits for the session to lay out the layout on stage.
   *
   * @example
   * ```ts
   * if (this.memory.sessionWait_holds()) {
   * ```
   */
  public sessionWait_holds(): boolean {
    return this.sessionWait !== null && this.sessionWait.name === this.sessionLayoutName_derive(this.face.arrangement)
      && Date.now() < this.sessionWait.until && this.face.inside === null && this.face.cluster === null;
  }

  /**
   * Puts where the whole space stands to the session, when it moved: every
   * browser after this one draws it at once. Only the whole space at rest —
   * never a feed entered, a cluster, or a replay.
   */
  private sessionLayout_put(): void {
    if (this.face.inside !== null || this.face.cluster !== null || this.face.scene.replay_state() !== null) return;
    // Only the space every browser would find: the index whole, the physics
    // as they come. A knob turned (gravity off) is play, and never replaces
    // the places kept for everyone.
    if (!this.face.whole || !physics_isDefault(this.face.physics)) return;
    const positions: Record<string, [number, number, number]> = {};
    for (const [id, at] of Object.entries(this.face.scene.positions_get())) {
      // A node not yet placed has no place to keep (NaN travels as null, and the session refuses the lot).
      if (!at.every((v: number): boolean => Number.isFinite(v))) continue;
      positions[id] = [Math.round(at[0] * 100) / 100, Math.round(at[1] * 100) / 100, Math.round(at[2] * 100) / 100];
    }
    if (Object.keys(positions).length === 0) return;
    const name: string = this.sessionLayoutName_derive(this.face.arrangement);
    const signature: string = placesSignature_compute(positions);
    if (this.putSignatures.get(name) === signature) return;
    this.putSignatures.set(name, signature);
    this.sessionPlaces.set(name, Object.keys(positions).length);
    this.face.handlers.command_run(`proc layout put ${name} ${arg_quote(JSON.stringify(positions))}`);
  }
}
