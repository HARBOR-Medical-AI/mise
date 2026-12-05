/**
 * @file A PACS answer's series and studies as the pane reads them: the facts its verbs are offered on, the folder a study's series land in, the series a study gathers, a pull's result marked on its series, and the rows the pane's listing levels hold.
 *
 * Key components:
 * - `seriesFacts_derive`, `seriesVerbs_offered`, `seriesPulled_mark`, `studyFolder_derive`: a series' facts and verbs, a pull marked on it, a study's folder.
 * - `SeriesRow`, `StudyRow`, `PatientRow`: the rows of the pane's listing levels.
 *
 * Typical usage:
 * ```ts
 * const offered = seriesVerbs_offered(series);
 * ```
 *
 * Dependencies: `@fnndsc/menu`'s PACS models; the pane's listing levels and verbs read it.
 *
 * @module
 */
import { type PacsPatient, type PacsQueryModel, type PacsSeries, type PacsStudy } from '@fnndsc/menu';

import { PACS_SERIES_ROSTER, verbRule_get, type PacsSeriesFacts } from '../roster/verbs.js';

/**
 * A series as the verb roster sees it.
 *
 * @param series - The series as the model holds it.
 * @returns Its facts.
 *
 * @example
 * ```ts
 * const facts: PacsSeriesFacts = seriesFacts_derive(series);
 * ```
 */
export function seriesFacts_derive(series: PacsSeries): PacsSeriesFacts {
  return {
    inCube: series.pulled === true,
    folderKnown: series.folderPath !== undefined,
    addressable: series.vfsPath !== undefined,
  };
}

/**
 * The folder a whole study can be processed as: the parent every series'
 * folder shares, known only once every series is home with its folder named.
 *
 * @param study - The study.
 * @returns The folder, or null when any series is not yet home.
 *
 * @example
 * ```ts
 * offered: (row: StudyRow): boolean => studyFolder_derive(row.study) !== null,
 * ```
 */
export function studyFolder_derive(study: PacsStudy): string | null {
  if (study.series.length === 0) return null;
  const parents: string[] = [];
  for (const series of study.series) {
    if (series.pulled !== true || series.folderPath === undefined) return null;
    parents.push(series.folderPath.replace(/\/[^/]+\/?$/, ''));
  }
  const first: string = parents[0] ?? '';
  return parents.every((parent: string): boolean => parent === first) && first !== '' ? first : null;
}

export function seriesVerbs_offered(series: PacsSeries): { gather: boolean; image: boolean; dir: boolean; pull: boolean } {
  const facts: PacsSeriesFacts = seriesFacts_derive(series);
  const offers = (name: string): boolean => verbRule_get(PACS_SERIES_ROSTER, name).offered(facts);
  return { gather: offers('gather'), image: offers('image'), dir: offers('dir'), pull: offers('pull') };
}

/**
 * The series of a study the cohort can take: the ones a series row would
 * offer GATHER SERIES on.
 *
 * @param study - The study.
 * @returns Its gatherable series, in the order they stand.
 *
 * @example
 * ```ts
 * const gatherable: PacsSeries[] = study_gatherable(study);
 * ```
 */
export function study_gatherable(study: PacsStudy): PacsSeries[] {
  return study.series.filter((series: PacsSeries): boolean => seriesVerbs_offered(series).gather);
}

/**
 * Marks a single matched `PacsSeries` record as pulled and updates its file
 * count and folder path when they arrived.
 *
 * @param series - The matched series record.
 * @param files - How many files landed, when the wire said.
 * @param folderPath - Where CUBE filed the series, when the wire said.
 * @returns Whether the series record changed.
 */
function seriesRecord_markPulled(
  series: PacsSeries,
  files: number | undefined,
  folderPath?: string,
): boolean {
  let changed: boolean = false;
  if (folderPath !== undefined && series.folderPath !== folderPath) {
    series.folderPath = folderPath;
    changed = true;
  }
  if (series.pulled === true) return changed;
  series.pulled = true;
  if (files !== undefined && files > 0) series.pulledFiles = files;
  return true;
}

/**
 * Records that a series has landed, in every row that shows it.
 *
 * The rows are built from `model.studies` at every level, so marking the
 * model is what makes a patient's, a study's and a series' row agree.
 *
 * The folder is what turns IMAGE on. A retrieve is confirmed by count and
 * filed by CUBE a beat later, so the wire says "done" twice: once without
 * the place and once with it. The second message changes the row even
 * though the series was already marked home.
 *
 * @param model - The answer on stage.
 * @param seriesUID - The series the wire reported done.
 * @param files - How many files landed, when the wire said.
 * @param folderPath - Where CUBE filed the series, when the wire said.
 * @returns Whether anything changed, so a caller can skip a needless repaint.
 *
 * @example
 * ```ts
 * && seriesPulled_mark(this.face.model, message.itemId, message.current ?? message.total, message.path)) {
 * ```
 */
