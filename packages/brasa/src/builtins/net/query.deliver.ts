/**
 * @file Where a PACS answer's table goes: shown, written into ChRIS storage,
 * or asked where.
 *
 * Two flags rather than one with an optional value: `--csv` renders the
 * table on the screen, `--csv-to` writes it into CFS (or, given no path,
 * asks where). The rendering itself is query.csv.ts's; this module owns the
 * delivery, the question, and the envelope that says where the table went.
 *
 * Key components:
 * - csv_deliver: the table shown, written, or asked where.
 * - csvAnswer_envelope: the answer's envelope, saying where the table went.
 *
 * Typical usage:
 * ```ts
 * return csvAnswer_envelope(await csv_deliver(model, '~/audits/ddh.csv'), model);
 * ```
 *
 * Dependencies: query.csv.ts (rendering, writing), the session's question
 * (the destination asked), writeReport (what a write left behind).
 *
 * @module
 */
import { PACS_QUERY_MODEL_KIND, envelope_error, envelope_ok, type CommandEnvelope, type PacsQueryModel } from '@fnndsc/menu';
import chalk from 'chalk';

import { csvFile_write, pacsAnswer_renderCsv, pacsAnswer_renderTable, type CsvWrite, type PacsAnswerLevel } from './query.csv.js';
import { exitCode_set } from '../../core/handlerRun.js';
import { writeWarnings_render } from '../fs/writeReport.js';

/** What the write said of itself, under `--anon`: a recovery name may spell what was asked. */
const CSV_ANON_WARNED: string = 'query: the write left a note; it is withheld under --anon';

/**
 * What the write left behind, said: in its own words, or under `--anon` in
 * fixed ones.
 *
 * @param warnings - What the write said of itself.
 * @param anon - True when the answer is screen-safe.
 * @returns The lines, or nothing.
 */
function writeWarnings_say(warnings: readonly string[], anon: boolean): string {
  if (!anon) return writeWarnings_render('query', warnings);
  return warnings.length > 0 ? `${chalk.yellow(CSV_ANON_WARNED)}\n` : '';
}

/**
 * Why the table was not written: in the write's own words, or under
 * `--anon` in fixed ones beside the destination it was sent to.
 *
 * @param message - The write's reason.
 * @param target - Where it was sent.
 * @param anon - True when the answer is screen-safe.
 * @returns The sentence.
 */
function writeFailure_say(message: string, target: string, anon: boolean): string {
  return anon ? `query: the table was not written to ${target}; the reason is withheld under --anon` : `query: ${message}`;
}

/**
 * What became of an answer's table: shown or written, or why it was not.
 *
 * @example
 * ```ts
 * const delivered: CsvDelivery = { ok: true, rendered: '"MRN"\n' };
 * ```
 */
export type CsvDelivery =
  | {
    /** The table was shown or written. */
    ok: true;
    /** What to print. */
    rendered: string;
    /** Where it was written, when it was. */
    written?: string;
  }
  | {
    /** It was not. */
    ok: false;
    /** Why. */
    message: string;
    /** Where the table was sent, when it landed and was not seen to reach the name. */
    unconfirmed?: string;
  };

/**
 * Renders an answer as CSV, and writes it into ChRIS storage when asked.
 *
 * Two flags rather than one with an optional value: `--csv PatientID:1234`
 * could not tell a destination from a query expression, and guessing wrong
 * writes a file named after a patient.
 *
 * A local terminal needs no destination — `--csv > audit.csv` writes the
 * operator's own disk, because engine and operator share a filesystem. A
 * detached surface does not: the engine runs on the daemon's host, so a
 * redirect lands on somebody else's machine. `--csv-to` puts the table in
 * CFS instead, where a cohort's MRNs and study descriptions stay inside
 * ChRIS rather than on whatever laptop the operator is sitting at.
 *
 * @param model - The answer.
 * @param destination - A CFS path to write to, or null to render only.
 * @param ask - True to ask where the table goes when no destination was named.
 * @param force - True to replace a table already there.
 * @param level - One row per study, or per series.
 * @param table - True to show the rows on screen beside the word that they were written.
 * @param anon - True when the answer is screen-safe: what the write says of
 *   itself (a reason, a recovery name) is withheld, and where it went is not.
 * @returns The CSV text and where it went, or a failure already explained.
 *
 * @example
 * ```ts
 * const delivered: CsvDelivery = await csv_deliver(model, '~/audits/ddh.csv');
 * ```
 */
