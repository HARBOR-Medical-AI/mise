/**
 * @file Reading what stratus did not write itself by its shape: a plan, a
 * record kept in the tenancy, a REST answer. A document is parsed and read
 * through a schema that names only the fields stratus reads (the rest kept);
 * one that does not parse or does not read is refused by name, never
 * cast and left to fail later as `undefined`. A list whose rows stand apart
 * (a host, a manifest) is read row by row: a malformed row is left out, the
 * rest kept. The refusal names the document and the field, never its
 * content, which may be a secret.
 *
 * Key components:
 * - json_read: a JSON document, read by its schema, or refused by name.
 * - jsonRows_read: a JSON list, row by row.
 * - ReadRefusal: the refusal, naming the document and the field.
 *
 * Typical usage:
 * ```ts
 * const plan: InfraPlan = json_read(planText, infraPlanSchema, `${name}: plan.json`);
 * ```
 *
 * Dependencies: zod, and menu's element reader.
 *
 * @module
 */
import { elements_read, type ElementsRead } from '@fnndsc/menu';
import { z } from 'zod';

/**
 * A document refused because it does not read as what it should be: named by
 * what it is and the first field that does not read, its content never quoted.
 *
 * @example
 * ```ts
 * throw new ReadRefusal('store: plan.json', 'rows.0.action: Invalid option');
 * ```
 */
export class ReadRefusal extends Error {
  /** What the document is (`store: plan.json`, `GET /clusters/x`). */
  public readonly what: string;

  /** Why it does not read (`rows.0.action: Invalid option`), its content never quoted. */
  public readonly why: string;

  /**
   * @param what - What the document is.
   * @param why - Why it does not read.
   */
  constructor(what: string, why: string) {
    super(`${what}: not readable as expected (${why})`);
    this.name = 'ReadRefusal';
    this.what = what;
    this.why = why;
  }
}

/**
 * Parses JSON text, refusing what does not parse by name, never quoting it.
 *
 * @param text - The text.
 * @param what - What the document is.
 * @returns The parsed value.
 * @throws {ReadRefusal} When it is not JSON.
 */
function json_parse(text: string, what: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // The parser's own words quote what it could not parse, which may be a secret.
    throw new ReadRefusal(what, 'not JSON');
  }
}

/**
 * The first issue of a schema's refusal, as a path and a message, with no value in it.
 *
 * @param error - The refusal.
 * @returns `rows.0.action: Invalid option …`.
 * @example
 * issue_say(z.object({ a: z.string() }).safeParse({ a: 1 }).error!); // 'a: Invalid input: expected string, received number'
 */
export function issue_say(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) return 'malformed';
  return issue.path.length === 0 ? issue.message : `${issue.path.join('.')}: ${issue.message}`;
}

/**
 * Reads a JSON document by its schema.
 *
 * @param text - The document's text.
 * @param schema - What it must read as (the fields read; the rest kept by a loose schema).
 * @param what - What the document is, for the refusal.
 * @returns What it read as.
 * @throws {ReadRefusal} When it does not parse or does not read.
 *
 * @example
 * ```ts
 * const answer = json_read(text, tokenAnswerSchema, 'Red Hat token');
 * ```
 */
export function json_read<T>(text: string, schema: z.ZodType<T>, what: string): T {
  const read = schema.safeParse(json_parse(text, what));
  if (!read.success) throw new ReadRefusal(what, issue_say(read.error));
  return read.data;
}

/**
 * Reads a JSON list row by row: a malformed row is left out and named, the
 * rest kept. Text that is no JSON list is refused by name.
 *
 * @param text - The document's text.
 * @param schema - One row's shape.
 * @param what - What the document is, for the refusal.
 * @returns The rows kept, and those left out by position.
 * @throws {ReadRefusal} When it does not parse, or is no list.
 *
 * @example
 * ```ts
 * const hosts = jsonRows_read(text, hostSchema, 'GET /infra-envs/x/hosts').kept;
 * ```
 */
export function jsonRows_read<T>(text: string, schema: z.ZodType<T>, what: string): ElementsRead<T> {
  const data: unknown = json_parse(text, what);
  if (!Array.isArray(data)) throw new ReadRefusal(what, 'not a list');
  return elements_read(data, schema);
}
