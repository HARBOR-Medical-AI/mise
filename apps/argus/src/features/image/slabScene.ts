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

/** The scene's render window. */
type SlabWindow = ReturnType<typeof vtkGenericRenderWindow.newInstance>;

/** The ghost volume and its opacity curve. */
interface GhostVolume {
  /** The volume, put on the renderer. */
  volume: ReturnType<typeof vtkVolume.newInstance>;
  /** Its opacity curve, which the ghost level redraws. */
  otf: ReturnType<typeof vtkPiecewiseFunction.newInstance>;
}

/** The crisp slice: its mapper, its actor and the property its window sets. */
interface CrispSlice {
  /** The slice's mapper, which the sweep moves. */
  sliceMapper: ReturnType<typeof vtkImageMapper.newInstance>;
  /** The slice's actor, put on the renderer. */
  imageSlice: ReturnType<typeof vtkImageSlice.newInstance>;
  /** The property the window and level set. */
  sliceProp: { readonly setColorWindow: (w: number) => void; readonly setColorLevel: (l: number) => void };
}

/** A scene drawn once: everything the pane's verbs drive, and the context it draws with. */
interface SlabParts extends GhostVolume, CrispSlice {
  /** The render window's renderer. */
  renderer: ReturnType<SlabWindow['getRenderer']>;
  /** The render window's own window, which renders. */
  renderWindow: ReturnType<SlabWindow['getRenderWindow']>;
  /** Its WebGL context, found once it drew. */
  gl: GlContext | null;
}

