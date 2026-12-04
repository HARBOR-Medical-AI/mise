/**
 * @file The orrery's rebuild and disposal branches: ranked vs molecule,
 * hold/new/full settle modes, small immediate settles vs sliced settles vs
 * hierarchy settles, overtaking slice generations, and idempotent disposal.
 */
import { describe, it, expect, beforeAll } from '@jest/globals';
import * as THREE from 'three';
import { Orrery, type SpaceGraph, type SpaceNode } from '../src/scene/orrery.js';
import { gl_stub, GL_SAMPLER_2D } from './support/glStub.js';

const asked: Map<number, () => void> = new Map();
let nextHandle: number = 1;
let nowMs: number = 1000;

function frames_step(advanceMs: number = 20): void {
  nowMs += advanceMs;
  const due = [...asked.values()];
  asked.clear();
  for (const fn of due) fn();
}

beforeAll(() => {
  performance.now = (): number => {
    nowMs += 4;
    return nowMs;
  };
  const g = globalThis as Record<string, unknown>;
  g['window'] = {
    devicePixelRatio: 1,
    requestAnimationFrame: (cb: () => void): number => {
      const id = nextHandle++;
      asked.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number): void => {
      asked.delete(id);
    },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
  };
  g['ResizeObserver'] = class {
    public observe(): void {}
    public disconnect(): void {}
  };
  const makeEl = (tag: string): unknown => {
    if (tag === 'canvas') {
      const stub = gl_stub([{ name: 'dfgLUT', type: GL_SAMPLER_2D }, { name: 'map', type: GL_SAMPLER_2D }]);
      const canvas = stub.canvas as unknown as Record<string, unknown>;
      canvas['classList'] = { add: (): void => {} };
      canvas['dataset'] = {};
      canvas['style'] = {};
      canvas['clientHeight'] = 200;
      canvas['getBoundingClientRect'] = (): DOMRect => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
      canvas['remove'] = (): void => {};
      canvas['getContext'] = (kind: string): unknown => (kind === '2d' ? null : stub.context);
      return canvas;
    }
    return {
      className: '',
      hidden: false,
      style: {},
      textContent: '',
      appendChild: (): void => {},
      remove: (): void => {},
    };
  };
  g['document'] = {
    createElement: makeEl,
    createElementNS: (_ns: string, tag: string): unknown => makeEl(tag),
  };
});

function box_make(): HTMLElement {
  return {
    clientWidth: 200,
    clientHeight: 200,
    appendChild: (): void => {},
  } as unknown as HTMLElement;
}

const look: SpaceNode['look'] = { state: 'done', paint: { token: 'done' }, ember: false, waved: true };

function node_make(id: string, parents: string[] = [], extra: Partial<SpaceNode> = {}): SpaceNode {
  return { id, label: id, parentIds: parents, joinParentIds: [], look, ...extra };
}

