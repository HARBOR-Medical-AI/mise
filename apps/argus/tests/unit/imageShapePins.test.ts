/**
 * @jest-environment jsdom
 */
/**
 * @file Branch and state pins for `CornerstoneAnnotations.annotations_import`,
 * `CornerstoneEngine` (`tool_set`, `viewports_read`, `volume_show`, `slab_show`)
 * and `CornerstoneProbe.probeReading_read`.
 *
 * @module
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DicomSeriesModel } from '@fnndsc/menu';
import type { ImageEngineHost, ImageProgress } from '../../src/features/image/engine.js';

interface FakeCamera {
  parallelProjection?: boolean;
  parallelScale?: number;
  position?: number[];
  focalPoint?: number[];
}

interface FakeViewportState {
  id: string;
  element: HTMLElement;
  camera: FakeCamera;
  voiRange?: { lower: number; upper: number };
  preset?: string;
  cameraReset: boolean;
}

const state = {
  viewports: [] as FakeViewportState[],
  toolGroups: new Map<string, {
    passive: string[];
    active: Array<{ name: string; bindings: unknown }>;
    tools: string[];
    viewports: string[];
  }>(),
  createToolGroupUndefined: false,
  volumes: new Set<string>(),
  removeVolumeThrows: false,
  volumeNoDimensions: false,
  volumeScalarFallback: false,
  replaceDuringSlices: false,
  replaceDuringVolume: false,
  replaceDuringSetVolumes: false,
  replaceDuringSlabLoad: false,
  replaceDuringSlabImport: false,
  addedAnnotations: [] as unknown[],
  renderedCount: 0,
  dcmjsThrows: false as boolean | 'string',
  dcmjsDataset: {} as Record<string, unknown>,
  adapterThrows: false as boolean | 'string',
  adapterToolState: {} as Record<string, Array<{ annotation: { metadata: { referencedImageId?: string } } }>>,
  enabledViewport: undefined as unknown,
  cachedImages: new Map<string, unknown>(),
  worldCoords: new Map<string, [number, number] | undefined>(),
  worldIndex: [0, 0, 0] as number[],
  slabCallbacks: [] as Array<(k: number) => void>,
};

interface FakeViewportInstance {
  id: string;
  setStack: () => Promise<void>;
  render: () => void;
  getCamera: () => FakeCamera;
  getProperties: () => { voiRange?: { lower: number; upper: number } };
  setProperties: (props: { preset?: string; voiRange?: { lower: number; upper: number } }) => void;
  resetCamera: () => void;
}

class FakeRenderingEngine {
  public destroyed = false;
  public readonly id: string;
  private readonly instances = new Map<string, FakeViewportInstance>();
  constructor(id: string = 'eng') {
    this.id = id;
  }
  private instance_make(v: FakeViewportState): FakeViewportInstance {
    const inst: FakeViewportInstance = {
      id: v.id,
      setStack: async (): Promise<void> => undefined,
      render: (): void => { state.renderedCount++; },
      getCamera: (): FakeCamera => v.camera,
      getProperties: (): { voiRange?: { lower: number; upper: number } } => ({ voiRange: v.voiRange }),
      setProperties: (props: { preset?: string; voiRange?: { lower: number; upper: number } }): void => {
        if (props.preset !== undefined) v.preset = props.preset;
        if (props.voiRange !== undefined) v.voiRange = props.voiRange;
      },
      resetCamera: (): void => { v.cameraReset = true; },
    };
    this.instances.set(v.id, inst);
    return inst;
  }
  public setViewports(inputs: Array<{ viewportId: string; element: HTMLElement }>): void {
    state.viewports = inputs.map((inp) => ({
      id: inp.viewportId,
      element: inp.element,
      camera: { parallelProjection: true, parallelScale: 25, position: [0, 0, 10], focalPoint: [1, 2, 3] },
      voiRange: { lower: -100, upper: 200 },
      cameraReset: false,
    }));
    this.instances.clear();
    for (const v of state.viewports) this.instance_make(v);
  }
  public enableElement(input: { viewportId: string; element: HTMLElement }): void {
    const v: FakeViewportState = {
      id: input.viewportId,
      element: input.element,
      camera: { parallelProjection: false, position: [3, 4, 0], focalPoint: [0, 0, 0] },
      cameraReset: false,
    };
    state.viewports.push(v);
    this.instance_make(v);
  }
  public getViewport(id: string): unknown {
    return this.instances.get(id);
  }
  public getViewports(): unknown[] {
    return state.viewports.map((v) => this.instances.get(v.id) ?? this.instance_make(v));
  }
  public render(): void { state.renderedCount++; }
  public renderViewports(): void { state.renderedCount++; }
  public resize(): void { /* no-op */ }
  public destroy(): void { this.destroyed = true; state.viewports = []; this.instances.clear(); }
}

