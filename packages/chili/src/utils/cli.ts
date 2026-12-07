/**
 * @file CLI option helpers: parsing, param conversion, and ChRIS path resolution.
 *
 * @module
 */

import { ListOptions, chrisContext, Context, errorStack, Result, Ok, Err } from "@fnndsc/cumin";
import { keyPairParams_apply } from "@fnndsc/cumin";
import path from "path"; // Node.js path module for joining paths
import { logicalPath_resolve } from "@fnndsc/salsa";

/**
 * Common CLI option flags shared across chili commands.
 */
export interface CLIoptions {
  page?: string;
  fields?: string;
  search?: string;
  params?: string;
  content?: string; // New option for file create
  fromFile?: string; // New option for file create
  path?: string; // New option for explicit base path
  name?: string; // New option for explicit filename
  all?: boolean; // New option for listing all items
  user?: string; // Filter resources by owner username
  table?: boolean; // Added option for table format
  csv?: boolean; // Added option for CSV format
  sort?: string; // Sort field name
  reverse?: boolean; // Reverse sort order
  [key: string]: unknown; // Allow dynamic CLI options from commander
}

/**
 * Converts CLI options into ChRIS list query parameters.
 *
 * @param options - The CLI options.
 * @param keyPairField - Field treated as the search key-pair.
 * @returns ListOptions suitable for a ChRIS list query.
 */
export function options_convertToParams(
  options: CLIoptions,
  keyPairField: keyof CLIoptions = "search"
): ListOptions {
  const baseParams: ListOptions = {
    limit: options.limit ? Number(options.limit) : (options.page ? parseInt(options.page, 10) : 20),
    offset: options.offset ? Number(options.offset) : 0,
    fields: options.fields,
  };

  const keyPairValue: unknown = options[keyPairField];

  if (typeof keyPairValue === "string") {
    return keyPairParams_apply(baseParams, keyPairValue);
  }

  return baseParams;
}

/**
 * Ensures `rawBase` starts with a leading `/`.
 *
 * @param rawBase - Candidate base directory path.
 * @returns The leading-slash directory path.
 */
function leadingSlash_ensure(rawBase: string): string {
  return rawBase.startsWith('/') ? rawBase : `/${rawBase}`;
}

/**
 * Resolves `logicalPath` to its physical location, pushing `errorMessage` and falling back to `logicalPath` on failure.
 *
 * @param logicalPath - Logical ChRIS path.
 * @param errorMessage - Error message pushed onto `errorStack` when resolution fails.
 * @returns The resolved physical path or `logicalPath` fallback.
 */
async function physicalPath_resolveOrFallback(logicalPath: string, errorMessage: string): Promise<string> {
  const physicalResult: Result<string> = await logicalPath_resolve(logicalPath);
  if (!physicalResult.ok) {
    errorStack.stack_push('error', errorMessage);
    return logicalPath;
  }
  return physicalResult.value;
}

/**
 * Options for resolving a ChRIS filesystem path.
 *
 * @example
 * ```ts
 * const opts: PathResolveOptions = { entry: true };
 * ```
 */
export interface PathResolveOptions {
  /** Explicit base directory. */
  path?: string;
  /** Explicit filename. */
  name?: string;
  /** Resolve the parent directory only, keeping the final entry unfollowed. */
  entry?: boolean;
}

/**
 * Resolves the parent of `fileIdentifier` and joins its basename without following the entry link.
 *
 * @param fileIdentifier - Target path or name.
 * @param options - Path resolution options.
 * @returns The resolved entry path.
 *
 * @example
 * ```ts
 * const p = await entryPath_resolve('link', { entry: true });
 * ```
 */
async function entryPath_resolve(fileIdentifier: string, options: PathResolveOptions): Promise<string> {
  const rawBase: string = options.path ? options.path : ((await chrisContext.current_get(Context.ChRISfolder)) || '/');
  const baseDir: string = leadingSlash_ensure(rawBase);
  const fullLogical: string = (fileIdentifier.startsWith('/') ? fileIdentifier : path.posix.join(baseDir, options.name || fileIdentifier)).replace(/\/+/g, '/');
  const trimmed: string = fullLogical.length > 1 && fullLogical.endsWith('/') ? fullLogical.slice(0, -1) : fullLogical;
  if (trimmed === '/') return '/';
  const parentLogical: string = path.posix.dirname(trimmed);
  const parentPhysical: string = await physicalPath_resolveOrFallback(parentLogical, `Failed to resolve logical path '${parentLogical}' to physical location`);
  return path.posix.join(parentPhysical, path.posix.basename(trimmed));
}

/**
 * Resolves a ChRIS filesystem path based on various inputs.
 *
 * This function builds the logical path from inputs, then converts it to
 * the physical path where data actually resides (resolving any links).
 *
 * @param fileIdentifier - The primary argument, which can be a filename or a path fragment (relative or absolute).
 * @param options - CLI options including optional `path` (base directory) and `name` (explicit filename).
 * @returns The fully resolved absolute ChRIS physical path.
 */
export async function path_resolveChrisFs(
  fileIdentifier: string | undefined,
  options: PathResolveOptions
): Promise<string> {
  if (options.entry === true && fileIdentifier) {
    return entryPath_resolve(fileIdentifier, options);
  }
  if (fileIdentifier && fileIdentifier.startsWith('/')) {
    const logicalPath: string = fileIdentifier.replace(/\/\//g, '/');
    return physicalPath_resolveOrFallback(logicalPath, `Failed to resolve logical path '${logicalPath}' to physical location`);
  }

  const rawBase: string = options.path ? options.path : ((await chrisContext.current_get(Context.ChRISfolder)) || '/');
  const baseDir: string = leadingSlash_ensure(rawBase);
  const pathFragment: string | undefined = options.name || fileIdentifier;
  if (!pathFragment) {
    const logicalPath: string = baseDir.replace(/\/\//g, '/');
    return physicalPath_resolveOrFallback(logicalPath, 'Failed to resolve current directory to physical location');
  }

  const logicalPath: string = path.posix.join(baseDir, pathFragment).replace(/\/\/\//g, '/');
  return physicalPath_resolveOrFallback(logicalPath, `Failed to resolve logical path '${logicalPath}' to physical location`);
}

