/**
 * @file What a writer says when it published a file but could not confirm it: a distinct outcome a caller must
 * never retry, since a second write would publish twice.
 *
 * Key components:
 * - UnconfirmedPublication: the error.
 * - publication_isUnconfirmed: whether an error is one (by its class, never by a code another error carries).
 *
 * Typical usage:
 * ```ts
 * if (publication_isUnconfirmed(error)) summary.failedCount++; // not retried
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/** The code of the error a writer throws when it published a file but could not confirm it: never to be retried. */
export const PUBLICATION_UNCONFIRMED: string = 'PUBLICATION_UNCONFIRMED';

/**
 * A file published but not confirmed: never to be written again by the caller.
 *
 * @example
 * ```ts
 * if (error instanceof UnconfirmedPublication) summary.failedCount++; // not retried
 * ```
 */
export class UnconfirmedPublication extends Error {
  /** Its code, for callers in other packages. */
  public readonly code: string = PUBLICATION_UNCONFIRMED;
}

/**
 * Whether an error is a writer's publication that could not be confirmed (written, so never to be written again).
 *
 * @param error - The error.
 * @returns True when it is.
 *
 * @example
 * ```ts
 * if (publication_isUnconfirmed(error)) return { unconfirmed: String(error) };
 * ```
 */
export function publication_isUnconfirmed(error: unknown): boolean {
  // By its class, not its code: an error from elsewhere that carries the code is an ordinary failure, retried.
  return error instanceof UnconfirmedPublication;
}
