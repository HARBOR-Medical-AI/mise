/**
 * @file The nebulae's glow and three.js's one sprite shape are drawn with by
 * every scene on the page: a closed scene takes its hold off both, so its
 * graphics context can be collected, and a scene still open draws them again.
 */
import { describe, it, expect, beforeAll } from '@jest/globals';
import * as THREE from 'three';
import { pageWide_gather, renderer_release } from '../src/draw/release.js';
import { StarField } from '../src/draw/starField.js';
import { nebulaTexture_get } from '../src/draw/nebula.js';
import { held_still } from './support/collect.js';
import { gl_stub, GL_SAMPLER_2D, type GlStub } from './support/glStub.js';

beforeAll(() => {
  // A nebula's glow is drawn on a canvas; there is no page here.
  (globalThis as { document?: unknown }).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
});

/**
 * How many dispose listeners a texture or geometry carries: three.js's own list.
 *
 * @param thing - The texture or geometry.
 * @returns The count.
 */
function listeners_count(thing: object): number {
  return (thing as { _listeners?: { dispose?: unknown[] } })._listeners?.dispose?.length ?? 0;
}

/** A real renderer on a stub context drawing a star field with one nebula. */
interface Nebulous {
  gl: GlStub;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
}

/**
 * Makes a real renderer on a stub context and draws a nebula once.
 *
 * @returns The renderer, its context, its scene and camera.
 */
function nebulous_make(): Nebulous {
  // Every program reports a texture to sample, as a sprite's does.
  const gl: GlStub = gl_stub([{ name: 'map', type: GL_SAMPLER_2D }]);
  const renderer: THREE.WebGLRenderer = new THREE.WebGLRenderer({ canvas: gl.canvas, context: gl.context });
  const scene: THREE.Scene = new THREE.Scene();
  new StarField(scene).nebula_add('shape:x', new THREE.Vector3(0, 0, -5), 2, new THREE.Color(1, 0.5, 0), false);
  const camera: THREE.PerspectiveCamera = new THREE.PerspectiveCamera();
  renderer.render(scene, camera);
  return { gl, renderer, scene, camera };
}

/**
 * Opens a scene beside another, closes it, and keeps only a weak hold on its context.
 *
 * @param sibling - The scene that stays open.
 * @returns The closed scene's context, weakly.
 */
function sibling_close(sibling: Nebulous): WeakRef<object> {
  const closing: Nebulous = nebulous_make();
  const glow: THREE.Texture = nebulaTexture_get();
  expect(listeners_count(glow)).toBe(2);
  expect(listeners_count(new THREE.Sprite().geometry)).toBe(2);
  pageWide_gather(closing.renderer, closing.scene);
  renderer_release(closing.renderer);
  return new WeakRef(closing.gl.context);
}

describe('page-wide things a star field draws with', () => {
  it('a closed star field takes its hold off the glow and the sprite shape; its sibling draws them again; the closed context is collected', async () => {
    const open: Nebulous = nebulous_make();
    const closed: WeakRef<object> = sibling_close(open);
    const glow: THREE.Texture = nebulaTexture_get();
    const shape: THREE.BufferGeometry = new THREE.Sprite().geometry;
    expect(listeners_count(glow)).toBe(0);
    expect(listeners_count(shape)).toBe(0);

    const before: number = open.gl.uploads;
    open.renderer.render(open.scene, open.camera);
    expect(open.gl.uploads).toBeGreaterThan(before);
    expect(listeners_count(glow)).toBe(1);
    expect(listeners_count(shape)).toBe(1);

    expect(await held_still([closed])).toEqual([false]);
  });
});
