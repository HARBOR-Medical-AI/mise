/**
 * @file The pin's fixture: a helper display code and a mutation share, which reaches a forgiving listing.
 *
 * @module
 */

import { files_listAll } from './listing.js';

/** The names a folder holds, for showing. */
export async function names_gather(folder: string): Promise<string[]> {
  return files_listAll(folder);
}

/** Shows a folder: display code, where the forgiving listing belongs. */
export async function folder_show(folder: string): Promise<string> {
  return (await names_gather(folder)).join('\n');
}
