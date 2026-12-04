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
 * Resolves the base directory for a relative ChRIS path from `optionPath` or the active context.
 *
 * @param optionPath - Explicit `--path` option value, if any.
 * @returns The resolved leading-slash base directory.
 */
async function relativeBaseDir_resolve(optionPath: string | undefined): Promise<string> {
  const rawBase: string = optionPath ? optionPath : ((await chrisContext.current_get(Context.ChRISfolder)) || "/");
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
  options: { path?: string; name?: string }
): Promise<string> {
  if (fileIdentifier && fileIdentifier.startsWith('/')) {
    const logicalPath: string = fileIdentifier.replace(/\/\//g, '/');
    return physicalPath_resolveOrFallback(logicalPath, `Failed to resolve logical path '${logicalPath}' to physical location`);
  }

  const baseDir: string = await relativeBaseDir_resolve(options.path);
  const pathFragment: string | undefined = options.name || fileIdentifier;
  if (!pathFragment) {
    const logicalPath: string = baseDir.replace(/\/\//g, '/');
    return physicalPath_resolveOrFallback(logicalPath, 'Failed to resolve current directory to physical location');
  }

  const logicalPath: string = path.posix.join(baseDir, pathFragment).replace(/\/\/\//g, '/');
  return physicalPath_resolveOrFallback(logicalPath, `Failed to resolve logical path '${logicalPath}' to physical location`);
}

