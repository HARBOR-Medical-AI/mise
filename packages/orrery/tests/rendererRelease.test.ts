/**
 * @file A closed scene lets its renderer go: what it holds on the card while
 * the context still answers, then the context, then its canvas; and the
 * page-wide lit-surface table three.js shares between renderers no longer
 * holds it.
 */
import { describe, it, expect } from '@jest/globals';
import * as THREE from 'three';
import { litTable_find, pageWide_gather, pageWide_mark, renderer_release } from '../src/draw/release.js';
import { gl_stub, GL_SAMPLER_2D, type GlStub } from './support/glStub.js';

/**
 * A renderer as far as release reads it: what it keeps per material.
 *
 * @param kept - What it keeps, by material.
 * @returns The renderer's properties.
 */
function properties_make(kept: Map<object, unknown>): Pick<THREE.WebGLRenderer, 'properties'> {
  return {
    properties: {
      has: (object: unknown): boolean => kept.has(object as object),
      get: (object: unknown): unknown => kept.get(object as object),
    },
  } as unknown as Pick<THREE.WebGLRenderer, 'properties'>;
}

/**
 * How many dispose listeners a texture carries: three.js's own list.
 *
 * @param texture - The texture.
 * @returns The count.
 */
function listeners_count(texture: THREE.Texture): number {
  return (texture as unknown as { _listeners?: { dispose?: unknown[] } })._listeners?.dispose?.length ?? 0;
}

/** A real renderer on a stub context, with one lit mesh in its scene. */
interface Drawn {
  gl: GlStub;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
}

/**
 * Makes a real renderer on a stub context and draws one lit mesh once.
 *
 * @returns The renderer, its context, its scene and camera.
 */
function drawn_make(): Drawn {
  const gl: GlStub = gl_stub([{ name: 'dfgLUT', type: GL_SAMPLER_2D }]);
  const renderer: THREE.WebGLRenderer = new THREE.WebGLRenderer({ canvas: gl.canvas, context: gl.context });
  const scene: THREE.Scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  const camera: THREE.PerspectiveCamera = new THREE.PerspectiveCamera();
  renderer.render(scene, camera);
  return { gl, renderer, scene, camera };
}

describe('three.js as release reads it', () => {
  // litTable_find reads the renderer's per-material uniforms, a three.js internal: it is read as
  // three r185 keeps it. A three.js release that keeps it otherwise fails the tests below.
  it('is release 185', () => {
    expect(THREE.REVISION).toBe('185');
  });
});

/**
 * A renderer as far as renderer_release reads it, saying what is done to it.
 *
 * @param said - Where it says so.
 * @returns The renderer.
 */
function released_make(said: string[]): Pick<THREE.WebGLRenderer, 'dispose' | 'forceContextLoss' | 'domElement'> {
  return {
    dispose: (): void => { said.push('dispose'); },
    forceContextLoss: (): void => { said.push('forceContextLoss'); },
    domElement: { remove: (): void => { said.push('remove'); } } as unknown as HTMLCanvasElement,
  };
}

describe('litTable_find', () => {
  // The table is remembered once seen, for the whole module: these run in order.
  it('finds nothing, and throws nothing, from a renderer with no store or a store of another shape', () => {
    const scene: THREE.Scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial()));
    for (const renderer of [{ properties: undefined }, { properties: {} }, { properties: { has: true, get: true } }, null, undefined]) {
      expect(litTable_find(renderer as unknown as Pick<THREE.WebGLRenderer, 'properties'>, scene)).toBeNull();
    }
  });

  it('finds nothing, and throws nothing, while nothing lit was drawn', () => {
    const scene: THREE.Scene = new THREE.Scene();
    const material: THREE.MeshStandardMaterial = new THREE.MeshStandardMaterial();
    scene.add(new THREE.Mesh(new THREE.BufferGeometry(), [new THREE.MeshBasicMaterial(), material]), new THREE.Group());
    const kept: Map<object, unknown> = new Map<object, unknown>([[material, undefined]]);
    expect(litTable_find(properties_make(kept), scene)).toBeNull();
  });

  it('finds the table through two real renderers; closing one takes its hold off, the other draws on', () => {
    const one: Drawn = drawn_make();
    const two: Drawn = drawn_make();
    const table: THREE.Texture | null = litTable_find(one.renderer, one.scene);
    expect(table).toBeInstanceOf(THREE.Texture);
    expect(table?.name).toBe('DFG_LUT');
    expect(litTable_find(two.renderer, two.scene)).toBe(table);
    const shared: THREE.Texture = table as THREE.Texture;
    expect(listeners_count(shared)).toBe(2);

    pageWide_gather(one.renderer, one.scene);
    renderer_release(one.renderer);
    expect(listeners_count(shared)).toBe(0);

    const before: number = two.gl.uploads;
    two.renderer.render(two.scene, two.camera);
    expect(two.gl.uploads).toBeGreaterThan(before);
    expect(listeners_count(shared)).toBe(1);
    renderer_release(two.renderer);
    expect(listeners_count(shared)).toBe(0);
  });

  it('remembers the table once seen: a later scene with nothing lit, or nothing readable, still finds it', () => {
    expect(litTable_find(properties_make(new Map<object, unknown>()), new THREE.Scene())?.name).toBe('DFG_LUT');
    expect(litTable_find({ properties: undefined } as unknown as Pick<THREE.WebGLRenderer, 'properties'>, new THREE.Scene())?.name).toBe('DFG_LUT');
  });
});

describe('renderer_release', () => {
  it('lets the page-wide things go first, then disposes, loses the context and takes the canvas away, each once', () => {
    const said: string[] = [];
    const glow: THREE.Texture = pageWide_mark(new THREE.Texture());
    const heard = (): void => {
      said.push('glow');
      glow.removeEventListener('dispose', heard);
    };
    glow.addEventListener('dispose', heard);
    renderer_release(released_make(said));
    expect(said).toEqual(['glow', 'dispose', 'forceContextLoss', 'remove']);
  });

  it('lets the renderer, its context and its canvas go even when a page-wide thing throws as it goes', () => {
    const said: string[] = [];
    let thrown: boolean = false;
    const shape: THREE.BufferGeometry = pageWide_mark(new THREE.BufferGeometry());
    shape.addEventListener('dispose', (): void => {
      if (thrown) return;
      thrown = true;
      throw new Error('listener failed');
    });
    expect(() => { renderer_release(released_make(said)); }).toThrow('listener failed');
    expect(said).toEqual(['dispose', 'forceContextLoss', 'remove']);
  });

  it('one page-wide thing that throws as it goes keeps none of the others from going', () => {
    const said: string[] = [];
    let thrown: boolean = false;
    const first: THREE.Texture = pageWide_mark(new THREE.Texture());
    first.addEventListener('dispose', (): void => {
      if (thrown) return;
      thrown = true;
      throw new Error('first failed');
    });
    const second: THREE.Texture = pageWide_mark(new THREE.Texture());
    const heard = (): void => {
      said.push('second');
      second.removeEventListener('dispose', heard);
    };
    second.addEventListener('dispose', heard);
    expect(() => { renderer_release(released_make(said)); }).toThrow('first failed');
    expect(said).toEqual(['second', 'dispose', 'forceContextLoss', 'remove']);
  });
});
