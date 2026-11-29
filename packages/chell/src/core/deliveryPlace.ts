/**
 * @file Where a delivered file is written on this machine, decided once.
 *
 * A delivery names a destination (the operator's word) and a suggested name (the engine's). The place is resolved
 * here, on this machine: a destination naming an existing folder receives the file under its name, placed inside it
 * or refused (`wireName_place`); any other destination is the file itself. A remote engine reserves that place
 * before it fetches the bytes, so two deliveries cannot write one file, and the writer writes that same place.
 *
 * Key components:
 * - deliveryPlace_resolve: the place, or a refusal.
 * - PlacedDelivery: a delivery carrying the place reserved for it.
 *
 * Typical usage:
 * ```ts
 * const place: string = deliveryPlace_resolve(request.destination, request.filename);
 * ```
 *
 * Dependencies: brasa's `wireName_place`.
 *
 * @module
 */

import { existsSync, statSync } from 'node:fs';
import * as path from 'node:path';

import { operatorFile_place, operatorFolder_place, placed_child, type PlacedPath, type Placing } from '@fnndsc/fond';
import type { FileDeliverRequest } from '@fnndsc/menu';

/**
 * A delivery with the place this machine reserved for it: set by this chell, never by the engine.
 *
 * @example
 * ```ts
 * const placed: PlacedDelivery = { ...request, place: '/home/me/out/scan.dcm' };
 * ```
 */
export interface PlacedDelivery extends FileDeliverRequest {
  /** The absolute path reserved for the file, as shown. */
  place?: string;
  /** Its place, as fond made it: what the writer is given. */
  placed?: PlacedPath;
}

/**
 * Resolves where a delivered file should be written.
 *
 * A destination naming an existing directory receives the file under its
 * suggested name; anything else is taken as the filename itself. With no
 * destination the file lands in the working directory.
 *
 * The destination is the operator's own word and is taken as written. The
 * suggested name is not: it comes from the engine, which may be across a
 * wire, out of a listing a store made. It is placed inside the folder it
 * belongs in or refused (`wireName_place`): never absolute, never climbing
 * out with `..`, never through a link that leads elsewhere.
 *
 * @param destination - Where the operator asked for it, if they said.
 * @param filename - The suggested name.
 * @returns An absolute path to write.
 * @throws {Error} When the suggested name has no place inside the folder.
 *
 * @example
 * ```ts
 * deliveryPlace_resolve('./out', 'a/1.dcm'); // '/home/me/out/a/1.dcm' when ./out is a folder
 * ```
 */
export function deliveryPlace_resolve(destination: string | undefined, filename: string): string {
  return deliveryPlacement_resolve(destination, filename).place;
}

/**
 * Where a delivered file goes here, and the folder it was placed in by its name (null: the destination is the file).
 *
 * @example
 * ```ts
 * const placement: DeliveryPlacement = deliveryPlacement_resolve('./out', 'a.txt');
 * ```
 */
export interface DeliveryPlacement {
  /** The absolute path the file is written to. */
  place: string;
  /** The folder the file's name was placed inside, or null when the destination named the file itself. */
  folder: string | null;
  /** The place, as fond made it. */
  placed: PlacedPath;
}

/**
 * Resolves where a delivered file goes here, and how: inside a folder by its name, or as the file the destination
 * names. See `deliveryPlace_resolve`.
 *
 * @param destination - The destination the session named, or none (the working directory).
 * @param filename - The file's name inside the source.
 * @returns The place, and the folder it was placed in.
 * @throws {Error} When the name has no place inside its folder.
 *
 * @example
 * ```ts
 * deliveryPlacement_resolve('./out', 'a.txt'); // { place: '/home/me/out/a.txt', folder: '/home/me/out' }
 * ```
 */
export function deliveryPlacement_resolve(destination: string | undefined, filename: string): DeliveryPlacement {
  const given: boolean = destination !== undefined && destination.length > 0;
  const resolved: string = given ? path.resolve(destination as string) : process.cwd();
  // The destination is the operator's (or what they authorized): a folder it names is the root the delivered name
  // is placed under; anything else is the file itself, its folder (made when missing) the root.
  if (given && !(existsSync(resolved) && statSync(resolved).isDirectory())) {
    return { place: resolved, folder: null, placed: placing_take(operatorFile_place(resolved)) };
  }
  const folder: PlacedPath = placing_take(operatorFolder_place(resolved, false));
  const placed: PlacedPath = placing_take(placed_child(folder, filename));
  return { place: placed.place, folder: resolved, placed };
}

/**
 * The token of a placing, or its refusal thrown.
 *
 * @param placing - The placing.
 * @returns The token.
 * @throws {Error} With the refusal.
 */
function placing_take(placing: Placing): PlacedPath {
  if (!placing.ok) throw new Error(placing.reason.startsWith('refused') ? `${placing.reason}; nothing was written` : `refused: the name ${placing.reason}; nothing was written`);
  return placing.placed;
}
