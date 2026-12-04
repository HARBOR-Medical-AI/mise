/**
 * @file Where a delivered file is written on this machine, decided once.
 *
 * A delivery names a destination (the operator's word) and a suggested name (the engine's). The place is resolved
 * here, on this machine: a destination naming an existing folder receives the file under its name, placed inside it
 * or refused (`wireName_place`); any other destination is the file itself. A remote engine reserves that place
 * before it fetches the bytes, so two deliveries cannot write one file, and the writer writes that same place.
 *
 * Key components:
 * - deliveryPlacement_resolve: the place and its folder, or a refusal.
 * - PlacedDelivery: a delivery carrying the place reserved for it.
 *
 * Typical usage:
 * ```ts
 * const { place } = deliveryPlacement_resolve(request.destination, request.filename);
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
 * names. The destination is the operator's own word and is taken as written; the suggested name, which comes from
 * the engine, is placed inside the folder it belongs in or refused (`wireName_place`).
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
