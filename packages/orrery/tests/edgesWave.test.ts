/**
 * @file Under stars, every thread carries the wave a tube would: a finished
 * run replays stage by stage, a live stage streams, faint scenery rests.
 */
import { describe, it, expect, beforeAll } from '@jest/globals';
import * as THREE from 'three';
import { bodies_draw, edges_draw, type DrawPorts } from '../src/scene/bodies.js';
import { HandoffField } from '../src/draw/handoffField.js';
import { LabelField } from '../src/draw/labelField.js';
import { SphereField } from '../src/draw/sphereField.js';
import { StarField } from '../src/draw/starField.js';
import { TubeField } from '../src/draw/tubeField.js';
import type { Palette } from '../src/draw/palette.js';
import type { SpaceNode } from '../src/scene/node.js';
import type { PlacedNode } from '../src/scene/settle.js';
import type { NodeState } from '../src/types/encoding.js';

beforeAll(() => {
  (globalThis as { document?: unknown }).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
});

const c = (): THREE.Color => new THREE.Color(0.6, 0.6, 0.6);
const palette: Palette = { running: c(), done: c(), error: c(), template: c(), unknown: c(), edge: c(), join: c(), root: c(), pulse: c() };

const placed = (id: string, parents: string[], state: NodeState, y: number, extra: Partial<SpaceNode> = {}): PlacedNode => ({
  node: { id, label: id, parentIds: parents, joinParentIds: [], look: { state, paint: { token: 'done' }, ember: false, waved: false }, ...extra } as unknown as SpaceNode,
  position: new THREE.Vector3(0, y, 0),
  radius: 0.5,
});

describe('edges_draw under stars', () => {
  it('gives every thread its wave: replay into a finished stage at its depth, stream into a live one, rest for scenery', () => {
    const nodes: PlacedNode[] = [
      placed('root', [], 'done', 0),
      placed('mid', ['root'], 'done', -1),
      placed('leaf', ['mid'], 'live', -2),
      placed('faint', ['root'], 'done', -3, { dim: true }),
    ];
    const byId: Map<string, PlacedNode> = new Map(nodes.map((n) => [n.node.id, n]));
    const parent = new THREE.Group();
    const stars = new StarField(parent);
    const ports = { stars, starring: true, handoffKey: undefined, spheres: { edge_add: () => undefined } } as unknown as DrawPorts;
    edges_draw(nodes, byId, palette, ports);
    expect(stars.threadsCarryWave()).toBe(true);
    const lines = parent.children.find((child) => child instanceof THREE.LineSegments) as THREE.LineSegments;
    const modes = [...(lines.geometry.getAttribute('aMode').array as Float32Array)].filter((_v, i) => i % 2 === 0);
    const starts = [...(lines.geometry.getAttribute('aStart').array as Float32Array)].filter((_v, i) => i % 2 === 0);
    // root→mid replays from the start, mid→leaf streams one step in, root→faint rests.
    expect(modes).toEqual([2, 1, 0]);
    expect(starts[0]).toBe(0);
    expect(starts[1]).toBeGreaterThan(0);
    const material = lines.material as THREE.ShaderMaterial;
    expect(material.uniforms['cycle']?.value).toBeGreaterThan(0);
  });

  it('draws bodies (captions, ghosts, halos, nebulae, stars, spheres) and solid/join edges across starring and sphere modes', () => {
    const nodes: PlacedNode[] = [
      placed('ghostHub', [], 'rest', 0, { ghost: true, caption: 'GHOST' }),
      placed('orphanGhost', [], 'rest', 0, { ghost: true, caption: 'EMPTY' }),
      placed('haloCluster', [], 'rest', 0, { halo: true, ghost: true, caption: 'HALO', count: 5, dim: true }),
      placed('haloDefaultCount', [], 'rest', 0, { halo: true, ghost: true }),
      placed('haloSolid', [], 'rest', 0, { halo: true, solid: true, caption: 'HALOSOLID' }),
      placed('root', ['ghostHub'], 'done', 1, { caption: 'ROOT', ring: true }),
      placed('solidStar', ['root'], 'done', 2, { solid: true, dim: true }),
      placed('joinChild', ['root'], 'done', 3, { joinParentIds: ['solidStar', 'missing'], joinFaint: true }),
      placed('solidJoin', ['solidStar'], 'done', 4, { solid: true, dim: true, joinParentIds: ['solidStar'] }),
      placed('cycA', ['cycB', 'ghostHub'], 'done', 5, { joinParentIds: ['root'] }),
      placed('cycB', ['cycA'], 'done', 6),
    ];
    const parent = new THREE.Group();
    const spheres = new SphereField(parent);
    const labels = new LabelField(parent);
    const stars = new StarField(parent);
    const tubes = new TubeField({ parent, node: () => undefined, sphere: () => undefined, palette: () => palette });
    const handoff = new HandoffField({ spheres, stars, tubes, look: () => undefined });
    const portsStar: DrawPorts = {
      spheres,
      labels,
      stars,
      handoff,
      selected: 'solidStar',
      flat: false,
      starring: true,
      handoffKey: (n) => (n.id === 'cycA' ? null : 'mol'),
    };
    const drawnStar = bodies_draw(nodes, palette, portsStar);
    expect(drawnStar.starred.some((s) => s.id === 'root' && s.ring === true)).toBe(true);
    expect(stars.nebulae().some((n) => n.id === 'haloCluster')).toBe(true);
    expect(stars.nebulae().some((n) => n.id === 'haloDefaultCount')).toBe(true);
    expect(spheres.map.has('solidStar')).toBe(true);
    expect(labels.count()).toBe(5);
    handoff.gather(drawnStar.starred, () => 'mol');
    edges_draw(nodes, drawnStar.byId, palette, portsStar);

    // Solid non-dim edges under sphere mode emit nothing and must not read palette.edge / palette.join
    const solidNonDim: PlacedNode[] = [
      placed('s1', [], 'done', 0, { solid: true }),
      placed('s2', ['s1'], 'done', 1, { solid: true, joinParentIds: ['s1'] }),
    ];
    const strictPalette: Palette = {
      ...palette,
      get edge(): THREE.Color {
        throw new Error('solid non-dim parent edge must not read palette.edge');
      },
      get join(): THREE.Color {
        throw new Error('solid non-dim join edge must not read palette.join');
      },
    };
    edges_draw(solidNonDim, new Map(solidNonDim.map((n) => [n.node.id, n])), strictPalette, {
      ...portsStar,
      starring: false,
    });

    // Now draw in sphere mode (starring: false)
    spheres.clear();
    labels.clear();
    stars.clear();
    handoff.clear();
    const portsSphere: DrawPorts = {
      spheres,
      labels,
      stars,
      handoff,
      selected: 'root',
      flat: true,
      starring: false,
      handoffKey: undefined,
    };
    const drawnSphere = bodies_draw(nodes, palette, portsSphere);
    expect(drawnSphere.starred).toHaveLength(0);
    expect(spheres.map.has('haloCluster')).toBe(true);
    expect(spheres.map.has('root')).toBe(true);
    edges_draw(nodes, drawnSphere.byId, palette, portsSphere);
  });
});
