/**
 * @file What a drawn field made, and letting it go.
 *
 * A geometry, a material and a texture each hold memory on the graphics
 * card until `dispose` is called on them; taking a mesh out of the scene
 * frees nothing. A field that draws keeps what it made here and lets all
 * of it go when the scene is redrawn. What several draws share (a cached
 * sphere, the one tube, the one nebula glow) is marked, and is not let go
 * with any one of them.
 *
 * Key components:
 * - {@link shared_mark}: marks a geometry or a texture as shared.
 * - {@link drawn_release}: disposes what one drawn object holds.
 * - {@link Made}: what one field made, added to the scene and released together.
 * - {@link pageWide_mark}: marks a texture or a geometry every scene on the page draws with.
 * - {@link litTable_find}: the one table three.js keeps for lit surfaces on the whole page.
 * - {@link pageWide_gather}: notes the page-wide things only three.js knows of.
 * - {@link renderer_release}: a scene's renderer let go, its graphics context with it.
 *
 * Typical usage:
 * - `this.made.thing_add(this.parent, mesh)` where a field draws; `this.made.all_release()` in its `clear`.
 *
 * Dependencies:
 * - three
 *
 * @module
 */

import * as THREE from 'three';

/** Geometries and textures that more than one drawn object uses. */
const shared: WeakSet<object> = new WeakSet();

/**
 * Marks a geometry or a texture as shared: no one drawn object lets it go.
 *
 * @param thing - The geometry or texture.
 * @returns The same thing.
 *
 * @example
 * const geometry: THREE.SphereGeometry = shared_mark(new THREE.SphereGeometry(1, 24, 18));
 */
export function shared_mark<T extends object>(thing: T): T {
  shared.add(thing);
  return thing;
}

/** A material as it may be: drawn with a texture. */
interface Textured {
  /** Its texture, when it has one. */
  map?: unknown;
}

/**
 * Lets go of one material and the texture it draws with.
 *
 * @param material - The material.
 *
 * @example
 * material_release(mesh.material);
 */
function material_release(material: THREE.Material): void {
  const map: unknown = (material as Textured).map;
  if (map instanceof THREE.Texture && !shared.has(map)) map.dispose();
  material.dispose();
}

/**
 * Lets go of what a drawn object, and everything under it, holds on the
 * graphics card: its geometry, its materials and their textures. What is
 * marked as shared is left.
 *
 * @param object - The drawn object.
 *
 * @example
 * drawn_release(mesh);
 */
export function drawn_release(object: THREE.Object3D): void {
  object.traverse((one: THREE.Object3D): void => { one_release(one); });
}

/** A drawn object as it may be: with a geometry, and one material or several. */
interface Held {
  /** Its shape, when it has one. */
  geometry?: unknown;
  /** Its material or materials, when it has any. */
  material?: unknown;
}

/**
 * Lets go of what one object itself holds.
 *
 * @param one - The object.
 *
 * @example
 * one_release(mesh);
 */
function one_release(one: THREE.Object3D): void {
  const held: Held = one as Held;
  // Every sprite is drawn with one shape that three.js itself keeps: it is not a sprite's to let go.
  if (held.geometry instanceof THREE.BufferGeometry && !(one instanceof THREE.Sprite) && !shared.has(held.geometry)) held.geometry.dispose();
  const materials: unknown[] = Array.isArray(held.material) ? held.material as unknown[] : [held.material];
  for (const material of materials) if (material instanceof THREE.Material) material_release(material as THREE.Material);
  // An instanced mesh holds its instances' matrices and colours on the card itself, apart from its
  // geometry: they are let go by the mesh's own dispose.
  if (one instanceof THREE.InstancedMesh) one.dispose();
}

/**
 * What one field made: each thing is added to the scene through here, and
 * all of it is let go together when the scene is redrawn.
 *
 * @example
 * const made: Made = new Made();
 * made.thing_add(parent, mesh);
 * made.all_release();
 */
export class Made {
  private readonly things: Set<THREE.Object3D> = new Set<THREE.Object3D>();

  /**
   * Adds a drawn object to the scene and keeps it as made here.
   *
   * @param parent - Where it is drawn.
   * @param thing - The object.
   * @returns The object.
   *
   * @example
   * const mesh: THREE.Mesh = made.thing_add(parent, new THREE.Mesh(geometry, material));
   */
  public thing_add<T extends THREE.Object3D>(parent: THREE.Object3D, thing: T): T {
    parent.add(thing);
    this.things.add(thing);
    return thing;
  }

  /**
   * Forgets one object without letting it go: its field has let it go itself.
   *
   * @param thing - The object.
   *
   * @example
   * made.thing_forget(mesh);
   */
  public thing_forget(thing: THREE.Object3D): void {
    this.things.delete(thing);
  }

  /**
   * Takes everything made out of the scene and lets it go.
   *
   * @example
   * made.all_release();
   */
  public all_release(): void {
    for (const thing of this.things) {
      thing.removeFromParent();
      drawn_release(thing);
    }
    this.things.clear();
  }
}

/**
 * The table of lit-surface terms three.js makes once for the whole page and
 * hands to every renderer that draws a lit material, once it has been seen.
 */
let litTable: THREE.Texture | null = null;

/**
 * What is drawn with once for the whole page, by every scene on it: three.js's
 * lit-surface table and the one shape every sprite is drawn with, the
 * nebulae's glow, the one tube. Every renderer that draws one hangs a listener
 * on it that holds the renderer's graphics context, and nothing takes the
 * listener off but the thing's own dispose; the thing lives as long as the
 * page, so each closed scene would stay with it.
 */
const pageWide: Set<THREE.Texture | THREE.BufferGeometry> = new Set<THREE.Texture | THREE.BufferGeometry>();

