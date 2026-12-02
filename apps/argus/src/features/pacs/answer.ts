/**
 * @file A PACS answer as the pane holds it: the model an envelope carries, whose question it answers, the submissions the pane sent, the form fields that identify a patient, and the small elements the pane draws its notes and fields with.
 *
 * Key components:
 * - `queryModel_find`, `OwnedAnswer`, `Submission`: an answer's model, whose it is, what the pane sent.
 * - `FORM_TERMS`, `IDENTIFYING_FIELDS`, `element_query`, `element_note`: the form and the pane's small elements.
 *
 * Typical usage:
 * ```ts
 * const model = queryModel_find(envelopes);
 * ```
 *
 * Dependencies: `@fnndsc/menu`'s PACS models; the pane (`panel.ts`) and its receipts use it.
 *
 * @module
 */
import { pacsQueryModelSchema, PACS_QUERY_MODEL_KIND, type PacsQueryModel, type WireEnvelope } from '@fnndsc/menu';

import { type PaneQuery } from './paneQuery.js';

/**
 * One CSV field, quoted when it has to be.
 *
 * A series description carries commas and the odd quotation mark, and a
 * table that splits on the wrong comma is worse than no table.
 *
 * @param value - The field.
 * @returns It, quoted if it holds a comma, a quote or a line break.
 *
 * @example
 * ```ts
 * function csvField_quote(value: string): string {
 * ```
 */
export function csvField_quote(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.split('"').join('""')}"` : value;
}

/**
 * The form fields and the query terms they lower to, in the STUDY caps'
 * order — the form stands where the answer will, so a term sits in the
 * column it fills and the generated line reads left to right as the
 * listing does.
 */
export const FORM_TERMS: ReadonlyArray<{ id: string; term: string }> = [
  { id: 'pacs-f-name', term: 'PatientName' },
  { id: 'pacs-f-mrn', term: 'PatientID' },
  { id: 'pacs-f-date', term: 'StudyDate' },
  { id: 'pacs-f-accession', term: 'AccessionNumber' },
  { id: 'pacs-f-modality', term: 'Modality' },
];

/**
 * A line's text without its colour codes.
 *
 * @param text - Text as the kernel printed it.
 * @returns The text alone.
 *
 * @example
 * ```ts
 * const said: string = ansi_strip(`${refused.renderedErr ?? ''}${refused.rendered}`).trim();
 * ```
 */
export function ansi_strip(text: string): string {
   
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * The first PACS answer among what a line came back with.
 *
 * @param envelopes - What it came back with.
 * @returns The answer, or null when there is none.
 *
 * @example
 * ```ts
 * const model: PacsQueryModel | null = queryModel_find(envelopes);
 * ```
 */
export function queryModel_find(envelopes: ReadonlyArray<WireEnvelope>): PacsQueryModel | null {
  for (const envelope of envelopes) {
    if (envelope.model?.kind !== PACS_QUERY_MODEL_KIND) continue;
    const parsed = pacsQueryModelSchema.safeParse(envelope.model.data);
    if (parsed.success) return parsed.data;
  }
  return null;
}

/**
 * An answer this pane asked for: the submission that asked, its question, and the server that answered.
 *
 * @example
 * ```ts
 * answerOwner_set: (owned: OwnedAnswer | null): void => { screen.answerOwner_set(owned); },
 * ```
 */
export interface OwnedAnswer {
  /** The submission. */
  readonly id: number;
  /** Its question, as kept for a replay or an export. */
  readonly query: PaneQuery;
  /** The server the answer says answered it. */
  readonly server: string;
}

/**
 * Whether a question's patient list, when it names a file, names it by an
 * absolute path: one the session's place, its home or `..` cannot move.
 *
 * @param query - The question.
 * @returns True when there is no file, or its path is absolute and plain.
 *
 * @example
 * ```ts
 * if (!patients_areAbsolute(read)) {
 * ```
 */
export function patients_areAbsolute(query: PaneQuery): boolean {
  const given: true | string | null | undefined = query.options.get('patients');
  if (typeof given !== 'string' || !given.startsWith('@')) return true;
  const named: string = given.slice(1);
  return named.startsWith('/') && !named.includes('~') && !named.split('/').includes('..');
}

/**
 * A question or an export this pane sent and owns the answer of.
 *
 * @example
 * ```ts
 * public exportEnd_show(id: number, submission: Submission, model: PacsQueryModel | null): void {
 * ```
 */
export interface Submission {
  /** What it was sent for. */
  readonly kind: 'query' | 'export';
  /** The question, as the pane held it. */
  readonly query: PaneQuery;
  /** For an export, the submission whose answer it writes; null for a query. */
  readonly source: number | null;
}

/** The form fields that name a person, masked while ANON is on. */
export const IDENTIFYING_FIELDS: ReadonlyArray<string> = ['pacs-f-name', 'pacs-f-mrn', 'pacs-f-accession', 'pacs-f-date'];

/**
 * Fetches a required element within the workspace.
 *
 * @example
 * ```ts
 * const found: HTMLElement = element_query(root, selector);
 * ```
 */
export function element_query(root: HTMLElement, selector: string): HTMLElement {
  const found: HTMLElement | null = root.querySelector(selector);
  if (found === null) throw new Error(`PACS workspace is missing '${selector}'`);
  return found;
}

/**
 * Fetches a required input within the workspace.
 *
 * @example
 * ```ts
 * this.command = element_input(root, '#pacs-command');
 * ```
 */
export function element_input(root: HTMLElement, selector: string): HTMLInputElement {
  const found: HTMLElement = element_query(root, selector);
  if (!(found instanceof HTMLInputElement)) throw new Error(`'${selector}' is not an input`);
  return found;
}

/**
 * A small dim note element.
 *
 * @example
 * ```ts
 * this.face.serverStrip.appendChild(element_note('ASKING THE SESSION FOR REGISTERED SERVERS'));
 * ```
 */
export function element_note(text: string): HTMLElement {
  const note: HTMLParagraphElement = document.createElement('p');
  note.className = 'files-empty';
  note.textContent = text;
  return note;
}