const eventTarget = new EventTarget();
const tool = (toolName: string): { toolName: string } => ({ toolName });

jest.unstable_mockModule('@cornerstonejs/core', () => ({
  init: async (): Promise<void> => undefined,
  eventTarget,
  Enums: {
    Events: { IMAGE_LOAD_FAILED: 'IMAGE_LOAD_FAILED', STACK_NEW_IMAGE: 'STACK_NEW_IMAGE', VOLUME_NEW_IMAGE: 'VOLUME_NEW_IMAGE' },
    ViewportType: { STACK: 'stack', ORTHOGRAPHIC: 'orthographic', VOLUME_3D: 'volume3d' },
    OrientationAxis: { AXIAL: 'axial', CORONAL: 'coronal', SAGITTAL: 'sagittal' },
  },
  metaData: {
    addProvider: (): void => undefined,
    removeProvider: (): void => undefined,
  },
  cache: {
    getVolume: (id: string): unknown => (state.volumes.has(id) ? {} : undefined),
    removeVolumeLoadObject: (id: string): void => {
      if (state.removeVolumeThrows) throw new Error('not loaded');
      state.volumes.delete(id);
    },
    getImage: (id: string): unknown => state.cachedImages.get(id),
  },
  utilities: {
    worldToImageCoords: (id: string): [number, number] | undefined => state.worldCoords.get(id),
    transformWorldToIndex: (): number[] => state.worldIndex,
  },
  getEnabledElement: (): unknown => state.enabledViewport,
  volumeLoader: {
    createAndCacheVolume: async (id: string): Promise<unknown> => {
      state.volumes.add(id);
      if (state.replaceDuringVolume && currentEngine !== null) {
        (currentEngine as unknown as { fieldSerial: number }).fieldSerial++;
      }
      if (state.volumeNoDimensions) return { load: (): void => undefined };
      if (state.volumeScalarFallback) {
        return {
          load: (): void => {
            if (state.replaceDuringSlabLoad && currentEngine !== null) {
              (currentEngine as unknown as { fieldSerial: number }).fieldSerial++;
            }
          },
          dimensions: [2, 2, 2],
          origin: [0, 0, 0],
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          voxelManager: { scalarData: new Float32Array(8) },
        };
      }
      return {
        load: (): void => undefined,
        dimensions: [2, 2, 3],
        spacing: [1, 1, 1],
        origin: [0, 0, 0],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        voxelManager: { getCompleteScalarDataArray: (): Float32Array => new Float32Array(12) },
      };
    },
  },
  setVolumesForViewports: async (): Promise<void> => {
    if (state.replaceDuringSetVolumes && currentEngine !== null) {
      (currentEngine as unknown as { fieldSerial: number }).fieldSerial++;
    }
  },
  RenderingEngine: FakeRenderingEngine,
  imageLoader: {
    loadAndCacheImage: async (id: string): Promise<unknown> => {
      if (id.includes('reject')) throw new Error('slice load failed');
      return {};
    },
  },
}));