/** The one shape three.js draws every sprite with, once seen. */
let spriteShape: THREE.BufferGeometry | null = null;

/**
 * Marks a texture or a geometry as drawn with by every scene on the page: no
 * one drawn object lets it go, and a closing scene takes its renderer's hold
 * off it (see {@link renderer_release}).
 *
 * @param thing - The texture or geometry.
 * @returns The same thing.
 *
 * @example
 * const glow: THREE.Texture = pageWide_mark(new THREE.CanvasTexture(canvas));
 */
export function pageWide_mark<T extends THREE.Texture | THREE.BufferGeometry>(thing: T): T {
  pageWide.add(thing);
  return shared_mark(thing);
}

/** One uniform as a renderer keeps it. */
interface UniformKept {
  /** What the uniform was last set to. */
  value?: unknown;
}

/** What a renderer keeps for one material, as far as it is read here. */
interface MaterialKept {
  /** The material's uniforms as the renderer last set them. */
  uniforms?: Record<string, UniformKept | undefined>;
}

/** What a renderer keeps per drawn thing, as far as it is read here. */
type PropertiesKept = Pick<THREE.WebGLProperties, 'has' | 'get'>;

/**
 * Says whether a renderer's per-thing store answers as release 185's does.
 *
 * @param properties - The store, as found on the renderer.
 * @returns True when it has `has` and `get`.
 *
 * @example
 * if (!properties_usable(renderer.properties)) return litTable;
 */
function properties_usable(properties: unknown): properties is PropertiesKept {
  if (typeof properties !== 'object' || properties === null) return false;
  const kept: Partial<Record<'has' | 'get', unknown>> = properties;
  return typeof kept.has === 'function' && typeof kept.get === 'function';
}

/**
 * Finds the table three.js keeps for lit surfaces, through what a renderer
 * keeps for a lit material it drew. The table is remembered once seen: it is
 * the same one for every scene. What a renderer keeps per material is
 * three.js's own, read as release 185 keeps it; the tests hold the release
 * and the shape, so one that keeps it otherwise fails them. A renderer that
 * keeps nothing readable finds nothing new.
 *
 * @param renderer - The renderer, as far as what it keeps per material.
 * @param root - What it drew.
 * @returns The table, or null while no lit material has been drawn.
 *
 * @example
 * const table: THREE.Texture | null = litTable_find(this.renderer, this.scene);
 */
export function litTable_find(renderer: Pick<THREE.WebGLRenderer, 'properties'>, root: THREE.Object3D): THREE.Texture | null {
  if (litTable !== null) return litTable;
  const properties: unknown = (renderer as Partial<Pick<THREE.WebGLRenderer, 'properties'>> | null | undefined)?.properties;
  if (!properties_usable(properties)) return null;
  root.traverse((one: THREE.Object3D): void => {
    if (litTable !== null) return;
    const material: unknown = (one as Held).material;
    const materials: unknown[] = Array.isArray(material) ? material as unknown[] : [material];
    for (const each of materials) {
      if (!(each instanceof THREE.Material) || !properties.has(each)) continue;
      const value: unknown = (properties.get(each) as MaterialKept | undefined)?.uniforms?.['dfgLUT']?.value;
      if (value instanceof THREE.Texture) litTable = value;
    }
  });
  return litTable;
}

/**
 * Notes what of the page-wide things a scene draws with that only three.js
 * knows of: its lit-surface table and its sprite shape. Called while the
 * scene still holds what it drew (before a redraw clears it, after each
 * frame a zoomed-into molecule is drawn lit, and on close), so a scene that
 * drew lit spheres, then stars, then closed, still takes its hold off the
 * table.
 *
 * @param renderer - The scene's renderer, as far as what it keeps per material.
 * @param root - What it drew.
 *
 * @example
 * pageWide_gather(this.renderer, this.scene);
 */
export function pageWide_gather(renderer: Pick<THREE.WebGLRenderer, 'properties'>, root: THREE.Object3D): void {
  if (spriteShape === null) root.traverse((one: THREE.Object3D): void => {
    if (spriteShape !== null || !(one instanceof THREE.Sprite)) return;
    spriteShape = one.geometry;
    pageWide.add(spriteShape);
  });
  const table: THREE.Texture | null = litTable_find(renderer, root);
  if (table !== null) pageWide.add(table);
}

/**
 * Lets a scene's renderer go: the page-wide things it drew with first, so
 * none holds it, then what it holds on the graphics card while its context
 * still answers, then the context itself, then its canvas. A browser keeps
 * only so many contexts (Chromium, sixteen) and drops the oldest when
 * another is made; a closed scene that kept its context waiting for the
 * collector counted against every scene opened after it.
 *
 * Letting a page-wide thing go takes every renderer's copy and listener off
 * it; a scene still open uploads the small thing again on its next frame.
 * One that fails as it goes keeps none of the rest from going, nor the
 * renderer, its context and its canvas; the first failure is passed on once
 * all of that is done.
 *
 * @param renderer - The renderer, as much of it as is let go.
 *
 * @throws {unknown} The first failure a page-wide thing met as it went, once the renderer is let go.
 *
 * @example
 * renderer_release(this.renderer);
 */
export function renderer_release(renderer: Pick<THREE.WebGLRenderer, 'dispose' | 'forceContextLoss' | 'domElement'>): void {
  const failures: unknown[] = [];
  for (const thing of pageWide) {
    try {
      thing.dispose();
    } catch (failure: unknown) {
      failures.push(failure);
    }
  }
  renderer.dispose();
  renderer.forceContextLoss();
  renderer.domElement.remove();
  if (failures.length > 0) throw failures[0];
}
