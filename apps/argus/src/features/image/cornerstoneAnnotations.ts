/**
 * @file The annotations of the image pane: the measurements drawn on a series, written out as a DICOM SR by their slices' SOP instances, and an SR read back onto the slices it names. Built and held by the engine; reached through its face.
 *
 * Key components:
 * `CornerstoneAnnotations`: the SR written and read back.
 *
 * Typical usage:
 * ```ts
 * const blob: Blob | null = await this.annotations.annotations_export();
 * ```
 *
 * Dependencies: the engine's face (`EngineFace`), Cornerstone (cornerstoneLoad.ts).
 *
 * @module
 */
import type { EngineFace } from './cornerstoneFace.js';

/** A measurement annotation metadata block decoded by the SR adapter. */
interface DecodedAnnotationMetadata {
  /** The referenced slice image id, when present in the series. */
  referencedImageId?: string;
}

/** A measurement annotation decoded by the SR adapter. */
interface DecodedAnnotation {
  /** The annotation's slice metadata. */
  metadata: DecodedAnnotationMetadata;
}

/** A measurement entry in a decoded SR tool-state group. */
interface DecodedMeasurement {
  /** The measurement annotation. */
  annotation: DecodedAnnotation;
}

/**
 * The image pane's annotations: written out as DICOM SR, read back onto their slices.
 *
 * @example
 * ```ts
 * private readonly annotations: CornerstoneAnnotations = new CornerstoneAnnotations(this.face);
 * ```
 */
