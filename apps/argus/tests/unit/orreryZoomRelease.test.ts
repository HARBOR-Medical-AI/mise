/**
 * @file A real orrery scene, drawn as stars on a stub graphics context,
 * whose molecule is zoomed into until it turns to lit spheres, zoomed out
 * until it is stars again, and closed, three times over: the lit-surface
 * table those spheres drew with keeps no listener for any closed scene, and
 * no closed scene's context stays reachable. (Judged here, on the built
 * package argus draws with, so the orrery's own coverage measures only the
 * parts its tests load.)
 *
 * @jest-environment jsdom
 */
import { describe, it, expect, beforeAll } from '@jest/globals';
import * as THREE from 'three';
import { Orrery, type SpaceGraph, type SpaceNode } from '@fnndsc/orrery';
import { held_still } from '../../../../packages/orrery/tests/support/collect.js';
import { box_make, frames_run, listeners_count, stage_set } from './support/orreryStage.js';

beforeAll(stage_set);

const look: SpaceNode['look'] = { state: 'done', paint: { token: 'done' }, ember: false, waved: false } as SpaceNode['look'];

/** Two joined nodes of one molecule, drawn as stars until the camera comes close. */
const graph: SpaceGraph = {
  nodes: [
    { id: 'a', label: 'a', look, parentIds: [], joinParentIds: [] },
    { id: 'b', label: 'b', look, parentIds: ['a'], joinParentIds: [] },
  ],
};

/** How far from the molecule the camera stands to see it as stars, and to see it as lit spheres. */
const FAR: number = 500;
const NEAR: number = 3;

/** A scene's own parts, as far as the test reads them. */
interface SceneParts {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
}

/** What one zoom in, zoom out and close leaves behind. */
interface Cycle {
  table: THREE.Texture | null;
  context: WeakRef<object>;
}

/**
 * Finds the lit-surface table any lit material in the scene drew with, as three r185 keeps it.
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

/**
 * Opens a scene of stars seen from afar, flies into the molecule until its
 * spheres are drawn lit, flies back out until it is stars again, and closes
 * the scene.
 *
 * @param box - Where the scene is drawn.
 * @returns The lit table the spheres drew with, and the context, weakly.
 */
function cycle_run(box: HTMLElement): Cycle {
  const orrery: Orrery = new Orrery(box, { handoffKey: (): string => 'one' });
  orrery.draw_set('stars');
  orrery.graph_set(graph);
  const parts: SceneParts = orrery as unknown as SceneParts;
  const solid = (): unknown => orrery.state_get()['handoffSolid'];
  orrery.camera_flyToward('a', FAR, 1, (): void => undefined);
  frames_run(40);
  expect(solid()).toBe(0);
  orrery.camera_flyToward('a', NEAR, 1, (): void => undefined);
  frames_run(40);
  expect(solid()).toBe(1);
  const table: THREE.Texture | null = litTable_read(parts);
  orrery.camera_flyToward('a', FAR, 1, (): void => undefined);
  frames_run(40);
  expect(solid()).toBe(0);
  orrery.dispose();
  return { table, context: new WeakRef(parts.renderer.getContext()) };
}

describe('Orrery.dispose after a zoom through the hand-off', () => {
  it('three zoom-in, zoom-out, close cycles leave no listener on the lit table and no context reachable', async () => {
    const box: HTMLElement = box_make();
    const cycles: Cycle[] = [cycle_run(box), cycle_run(box), cycle_run(box)];
    const table: THREE.Texture | null = cycles[0]?.table ?? null;
    expect(table?.name).toBe('DFG_LUT');
    expect(listeners_count(table as THREE.Texture)).toBe(0);
    expect(await held_still(cycles.map((cycle: Cycle): WeakRef<object> => cycle.context))).toEqual([false, false, false]);
  });
});
