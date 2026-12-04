/**
 * @file A stage for real orrery scenes under the test runner: frames run on
 * demand, a clock that moves only when told, a graphics context that draws
 * nothing, a sized box to draw in, and three.js's own count of the dispose
 * listeners a texture or geometry carries.
 */
import { gl_stub, GL_SAMPLER_2D } from '../../../../../packages/orrery/tests/support/glStub.js';

/** Frames asked for and not yet run, by handle. */
const asked: Map<number, () => void> = new Map<number, () => void>();
/** The next frame's handle. */
let handleNext: number = 1;
/** The stage's clock, in milliseconds. */
let clock: number = 1000;

/**
 * Runs every frame asked for so far, the clock moved on by a frame's length first.
 *
 * @param count - How many rounds of frames to run.
 * @param stepMs - How far the clock moves before each round.
 *
 * @example
 * frames_run(3, 16);
 */
export function frames_run(count: number = 1, stepMs: number = 16): void {
  for (let round: number = 0; round < count; round += 1) {
    clock += stepMs;
    const due: Array<() => void> = [...asked.values()];
    asked.clear();
    for (const frame of due) frame();
  }
}

/**
 * Sets the page up for an orrery: frames and the clock under the test's
 * hand, a box and its canvas that keep their size, and a context whose every program reports
 * the lit-surface table, as a lit material's does, and a texture to sample,
 * as a sprite's does.
 *
 * @example
 * beforeAll(stage_set);
 */
export function stage_set(): void {
  const page = window as unknown as Record<string, unknown>;
  page['requestAnimationFrame'] = (frame: () => void): number => {
    asked.set(handleNext, frame);
    return handleNext++;
  };
  page['cancelAnimationFrame'] = (handle: number): void => { asked.delete(handle); };
  performance.now = (): number => clock;
  (globalThis as Record<string, unknown>)['ResizeObserver'] = class {
    public observe(): void { /* the box keeps its size */ }
    public disconnect(): void { /* nothing watched */ }
  };
  // A canvas stands as tall as its box, so a sphere's span on screen is read in pixels.
  Object.defineProperty(HTMLCanvasElement.prototype, 'clientHeight', { configurable: true, get: (): number => 200 });
  HTMLCanvasElement.prototype.getContext = function context_stub(kind: string): unknown {
    return kind === '2d' ? null : gl_stub([{ name: 'dfgLUT', type: GL_SAMPLER_2D }, { name: 'map', type: GL_SAMPLER_2D }]).context;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext;
}

/**
 * How many dispose listeners a texture or geometry carries: three.js's own list.
 *
 * @param thing - The texture or geometry.
 * @returns The count.
 *
 * @example
 * expect(listeners_count(table)).toBe(0);
 */
export function listeners_count(thing: object): number {
  return (thing as { _listeners?: { dispose?: unknown[] } })._listeners?.dispose?.length ?? 0;
}

/**
 * A box with a size, on the page.
 *
 * @returns The box.
 *
 * @example
 * const orrery: Orrery = new Orrery(box_make());
 */
export function box_make(): HTMLElement {
  const box: HTMLElement = document.createElement('div');
  Object.defineProperty(box, 'clientWidth', { value: 200 });
  Object.defineProperty(box, 'clientHeight', { value: 200 });
  document.body.appendChild(box);
  return box;
}
