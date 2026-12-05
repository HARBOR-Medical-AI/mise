/**
 * @file A decoded PACS answer, projected onto the wire's `pacs.query` model.
 *
 * Pure, and kept apart from the query verb, so anything that reads an
 * answer — the query itself, `gather add` filling in a series' facts —
 * builds the same rows from the same code.
 *
 * @module
 */
import type { PACSQueryDecodedResult } from '@fnndsc/cumin';
import type { PacsProvenance, PacsQueryModel, PacsStudy } from '@fnndsc/menu';

/** The largest value a DICOM IS (Integer String) holds. */
const IS_MAX: number = 2147483647;

/**
 * A count read as the DICOM IS it is: the whole value an optional `+` and
 * digits, no more than an IS holds. A count is never read out of the front
 * of other text.
 *
 * @param value - The value, as it arrived.
 * @returns The count, or NaN when the value is not one.
 *
 * @example
 * ```ts
 * count_read('+12');                        // 12
 * count_read('987650001 (record number)'); // NaN
 * ```
 */
export function count_read(value: string): number {
  const trimmed: string = value.trim();
  if (!/^\+?\d+$/.test(trimmed)) return Number.NaN;
  const count: number = Number(trimmed);
  return count <= IS_MAX ? count : Number.NaN;
}

/**
 * Reads a DICOM tag field from a decoded study or series record as text.
 *
 * @param v - The raw field value or `{ value }` wrapper.
 * @returns The string value.
 */
function tagValue_read(v: unknown): string {
  if (v && typeof v === 'object' && 'value' in (v as Record<string, unknown>)) {
    return String((v as Record<string, unknown>).value ?? '');
  }
  return String(v ?? '');
}

/**
 * Extracts the raw series list from a decoded study record.
 *
 * @param study - The decoded study record.
 * @returns The raw series array.
 */
function studySeriesRaw_pick(study: Record<string, unknown>): unknown[] {
  if (Array.isArray(study.series)) return study.series;
  if (Array.isArray(study.Series)) return study.Series;
  if (Array.isArray(study.results)) return study.results;
  return [];
}

/**
 * Projects one decoded series object onto a `PacsStudy` series entry.
 *
 * @param one - The raw series record.
 * @param facts - Query facts object holding `vfsPath`.
 * @param facts.vfsPath - The query's root VFS path.
 * @param studyUID - The parent study's UID.
 * @param studyFolder - The parent study's VFS folder name.
 * @returns The projected series entry.
 */
function seriesRow_build(
  one: Record<string, unknown>,
  facts: { /** Query VFS path. */ readonly vfsPath: string },
  studyUID: string,
  studyFolder: string,
): PacsStudy['series'][number] {
  const files: number = count_read(tagValue_read(one.NumberOfSeriesRelatedInstances ?? ''));
  const seriesUID: string = tagValue_read(one.SeriesInstanceUID ?? '');
  const seriesDesc: string = tagValue_read(one.SeriesDescription ?? '');
  const seriesFolder: string = `Series_${seriesUID}_${seriesDesc.replace(/[\s/]/g, '_')}`;
  return {
    seriesUID,
    description: seriesDesc,
    modality: tagValue_read(one.Modality ?? ''),
    ...(Number.isFinite(files) ? { fileCount: files } : {}),
    ...(studyUID && seriesUID
      ? { vfsPath: `${facts.vfsPath}/${studyFolder}/${seriesFolder}` }
      : {}),
  };
}

/**
 * Projects one decoded study object onto a `PacsStudy` record.
 *
 * @param study - The raw study record.
 * @param facts - Query facts object holding `vfsPath`.
 * @param facts.vfsPath - The query's root VFS path.
 * @returns The projected study record.
 */
function studyRow_build(
  study: Record<string, unknown>,
  facts: { /** Query VFS path. */ readonly vfsPath: string },
): PacsStudy {
  const seriesArr: unknown[] = studySeriesRaw_pick(study);
  const studyUID: string = tagValue_read(study.StudyInstanceUID ?? '');
  const studyDesc: string = tagValue_read(study.StudyDescription ?? '');
  // The provider's folder grammar, mirrored: a path built here is a path
  // the VFS resolves, which is what makes a series row pullable.
  const studyFolder: string = `Study_${studyUID}_${studyDesc.replace(/[\s/]/g, '_')}`;
  const series: PacsStudy['series'] = [];
  for (const seriesRaw of seriesArr) {
    if (!seriesRaw || typeof seriesRaw !== 'object') continue;
    series.push(seriesRow_build(seriesRaw as Record<string, unknown>, facts, studyUID, studyFolder));
  }
  return {
    ...(studyUID ? { studyUID } : {}),
    ...(studyUID ? { vfsPath: `${facts.vfsPath}/${studyFolder}` } : {}),
    description: studyDesc,
    patientName: tagValue_read(study.PatientName ?? study.patient_name ?? ''),
    patientId: tagValue_read(study.PatientID ?? study.patient_id ?? ''),
    date: tagValue_read(study.StudyDate ?? ''),
    modalities: tagValue_read(study.ModalitiesInStudy ?? ''),
    accession: tagValue_read(study.AccessionNumber ?? ''),
    series,
  };
}

/**
 * Projects a decoded query result onto the wire's `pacs.query` model:
 * studies containing series, each series carrying its instance UID so a
 * surface can lower a selection straight to a pull.
 *
 * @param decoded - The decoded query payload.
 * @param facts - The query's identity facts.
 * @returns The typed model payload.
 */
export function pacsQueryModel_build(
  decoded: PACSQueryDecodedResult,
  facts: {
    queryId: number;
    vfsPath: string;
    pacsName: string;
    expression: string;
    /**
     * Where this answer came from. Said once here so chell's sentence and
     * argus's pill are the same fact rather than two guesses at it.
     */
    provenance?: PacsProvenance;
  },
): PacsQueryModel {
  const payload: unknown = decoded.json;
  const payloadArr: unknown[] = Array.isArray(payload) ? payload : payload ? [payload] : [];
  const studies: PacsStudy[] = [];
  for (const studyRaw of payloadArr) {
    if (!studyRaw || typeof studyRaw !== 'object') continue;
    studies.push(studyRow_build(studyRaw as Record<string, unknown>, facts));
  }
  return { ...facts, studies };
}
