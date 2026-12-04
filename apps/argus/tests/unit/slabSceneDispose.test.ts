/**
 * @jest-environment jsdom
 */
/**
 * @file A closed SLAB scene lets go of what it made: every vtk object, the
 * render window, and the WebGL context vtk's own delete would keep.
 */
import { beforeEach, describe, it, expect, jest } from '@jest/globals';

/** Every vtk object the scene made, by kind, and the order things were let go in. */
const made: Array<{ kind: string; deleted: number }> = [];
const order: string[] = [];
let lost: number = 0;
let interactor: object | null = null;
/** Set, the render window's render throws, as a first render that finds no context does. */
let renderThrows: boolean = false;
const gl = { getExtension: (name: string): { loseContext: () => void } | null => (name === 'WEBGL_lose_context' ? { loseContext: (): void => { lost += 1; order.push('loseContext'); } } : null) };

/**
 * A stand-in vtk object: any method answers with another stand-in, `delete` is counted.
 *
 * @param kind - What it stands in for.
 * @returns The stand-in.
 */
function standIn_make(kind: string): object {
  const mark = { kind, deleted: 0 };
  made.push(mark);
  const answer: object = new Proxy({}, {
    get: (_target: object, key: string | symbol): unknown => {
      if (key === 'delete') return (): void => { mark.deleted += 1; order.push(`delete ${kind}`); };
      if (key === 'render' && renderThrows) return (): void => { throw new Error('the render found no context'); };
      if (key === 'getViews') return (): unknown[] => [{ getContext: (): object => gl }];
      if (key === 'getInteractor' && kind === 'window') return (): object => { interactor ??= standIn_make('interactor'); return interactor; };
      if (key === 'getFocalPoint') return (): number[] => [0, 0, 0];
      if (key === 'getDistance') return (): number => 10;
      if (key === 'then') return undefined;
      return (): object => answer;
    },
  });
  return answer;
}

const KINDS: Record<string, string> = {
  'Common/DataModel/PiecewiseFunction.js': 'opacity',
  'Interaction/Manipulators/MouseCameraTrackballPanManipulator.js': 'pan',
  'Interaction/Manipulators/MouseCameraTrackballRotateManipulator.js': 'rotate',
  'Interaction/Manipulators/MouseCameraTrackballZoomManipulator.js': 'zoom',
  'Interaction/Style/InteractorStyleManipulator.js': 'style',
  'Rendering/Core/ColorTransferFunction.js': 'colour',
  'Rendering/Core/ImageMapper.js': 'sliceMapper',
  'Rendering/Core/ImageSlice.js': 'slice',
  'Rendering/Core/Volume.js': 'volume',
  'Rendering/Core/VolumeMapper.js': 'volumeMapper',
  'Rendering/Misc/GenericRenderWindow.js': 'window',
};
for (const [module, kind] of Object.entries(KINDS)) {
  jest.unstable_mockModule(`@kitware/vtk.js/${module}`, () => ({ default: { newInstance: (): object => standIn_make(kind) } }));
}

const { slabScene_open } = await import('../../src/features/image/slabScene.js');

beforeEach((): void => {
  made.length = 0;
  order.length = 0;
  lost = 0;
  interactor = null;
  renderThrows = false;
});

describe('slabScene dispose', () => {
  it('deletes every vtk object it made once, then the window, then loses the context once', () => {
    const element: HTMLElement = document.createElement('div');
    const scene = slabScene_open(element, { imageData: {}, range: [0, 100], startK: 2, slices: 8, voi: null, ghost: 0.3, onSweep: (): void => undefined });
    expect(made.map((one) => one.kind).sort()).toEqual([...Object.values(KINDS), 'interactor'].sort());
    expect(lost).toBe(0);
    scene.dispose();
    expect(made.every((one) => one.deleted === 1)).toBe(true);
    expect(lost).toBe(1);
    // The window goes after what it drew, its interactor (listening on the document) after it, the context last.
    expect(order.indexOf('delete window')).toBeGreaterThan(order.indexOf('delete volume'));
    expect(order.indexOf('delete interactor')).toBeGreaterThan(order.indexOf('delete window'));
    expect(order[order.length - 1]).toBe('loseContext');
  });

  it('disposed twice, lets go once: no second delete and no second loss', () => {
    const scene = slabScene_open(document.createElement('div'), { imageData: {}, range: [0, 100], startK: 2, slices: 8, voi: null, ghost: 0.3, onSweep: (): void => undefined });
    scene.dispose();
    scene.dispose();
    expect(made.every((one) => one.deleted === 1)).toBe(true);
    expect(lost).toBe(1);
  });

  it('a first render that throws lets go of everything made before it, then passes the failure on', () => {
    renderThrows = true;
    const element: HTMLElement = document.createElement('div');
    const added = jest.spyOn(element, 'addEventListener');
    expect(() => slabScene_open(element, { imageData: {}, range: [0, 100], startK: 2, slices: 8, voi: null, ghost: 0.3, onSweep: (): void => undefined })).toThrow('the render found no context');
    // Every vtk object, the window and its interactor (listening on the document) deleted once; the context lost once.
    expect(made.map((one) => one.kind).sort()).toEqual([...Object.values(KINDS), 'interactor'].sort());
    expect(made.every((one) => one.deleted === 1)).toBe(true);
    expect(lost).toBe(1);
    expect(order[order.length - 1]).toBe('loseContext');
    // The element was never listened on.
    expect(added).not.toHaveBeenCalled();
  });
});
