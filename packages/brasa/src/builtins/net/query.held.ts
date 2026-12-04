/**
 * @file What CUBE already holds of a PACS answer: each series marked pulled,
 * with where it landed, so a surface offers gather instead of pull for a
 * series already home.
 *
 * Kept apart from the query verb: the reconciliation is its own round trips
 * and its own fallback, and reads nothing of how the answer is shown.
 *
 * Key components:
 * - modelPulledState_fill: marks an answer's series with what CUBE holds.
 * - pulledFilters_build: what to ask CUBE, one filter per study.
 *
 * Typical usage:
 * ```ts
 * await modelPulledState_fill(model);
 * ```
 *
 * Dependencies: cumin's series storage lookup; pacsUtils.ts for the per-series fallback.
 */
import { seriesStorage_resolveMany, type SeriesStorageFilter } from '@fnndsc/cumin';
import type { PacsQueryModel } from '@fnndsc/menu';

import { series_cubePathGet } from './pacsUtils.js';

/**
 * What to ask CUBE, for an answer's held state.
 *
 * One filter per STUDY, which is the shape that matters: asking per series
 * costs two round trips each and a patient's history runs to hundreds,
 * while studies are counted in tens. A study the answer does not name is
 * left out, and its series are asked about one at a time instead.
 *
 * @param model - The answer.
 * @returns One filter per named study, in the answer's order.
 *
 * @example
 * ```ts
 * const filters: SeriesStorageFilter[] = pulledFilters_build(model); // [{ StudyInstanceUID: '1.2.3' }]
 * ```
 */
export function pulledFilters_build(model: PacsQueryModel): SeriesStorageFilter[] {
  return model.studies
    .filter((study): boolean => typeof study.studyUID === 'string' && study.studyUID !== '')
    .map((study): SeriesStorageFilter => ({ StudyInstanceUID: study.studyUID as string }));
}

/** How many already-in-CUBE checks run at once, on the per-series path. */
const PULLED_CHECK_CONCURRENCY: number = 4;

/**
 * Marks each series of the named studies with the storage state CUBE reported in bulk.
 *
 * @param studies - The named studies.
 * @param held - Storage states keyed by SeriesInstanceUID.
 */
function studiesHeld_mark(
  studies: PacsQueryModel['studies'],
  held: ReadonlyMap<string, { /** Stored file count. */ fileCount: number; /** Stored folder path. */ folderPath: string | null }>,
): void {
  for (const study of studies) {
    for (const series of study.series) {
      const state = series.seriesUID === undefined ? undefined : held.get(series.seriesUID);
      if (state === undefined || state.folderPath === null) continue;
      series.pulled = true;
      series.pulledFiles = state.fileCount;
      // Where the series landed, so a surface can open it as an image.
      series.folderPath = state.folderPath;
    }
  }
}

/**
 * Fills each series' `pulled` state by asking CUBE what it already holds.
 *
 * Asked by STUDY, not by series. The obvious shape — ask about each series
 * in turn — costs two round trips per series, and a patient's history runs
 * to hundreds: reconciling one stored answer of 299 series took twenty
 * seconds against a live CUBE, which is why a replayed query felt exactly
 * like a fresh one. CUBE indexes a stored series by its study, so the same
 * reconciliation is one page per study, and a study count is small.
 *
 * A study whose UID the answer does not carry falls back to asking about
 * its series one at a time, since a study that cannot be named in bulk is
 * still owed an answer.
 *
 * @param model - The query model to annotate in place.
 *
 * @example
 * ```ts
 * await modelPulledState_fill(model);
 * ```
 */
export async function modelPulledState_fill(model: PacsQueryModel): Promise<void> {
  const named = model.studies.filter((study): boolean => typeof study.studyUID === 'string' && study.studyUID !== '');
  const unnamed = model.studies.filter((study): boolean => !(typeof study.studyUID === 'string' && study.studyUID !== ''));

  if (named.length > 0) {
    const held = await seriesStorage_resolveMany(pulledFilters_build(model));
    if (held.ok) {
      studiesHeld_mark(named, held.value);
    } else {
      // CUBE would not answer in bulk. Ask the old way rather than report a
      // whole answer as unheld, which would offer PULL for series already in.
      await seriesPulledState_fillOneByOne(named.flatMap((study) => study.series));
    }
  }

  if (unnamed.length > 0) await seriesPulledState_fillOneByOne(unnamed.flatMap((study) => study.series));
}

/**
 * The per-series fallback: one lookup each, a few at a time.
 *
 * An unreachable check leaves the flag unset rather than guessing.
 *
 * @param allSeries - The series to ask about.
 */
async function seriesPulledState_fillOneByOne(allSeries: PacsQueryModel['studies'][number]['series']): Promise<void> {
  for (let start: number = 0; start < allSeries.length; start += PULLED_CHECK_CONCURRENCY) {
    const batch = allSeries.slice(start, start + PULLED_CHECK_CONCURRENCY);
    await Promise.all(batch.map(async (series): Promise<void> => {
      if (!series.seriesUID) return;
      const home = await series_cubePathGet(series.seriesUID, 1, 0);
      if (home !== null) {
        series.pulled = true;
        series.pulledFiles = home.fileCount;
        if (home.folderPath !== null && home.folderPath !== undefined) series.folderPath = home.folderPath;
      }
    }));
  }
}