export function seriesPulled_mark(
  model: PacsQueryModel,
  seriesUID: string,
  files: number | undefined,
  folderPath?: string,
): boolean {
  let changed: boolean = false;
  for (const study of model.studies) {
    for (const series of study.series) {
      if (series.seriesUID === seriesUID && seriesRecord_markPulled(series, files, folderPath)) {
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * One row of the series listing: the series, and the study it belongs to.
 *
 * A row carries its parent because its verbs need it — gathering a series
 * records the patient it came from, which the series alone does not know.
 *
 * @example
 * ```ts
 * private readonly traits: ReadonlyArray<ListingTrait<SeriesRow>>;
 * ```
 */
export interface SeriesRow {
  study: PacsStudy;
  studyKey: string;
  series: PacsSeries;
}

/**
 * One row of the study listing: the level above the series.
 *
 * @example
 * ```ts
 * private readonly studyTraits: ReadonlyArray<ListingTrait<StudyRow>>;
 * ```
 */
export interface StudyRow {
  study: PacsStudy;
  key: string;
}

/**
 * One row of the patient listing: the outermost level.
 *
 * The row exists whether or not the patient has studies, which is the whole
 * point of the level — the MRNs that come back are by definition the ones
 * WITH imaging, so an answer built only from studies cannot say which of
 * the asked patients had none.
 *
 * @example
 * ```ts
 * private readonly patientActions: ReadonlyArray<ListingAction<PatientRow>>;
 * ```
 */
export interface PatientRow {
  patient: PacsPatient;
  key: string;
  studies: PacsStudy[];
}

/**
 * A study's key: its UID, or its place when the PACS sent none.
 *
 * @example
 * ```ts
 * row.studies.map((study: PacsStudy, index: number): StudyRow => ({ study, key: study_key(study, index) })),
 * ```
 */
export function study_key(study: PacsStudy, index: number): string {
  return study.studyUID ?? `study-${index}`;
}

/**
 * A series folder's lighting key: its path with any trailing slash stripped,
 * so a viewer (which anchors on the stripped folder) and a browser (which
 * keeps the slash) light the same row.
 *
 * @param path - The folder's path.
 * @returns Its key.
 *
 * @example
 * ```ts
 * const lit = litFolders.get(folderKey(row.series.folderPath));
 * ```
 */
export function folderKey(path: string): string {
  return path.replace(/\/$/, '');
}

/**
 * How long ago something was, in the coarsest true unit.
 *
 * The elapsed time is the half an operator acts on — three months reaches
 * for RE-QUERY where four hours does not — while the date beside it is the
 * half worth quoting into a note. Neither is a judgement the surface makes.
 *
 * @param at - An ISO timestamp.
 * @returns A phrase like `3 MONTHS AGO`, or null when the stamp is unusable.
 *
 * @example
 * ```ts
 * const elapsed: string | null = elapsed_describe(at);
 * ```
 */
export function elapsed_describe(at: string): string | null {
  const then: number = Date.parse(at);
  if (Number.isNaN(then)) return null;
  const seconds: number = Math.max(0, Math.round((Date.now() - then) / 1000));
  const units: ReadonlyArray<{ limit: number; size: number; name: string }> = [
    { limit: 60, size: 1, name: 'SECOND' },
    { limit: 3600, size: 60, name: 'MINUTE' },
    { limit: 86400, size: 3600, name: 'HOUR' },
    { limit: 2592000, size: 86400, name: 'DAY' },
    { limit: 31536000, size: 2592000, name: 'MONTH' },
    { limit: Infinity, size: 31536000, name: 'YEAR' },
  ];
  for (const unit of units) {
    if (seconds >= unit.limit) continue;
    const count: number = Math.max(1, Math.floor(seconds / unit.size));
    return `${count} ${unit.name}${count === 1 ? '' : 'S'} AGO`;
  }
  return null;
}

/** Whether a series folder has a viewer or a browser on this surface's stage. */
export interface FolderLight {
  /** A viewer shows it. */
  viewer: boolean;
  /** A browser shows it. */
  browser: boolean;
}

/** A level's progress track: where it is drawn, and the series it sums. */
export interface LevelTrack {
  /** Where the track is drawn. */
  mount: HTMLElement;
  /** The series it sums, by UID. */
  uids: string[];
}