jest.unstable_mockModule('@cornerstonejs/tools', () => ({
  init: (): void => undefined,
  addTool: (): void => undefined,
  StackScrollTool: tool('StackScroll'),
  WindowLevelTool: tool('WindowLevel'),
  ZoomTool: tool('Zoom'),
  PanTool: tool('Pan'),
  LengthTool: tool('Length'),
  AngleTool: tool('Angle'),
  ProbeTool: tool('Probe'),
  CrosshairsTool: tool('Crosshairs'),
  TrackballRotateTool: tool('TrackballRotate'),
  Enums: { MouseBindings: { Primary: 1, Secondary: 2, Auxiliary: 4, Wheel: 8 } },
  annotation: {
    state: {
      getAllAnnotations: (): unknown[] => state.addedAnnotations,
      addAnnotation: (ann: unknown): void => { state.addedAnnotations.push(ann); },
    },
  },
  ToolGroupManager: {
    getToolGroup: (id: string) => state.toolGroups.get(id),
    createToolGroup: (id: string) => {
      if (state.createToolGroupUndefined) return undefined;
      const g = {
        passive: [] as string[],
        active: [] as Array<{ name: string; bindings: unknown }>,
        tools: [] as string[],
        viewports: [] as string[],
        addTool: (name: string): void => { g.tools.push(name); },
        addViewport: (vpId: string): void => { g.viewports.push(vpId); },
        setToolPassive: (name: string): void => { g.passive.push(name); },
        setToolActive: (name: string, opts?: unknown): void => { g.active.push({ name, bindings: opts }); },
      };
      state.toolGroups.set(id, g);
      return g;
    },
    destroyToolGroup: (id: string): void => { state.toolGroups.delete(id); },
  },
}));

jest.unstable_mockModule('@cornerstonejs/dicom-image-loader', () => ({
  init: (): void => undefined,
}));

jest.unstable_mockModule('dcmjs', () => ({
  default: {
    data: {
      DicomMessage: {
        readFile: (): { dict: Record<string, unknown> } => {
          if (state.dcmjsThrows === 'string') throw 'raw-dcmjs-err';
          if (state.dcmjsThrows) throw new Error('corrupt dicom');
          return { dict: {} };
        },
      },
      DicomMetaDictionary: {
        naturalizeDataset: (): Record<string, unknown> => state.dcmjsDataset,
      },
    },
  },
}));

jest.unstable_mockModule('@cornerstonejs/adapters', () => ({
  adaptersSR: {
    Cornerstone3D: {
      MeasurementReport: {
        generateToolState: (): unknown => {
          if (state.adapterThrows === 'string') throw 'raw-adapter-err';
          if (state.adapterThrows) throw new Error('adapter failure');
          return state.adapterToolState;
        },
      },
    },
  },
}));

jest.unstable_mockModule('@kitware/vtk.js/Common/Core/DataArray.js', () => ({
  default: { newInstance: (): object => ({ getRange: (): number[] => [0, 100] }) },
}));

jest.unstable_mockModule('@kitware/vtk.js/Common/DataModel/ImageData.js', () => ({
  default: {
    newInstance: (): object => ({
      setDimensions: (): void => undefined,
      setSpacing: (): void => undefined,
      setOrigin: (): void => undefined,
      setDirection: (): void => undefined,
      getPointData: (): object => ({ setScalars: (): void => undefined }),
    }),
  },
}));

jest.unstable_mockModule('../../src/features/image/slabScene.js', () => ({
  slabScene_open: (_el: HTMLElement, opts: { onSweep: (k: number) => void }): object => {
    state.slabCallbacks.push(opts.onSweep);
    return {
      wl_set: (): void => undefined,
      ghost_set: (): void => undefined,
      sweep: (): void => undefined,
      slice_get: (): number => 0,
      dispose: (): void => undefined,
    };
  },
}));

const { CornerstoneEngine } = await import('../../src/features/image/cornerstoneEngine.js');
const { CornerstoneProbe } = await import('../../src/features/image/cornerstoneProbe.js');

let currentEngine: InstanceType<typeof CornerstoneEngine> | null = null;

function series_make(modality: string = 'CT', slices: number = 3): DicomSeriesModel {
  const files = Array.from({ length: slices }, (_, i) => `/home/u/series/${String(i + 1).padStart(4, '0')}-1.2.3.${i + 1}.dcm`);
  return {
    path: '/home/u/series',
    seriesInstanceUID: '1.2.3',
    studyInstanceUID: '1.2',
    modality,
    seriesDescription: 'TEST SERIES',
    instances: slices,
    frames: 1,
    order: 'filename',
    bytes: 3000,
    header: files[0] as string,
    files,
    annotations: [],
  } as DicomSeriesModel;
}