export class CornerstoneAnnotations {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: EngineFace) {}

  public async annotations_export(): Promise<Blob | null> {
    if (this.face.libraries === null) return null;
    const { tools, core } = this.face.libraries;
    const annotations = tools.annotation.state.getAllAnnotations();
    if (annotations.length === 0) return null;
    // The adapter wants annotations grouped by image id, then by tool, each
    // tool's list under `data`; a group in any other shape is dropped
    // without a word, which is how an empty report once went to disk.
    const toolState: Record<string, Record<string, { data: unknown[] }>> = {};
    for (const entry of annotations as Array<{ metadata: { referencedImageId?: string; toolName: string } }>) {
      const imageId: string = entry.metadata.referencedImageId ?? '';
      if (!this.face.pathByImageId.has(imageId)) continue;
      const byTool: Record<string, { data: unknown[] }> = (toolState[imageId] ??= {});
      (byTool[entry.metadata.toolName] ??= { data: [] }).data.push(entry);
    }
    if (Object.keys(toolState).length === 0) return null;
    const { adaptersSR } = await import('@cornerstonejs/adapters');
    const report = adaptersSR.Cornerstone3D.MeasurementReport.generateReport(toolState, core.metaData, {}) as { dataset: Record<string, unknown> };
    // dcmjs's writer reaches for Node's Buffer; the browser gets the polyfill.
    if ((globalThis as { Buffer?: unknown }).Buffer === undefined) {
      (globalThis as { Buffer?: unknown }).Buffer = (await import('buffer')).Buffer;
    }
    const dcmjs = (await import('dcmjs')).default;
    return dcmjs.data.datasetToBlob(report.dataset);
  }

  /**
   * Collects every image id in `imageIdBySop` referenced anywhere inside a
   * naturalized `ContentSequence` tree.
   *
   * @param node - A sequence array, item record, or primitive from the dataset.
   * @param imageIdBySop - Lookup from `<SOPInstanceUID>:<frame>` to `imageId`.
   * @param referenced - Accumulator of referenced image ids.
   */
  private referencedImages_collect(
    node: unknown,
    imageIdBySop: Readonly<Record<string, string>>,
    referenced: Set<string>,
  ): void {
    if (Array.isArray(node)) {
      for (const item of node) this.referencedImages_collect(item, imageIdBySop, referenced);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const record: Record<string, unknown> = node as Record<string, unknown>;
    const sop: unknown = (record['ReferencedSOPSequence'] as Record<string, unknown> | undefined)?.['ReferencedSOPInstanceUID'];
    const mapped: string | undefined = typeof sop === 'string' && Object.hasOwn(imageIdBySop, `${sop}:1`) ? imageIdBySop[`${sop}:1`] : undefined;
    if (mapped !== undefined) referenced.add(mapped);
    for (const value of Object.values(record)) {
      if (typeof value === 'object') this.referencedImages_collect(value, imageIdBySop, referenced);
    }
  }

  /**
   * Places the decoded tool measurements onto the viewport element and invokes
   * `onPlaced` as each measurement lands.
   *
   * @param toolState - The adapter's tool state by tool type.
   * @param tools - Cornerstone's tools library.
   * @param onPlaced - Called after each measurement is added to the annotation state.
   */
  private toolState_place(
    toolState: Readonly<Record<string, ReadonlyArray<DecodedMeasurement>>>,
    tools: NonNullable<EngineFace['libraries']>['tools'],
    onPlaced: () => void,
  ): void {
    const element: HTMLDivElement | undefined = this.face.field?.querySelector<HTMLDivElement>('.image-viewport') ?? undefined;
    const held: string[] = [];
    let placed: number = 0;
    for (const [toolType, measurements] of Object.entries(toolState)) {
      held.push(`${toolType}×${String(measurements.length)}`);
      for (const measurement of measurements) {
        if (measurement.annotation.metadata.referencedImageId === undefined) {
          this.face.host.note(`image: a ${toolType} in the report references a slice not in this series`);
          continue;
        }
        if (element !== undefined) {
          tools.annotation.state.addAnnotation(measurement.annotation as never, element);
          onPlaced();
          placed++;
        }
      }
    }
    if (placed === 0) {
      this.face.host.note(`image: the report holds ${held.length === 0 ? 'no measurement group this build reads' : held.join(', ')}`);
    }
  }

  /**
   * Reads a TID 1500 report's measurements onto the field. Each referenced
   * slice is loaded first, since the adapter needs its plane; what it
   * cannot place (a tool this build lacks, a slice not in this series) it
   * skips, and the count says how many landed.
   *
   * @example
   * ```ts
   * const count: number = await engine.annotations_import(await response.arrayBuffer());
   * ```
   */
  public async annotations_import(bytes: ArrayBuffer): Promise<number> {
    if (this.face.libraries === null || this.face.renderingEngine === null) return 0;
    const { core, tools } = this.face.libraries;
    const dcmjs = (await import('dcmjs')).default;
    const { adaptersSR } = await import('@cornerstonejs/adapters');
    let dataset: Record<string, unknown>;
    try {
      dataset = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dcmjs.data.DicomMessage.readFile(bytes, { ignoreErrors: true }).dict);
    } catch (error: unknown) {
      this.face.host.note(`image: annotation file could not be read: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    }
    // dcmjs reads a one-item sequence back as a one-item array; the adapter
    // reads the template sequence as an object.
    const template: unknown = dataset['ContentTemplateSequence'];
    if (Array.isArray(template)) dataset['ContentTemplateSequence'] = template[0];
    // The adapter finds images by `<SOPInstanceUID>:<frame>`; mise names them.
    const imageIdBySop: Record<string, string> = {};
    for (const [imageId, sop] of this.face.metadata.sopByImageId) {
      imageIdBySop[`${sop}:1`] = imageId;
      imageIdBySop[`${sop}:undefined`] = imageId;
    }
    const referenced: Set<string> = new Set<string>();
    this.referencedImages_collect(dataset['ContentSequence'], imageIdBySop, referenced);
    await Promise.all([...referenced].map((imageId: string): Promise<unknown> => core.imageLoader.loadAndCacheImage(imageId).catch((): null => null)));
    let placed: number = 0;
    try {
      const toolState = adaptersSR.Cornerstone3D.MeasurementReport.generateToolState(dataset, imageIdBySop, core.metaData, {}) as Record<string, Array<{ annotation: { metadata: { referencedImageId?: string } } }>>;
      this.toolState_place(toolState, tools, (): void => { placed++; });
    } catch (error: unknown) {
      this.face.host.note(`image: annotation file could not be placed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (placed > 0) this.face.renderingEngine.render();
    return placed;
  }
}
