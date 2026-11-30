/**
 * @file The pin's fixture: two mutations, one clean and one that reaches a forgiving listing through a shared helper.
 *
 * @module
 */

import { files_listAll, files_listWhole } from './listing.js';

/** A type with a `list` that reaches the forgiving listing: never called by the clean mutation. */
export class Display {
  /** Lists for showing. */
  async list(folder: string): Promise<string[]> {
    return files_listAll(folder);
  }
}

/** A type whose `list` is whole. */
export class Store {
  /** Lists whole. */
  async list(folder: string): Promise<string[]> {
    return files_listWhole(folder);
  }
}

/** A clean mutation: it calls `list` on a Store, never on a Display. */
export async function folder_write(store: Store, folder: string): Promise<number> {
  return (await store.list(folder)).length;
}

/** A mutation that decides on the shared helper, reached through a dynamic import. */
export async function folder_remove(folder: string): Promise<boolean> {
  const { names_gather } = await import('./shared.js');
  return (await names_gather(folder)).length === 0;
}
