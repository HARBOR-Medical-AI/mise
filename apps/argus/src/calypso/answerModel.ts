/**
 * @file What a surface reads of a session's answer: the model of a kind it
 * carries, its listings, its text with the terminal's colours stripped.
 * One reading for every surface that asks the session quietly (the script
 * screen, the VM and TD controllers, the stratus tiles, the NOTES and
 * CAPACITY panes).
 *
 * Key components:
 * - `answerModel_extract`: the first model of a kind an answer carries, parsed.
 * - `answerListings_extract`: the listings an `ls` answered.
 * - `answerText_extract`: the text an answer rendered, plain.
 * - `plain_extract`: a terminal's colour codes and carriage returns stripped.
 * - `ansi_strip`: a terminal's escape sequences stripped (carriage returns kept).
 * - `ParsedModel`: a schema's safe parse, as a reading takes it.
 *
 * Typical usage:
 * ```ts
 * const model = answerModel_extract(answer, STRATUS_VM_COST_MODEL_KIND, (data: unknown) => vmCostModelSchema.safeParse(data));
 * ```
 *
 * Dependencies: none; an answer is anything with envelopes.
 *
 * @module
 */

/**
 * An answer as these readings see it: its envelopes, each with what it rendered and the model it carries.
 *
 * @example
 * ```ts
 * const text: string = answerText_extract(await hooks.ask('cat /scripts/mine/store.mise'));
 * ```
 */
export interface AnswerEnvelopes {
  /** The answer's envelopes, in order. */
  readonly envelopes: ReadonlyArray<{ rendered?: string; renderedErr?: string; model?: { kind: string; data: unknown } }>;
}

/**
 * A listing as `ls` answers it.
 *
 * @example
 * ```ts
 * protected listings_take(answer: QuietAnswer): Listed[] {
 * ```
 */
export interface Listed {
  /** The folder listed. */
  readonly path: string;
  /** What it holds. */
  readonly items: ReadonlyArray<{ name: string; type: string; status?: string; title?: string }>;
}

/**
 * A schema's safe parse, as a reading takes it: whether the data parsed, and what it parsed to.
 *
 * @example
 * ```ts
 * const parse = (data: unknown): ParsedModel<VmCostModel> => vmCostModelSchema.safeParse(data);
 * ```
 */
export interface ParsedModel<T> {
  /** Whether it parsed. */
  success: boolean;
  /** What it parsed to. */
  data?: T;
}

/**
 * Strips ANSI escape sequences from rendered text; carriage returns are kept.
 *
 * @param text - The ANSI-decorated text.
 * @returns The plain text.
 *
 * @example
 * ```ts
 * ansi_strip('\x1b[1mfeed_21\x1b[0m'); // 'feed_21'
 * ```
 */
export function ansi_strip(text: string): string {
  return text.replace(/\x1b\[[0-9;:]*[A-Za-z]/g, '');
}

/**
 * Strips a terminal's colour codes and carriage returns from text a screen shows.
 *
 * @param text - The text.
 * @returns It, plain.
 *
 * @example
 * ```ts
 * plain_extract('\x1b[32mok\x1b[0m\r'); // 'ok'
 * ```
 */
export function plain_extract(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
}

/**
 * The model of a kind an answer carries, parsed; null when it carries none.
 *
 * @param answer - The answer.
 * @param kind - The kind.
 * @param parse - The schema's safe parse.
 * @returns The model.
 *
 * @example
 * ```ts
 * const notes = answerModel_extract(outcome, SESSION_NOTES_MODEL_KIND, (data: unknown) => sessionNotesSchema.safeParse(data));
 * ```
 */
export function answerModel_extract<T>(answer: AnswerEnvelopes, kind: string, parse: (data: unknown) => { success: boolean; data?: T }): T | null {
  for (const envelope of answer.envelopes) {
    if (envelope.model?.kind !== kind) continue;
    const parsed = parse(envelope.model.data);
    if (parsed.success && parsed.data !== undefined) return parsed.data;
  }
  return null;
}

/**
 * The listings an `ls` answered.
 *
 * @param answer - The answer.
 * @returns Them, or none.
 *
 * @example
 * ```ts
 * const top: Listed[] = answerListings_extract(await hooks.ask('ls /scripts'));
 * ```
 */
export function answerListings_extract(answer: AnswerEnvelopes): Listed[] {
  for (const envelope of answer.envelopes) {
    if (envelope.model?.kind !== 'fs.listing' || !Array.isArray(envelope.model.data)) continue;
    return (envelope.model.data as unknown[]).filter((one: unknown): one is Listed => typeof one === 'object' && one !== null && typeof (one as { path?: unknown }).path === 'string' && Array.isArray((one as { items?: unknown }).items));
  }
  return [];
}

/**
 * The text an answer rendered, plain.
 *
 * @param answer - The answer.
 * @returns Its rendered text, every envelope's together.
 *
 * @example
 * ```ts
 * const text: string = answerText_extract(await hooks.ask('cat /scripts/mine/store.mise'));
 * ```
 */
export function answerText_extract(answer: AnswerEnvelopes): string {
  return plain_extract(answer.envelopes.map((envelope): string => envelope.rendered ?? '').join(''));
}