/** What the scene keeps of where it stands: the ghost's level and the slice shown. */
interface SlabStanding {
  /** The ghost's opacity, 0..1, or null when hidden. */
  ghost: number | null;
  /** The slice the crisp plane shows (zero-based). */
  k: number;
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
 * The context a render window draws with, or null when it has none or cannot say.
 *
 * @param grw - The render window.
 * @returns The context.
 */
function slabContext_find(grw: SlabWindow): GlContext | null {
  try { return glContext_find(grw.getRenderWindow().getViews()); } catch { return null; }
}

/**
 * The ghost's opacity curve drawn for a level: none at null or zero, a ramp otherwise.
 *
 * @param otf - The curve.
 * @param lo - The image's least value.
 * @param hi - Its greatest.
 * @param level - The ghost's level.
 */
function ghost_apply(otf: GhostVolume['otf'], lo: number, hi: number, level: number | null): void {
  otf.removeAllPoints();
  if (level === null || level <= 0) {
    otf.addPoint(lo, 0);
    otf.addPoint(hi, 0);
  } else {
    otf.addPoint(lo, 0);
    otf.addPoint(lo + (hi - lo) * 0.4, level * 0.25);
    otf.addPoint(hi, level);
  }
}

/**
 * The ghost volume: grayscale and faint, its opacity curve left for the scene to set.
 *
 * @param imageData - The volume's image.
 * @param lo - The image's least value.
 * @param hi - Its greatest.
 * @param made - Where each vtk object is listed as it is made, for the scene to delete.
 * @returns The volume and its opacity curve.
 */
function ghostVolume_make(imageData: unknown, lo: number, hi: number, made: VtkMade[]): GhostVolume {
  const volumeMapper = vtkVolumeMapper.newInstance();
  made.push(volumeMapper);
  (volumeMapper as unknown as { setInputData: (d: unknown) => void }).setInputData(imageData);
  (volumeMapper as unknown as { setSampleDistance?: (n: number) => void }).setSampleDistance?.(1.2);
  const volume = vtkVolume.newInstance();
  made.push(volume);
  (volume as unknown as { setMapper: (m: unknown) => void }).setMapper(volumeMapper);
  const ctf = vtkColorTransferFunction.newInstance();
  made.push(ctf);
  ctf.addRGBPoint(lo, 0.6, 0.6, 0.6);
  ctf.addRGBPoint(hi, 1, 1, 1);
  const otf = vtkPiecewiseFunction.newInstance();
  made.push(otf);
  const vprop = (volume as unknown as { getProperty: () => { setRGBTransferFunction: (i: number, f: unknown) => void; setScalarOpacity: (i: number, f: unknown) => void; setScalarOpacityUnitDistance: (i: number, d: number) => void; setInterpolationTypeToLinear: () => void } }).getProperty();
  vprop.setRGBTransferFunction(0, ctf);
  vprop.setScalarOpacity(0, otf);
  vprop.setScalarOpacityUnitDistance(0, 3);
  vprop.setInterpolationTypeToLinear();
  return { volume, otf };
}

/**
 * The crisp slice: the volume's slice at k, windowed as the stack was (or by its range), put on the renderer.
 *
 * @param renderer - The renderer.
 * @param options - The scene's options.
 * @param currentK - The slice shown.
 * @param lo - The image's least value.
 * @param hi - Its greatest.
 * @param made - Where each vtk object is listed as it is made, for the scene to delete.
 * @returns The slice's mapper, actor and property.
 */
function crispSlice_make(renderer: SlabParts['renderer'], options: SlabSceneOptions, currentK: number, lo: number, hi: number, made: VtkMade[]): CrispSlice {
  const sliceMapper = vtkImageMapper.newInstance();
  made.push(sliceMapper);
  (sliceMapper as unknown as { setInputData: (d: unknown) => void }).setInputData(options.imageData);
  (sliceMapper as unknown as { setKSlice: (n: number) => void }).setKSlice(currentK);
  const imageSlice = vtkImageSlice.newInstance();
  made.push(imageSlice);
  (imageSlice as unknown as { setMapper: (m: unknown) => void }).setMapper(sliceMapper);
  const sliceProp = (imageSlice as unknown as { getProperty: () => { setColorWindow: (w: number) => void; setColorLevel: (l: number) => void } }).getProperty();
  const window0: number = options.voi ? options.voi.upper - options.voi.lower : hi - lo;
  const level0: number = options.voi ? (options.voi.upper + options.voi.lower) / 2 : (hi + lo) / 2;
  sliceProp.setColorWindow(window0);
  sliceProp.setColorLevel(level0);
  renderer.addActor(imageSlice);
  return { sliceMapper, imageSlice, sliceProp };
}

/**
 * An oblique camera, so the crisp plane sits inside the ghost.
 *
 * @param renderer - The renderer.
 */
function slabCamera_frame(renderer: SlabParts['renderer']): void {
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
 * @param made - Where the style and its manipulators are listed as they are made, for the scene to delete.
 */
function slabManipulators_install(grw: SlabWindow, made: VtkMade[]): void {
  const style = vtkInteractorStyleManipulator.newInstance();
  made.push(style);
  const rotate = vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 1 });
  made.push(rotate);
  const zoom = vtkMouseCameraTrackballZoomManipulator.newInstance({ button: 3 });
  made.push(zoom);
  const pan = vtkMouseCameraTrackballPanManipulator.newInstance({ button: 2 });
  made.push(pan);
  style.addMouseManipulator(rotate);
  style.addMouseManipulator(zoom);
  style.addMouseManipulator(pan);
  const interactor = grw.getInteractor();
  interactor.setInteractorStyle(style);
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
 * Builds the scene's actors on its render window and draws it once.
 *
 * @param grw - The render window, on its element.
 * @param options - The volume, the slice, the window and the ghost.
 * @param standing - Where the scene starts: its ghost level and its slice.
 * @param made - Where each vtk object is listed as it is made, for the scene to delete.
 * @returns What the scene's verbs drive.
 */
function slabParts_make(grw: SlabWindow, options: SlabSceneOptions, standing: SlabStanding, made: VtkMade[]): SlabParts {
  grw.resize();
  const renderer = grw.getRenderer();
  const renderWindow = grw.getRenderWindow();
  const [lo, hi] = options.range;
  // The ghost volume: grayscale, faint.
  const ghost: GhostVolume = ghostVolume_make(options.imageData, lo, hi, made);
  ghost_apply(ghost.otf, lo, hi, standing.ghost);
  renderer.addVolume(ghost.volume);
  // The crisp slice.
  const slice: CrispSlice = crispSlice_make(renderer, options, standing.k, lo, hi, made);
  // An oblique camera so the crisp plane sits inside the ghost.
  slabCamera_frame(renderer);
  // Rotate on the left drag, zoom on the right, pan on the middle. The wheel
  // is left for the sweep, not zoom, so no wheel manipulator is added.
  slabManipulators_install(grw, made);
  renderWindow.render();
  // The context is found while the window draws; its delete leaves the context to be let go here.
  return { ...ghost, ...slice, renderer, renderWindow, gl: slabContext_find(grw) };
}

/**
 * The element's own listeners: the wheel and two fingers sweep the slice.
 * Heard before vtk's own touch handling, which would take the pair for a
 * pinch or a turn.
 *
 * @param element - The field element.
 * @param sweepBy - Sweeps by so many slices and says where it stands.
 * @returns Takes them off again.
 */
function slabListeners_add(element: HTMLElement, sweepBy: (steps: number) => void): () => void {
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    sweepBy(event.deltaY > 0 ? 1 : -1);
  };
  const touch = touchSweep_make(sweepBy);
  element.addEventListener('wheel', onWheel, { passive: false });
  element.addEventListener('touchstart', touch.start, { capture: true, passive: false });
  element.addEventListener('touchmove', touch.move, { capture: true, passive: false });
  element.addEventListener('touchend', touch.end, { capture: true });
  element.addEventListener('touchcancel', touch.end, { capture: true });
  return (): void => {
    element.removeEventListener('wheel', onWheel);
    element.removeEventListener('touchstart', touch.start, { capture: true });
    element.removeEventListener('touchmove', touch.move, { capture: true });
    element.removeEventListener('touchend', touch.end, { capture: true });
    element.removeEventListener('touchcancel', touch.end, { capture: true });
  };
}

