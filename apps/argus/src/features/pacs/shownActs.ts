/**
 * @file The PACS pane's verbs over what the answer shows (docs/aegis.adoc): PULL SHOWN and GATHER SHOWN, each over the series the filter leaves on stage, offered only when there are some, and a study's series gathered with what each gather says. Built and held by the panel; reached through its face.
 *
 * Key components:
 * `PacsShownActs`: PULL SHOWN, GATHER SHOWN, and a study's gather.
 *
 * Typical usage:
 * ```ts
 * this.shownActs.shownPull_render();
 * ```
 *
 * Dependencies: the pane's face (`face.ts`), the series module.
 *
 * @module
 */
import type { PacsSeries, PacsStudy } from '@fnndsc/menu';

import type { PacsFace } from './face.js';
import { seriesVerbs_offered, study_gatherable } from './series.js';

/**
 * The PACS pane's verbs over what is shown: PULL SHOWN and GATHER SHOWN.
 *
 * @example
 * ```ts
 * private readonly shownActs: PacsShownActs = new PacsShownActs(this.face);
 * ```
 */
export class PacsShownActs {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: PacsFace) {}

  /**
   * Hands one series to the cohort: the GATHER pane beside the workspace
   * lists it, and this row's GATHER lights from the cohort's answer.
   */
  /**
   * The series the listing is showing that can still be gathered, in the
   * order they stand.
   *
   * Read from the rows on stage rather than from the model: the rows ARE
   * what the filter left, and asking the field what it holds keeps one
   * answer to "what is shown" rather than a second rule that can drift
   * from the first.
   *
   * @returns The series, with the study each hangs under.
   */
  private shown_candidates(): Array<{ study: PacsStudy; series: PacsSeries }> {
    // With a filter on, what is shown IS the filtered set: the listing
    // opens what the filter kept, so the painted series rows are it. With
    // NO filter, what is shown is the whole answer — a study left folded
    // is a way of looking, not a way of choosing, and reading the fold
    // state as a choice withdrew the verb entirely on a fresh answer,
    // where nothing is unfolded yet. The surface does not get to decide
    // that an unfiltered table cannot be acted on.
    const found: Array<{ study: PacsStudy; series: PacsSeries }> = [];
    if (!this.filtering()) {
      for (const study of this.face.model?.studies ?? []) {
        for (const series of study.series) found.push({ study, series });
      }
      return found;
    }
    for (const element of this.face.root.querySelectorAll<HTMLElement>('#pacs-results .pacs-series')) {
      const uid: string | undefined = element.dataset['seriesuid'];
      if (uid === undefined) continue;
      for (const study of this.face.model?.studies ?? []) {
        const series: PacsSeries | undefined = study.series.find(
          (candidate: PacsSeries): boolean => candidate.seriesUID === uid,
        );
        if (series !== undefined) found.push({ study, series });
      }
    }
    return found;
  }

  /** Whether a filter is narrowing the field, for what a block says. */
  private filtering(): boolean {
    return this.face.listing.filterText_get() !== '';
  }

  /** What the cohort can still take from what is shown. */
  private shown_gatherable(): Array<{ study: PacsStudy; series: PacsSeries }> {
    return this.shown_candidates().filter(({ series }: { study: PacsStudy; series: PacsSeries }): boolean =>
      seriesVerbs_offered(series).gather && !this.face.handlers.gathered_is(series.seriesUID));
  }

  /**
   * Repaints the frame's GATHER block: what it would take, or nothing.
   *
   * @example
   * ```ts
   * this.shownGather_render();
   * ```
   */
  public shownGather_render(): void {
    const block: HTMLElement | null = this.face.root.querySelector<HTMLElement>('#pacs-gather-shown');
    if (block === null) return;
    const count: number = this.shown_gatherable().length;
    // A control that cannot act stands down rather than misleading, and a
    // readout that acts says what it will do: the count is the promise.
    block.hidden = count === 0;
    // ALL, not a bare count, as the frame's PULL ALL: beside a row's GATHER
    // SERIES, "GATHER 11" read as a second, different gather rather than the
    // whole set. The count stays on the capsule's title.
    block.textContent = this.filtering() ? 'GATHER ALL SHOWN' : 'GATHER ALL';
    block.title = this.filtering()
      ? `gather the ${count} series the filter leaves showing that the cohort does not hold yet`
      : `gather the ${count} series in the answer that the cohort does not hold yet`;
  }

  /**
   * The series the listing is showing that are not home yet.
   *
   * @returns The series, in the order they stand.
   */
  private shown_pullable(): PacsSeries[] {
    return this.shown_candidates()
      .map(({ series }: { study: PacsStudy; series: PacsSeries }): PacsSeries => series)
      .filter((series: PacsSeries): boolean =>
        seriesVerbs_offered(series).pull && series.vfsPath !== undefined);
  }

  /**
   * Repaints the frame's PULL block: what it would fetch, or nothing.
   *
   * @example
   * ```ts
   * this.shownPull_render();
   * ```
   */
  public shownPull_render(): void {
    const block: HTMLElement | null = this.face.root.querySelector<HTMLElement>('#pacs-pull-shown');
    if (block === null) return;
    const count: number = this.shown_pullable().length;
    block.hidden = count === 0;
    // ALL, not a bare count: beside a row's PULL SERIES, "PULL 11" read as
    // a second, different pull rather than the whole set. The count stays
    // on the capsule's title, where hovering asks how many.
    block.textContent = this.filtering() ? 'PULL ALL SHOWN' : 'PULL ALL';
    block.title = this.filtering()
      ? `retrieve the ${count} series the filter leaves showing that are not in CUBE yet`
      : `retrieve the ${count} series in this answer that are not in CUBE yet`;
  }

  /**
   * Retrieves every series the listing is showing.
   *
   * ONE command over many operands, as a set act must be: twenty pulls is
   * twenty lines the operator has to audit, and the kernel already takes
   * a list. Each series is marked queued so its own row says so.
   *
   * @example
   * ```ts
   * element_query(root, '#pacs-pull-shown').addEventListener('click', (): void => this.shownActs.shown_pull());
   * ```
   */
  public shown_pull(): void {
    const taking: PacsSeries[] = this.shown_pullable();
    if (taking.length === 0) return;
    this.face.badges.pull_press(
      taking.map((series: PacsSeries): string => series.vfsPath as string),
      taking.map((series: PacsSeries): string => series.seriesUID),
    );
    this.face.handlers.note(`pull: ${taking.length} series asked for`);
    this.shownPull_render();
  }

  /**
   * Takes every series the listing is showing into the cohort.
   *
   * @example
   * ```ts
   * element_query(root, '#pacs-gather-shown').addEventListener('click', (): void => this.shownActs.shown_gather());
   * ```
   */
  public shown_gather(): void {
    const taking: Array<{ study: PacsStudy; series: PacsSeries }> = this.shown_gatherable();
    if (taking.length === 0) return;
    for (const { study, series } of taking) this.gather_note(study, series);
    this.face.handlers.note(this.filtering()
      ? `gather: ${taking.length} series gathered from what the filter left showing`
      : `gather: ${taking.length} series gathered from the whole answer`);
    this.shownGather_render();
  }

  /**
   * Gathers every series these studies hold that the cohort can name, and
   * says in one note what it took and what it could not.
   *
   * @param studies - A study, or a patient's studies.
   *
   * @example
   * ```ts
   * run: (row: PatientRow): void => { this.face.shownActs.studies_gather(row.studies); },
   * ```
   */
  public studies_gather(studies: ReadonlyArray<PacsStudy>): void {
    let taken: number = 0;
    let away: number = 0;
    for (const study of studies) {
      const gatherable: PacsSeries[] = study_gatherable(study);
      for (const series of gatherable) this.gather_note(study, series);
      taken += gatherable.length;
      away += study.series.length - gatherable.length;
    }
    this.face.handlers.note(`gather: ${taken} series gathered${away > 0 ? `, ${away} not in CUBE (pull them first)` : ''}`);
  }

  public gather_note(study: PacsStudy, series: PacsSeries): void {
    if (series.vfsPath === undefined) return;
    this.face.handlers.gather_add({
      seriesUID: series.seriesUID,
      description: series.description,
      modality: series.modality,
      // The row itself travels: the cohort shows what the answer shows.
      series,
      patient: study.patientId || study.patientName,
      // And where it came from, which the series alone does not know.
      ...(study.description === undefined || study.description === '' ? {} : { study: study.description }),
      vfsPath: series.vfsPath,
      ...(series.folderPath !== undefined ? { folderPath: series.folderPath } : {}),
      ...(series.fileCount !== undefined ? { files: series.fileCount } : {}),
    });
    this.face.selected_refresh();
  }
}
