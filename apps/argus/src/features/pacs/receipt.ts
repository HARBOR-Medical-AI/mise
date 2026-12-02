/**
 * @file The PACS pane's receipts (docs/aegis.adoc): EXPORT asking the answer on stage to be written again to a destination asked anew, the receipt of where it went (or that it failed), the provenance line of the answer, and what the stage says while a question is out. Built and held by the panel; reached through its face.
 *
 * Key components:
 * `PacsReceipt`: EXPORT and its receipt, the provenance line, the waiting stage.
 *
 * Typical usage:
 * ```ts
 * this.receipt.answer_export();
 * ```
 *
 * Dependencies: the pane's face (`face.ts`), the answer module.
 *
 * @module
 */
import type { PacsProvenance, PacsQueryModel } from '@fnndsc/menu';

import { Submission } from './answer.js';
import type { PacsFace } from './face.js';
import { paneQuery_set, type PaneQuery } from './paneQuery.js';
import { elapsed_describe } from './series.js';

/**
 * The PACS pane's receipts: an export asked and its end, where the answer came from, and what the stage says while it waits.
 *
 * @example
 * ```ts
 * private readonly receipt: PacsReceipt = new PacsReceipt(this.face);
 * ```
 */
export class PacsReceipt {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: PacsFace) {}

  /**
   * States the path a table was written to, on the pane that produced it.
   *
   * Beside the gather tray's own verbs, where EXPORT CSV was pressed: an
   * operator who asked this pane for a file should be told by this pane
   * where it is, rather than having to read the console for it.
   *
   * @param path - The CFS path the kernel reported writing.
   *
   * @example
   * ```ts
   * this.wrote_show(model.written);
   * ```
   */
  public wrote_show(path: string): void {
    const said: HTMLElement | null = this.face.root.querySelector<HTMLElement>('#pacs-wrote');
    if (said === null) return;
    said.textContent = `WROTE ${path}`;
    // A file written where nobody can see it is a file the operator has to
    // go hunting for: the export says WROTE and nothing on stage changes,
    // which reads exactly like nothing happened. The readout acts — it
    // opens a browser on the folder the table landed in — and says so.
    said.title = 'open the folder this landed in';
    said.classList.add('pacs-wrote-opens');
    said.onclick = (): void => {
      const cut: number = path.lastIndexOf('/');
      this.face.handlers.dir_open(cut <= 0 ? path : path.slice(0, cut));
    };
    said.hidden = false;
  }

  /**
   * Writes the answer on stage into ChRIS storage as CSV.
   *
   * Visibly, in the console, as GATHER's SAVE already is: it lowers to the
   * same `--csv-to` an operator could have typed, and the line says where
   * the table went. A browser cannot be handed a file the engine wrote —
   * the engine is on the daemon's host — so the answer lands in CFS, where
   * the file browser and `download` can both reach it, and a cohort's MRNs
   * stay inside ChRIS.
   *
   * @example
   * ```ts
   * element_query(root, '#pacs-export').addEventListener('click', (): void => this.receipt.answer_export());
   * ```
   */
  public answer_export(): void {
    if (this.face.model === null) return;
    // The export is of the answer on stage, so it is that answer's own
    // question (its --anon and all), never whatever the command line holds
    // now. An answer the pane did not ask for has none it can stand behind.
    if (this.face.answered === null) {
      this.face.handlers.note('export: this answer was not asked from this pane; ask it here to export it');
      return;
    }
    const pinned: PaneQuery | null = this.face.answerQuery_pin();
    if (pinned === null) {
      this.face.handlers.note('export: the server that answered is not one CUBE lists here; ask again with --pacsserver to export it');
      return;
    }
    // The destination is ASKED for, not invented: `--csv-to` with no value
    // raises a location question, which opens an errand beside this pane.
    // A destination, and leave to overwrite it, the question was asked with
    // are dropped: this is a new table, written where the operator says.
    let query: PaneQuery = pinned;
    for (const name of ['csv', 'csv-to', 'force', 'fresh']) query = paneQuery_set(query, name, undefined);
    this.face.query_submit('export', paneQuery_set(this.face.anon ? paneQuery_set(query, 'anon', true) : query, 'csv-to', null), this.face.answeredId);
  }

  /**
   * Takes the export's receipt down.
   *
   * @example
   * ```ts
   * this.receipt.wrote_clear();
   * ```
   */
  public wrote_clear(): void {
    const said: HTMLElement | null = this.face.root.querySelector<HTMLElement>('#pacs-wrote');
    if (said === null) return;
    said.hidden = true;
    said.textContent = '';
    said.onclick = null;
  }

  /**
   * Says what an export came to: only the export the pane last sent for
   * the answer still on stage, and only by that export's id. Where the table
   * went; that it landed and was not seen to reach its name; or that it was
   * not written.
   *
   * @param id - The export's submission.
   * @param submission - The export.
   * @param model - What it answered, if anything.
   *
   * @example
   * ```ts
   * this.receipt.exportEnd_show(id, submission, model);
   * ```
   */
  public exportEnd_show(id: number, submission: Submission, model: PacsQueryModel | null): void {
    if (id !== this.face.exportId || submission.source !== this.face.answeredId) return;
    this.face.exportId = null;
    if (model?.written !== undefined) {
      this.wrote_show(model.written);
      return;
    }
    const said: HTMLElement | null = this.face.root.querySelector<HTMLElement>('#pacs-wrote');
    if (said === null) return;
    said.textContent = model?.writeUnconfirmed === undefined
      ? 'EXPORT FAILED: NOTHING WAS WRITTEN'
      : `EXPORT UNCONFIRMED: LOOK AT ${model.writeUnconfirmed}`;
    said.title = '';
    said.classList.remove('pacs-wrote-opens');
    said.onclick = null;
    said.hidden = false;
  }

  /**
   * Says where the answer on stage came from, and what the control does next.
   *
   * A fresh answer says nothing: the absence is the statement. A replayed
   * one names the date — the fact worth quoting — and the elapsed time,
   * which is the judgement worth acting on, and the control becomes the
   * thing that would replace it.
   *
   * @param provenance - The model's provenance, when it carries one.
   *
   * @example
   * ```ts
   * this.provenance_show(undefined);
   * ```
   */
  public provenance_show(provenance: PacsProvenance | undefined): void {
    this.face.replayed = provenance?.replayed === true;
    this.face.run.textContent = this.face.replayed ? 'RE-QUERY' : 'QUERY';
    this.face.run.classList.toggle('pacs-capsule-requery', this.face.replayed);
    this.face.provenance.hidden = !this.face.replayed;
    if (!this.face.replayed) {
      this.face.provenance.textContent = '';
      // The line and the control must agree: once the answer is fresh,
      // a further press means what QUERY means.
      this.face.commandOption_set('fresh', undefined);
      return;
    }
    const at: string = provenance?.answeredAt ?? '';
    const elapsed: string | null = elapsed_describe(at);
    const day: string = at.slice(0, 10);
    this.face.provenance.textContent = elapsed === null
      ? `RESULTS ${day}`
      : `RESULTS ${day} · ${elapsed}`;
    this.face.provenance.title = at;
  }

  /**
   * The waiting state for a query in flight.
   *
   * A PACS query can take many seconds, and a single line of text is easy
   * to mistake for a finished answer that happens to be empty. This says
   * the pane is working, and keeps saying it.
   *
   * @returns The element to stand in for results.
   *
   * @example
   * ```ts
   * this.listing.field_get()?.appendChild(this.receipt.waiting_build());
   * ```
   */
  public waiting_build(): HTMLElement {
    const wait: HTMLElement = document.createElement('div');
    wait.className = 'pacs-waiting';
    const track: HTMLSpanElement = document.createElement('span');
    track.className = 'pacs-bar pacs-bar-pacing';
    const fill: HTMLSpanElement = document.createElement('span');
    fill.className = 'pacs-bar-fill';
    track.appendChild(fill);
    const said: HTMLSpanElement = document.createElement('span');
    said.className = 'pacs-waiting-note';
    said.textContent = 'QUERYING THE PACS…';
    wait.append(track, said);
    return wait;
  }

  /**
   * Says, in place of an answer, why there is none: a question that came back
   * with nothing, or an answer hidden because this pane did not ask for it
   * while ANON is on, and may name anyone.
   *
   * @param text - What stands where the answer would.
   *
   * @example
   * ```ts
   * this.receipt.stageNote_show('NO ANSWER');
   * ```
   */
  public stageNote_show(text: string): void {
    this.face.model = null;
    this.face.answerOwner_set(null);
    this.provenance_show(undefined);
    this.face.listing.rows_set([], { field: 'pending' });
    const said: HTMLElement = document.createElement('div');
    said.className = 'pacs-waiting-note';
    said.textContent = text;
    this.face.listing.field_get()?.appendChild(said);
  }
}
