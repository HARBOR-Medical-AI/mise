/**
 * @file The Cornerstone engine's face: what the owners it holds (the probe,
 * the annotations, the metadata) read of it, live, and do on it. Each read
 * is a getter over the engine's own field at the moment it is read, never a
 * copy; each act is the engine's own method.
 *
 * Key components:
 * - `EngineFace`: what an owner may read and do.
 *
 * Typical usage:
 * ```ts
 * const probe: CornerstoneProbe = new CornerstoneProbe(face);
 * ```
 *
 * Dependencies: the engine builds its face (`CornerstoneEngine`), the owners take it.
 *
 * @module
 */
import type { DicomSeriesModel } from '@fnndsc/menu';

import type { Loaded } from './cornerstoneLoad.js';
import { CornerstoneMetadata } from './cornerstoneMetadata.js';
import type { ImageEngineHost } from './engine.js';

/**
 * What the Cornerstone engine's owners read of it and do on it.
 *
 * @example
 * ```ts
 * constructor(private readonly face: EngineFace) {}
 * ```
 */
export interface EngineFace {
  /** The screen's field. */
  readonly field: HTMLElement | null;
  /** The screen's host. */
  readonly host: ImageEngineHost;
  /** The screen's libraries. */
  readonly libraries: Loaded | null;
  /** The screen's CornerstoneMetadata. */
  readonly metadata: CornerstoneMetadata;
  /** The screen's pathByImageId. */
  readonly pathByImageId: Map<string, string>;
  /** The screen's renderingEngine. */
  readonly renderingEngine: import('@cornerstonejs/core').RenderingEngine | null;
  /** The screen's series. */
  readonly series: DicomSeriesModel;
}