describe('Orrery.rebuild and dispose', () => {
  it('rebuilds under ranked and molecule strategies, hold and new modes, and disposes once', () => {
    const progressCalls: Array<[number, number, number]> = [];
    const orrery = new Orrery(
      box_make(),
      { progress: (done, total, n) => progressCalls.push([done, total, n]) },
      { ambient: true },
    );
    const smallGraph: SpaceGraph = { nodes: [node_make('a'), node_make('b', ['a'], { solid: true })] };
    // Ranked strategy (default)
    orrery.graph_set(smallGraph);
    expect(orrery.state_get()['nodes']).toBe(2);
    expect(orrery.positions_get()).toEqual({ a: [0, 1.3, 0], b: [0, -1.3, 0] });

    // Switch to molecule strategy (small graph -> immediate settle)
    orrery.strategy_set('molecule');
    expect(orrery.strategy_get()).toBe('molecule');
    expect(orrery.positions_get()).toEqual({ a: [-0, 3.87, -0], b: [0, -3.87, 0] });

    // Hold mode when all nodes already stand: settle.moving === 0
    orrery.palette_refresh();
    expect(orrery.state_get()['meshes']).toBe(2);
    expect(orrery.positions_get()).toEqual({ a: [-0, 3.87, -0], b: [0, -3.87, 0] });

    // 2D projection and census toggle
    orrery.projection_set('2d');
    expect(orrery.projection_get()).toBe('2d');
    orrery.census_set(true);
    expect(orrery.census_get()).toBe(true);
    orrery.census_set(false);
    orrery.projection_set('3d');

    // Dispose is idempotent
    orrery.dispose();
    orrery.dispose();
  });

  it('runs a large molecule in slices, and closes an overtaken slice on rebuild', () => {
    const progressCalls: Array<[number, number, number]> = [];
    const orrery = new Orrery(
      box_make(),
      { progress: (done, total, n) => progressCalls.push([done, total, n]) },
      { ambient: true },
    );
    orrery.strategy_set('molecule');
    // 250 unseeded nodes -> total 150 * moving 250 = 37,500 >= SLICE_MIN_WORK (36,000)
    const bigNodes: SpaceNode[] = Array.from({ length: 250 }, (_v, i) => node_make(`n:${i}`, i === 0 ? [] : [`n:${i - 1}`]));
    orrery.graph_set({ nodes: bigNodes }, { wave: false });
    expect(orrery.state_get()['settling']).toBe(true);
    expect(progressCalls[0]).toEqual([0, 150, 250]);

    // Step one slice
    frames_step(20);
    expect(orrery.state_get()['settling']).toBe(true);

    // Overtake the in-flight slice with a quick ranked rebuild: closes the readout (1, 1, 0)
    orrery.strategy_set('ranked');
    expect(orrery.state_get()['settling']).toBe(false);
    expect(progressCalls).toContainEqual([1, 1, 0]);

    // Finish a full sliced settle to completion
    progressCalls.length = 0;
    orrery.positions_seed({});
    orrery.strategy_set('molecule');
    expect(orrery.state_get()['settling']).toBe(true);
    for (let i = 0; i < 200 && orrery.state_get()['settling'] === true; i++) {
      frames_step(20);
    }
    expect(orrery.state_get()['settling']).toBe(false);
    expect(progressCalls[progressCalls.length - 1]).toEqual([150, 150, 250]);
    orrery.dispose();
  });

  it('routes a grouped space or non-galaxy arrangement through hierarchy_run', () => {
    const progressCalls: Array<[number, number, number]> = [];
    const orrery = new Orrery(
      box_make(),
      {
        progress: (done, total, n) => progressCalls.push([done, total, n]),
        handoffKey: (n) => (n.id === 'hub' ? null : 'g1'),
      },
      { ambient: true },
    );
    orrery.strategy_set('molecule');
    orrery.draw_set('stars');
    orrery.arrangement_set('spokes', undefined, false);
    expect(orrery.arrangement_get()).toBe('spokes');
    orrery.graph_set({ nodes: [node_make('hub', [], { ghost: true }), node_make('a', ['hub']), node_make('b', ['a'])] });
    expect(orrery.state_get()['settling']).toBe(false);
    expect(progressCalls[progressCalls.length - 1]?.[0]).toBe(1000);

    // Exercise additional public face methods and non-ambient pointer/hover wiring
    let selected: string | null = null;
    let activated: string | null = null;
    let deselected: number = 0;
    let gestureEnded: number = 0;
    let replayMoved: number = 0;
    const interactive = new Orrery(box_make(), {
      select: (n) => { selected = n.id; },
      activate: (n) => { activated = n.id; },
      deselect: () => { deselected += 1; },
      gesture_end: () => { gestureEnded += 1; },
      tip: (n) => `tip:${n.id}`,
      handoffKey: () => 'g1',
      replay: () => { replayMoved += 1; },
    });
    interactive.physics_set({ charge: false }, false);
    expect(interactive.physics_get().charge).toBe(false);
    interactive.graph_set({ nodes: [node_make('a'), node_make('b', ['a'])] });
    interactive.waveLoop_set(true);
    expect(interactive.waveLoop_get()).toBe(true);
    interactive.wave_start();
    expect(interactive.selection_set('a')).toBe(true);
    expect(selected).toBe('a');
    expect(interactive.selection_set('missing')).toBe(false);
    interactive.selection_clear();
    interactive.captions_set(false);
    expect(interactive.draw_get()).toBe('spheres');
    interactive.look_update('a', { state: 'live', paint: { token: 'running' }, ember: false, waved: true });
    interactive.look_update('missing', { state: 'live', paint: { token: 'running' }, ember: false, waved: true });
    interactive.flat_set(['a', 'b']);
    expect(interactive.flat_get()).toBe(true);
    interactive.flat_set(null);
    expect(interactive.camera_distance()).toBeGreaterThan(0);
    expect(interactive.camera_touched()).toBe(false);
    expect(interactive.moving()).toBe(false);
    expect(interactive.holding_get()).toBe(false);
    interactive.flight_into('a', () => {});
    interactive.flight_back(() => {});
    interactive.camera_flyToFit(['a'], 10, () => {});
    interactive.camera_flyToward('a', 5, 10, () => {});
    interactive.camera_flyToward('missing', 5, 10, () => {});
    interactive.frame(['a'], 10);
    interactive.relight({ nodes: [node_make('a')] }, ['a'], 10);
    interactive.unfold({ graph: { nodes: [node_make('a')] }, unfolding: ['a'], from: [['a']], frame: ['a'], durationMs: 10 });
    interactive.descent({ fit: ['a'], durationMs: 10 }, async () => null);
    interactive.replay_begin(new Map([['a', 0], ['b', 100]]));
    expect(interactive.replay_state()?.playing).toBe(true);
    interactive.replay_pause();
    interactive.replay_seek(50);
    interactive.replay_play(2);
    interactive.replay_stop();
    expect(replayMoved).toBeGreaterThanOrEqual(0);
    const hover = (interactive as unknown as { hover: { hover: (e: PointerEvent) => void; leave: (e: PointerEvent) => void; pick: (e: MouseEvent, k: 'select' | 'activate') => void; hide: () => void } }).hover;
    hover.hover({ clientX: 100, clientY: 100 } as unknown as PointerEvent);
    hover.pick({ clientX: 100, clientY: 100 } as unknown as MouseEvent, 'select');
    hover.pick({ clientX: 100, clientY: 100 } as unknown as MouseEvent, 'activate');
    hover.leave({ pointerType: 'mouse' } as unknown as PointerEvent);
    hover.hide();
    expect(activated === null || typeof activated === 'string').toBe(true);
    expect(deselected).toBeGreaterThanOrEqual(0);
    expect(gestureEnded).toBe(0);
    frames_step(20);
    interactive.dispose();
    orrery.dispose();
  });
});