export async function csv_deliver(
  model: PacsQueryModel,
  destination: string | null,
  ask: boolean = false,
  force: boolean = false,
  level: PacsAnswerLevel = 'study',
  table: boolean = false,
  anon: boolean = false,
): Promise<CsvDelivery> {
  const csv: string = pacsAnswer_renderCsv(model, level);
  let target: string | null = destination;
  if (target === null && ask) {
    // Asked only once there is something to write: a question raised before
    // the PACS answered would be a question about a file that may never
    // exist.
    const chosen: string = await csvDestination_ask();
    if (chosen === '') return { ok: false, message: 'query: no destination given; nothing written.' };
    target = chosen;
  }
  if (target === null) return { ok: true, rendered: csv };

  const written: CsvWrite = await csvFile_write(csv, target, force);
  // What the write left behind (a table kept at a recovery name) is said, done or not.
  const warned: string = writeWarnings_say(written.warnings, anon);
  if (!written.ok) return { ok: false, message: `${writeFailure_say(written.message, target, anon)}\n${warned}`.trimEnd(), ...(written.unconfirmed === true ? { unconfirmed: target } : {}) };
  // A folder that had to be made is said, not discovered later.
  const made: string = written.created === undefined
    ? ''
    : `${chalk.gray(`  made ${written.created}`)}\n`;
  // A file that was there and is not any more is said, for the same reason
  // the folder is: an act nobody reported is an act nobody can check.
  const gone: string = written.replaced === true
    ? `${chalk.gray(`  replaced the table that was there`)}\n`
    : '';
  // The file went where it was sent; the screen, asked for the table,
  // shows the same rows beside the word that they were written.
  const shown: string = table ? `\n${pacsAnswer_renderTable(model, level)}` : '';
  return { ok: true, rendered: `${made}${gone}${chalk.green(`✓ wrote ${written.path}`)}\n${warned}${shown}`, written: written.path };
}


/**
 * Asks where the table should go.
 *
 * The anchor is the session's own cwd — a fact, not a guess. Inventing a
 * directory here would mean creating one behind the operator's back, which
 * is what the surface used to do.
 *
 * @returns The location given, absolute, or '' when the operator abandoned the ask.
 */
async function csvDestination_ask(): Promise<string> {
  const { session } = await import('../../session/index.js');
  const { repl_questionPath } = await import('../../core/question.js');
  const stamp: string = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  // Where the operator is, unless they are somewhere nothing can be
  // written: a session sitting in `/bin` or `/proc` is browsing a provider,
  // not a place a file lands, and an errand that opens there offers a
  // destination that is refused the moment it is committed.
  const cwd: string = await session.getCWD();
  const virtual: boolean = ['/bin', '/usr', '/etc', '/proc', '/net']
    .some((prefix: string): boolean => cwd === prefix || cwd.startsWith(`${prefix}/`));
  try {
    const answer: string = await repl_questionPath(
      'Where should the table go? ',
      {
        anchor: virtual ? '~' : cwd,
        wantsDirectory: false,
        suggest: `pacs-${stamp}.csv`,
      },
      'EXPORT HERE',
    );
    // Absolute, against the place the question showed: other commands run
    // while it is open, and a `cd` among them must not move the file.
    const given: string = answer.trim();
    if (given === '') return '';
    const { path_resolve } = await import('../utils.js');
    if (given.startsWith('/') || given.startsWith('~')) return await path_resolve(given);
    const base: string = virtual ? '~' : cwd;
    return await path_resolve(`${base === '/' ? '' : base}/${given}`);
  } catch {
    // A refused or abandoned ask is not a failure of the query: the answer
    // stands, and only the writing of it does not happen.
    return '';
  }
}

/**
 * The envelope of an answer whose table was delivered, or was not: where the
 * table went is part of the answer, and a surface reads it from the model.
 * The ANSWER stands either way: only the writing of it may not have
 * happened. An abandoned question, or a refused destination, is no reason to
 * throw away a PACS answer the operator waited for: the model crosses either
 * way, and a surface still shows what was found.
 *
 * @param delivered - What became of the table.
 * @param model - The answer.
 * @returns The envelope: ok with the table, or an error carrying the model.
 *
 * @example
 * ```ts
 * return csvAnswer_envelope(await csv_deliver(model, null), model);
 * ```
 */
export function csvAnswer_envelope(delivered: CsvDelivery, model: PacsQueryModel): CommandEnvelope {
  if (!delivered.ok) {
    exitCode_set(1);
    return {
      ...envelope_error('', undefined, `${chalk.red(delivered.message)}\n`),
      model: { kind: PACS_QUERY_MODEL_KIND, data: delivered.unconfirmed === undefined ? model : { ...model, writeUnconfirmed: delivered.unconfirmed } },
    };
  }
  return envelope_ok(delivered.rendered, { kind: PACS_QUERY_MODEL_KIND, data: delivered.written === undefined ? model : { ...model, written: delivered.written } });
}