function host_make(): { host: ImageEngineHost; readouts: string[]; notes: string[]; regards: string[]; probes: Array<string | null> } {
  const readouts: string[] = [];
  const notes: string[] = [];
  const regards: string[] = [];
  const probes: Array<string | null> = [];
  const host: ImageEngineHost = {
    source: { url_resolve: (f: string): string => `/vfs?path=${encodeURIComponent(f)}` },
    readout_set: (t: string): void => { readouts.push(t); },
    progress_set: (_p: ImageProgress | null): void => undefined,
    note: (l: string): void => { notes.push(l); },
    regard: (p: string): void => { regards.push(p); },
    probe_set: (r: string | null): void => { probes.push(r); },
  };
  return { host, readouts, notes, regards, probes };
}

beforeEach((): void => {
  state.viewports = [];
  state.toolGroups.clear();
  state.createToolGroupUndefined = false;
  state.volumes.clear();
  state.removeVolumeThrows = false;
  state.volumeNoDimensions = false;
  state.volumeScalarFallback = false;
  state.addedAnnotations = [];
  state.renderedCount = 0;
  state.dcmjsThrows = false;
  state.dcmjsDataset = {};
  state.adapterThrows = false;
  state.adapterToolState = {};
  state.enabledViewport = undefined;
  state.cachedImages.clear();
  state.worldCoords.clear();
  state.worldIndex = [0, 0, 0];
  state.slabCallbacks = [];
});

