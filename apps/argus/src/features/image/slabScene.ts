/**
 * @file The SLAB layout's own vtk scene: a crisp acquisition slice sweeping
 * through a ghost of the volume.
 *
 * SLAB drives its own vtk render window rather than a Cornerstone viewport.
 * A `vtkImageSlice` plane composited into a Cornerstone `VOLUME_3D` viewport
 * crashes that viewport's z-buffer pass (a null texture), while the same two
 * actors in a plain vtk renderer compose without complaint — which is what
 * the standalone prototype proved. So SLAB owns its scene: a volume actor
 * ghosted to a faint shell, a crisp image-slice actor at the current slice,
 * a trackball for rotate/zoom/pan, and the wheel bound to the sweep.
 *
 * The pixels and the geometry come from Cornerstone (which loads the DICOM);
 * this scene never touches the wire.
 *
 * @module
 */
import vtkPiecewiseFunction from '@kitware/vtk.js/Common/DataModel/PiecewiseFunction.js';
import vtkMouseCameraTrackballPanManipulator from '@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballPanManipulator.js';
import vtkMouseCameraTrackballRotateManipulator from '@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballRotateManipulator.js';
import vtkMouseCameraTrackballZoomManipulator from '@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballZoomManipulator.js';
import vtkInteractorStyleManipulator from '@kitware/vtk.js/Interaction/Style/InteractorStyleManipulator.js';
import type { vtkObject } from '@kitware/vtk.js/interfaces';
import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction.js';
import vtkImageMapper from '@kitware/vtk.js/Rendering/Core/ImageMapper.js';
import vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice.js';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume.js';
import vtkVolumeMapper from '@kitware/vtk.js/Rendering/Core/VolumeMapper.js';
import vtkGenericRenderWindow from '@kitware/vtk.js/Rendering/Misc/GenericRenderWindow.js';

import { glContext_find, glContexts_lose, type GlContext } from './glContexts.js';

/** What the scene needs to open. */

/** Two fingers' travel, in pixels, that sweeps one slice. */
const SWEEP_TOUCH_PX: number = 12;
export interface SlabSceneOptions {
  /** The vtkImageData holding the volume (dims, spacing, origin, direction, scalars). */
  imageData: unknown;
  /** The volume's scalar range, for the ghost ramp and the default window. */
  range: [number, number];
  /** Zero-based slice the crisp plane starts on. */
  startK: number;
  /** How many slices there are, so the wheel can clamp. */
  slices: number;
  /** The pane's window/level for the crisp slice, or null for the range. */
  voi: { lower: number; upper: number } | null;
  /** The ghost's opacity, 0..1, or null to hide it. */
  ghost: number | null;
  /** Called when the wheel sweeps to a new slice (zero-based). */
  onSweep: (k: number) => void;
}

/** Anything vtk made for the scene: each holds its own state until it is deleted. */
type VtkMade = Pick<vtkObject, 'delete'>;

/** The ghost volume and its opacity curve, and everything made for them. */
interface GhostVolume {
  /** The volume, put on the renderer. */
  volume: ReturnType<typeof vtkVolume.newInstance>;
  /** Its opacity curve, which the ghost level redraws. */
  otf: ReturnType<typeof vtkPiecewiseFunction.newInstance>;
  /** What was made for it, for the scene to delete. */
  made: VtkMade[];
}

/** The crisp slice: its mapper, its actor and the property its window sets, and what was made for it. */
interface CrispSlice {
  /** The slice's mapper, which the sweep moves. */
  sliceMapper: ReturnType<typeof vtkImageMapper.newInstance>;
  /** The slice's actor, put on the renderer. */
  imageSlice: ReturnType<typeof vtkImageSlice.newInstance>;
  /** The property the window and level set. */
  sliceProp: { readonly setColorWindow: (w: number) => void; readonly setColorLevel: (l: number) => void };
  /** What was made for it, for the scene to delete. */
  made: VtkMade[];
}