/**
 * The running scene over its drawn parts: the pane's verbs, and a dispose
 * that lets everything go once (a second call does nothing).
 *
 * @param element - The field element.
 * @param options - The volume, the slice, the window and the ghost.
 * @param grw - The render window.
 * @param parts - The drawn parts.
 * @param standing - The ghost's level and the slice shown, which the verbs move.
 * @param made - Every vtk object the scene made.
 * @returns The scene.
 */
function slabScene_drive(element: HTMLElement, options: SlabSceneOptions, grw: SlabWindow, parts: SlabParts, standing: SlabStanding, made: ReadonlyArray<VtkMade>): SlabScene {
  const { renderer, renderWindow, volume, otf, sliceMapper, imageSlice, sliceProp, gl } = parts;
  const [lo, hi] = options.range;
  const sweep = (k: number): void => {
    const clamped: number = Math.max(0, Math.min(k, options.slices - 1));
    if (clamped === standing.k) return;
    standing.k = clamped;
    (sliceMapper as unknown as { setKSlice: (n: number) => void }).setKSlice(clamped);
    renderWindow.render();
  };
  const listeners_remove: () => void = slabListeners_add(element, (steps: number): void => {
    sweep(standing.k + steps);
    options.onSweep(standing.k);
  });
  let disposed: boolean = false;
  return {
    sweep,
    ghost_set: (level: number | null): void => {
      standing.ghost = level === null ? null : Math.max(0, Math.min(1, level));
      ghost_apply(otf, lo, hi, standing.ghost);
      renderWindow.render();
    },
    wl_set: (lower: number, upper: number): void => {
      sliceProp.setColorWindow(upper - lower);
      sliceProp.setColorLevel((upper + lower) / 2);
      renderWindow.render();
    },
    resize: (): void => { grw.resize(); renderWindow.render(); },
    slice_get: (): number => standing.k,
    dispose: (): void => {
      // Once: a second dispose would delete what is already gone and lose the context again.
      if (disposed) return;
      disposed = true;
      listeners_remove();
      try { renderer.removeVolume(volume); renderer.removeActor(imageSlice); } catch { /* torn down */ }
      slabScene_release(made, grw, grw.getInteractor(), gl);
    },
  };
}

/**
 * Opens a SLAB scene on an element. A scene that fails to open (its first
 * render throws, say) lets go of everything it made before the failure is
 * passed on: its vtk objects, its render window and the interactor listening
 * on the document, and its context, since no caller holds a dispose for it.
 *
 * @param element - The field element to render into.
 * @param options - The volume, the slice, the window and the ghost.
 * @returns The running scene.
 * @throws {Error} Whatever the scene's making threw, once what it made is let go.
 */
export function slabScene_open(element: HTMLElement, options: SlabSceneOptions): SlabScene {
  const grw: SlabWindow = vtkGenericRenderWindow.newInstance({ background: [0, 0, 0] });
  const made: VtkMade[] = [];
  const standing: SlabStanding = { ghost: options.ghost, k: Math.max(0, Math.min(options.startK, options.slices - 1)) };
  try {
    grw.setContainer(element);
    return slabScene_drive(element, options, grw, slabParts_make(grw, options, standing, made), standing, made);
  } catch (error) {
    slabScene_release(made, grw, grw.getInteractor(), slabContext_find(grw));
    throw error;
  }
}
