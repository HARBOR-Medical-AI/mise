/**
 * @file Shared token-preserving parsing for executable options.
 *
 * Plugin execution, PACS attachment, and pipeline bindings use this module so
 * quoted values and scalar coercion remain identical across command surfaces.
 *
 * @module
 */

/** Parsed executable option names and their scalar values. */
export type ExecutableArguments = Record<string, string | boolean | number>;

/**
 * Reads one value as CUBE reads a scalar: `true` and `false`, a number, or
 * the text as typed.
 *
 * @param value - The word.
 * @returns The value.
 *
 * @example
 * ```ts
 * argumentValue_coerce('0.5'); // 0.5
 * ```
 */
export function argumentValue_coerce(value: string): string | boolean | number {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value.trim() !== '') {
    const numeric: number = Number(value);
    if (!Number.isNaN(numeric)) return numeric;
  }
  return value;
}

/**
 * Extracts the stripped option string from a prefixed flag or bare assignment token.
 *
 * @param token - A single argument token.
 * @returns The option body with leading dashes removed.
 * @throws {Error} When the token is neither a prefixed option nor a `key=value` assignment.
 */
function optionBody_extract(token: string): string {
  const prefixed: boolean = token.startsWith('-') && token !== '-';
  const bareAssignment: boolean = !prefixed && token.indexOf('=') > 0;
  if (!prefixed && !bareAssignment) throw new Error(`Unexpected value without an option: ${token}`);
  return prefixed ? token.replace(/^-+/, '') : token;
}

/**
 * Checks whether the token following a flag is its value rather than another flag.
 *
 * @param next - The next token, if any.
 * @returns True when `next` should be consumed as the option's value.
 */
function optionValue_follows(next: string | undefined): next is string {
  return next !== undefined && (!next.startsWith('-') || /^-\d/.test(next));
}

/**
 * Parse already-tokenized options and context assignments.
 *
 * @param tokens - `--name value`, `--name=value`, or bare `name=value` tokens.
 * @returns Dictionary containing scalar-coerced option values.
 * @throws {Error} When a token is not an option or assignment.
 */
export function executableArguments_parse(tokens: readonly string[]): ExecutableArguments {
  const result: ExecutableArguments = {};
  for (let index: number = 0; index < tokens.length; index++) {
    const token: string = tokens[index];
    const option: string = optionBody_extract(token);
    const equalsIndex: number = option.indexOf('=');
    if (equalsIndex >= 0) {
      const name: string = option.slice(0, equalsIndex);
      if (!name) throw new Error(`Invalid option: ${token}`);
      result[name] = argumentValue_coerce(option.slice(equalsIndex + 1));
      continue;
    }
    if (!option) throw new Error(`Invalid option: ${token}`);
    const next: string | undefined = tokens[index + 1];
    if (optionValue_follows(next)) {
      result[option] = argumentValue_coerce(next);
      index++;
    } else {
      result[option] = true;
    }
  }
  return result;
}
