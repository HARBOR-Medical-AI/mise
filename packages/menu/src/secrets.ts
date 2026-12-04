/**
 * @file The options whose value is a secret: one list every surface reads.
 *
 * brasa marks its declarations `secret: true` and a test pins them to this
 * list; chell's history redacts by it; `scripts/argv-secrets.mjs` reads the
 * literal below from this file, so it is kept a plain list of strings.
 *
 * Key components:
 * - SECRET_LONG_OPTIONS, PASSWORD_VERBS: the lists.
 * - secretOptions_list: the secret options one command takes.
 *
 * Typical usage:
 * ```ts
 * if (secretOptions_list(verb).includes(word)) redact(next);
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/** The long options whose value is a secret, on any command. */
export const SECRET_LONG_OPTIONS: ReadonlyArray<string> = ['--password', '--adminPassword', '--token', '--auth-token'];

/** The commands on which `-p` is the password, and a bare `user:password@host` an identity. */
export const PASSWORD_VERBS: ReadonlyArray<string> = ['connect', 'chell', 'calypso', 'auth'];

/**
 * The options whose next word, or whose `=` value, is a secret on a command.
 *
 * @param verb - The command's verb, its last path segment.
 * @returns The secret options that command takes.
 *
 * @example
 * ```typescript
 * secretOptions_list('auth'); // ['--password', '--adminPassword', '--token', '--auth-token', '-p']
 * ```
 */
export function secretOptions_list(verb: string): ReadonlyArray<string> {
  return PASSWORD_VERBS.includes(verb) ? [...SECRET_LONG_OPTIONS, '-p'] : SECRET_LONG_OPTIONS;
}
