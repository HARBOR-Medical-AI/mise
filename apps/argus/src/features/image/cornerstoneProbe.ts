/**
 * @file The PROBE tool of the image pane: armed on the field, it reads the value under the pointer (a slice's pixel through its slope and intercept, or a volume's voxel) and says it on the pane's readout; disarmed, it hears nothing. Built and held by the engine; reached through its face.
 *
 * Key components:
 * `CornerstoneProbe`: PROBE armed and disarmed, the value under the pointer.
 *
 * Typical usage:
 * ```ts
 * this.probe.probe_arm();
 * ```
 *
 * Dependencies: the engine's face (`EngineFace`), Cornerstone (cornerstoneLoad.ts).
 *
 * @module
 */
import type { EngineFace } from './cornerstoneFace.js';
import type { Cornerstone } from './cornerstoneLoad.js';

/** A volume viewport's data, as far as the probe reads it. */
interface ProbeVolumeData {
  dimensions: number[];
  imageData: unknown;
  voxelManager?: { getAtIJKPoint: (ijk: [number, number, number]) => unknown };
}

/** A cached image, as far as the probe reads it: its pixels and how to scale them. */
interface ProbeImage {
  rows: number;
  columns: number;
  slope: number;
  intercept: number;
  preScale?: { scaled?: boolean };
  getPixelData: () => ArrayLike<number>;
}

/**
 * The image pane's probe: the value under the pointer, read from the slice or the volume as the pointer moves.
 *
 * @example
 * ```ts
 * private readonly probe: CornerstoneProbe = new CornerstoneProbe(this.face);
 * ```
 */
export class CornerstoneProbe {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: EngineFace) {}

  /** The probe's listeners on the stack viewport, while the probe is the tool. */
  private probeOff: (() => void) | null = null;

  /**
   * Reads the voxel under the pointer and says it, live.
   *
   * Position in the image's own indices, the slice on screen, and the
   * value in the modality's unit (HU for CT). Off the image the reading
   * goes away, as it does when the pointer leaves the field.
   *
   * @example
   * ```ts
   * this.probe.probe_arm();
   * ```
   */
  public probe_arm(): void {
    this.probe_disarm();
    const elements: HTMLDivElement[] = [...(this.face.field?.querySelectorAll<HTMLDivElement>('.image-viewport') ?? [])];
    if (elements.length === 0 || this.face.libraries === null) return;
    const { core } = this.face.libraries;
    const unit: string = this.face.series.modality.toUpperCase() === 'CT' ? ' HU' : '';
    const offs: Array<() => void> = [];
    for (const element of elements) {
      const move = (event: MouseEvent): void => {
        const reading: string | null = this.probeReading_read(core, element, event, unit);
        this.face.host.probe_set(reading);
      };
      const leave = (): void => this.face.host.probe_set(null);
      element.addEventListener('mousemove', move);
      element.addEventListener('mouseleave', leave);
      offs.push((): void => {
        element.removeEventListener('mousemove', move);
        element.removeEventListener('mouseleave', leave);
      });
    }
    this.probeOff = (): void => {
      for (const off of offs) off();
      this.face.host.probe_set(null);
    };
  }

  /**
   * The probe's line for a pointer over one viewport, or null off the image.
   *
   * A stack reads its current image's pixels; an MPR plane reads the volume
   * the plane samples. Either way the answer is position, the plane or
   * slice, and the value in the modality's unit.
   */
  private probeReading_read(core: Cornerstone, element: HTMLDivElement, event: MouseEvent, unit: string): string | null {
    const enabled = core.getEnabledElement(element) as { viewport?: unknown } | undefined;
    const viewport = enabled?.viewport as {
      canvasToWorld?: (point: [number, number]) => number[];
      getCurrentImageId?: () => string | undefined;
      getCurrentImageIdIndex?: () => number;
      getImageData?: () => ProbeVolumeData | undefined;
    } | undefined;
    if (viewport?.canvasToWorld === undefined) return null;
    const rect: DOMRect = element.getBoundingClientRect();
    const world: [number, number, number] = viewport.canvasToWorld([event.clientX - rect.left, event.clientY - rect.top]) as [number, number, number];
    // A stack slice reads its own image's pixels; an MPR plane reads the
    // volume it samples, which is right for the reformatted planes too. The
    // element's own class says which it is — an orthographic viewport also
    // answers getCurrentImageId, so the method alone cannot tell them apart.
    if (element.classList.contains('image-viewport-stack')) {
      const imageId: string = viewport.getCurrentImageId?.() ?? '';
      const image: ProbeImage | undefined = core.cache.getImage(imageId) as unknown as ProbeImage | undefined;
      const coords: [number, number] | undefined = core.utilities.worldToImageCoords(imageId, world) as [number, number] | undefined;
      if (image === undefined || coords === undefined) return null;
      const i: number = Math.floor(coords[0]);
      const j: number = Math.floor(coords[1]);
      if (i < 0 || j < 0 || i >= image.columns || j >= image.rows) return null;
      const pixels: ArrayLike<number> = image.getPixelData();
      const samples: number = Math.max(1, Math.round(pixels.length / (image.rows * image.columns)));
      const raw: number | undefined = pixels[(j * image.columns + i) * samples];
      const value: number | undefined = raw === undefined ? undefined : (image.preScale?.scaled === true ? raw : raw * (image.slope ?? 1) + (image.intercept ?? 0));
      const slice: number = typeof viewport.getCurrentImageIdIndex === 'function' ? (viewport.getCurrentImageIdIndex() ?? 0) + 1 : 1;
      return `X ${i}  Y ${j}  ·  SLICE ${slice}  ·  ${value === undefined || Number.isNaN(value) ? '—' : `${Math.round(value * 10) / 10}${unit}`}`;
    }
    // An MPR plane: the volume the plane samples, at the world point.
    const data: ProbeVolumeData | undefined = typeof viewport.getImageData === 'function' ? viewport.getImageData() : undefined;
    if (data?.imageData === undefined || data.voxelManager === undefined) return null;
    const ijk: number[] = (core.utilities.transformWorldToIndex(data.imageData, world) as number[]).map((v: number): number => Math.round(v));
    const [i = 0, j = 0, k = 0] = ijk;
    const [w = 0, h = 0, d = 0] = data.dimensions;
    if (i < 0 || j < 0 || k < 0 || i >= w || j >= h || k >= d) return null;
    const value: unknown = data.voxelManager.getAtIJKPoint([i, j, k]);
    return `X ${i}  Y ${j}  Z ${k}  ·  ${typeof value === 'number' ? `${Math.round(value * 10) / 10}${unit}` : '—'}`;
  }

  public probe_disarm(): void {
    this.probeOff?.();
    this.probeOff = null;
  }
}