describe('CornerstoneAnnotations, CornerstoneEngine, and CornerstoneProbe branch pins', () => {
  it('pins annotations_import across uninitialized guard, dcmjs error, template array, recursive walk, missing slice, missing element, empty held and adapter error', async () => {
    const { host, notes } = host_make();
    const engine = new CornerstoneEngine(host, series_make('CT', 2));
    // 1. Before open: libraries === null -> returns 0
    expect(await engine.annotations_import(new ArrayBuffer(8))).toBe(0);

    const field = document.createElement('section');
    document.body.replaceChildren(field);
    currentEngine = engine;
    await engine.open(field);

    // 2. dcmjs readFile throws Error and non-Error
    state.dcmjsThrows = true;
    expect(await engine.annotations_import(new ArrayBuffer(8))).toBe(0);
    expect(notes.at(-1)).toContain('corrupt dicom');
    state.dcmjsThrows = 'string';
    expect(await engine.annotations_import(new ArrayBuffer(8))).toBe(0);
    expect(notes.at(-1)).toContain('raw-dcmjs-err');
    state.dcmjsThrows = false;

    // 3. ContentTemplateSequence as array, ContentSequence nested with known and unknown SOPs, toolState placing 1 and skipping 1 without referencedImageId
    state.dcmjsDataset = {
      ContentTemplateSequence: [{ TemplateIdentifier: '1500' }],
      ContentSequence: [
        null,
        'primitive',
        { ReferencedSOPSequence: { ReferencedSOPInstanceUID: '1.2.3.1' }, nested: [{ ReferencedSOPSequence: { ReferencedSOPInstanceUID: 'unknown.sop' } }] },
      ],
    };
    state.adapterToolState = {
      Length: [
        { annotation: { metadata: { referencedImageId: 'wadouri:/vfs?path=%2Fhome%2Fu%2Fseries%2F0001-1.2.3.1.dcm' } } },
        { annotation: { metadata: {} } },
      ],
    };
    expect(await engine.annotations_import(new ArrayBuffer(8))).toBe(1);
    expect(notes.some((n) => n.includes('references a slice not in this series'))).toBe(true);

    // 4. No .image-viewport element in field -> placed === 0, notes held summary
    field.replaceChildren();
    expect(await engine.annotations_import(new ArrayBuffer(8))).toBe(0);
    expect(notes.at(-1)).toContain('Length×2');

    // 5. Empty toolState -> notes 'no measurement group this build reads'
    state.adapterToolState = {};
    expect(await engine.annotations_import(new ArrayBuffer(8))).toBe(0);
    expect(notes.at(-1)).toContain('no measurement group this build reads');

    // 6. Adapter generateToolState throws Error and non-Error
    state.adapterThrows = true;
    expect(await engine.annotations_import(new ArrayBuffer(8))).toBe(0);
    expect(notes.at(-1)).toContain('adapter failure');
    state.adapterThrows = 'string';
    expect(await engine.annotations_import(new ArrayBuffer(8))).toBe(0);
    expect(notes.at(-1)).toContain('raw-adapter-err');
    engine.dispose();
  });

  it('pins CornerstoneEngine.tool_set, viewports_read, volume_show and slab_show across all layouts and guards', async () => {
    const { host, readouts, regards } = host_make();
    const engine = new CornerstoneEngine(host, series_make('CT', 2));
    // Before open: tool_set, volume_show, slab_show return false
    expect(engine.tool_set('wl')).toBe(false);
    expect(await (engine as unknown as { volume_show: (l: 'mpr' | '3d') => Promise<boolean> }).volume_show('mpr')).toBe(false);
    expect(await (engine as unknown as { slab_show: () => Promise<boolean> }).slab_show()).toBe(false);

    const field = document.createElement('section');
    document.body.replaceChildren(field);
    currentEngine = engine;
    await engine.open(field);

    // 1. Stack layout tool_set: probe and non-probe (wl, length), plus unoffered tool when in 3d
    expect(engine.tool_set('probe')).toBe(true);
    expect(engine.state_get().primaryTool).toBe('probe');
    expect(engine.tool_set('length')).toBe(true);
    expect(engine.state_get().primaryTool).toBe('length');

    // 2. viewports_read with parallelProjection true/false, missing focalPoint/position/parallelScale/voiRange
    state.viewports = [
      { id: 'vp1', element: document.createElement('div'), camera: { parallelProjection: true, parallelScale: 12, focalPoint: [1, 2, 3] }, voiRange: { lower: 0, upper: 100 }, cameraReset: false },
      { id: 'vp2', element: document.createElement('div'), camera: { parallelProjection: true }, cameraReset: false },
      { id: 'vp3', element: document.createElement('div'), camera: { parallelProjection: false, position: [3, 4, 0], focalPoint: [0, 0, 0] }, cameraReset: false },
      { id: 'vp4', element: document.createElement('div'), camera: {}, cameraReset: false },
    ];
    const vpState = engine.state_get().viewports;
    expect(vpState).toHaveLength(4);
    expect(vpState[0]).toEqual({ id: 'vp1', scale: 12, focus: [1, 2, 3], voi: { lower: 0, upper: 100 } });
    expect(vpState[1]).toEqual({ id: 'vp2', scale: 0, focus: [0, 0, 0], voi: null });
    expect(vpState[2]).toEqual({ id: 'vp3', scale: 5, focus: [0, 0, 0], voi: null });
    expect(vpState[3]).toEqual({ id: 'vp4', scale: 0, focus: [0, 0, 0], voi: null });

    // 3. MPR layout: volume_show('mpr') + tool_set in MPR (wl, release wl, probe, zoom, pan)
    expect(await engine.layout_set('mpr')).toBe(true);
    expect(engine.tool_set('wl')).toBe(true);
    expect(engine.state_get().primaryTool).toBe('wl');
    // Clicking active tool in MPR releases back to crosshair (primaryTool === null)
    expect(engine.tool_set('wl')).toBe(true);
    expect(engine.state_get().primaryTool).toBeNull();
    expect(engine.tool_set('probe')).toBe(true);
    expect(engine.state_get().primaryTool).toBe('probe');
    expect(engine.tool_set('zoom')).toBe(true);
    expect(engine.state_get().primaryTool).toBe('zoom');
    expect(engine.tool_set('pan')).toBe(true);
    expect(engine.state_get().primaryTool).toBe('pan');

    // 4. 3D layout: volume_show('3d') with cached volume purge (and removeVolumeLoadObject throwing) + CT-Bone preset + tool_set in 3d
    state.volumes.add('cornerstoneStreamingImageVolume:argus-image-1-3');
    state.removeVolumeThrows = true;
    expect(await engine.layout_set('3d')).toBe(true);
    state.removeVolumeThrows = false;
    // Unoffered tool in 3d returns false
    expect(engine.tool_set('length')).toBe(false);
    // Toggle zoom on and off primary in 3d
    expect(engine.tool_set('zoom')).toBe(true);
    expect(engine.state_get().primaryTool).toBe('zoom');
    expect(engine.tool_set('zoom')).toBe(true);
    expect(engine.state_get().primaryTool).toBeNull();

    // Also test MR modality in 3D for MR-Default preset and refused > 0 readout
    (engine as unknown as { series: { modality: string } }).series.modality = 'MR';
    (engine as unknown as { refused: Set<string> }).refused.add('bad');
    expect(await (engine as unknown as { volume_show: (l: 'mpr' | '3d') => Promise<boolean> }).volume_show('3d')).toBe(true);
    expect(readouts.at(-1)).toContain('REFUSED 1');

    // 5. SLAB layout: slab_show with scalarData fallback, sweep callback, and tool_set('zoom') in slab
    state.volumeScalarFallback = true;
    expect(await engine.layout_set('slab')).toBe(true);
    // Ensure a toolGroup exists for the slab layout id so tool_set reaches the `this.layout === 'slab'` branch
    const toolsMod = await import('@cornerstonejs/tools');
    toolsMod.ToolGroupManager.createToolGroup((engine as unknown as { toolGroupId_get: () => string }).toolGroupId_get());
    expect(engine.tool_set('zoom')).toBe(true);
    state.slabCallbacks[0]?.(1);
    expect(regards.at(-1)).toContain('0002-1.2.3.2.dcm');
    state.volumeScalarFallback = false;

    // SLAB when volume has no dimensions -> sets 'SLAB: could not read the volume'
    state.volumeNoDimensions = true;
    expect(await (engine as unknown as { slab_show: () => Promise<boolean> }).slab_show()).toBe(true);
    expect(readouts.at(-1)).toBe('SLAB: could not read the volume');
    state.volumeNoDimensions = false;

    // Build replacement guards in volume_show and slab_show
    state.replaceDuringVolume = true;
    expect(await (engine as unknown as { volume_show: (l: 'mpr' | '3d') => Promise<boolean> }).volume_show('3d')).toBe(false);
    expect(await (engine as unknown as { slab_show: () => Promise<boolean> }).slab_show()).toBe(false);
    state.replaceDuringVolume = false;

    state.replaceDuringSetVolumes = true;
    expect(await (engine as unknown as { volume_show: (l: 'mpr' | '3d') => Promise<boolean> }).volume_show('3d')).toBe(false);
    state.replaceDuringSetVolumes = false;

    state.volumeScalarFallback = true;
    state.replaceDuringSlabLoad = true;
    expect(await (engine as unknown as { slab_show: () => Promise<boolean> }).slab_show()).toBe(false);
    state.replaceDuringSlabLoad = false;
    state.volumeScalarFallback = false;

    state.createToolGroupUndefined = true;
    state.toolGroups.clear();
    expect(await (engine as unknown as { volume_show: (l: 'mpr' | '3d') => Promise<boolean> }).volume_show('3d')).toBe(true);
    state.createToolGroupUndefined = false;

    // Missing tool group guard in tool_set
    state.toolGroups.clear();
    expect(engine.tool_set('zoom')).toBe(false);
    engine.dispose();
  });

  it('pins CornerstoneProbe.probeReading_read across stack slice (scaled, unscaled, out-of-bounds, NaN) and MPR volume (in-bounds, out-of-bounds, non-numeric)', async () => {
    const { host, probes } = host_make();
    const stackEl = document.createElement('div');
    stackEl.className = 'image-viewport image-viewport-stack';
    const mprEl = document.createElement('div');
    mprEl.className = 'image-viewport image-viewport-axial';
    const field = document.createElement('div');
    field.append(stackEl, mprEl);

    const core = await import('@cornerstonejs/core');
    const probe = new CornerstoneProbe({
      field,
      host,
      libraries: { core: core as never, tools: {} as never },
      metadata: {} as never,
      pathByImageId: new Map(),
      renderingEngine: null,
      series: series_make('CT', 2),
    });

    probe.probe_arm();

    // 1. Viewport without canvasToWorld -> null
    state.enabledViewport = { viewport: {} };
    stackEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBeNull();

    // 2. Stack viewport: missing image or coords -> null
    state.enabledViewport = {
      viewport: {
        canvasToWorld: (): [number, number, number] => [10, 20, 30],
        getCurrentImageId: (): string => 'img-1',
        getCurrentImageIdIndex: (): number => 2,
      },
    };
    stackEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBeNull();

    // 3. Stack viewport: out-of-bounds coords -> null, then in-bounds unscaled (slope 2, intercept -1024), then preScaled, then NaN
    state.cachedImages.set('img-1', {
      rows: 4,
      columns: 4,
      slope: 2,
      intercept: -1000,
      getPixelData: (): Float32Array => {
        const arr = new Float32Array(16);
        arr[1 * 4 + 2] = 600;
        return arr;
      },
    });
    state.worldCoords.set('img-1', [-1, 0]);
    stackEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBeNull();

    state.worldCoords.set('img-1', [2.4, 1.8]);
    stackEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBe('X 2  Y 1  ·  SLICE 3  ·  200 HU');

    // Pre-scaled image and no getCurrentImageIdIndex
    state.enabledViewport = {
      viewport: {
        canvasToWorld: (): [number, number, number] => [10, 20, 30],
        getCurrentImageId: (): string => 'img-1',
      },
    };
    state.cachedImages.set('img-1', {
      rows: 4,
      columns: 4,
      slope: 2,
      intercept: -1000,
      preScale: { scaled: true },
      getPixelData: (): Float32Array => {
        const arr = new Float32Array(16);
        arr[1 * 4 + 2] = 45.67;
        return arr;
      },
    });
    stackEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBe('X 2  Y 1  ·  SLICE 1  ·  45.7 HU');

    // Unscaled image without explicit slope/intercept -> defaults to slope 1, intercept 0
    state.cachedImages.set('img-1', {
      rows: 4,
      columns: 4,
      getPixelData: (): Float32Array => {
        const arr = new Float32Array(16);
        arr[1 * 4 + 2] = 77;
        return arr;
      },
    });
    stackEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBe('X 2  Y 1  ·  SLICE 1  ·  77 HU');

    // NaN pixel value -> '—'
    state.cachedImages.set('img-1', {
      rows: 4,
      columns: 4,
      slope: 1,
      intercept: 0,
      getPixelData: (): Float32Array => new Float32Array(0),
    });
    stackEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBe('X 2  Y 1  ·  SLICE 1  ·  —');

    // 4. MPR viewport: missing getImageData -> null, out-of-bounds IJK -> null, numeric voxel -> formatted, non-numeric voxel -> '—'
    state.enabledViewport = {
      viewport: {
        canvasToWorld: (): [number, number, number] => [1, 2, 3],
      },
    };
    mprEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBeNull();

    let voxelVal: unknown = 123.44;
    state.enabledViewport = {
      viewport: {
        canvasToWorld: (): [number, number, number] => [1, 2, 3],
        getImageData: () => ({
          dimensions: [4, 4, 4],
          imageData: {},
          voxelManager: { getAtIJKPoint: (): unknown => voxelVal },
        }),
      },
    };
    state.worldIndex = [1, 2, 5]; // k out of bounds
    mprEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBeNull();

    state.worldIndex = [1, 2, 3];
    mprEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBe('X 1  Y 2  Z 3  ·  123.4 HU');

    voxelVal = undefined;
    mprEl.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
    expect(probes.at(-1)).toBe('X 1  Y 2  Z 3  ·  —');

    mprEl.dispatchEvent(new MouseEvent('mouseleave'));
    expect(probes.at(-1)).toBeNull();
    probe.probe_disarm();
  });
});
