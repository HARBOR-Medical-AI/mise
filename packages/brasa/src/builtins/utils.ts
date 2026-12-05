/**
 * @file Builtin Utilities
 * Pure functions for argument parsing and path resolution logic.
 */

/**
 * Structure for parsed command line arguments.
 */
export interface ParsedArgs {
  _: string[];
  [key: string]: string | boolean | string[];
}

/**
 * Parsing policy for command-specific long options.
 *
 * @property booleanLongOptions - Flags that must retain a following operand.
 */
export interface CommandArgsOptions {
  /** Long options which are flags and must never consume a following operand. */
  booleanLongOptions?: readonly string[];
}


/**
 * Parses a `--key` or `--key=value` long option argument into `result`.
 *
 * @param arg - The `--` option token already read at `index`.
 * @param args - Full argument token list.
 * @param index - Index of the `--` option token.
 * @param booleanLongOptions - Set of long option names that take no value.
 * @param result - Mutable parsed arguments object.
 * @returns The updated loop index.
 */
function longOption_process(
  arg: string,
  args: readonly string[],
  index: number,
  booleanLongOptions: ReadonlySet<string>,
  result: ParsedArgs,
): number {
  const rawKey: string = arg.substring(2);
  const separator: number = rawKey.indexOf('=');
  const key: string = separator === -1 ? rawKey : rawKey.slice(0, separator);
  if (separator !== -1) {
    result[key] = rawKey.slice(separator + 1);
    return index;
  }
  if (!booleanLongOptions.has(key) && args[index + 1] !== undefined && !args[index + 1].startsWith('-')) {
    // An empty word is a value (`--flag ''`), never a missing one.
    result[key] = args[index + 1];
    return index + 1;
  }
  result[key] = true;
  return index;
}

/**
 * Parses raw argument strings into a structured object.
 * Supports `--` as an end-of-options marker (everything after is treated as positional args).
 *
 * @param args - Tokenized command arguments.
 * @param options - Command-specific long-option policy.
 * @returns Parsed option values and positional operands.
 */
export function commandArgs_process(args: string[], options: CommandArgsOptions = {}): ParsedArgs {
  const result: ParsedArgs = { _: [] };
  const booleanLongOptions: Set<string> = new Set(options.booleanLongOptions);
  let endOfOptions: boolean = false;

  for (let i = 0; i < args.length; i++) {
    const arg: string = args[i];

    // Check for -- (end of options marker)
    if (arg === '--') {
      endOfOptions = true;
      continue; // Skip the -- itself
    }

    // After --, everything is a positional argument
    if (endOfOptions) {
      (result._ as string[]).push(arg);
      continue;
    }

    if (arg.startsWith('--')) {
      i = longOption_process(arg, args, i, booleanLongOptions, result);
    } else if (arg.startsWith('-') && arg.length > 1) {
      const flags: string[] = arg.substring(1).split('');
      flags.forEach(flag => result[flag] = true);
    } else {
      (result._ as string[]).push(arg);
    }
  }
  return result;
}

/**
 * The identity's home directory in the CUBE filesystem.
 *
 * CUBE roots every user at `/home/<username>`; with no identity there is no
 * home, and the root stands in.
 *
 * @param user - The identity's username, or null when there is none.
 * @returns The home path.
 */
export function homePath_derive(user: string | null | undefined): string {
  return user ? `/home/${user}` : '/';
}

// A path argument as the session means it: `~` and relative paths resolved.
export { path_resolve, storePath_resolve } from '../core/paths.js';

export { error_stripDebugPrefix } from '../core/errorText.js';
