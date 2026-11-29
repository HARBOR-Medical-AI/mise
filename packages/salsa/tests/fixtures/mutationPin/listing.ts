/**
 * @file The pin's fixture: a forgiving listing and a whole one, by the names the pin knows.
 *
 * @module
 */

/** A listing made for showing: forbidden to a mutation. */
export async function files_listAll(folder: string): Promise<string[]> {
  return [folder];
}

/** The whole listing: allowed. */
export async function files_listWhole(folder: string): Promise<string[]> {
  return [folder];
}
