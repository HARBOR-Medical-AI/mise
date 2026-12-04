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
      const rawKey: string = arg.substring(2);
      const separator: number = rawKey.indexOf('=');
      const key: string = separator === -1 ? rawKey : rawKey.slice(0, separator);
      if (separator !== -1) {
        result[key] = rawKey.slice(separator + 1);
      } else if (!booleanLongOptions.has(key) && args[i + 1] !== undefined && !args[i + 1].startsWith('-')) {
        // An empty word is a value (`--flag ''`), never a missing one.
        result[key] = args[i + 1];
        i++;
      } else {
        result[key] = true;
      }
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