/**
 * Lets go of what a scene made: its vtk objects, last made first, each on
 * its own (one already let go through another throws, and the rest still
 * go); then the render window; then its interactor, which the window's
 * delete leaves listening on the document; then the WebGL context, which
 * vtk's own delete keeps: a browser holds only so many, and a closed scene's
 * counted against every scene opened after it until the collector came.
 *
 * @param made - What vtk made for the scene.
 * @param grw - The render window.
 * @param interactor - The window's interactor.
 * @param gl - Its context, found while it drew.
 */
function slabScene_release(made: ReadonlyArray<VtkMade>, grw: VtkMade, interactor: VtkMade, gl: GlContext | null): void {
  for (const one of [...made].reverse()) {
    try { one.delete(); } catch { /* let go already, with what held it */ }
  }
  try { grw.delete(); } catch { /* already gone */ }
  try { interactor.delete(); } catch { /* already gone */ }
  glContexts_lose([gl]);
}

/** A running SLAB scene; the pane drives it and tears it down. */
export interface SlabScene {
  sweep(k: number): void;
  ghost_set(level: number | null): void;
  wl_set(lower: number, upper: number): void;
  resize(): void;
  slice_get(): number;
  dispose(): void;
}

/**
 * The ghost volume: grayscale and faint, its opacity curve left for the scene to set.
 *
 * @param imageData - The volume's image.
 * @param lo - The image's least value.
 * @param hi - Its greatest.
 * @returns The volume, its opacity curve, and everything made for it (for the scene to delete).
 */
function ghostVolume_make(imageData: unknown, lo: number, hi: number): GhostVolume {
  const volumeMapper = vtkVolumeMapper.newInstance();
  (volumeMapper as unknown as { setInputData: (d: unknown) => void }).setInputData(imageData);
  (volumeMapper as unknown as { setSampleDistance?: (n: number) => void }).setSampleDistance?.(1.2);
  const volume = vtkVolume.newInstance();
  (volume as unknown as { setMapper: (m: unknown) => void }).setMapper(volumeMapper);
  const ctf = vtkColorTransferFunction.newInstance();
  ctf.addRGBPoint(lo, 0.6, 0.6, 0.6);
  ctf.addRGBPoint(hi, 1, 1, 1);
  const otf = vtkPiecewiseFunction.newInstance();
  const vprop = (volume as unknown as { getProperty: () => { setRGBTransferFunction: (i: number, f: unknown) => void; setScalarOpacity: (i: number, f: unknown) => void; setScalarOpacityUnitDistance: (i: number, d: number) => void; setInterpolationTypeToLinear: () => void } }).getProperty();
  vprop.setRGBTransferFunction(0, ctf);
  vprop.setScalarOpacity(0, otf);
  vprop.setScalarOpacityUnitDistance(0, 3);
  vprop.setInterpolationTypeToLinear();
  return { volume, otf, made: [volumeMapper, volume, ctf, otf] };
}

/**
 * The crisp slice: the volume's slice at k, windowed as the stack was (or by its range), put on the renderer.
 *
 * @param renderer - The renderer.
 * @param options - The scene's options.
 * @param currentK - The slice shown.
 * @param lo - The image's least value.
 * @param hi - Its greatest.
 * @returns The slice's mapper, actor and property, and what was made (for the scene to delete).
 */
function crispSlice_make(renderer: ReturnType<ReturnType<typeof vtkGenericRenderWindow.newInstance>['getRenderer']>, options: SlabSceneOptions, currentK: number, lo: number, hi: number): CrispSlice {
  const sliceMapper = vtkImageMapper.newInstance();
  (sliceMapper as unknown as { setInputData: (d: unknown) => void }).setInputData(options.imageData);
  (sliceMapper as unknown as { setKSlice: (n: number) => void }).setKSlice(currentK);
  const imageSlice = vtkImageSlice.newInstance();
  (imageSlice as unknown as { setMapper: (m: unknown) => void }).setMapper(sliceMapper);
  const sliceProp = (imageSlice as unknown as { getProperty: () => { setColorWindow: (w: number) => void; setColorLevel: (l: number) => void } }).getProperty();
  const window0: number = options.voi ? options.voi.upper - options.voi.lower : hi - lo;
  const level0: number = options.voi ? (options.voi.upper + options.voi.lower) / 2 : (hi + lo) / 2;
  sliceProp.setColorWindow(window0);
  sliceProp.setColorLevel(level0);
  renderer.addActor(imageSlice);
  return { sliceMapper, imageSlice, sliceProp, made: [sliceMapper, imageSlice] };
}

