/**
 * @file A real orrery scene, drawn on a stub graphics context, that shows a
 * lit graph, is switched to stars, and is closed, three times over: no
 * page-wide thing it drew with keeps a listener for it, and no closed
 * scene's context stays reachable. And a scene whose renderer cannot be read
 * still lets its renderer, context and canvas go. (Judged here, on the built
 * package argus draws with, so the orrery's own coverage measures only the
 * parts its tests load.)
 *
 * @jest-environment jsdom
 */
import { describe, it, expect, beforeAll } from '@jest/globals';
import * as THREE from 'three';
import { Orrery, nebulaTexture_get, tubeGeometry_get, type SpaceGraph, type SpaceNode } from '@fnndsc/orrery';
import { held_still } from '../../../../packages/orrery/tests/support/collect.js';
import { gl_stub, GL_SAMPLER_2D } from '../../../../packages/orrery/tests/support/glStub.js';

/** Frames asked for and not yet run, by handle. */
const asked: Map<number, () => void> = new Map<number, () => void>();
/** The next frame's handle. */
let handleNext: number = 1;

/** Runs every frame asked for so far. */
function frames_run(): void {
  const due: Array<() => void> = [...asked.values()];
  asked.clear();
  for (const frame of due) frame();
}

beforeAll(() => {
  const page = window as unknown as Record<string, unknown>;
  page['requestAnimationFrame'] = (frame: () => void): number => {
    asked.set(handleNext, frame);
    return handleNext++;
  };
  page['cancelAnimationFrame'] = (handle: number): void => { asked.delete(handle); };
  (globalThis as Record<string, unknown>)['ResizeObserver'] = class {
    public observe(): void { /* the box keeps its size */ }
    public disconnect(): void { /* nothing watched */ }
  };
  // Every program reports the lit-surface table, as a lit material's does, and a texture to sample, as a sprite's does.
  HTMLCanvasElement.prototype.getContext = function context_stub(kind: string): unknown {
    return kind === '2d' ? null : gl_stub([{ name: 'dfgLUT', type: GL_SAMPLER_2D }, { name: 'map', type: GL_SAMPLER_2D }]).context;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext;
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

/**
 * A box with a size, on the page.
 *
 * @returns The box.
 */
function box_make(): HTMLElement {
  const box: HTMLElement = document.createElement('div');
  Object.defineProperty(box, 'clientWidth', { value: 200 });
  Object.defineProperty(box, 'clientHeight', { value: 200 });
  document.body.appendChild(box);
  return box;
}

const look: SpaceNode['look'] = { state: 'done', paint: { token: 'done' }, ember: false, waved: false } as SpaceNode['look'];

/** Two joined nodes, drawn as lit spheres and a tube, and a cluster's halo, drawn under stars as a nebula. */
const graph: SpaceGraph = {
  nodes: [
    { id: 'a', label: 'a', look, parentIds: [], joinParentIds: [] },
    { id: 'b', label: 'b', look, parentIds: ['a'], joinParentIds: [] },
    { id: 'h', label: 'h', look, parentIds: [], joinParentIds: [], halo: true, count: 3 },
  ],
};

/** A scene's own parts, as far as the test reads them. */
interface SceneParts {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
}

/**
 * Finds the lit-surface table a renderer drew with, as three r185 keeps it.
 *
 * @param parts - The scene's renderer and what it drew.
 * @returns The table, or null.
 */
function litTable_read(parts: SceneParts): THREE.Texture | null {
  let table: THREE.Texture | null = null;
  parts.scene.traverse((one: THREE.Object3D): void => {
    const material: unknown = (one as { material?: unknown }).material;
    if (!(material instanceof THREE.Material) || !parts.renderer.properties.has(material)) return;
    const value: unknown = (parts.renderer.properties.get(material) as { uniforms?: Record<string, { value?: unknown }> }).uniforms?.['dfgLUT']?.value;
    if (value instanceof THREE.Texture) table = value;
  });
  return table;
}

/** What one open, switch and close leaves behind. */
interface Cycle {
  table: THREE.Texture | null;
  context: WeakRef<object>;
}

/**
 * Opens a scene on a lit graph, draws it, switches it to stars, draws it, and closes it.
 *
 * @param box - Where the scene is drawn.
 * @returns The lit table it drew with, and its context, weakly.
 */
function cycle_run(box: HTMLElement): Cycle {
  const orrery: Orrery = new Orrery(box);
  orrery.graph_set(graph);
  frames_run();
  const parts: SceneParts = orrery as unknown as SceneParts;
  const table: THREE.Texture | null = litTable_read(parts);
  orrery.draw_set('stars');
  frames_run();
  orrery.dispose();
  return { table, context: new WeakRef(parts.renderer.getContext()) };
}

describe('Orrery.dispose and the page-wide things', () => {
  // First: what is read on close is remembered once seen, and is not read again.
  it('a scene whose renderer cannot be read still lets the renderer, its context and its canvas go', () => {
    const box: HTMLElement = box_make();
    const orrery: Orrery = new Orrery(box);
    orrery.graph_set(graph);
    frames_run();
    const parts: SceneParts = orrery as unknown as SceneParts;
    const said: string[] = [];
    const renderer: THREE.WebGLRenderer = parts.renderer;
    const lose: () => void = renderer.forceContextLoss.bind(renderer);
    renderer.forceContextLoss = (): void => { said.push('forceContextLoss'); lose(); };
    parts.scene.traverse = (): void => { throw new Error('unreadable'); };
    expect(() => { orrery.dispose(); }).toThrow('unreadable');
    expect(said).toEqual(['forceContextLoss']);
    expect(box.contains(renderer.domElement)).toBe(false);
  });

  it('three lit-then-stars cycles leave no listener on the lit table, the glow, the sprite shape or the tube, and no context reachable', async () => {
    const box: HTMLElement = box_make();
    const cycles: Cycle[] = [cycle_run(box), cycle_run(box), cycle_run(box)];
    const table: THREE.Texture | null = cycles[0]?.table ?? null;
    expect(table?.name).toBe('DFG_LUT');
    expect(listeners_count(table as THREE.Texture)).toBe(0);
    expect(listeners_count(nebulaTexture_get())).toBe(0);
    expect(listeners_count(new THREE.Sprite().geometry)).toBe(0);
    expect(listeners_count(tubeGeometry_get())).toBe(0);
    expect(await held_still(cycles.map((cycle: Cycle): WeakRef<object> => cycle.context))).toEqual([false, false, false]);
  });
});