/**
 * An oblique camera, so the crisp plane sits inside the ghost.
 *
 * @param renderer - The renderer.
 */
function slabCamera_frame(renderer: ReturnType<ReturnType<typeof vtkGenericRenderWindow.newInstance>['getRenderer']>): void {
  renderer.resetCamera();
  const cam = renderer.getActiveCamera();
  const fp = cam.getFocalPoint();
  const dist = cam.getDistance();
  // Nudge the camera off the reset axis so both actors are seen.
  cam.azimuth(30);
  cam.elevation(12);
  cam.setDistance(dist * 1.05);
  cam.zoom(1.4);
  renderer.resetCameraClippingRange();
  void fp;
}

/**
 * Rotate on the left drag, zoom on the right, pan on the middle. The wheel is left for the sweep, not zoom, so no
 * wheel manipulator is added.
 *
 * @param grw - The render window.
 * @returns The style and its manipulators, for the scene to delete.
 */
function slabManipulators_install(grw: ReturnType<typeof vtkGenericRenderWindow.newInstance>): VtkMade[] {
  const style = vtkInteractorStyleManipulator.newInstance();
  const rotate = vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 1 });
  const zoom = vtkMouseCameraTrackballZoomManipulator.newInstance({ button: 3 });
  const pan = vtkMouseCameraTrackballPanManipulator.newInstance({ button: 2 });
  style.addMouseManipulator(rotate);
  style.addMouseManipulator(zoom);
  style.addMouseManipulator(pan);
  const interactor = grw.getInteractor();
  interactor.setInteractorStyle(style);
  return [style, rotate, zoom, pan];
}

/**
 * Two fingers moving up or down sweep, as the wheel does: a slice every few pixels of travel. Heard before vtk's own
 * touch handling, which would take the pair for a pinch or a turn.
 *
 * @param sweepBy - Sweeps by so many slices.
 * @returns The touch handlers, for the scene to add and take off.
 */
function touchSweep_make(sweepBy: (steps: number) => void): { readonly start: (event: TouchEvent) => void; readonly move: (event: TouchEvent) => void; readonly end: (event: TouchEvent) => void } {
  let sweepFrom: number | null = null;
  const fingersMid = (event: TouchEvent): number =>
    ((event.touches[0]?.clientY ?? 0) + (event.touches[1]?.clientY ?? 0)) / 2;
  const touch_start = (event: TouchEvent): void => {
    if (event.touches.length !== 2) { sweepFrom = null; return; }
    sweepFrom = fingersMid(event);
    event.preventDefault();
    event.stopPropagation();
  };
  const touch_move = (event: TouchEvent): void => {
    if (sweepFrom === null || event.touches.length !== 2) return;
    event.preventDefault();
    event.stopPropagation();
    const travel: number = fingersMid(event) - sweepFrom;
    const steps: number = Math.trunc(travel / SWEEP_TOUCH_PX);
    if (steps === 0) return;
    sweepFrom += steps * SWEEP_TOUCH_PX;
    sweepBy(steps);
  };
  const touch_end = (event: TouchEvent): void => {
    if (event.touches.length < 2) sweepFrom = null;
  };
  return { start: touch_start, move: touch_move, end: touch_end };
}

/**
 * Opens a SLAB scene on an element.
 *
 * @param element - The field element to render into.
 * @param options - The volume, the slice, the window and the ghost.
 * @returns The running scene.
 */
export function slabScene_open(element: HTMLElement, options: SlabSceneOptions): SlabScene {
  const grw = vtkGenericRenderWindow.newInstance({ background: [0, 0, 0] });
  grw.setContainer(element as HTMLElement);
  grw.resize();
  const renderer = grw.getRenderer();
  const renderWindow = grw.getRenderWindow();

  let ghostLevel: number | null = options.ghost;
  let currentK: number = Math.max(0, Math.min(options.startK, options.slices - 1));
  const [lo, hi] = options.range;

  // The ghost volume: grayscale, faint.
  const { volume, otf, made: ghostMade } = ghostVolume_make(options.imageData, lo, hi);
  const ghost_apply = (): void => {
    otf.removeAllPoints();
    if (ghostLevel === null || ghostLevel <= 0) {
      otf.addPoint(lo, 0);
      otf.addPoint(hi, 0);
    } else {
      otf.addPoint(lo, 0);
      otf.addPoint(lo + (hi - lo) * 0.4, ghostLevel * 0.25);
      otf.addPoint(hi, ghostLevel);
    }
  };
  ghost_apply();
  renderer.addVolume(volume);

  // The crisp slice.
  const { sliceMapper, imageSlice, sliceProp, made: sliceMade } = crispSlice_make(renderer, options, currentK, lo, hi);

  // An oblique camera so the crisp plane sits inside the ghost.
  slabCamera_frame(renderer);

  // Rotate on the left drag, zoom on the right, pan on the middle. The wheel
  // is left for the sweep, not zoom, so no wheel manipulator is added.
  const handMade: VtkMade[] = slabManipulators_install(grw);

  renderWindow.render();
  // The context is found while the window draws; its delete leaves the context to be let go here.
  const gl: GlContext | null = glContext_find(renderWindow.getViews());

  const sweep = (k: number): void => {
    const clamped: number = Math.max(0, Math.min(k, options.slices - 1));
    if (clamped === currentK) return;
    currentK = clamped;
    (sliceMapper as unknown as { setKSlice: (n: number) => void }).setKSlice(clamped);
    renderWindow.render();
  };

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const next: number = currentK + (event.deltaY > 0 ? 1 : -1);
    sweep(next);
    options.onSweep(currentK);
  };
  element.addEventListener('wheel', onWheel, { passive: false });

  // Two fingers moving up or down sweep, as the wheel does: a slice every
  // few pixels of travel. Heard before vtk's own touch handling, which
  // would take the pair for a pinch or a turn.
  const touch = touchSweep_make((steps: number): void => {
    sweep(currentK + steps);
    options.onSweep(currentK);
  });
  element.addEventListener('touchstart', touch.start, { capture: true, passive: false });
  element.addEventListener('touchmove', touch.move, { capture: true, passive: false });
  element.addEventListener('touchend', touch.end, { capture: true });
  element.addEventListener('touchcancel', touch.end, { capture: true });

  return {
    sweep,
    ghost_set: (level: number | null): void => {
      ghostLevel = level === null ? null : Math.max(0, Math.min(1, level));
      ghost_apply();
      renderWindow.render();
    },
    wl_set: (lower: number, upper: number): void => {
      sliceProp.setColorWindow(upper - lower);
      sliceProp.setColorLevel((upper + lower) / 2);
      renderWindow.render();
    },
    resize: (): void => { grw.resize(); renderWindow.render(); },
    slice_get: (): number => currentK,
    dispose: (): void => {
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('touchstart', touch.start, { capture: true });
      element.removeEventListener('touchmove', touch.move, { capture: true });
      element.removeEventListener('touchend', touch.end, { capture: true });
      element.removeEventListener('touchcancel', touch.end, { capture: true });
      try { renderer.removeVolume(volume); renderer.removeActor(imageSlice); } catch { /* torn down */ }
      slabScene_release([...ghostMade, ...sliceMade, ...handMade], grw, grw.getInteractor(), gl);
    },
  };
}
