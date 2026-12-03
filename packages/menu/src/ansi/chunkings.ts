/**
 * @file The ways a text can be cut into chunks, for the tests of everything
 * that reads a stream through the escape grammar: a reader's result for any
 * of these cuts must equal its result for the whole text. Strings are cut at
 * UTF-16 boundaries (a surrogate pair may be split, as a string write can
 * split it); bytes at byte boundaries (a UTF-8 character may be split, as a
 * pipe can split it).
 *
 * Key components:
 * - textChunkings_list: cuts of a string.
 * - byteChunkings_list: cuts of a byte buffer.
 * - random_make: the seeded generator the cuts (and property tests) draw from.
 *
 * Typical usage:
 * ```ts
 * for (const chunks of textChunkings_list(text, 7)) expect(counter_feed(chunks)).toEqual(counter_feed([text]));
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/** The longest text cut at every single point in two; longer ones get the random cuts only. */
const SPLIT_EVERYWHERE_MAX: number = 48;

/** How many random cuts each text gets. */
const RANDOM_CUTS: number = 5;

/**
 * A seeded generator of numbers in [0, 1) (mulberry32): the same seed, the same draws.
 *
 * @param seed - The seed.
 * @returns The generator.
 *
 * @example
 * ```ts
 * const random: () => number = random_make(42);
 * random(); // the same number every run
 * ```
 */
export function random_make(seed: number): () => number {
  let state: number = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed: number = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The cut points of a sequence of a given length: every two-way cut when it
 * is short, one unit at a time, and a few random cuts.
 *
 * @param length - The sequence's length.
 * @param seed - The seed for the random cuts.
 * @returns Each cut as its ascending inner cut points.
 */
function cutPoints_list(length: number, seed: number): number[][] {
  const cuts: number[][] = [[]];
  if (length <= SPLIT_EVERYWHERE_MAX) for (let at: number = 1; at < length; at += 1) cuts.push([at]);
  cuts.push(Array.from({ length: Math.max(0, length - 1) }, (_: unknown, index: number): number => index + 1));
  const random_draw: () => number = random_make(seed);
  for (let round: number = 0; round < RANDOM_CUTS; round += 1) {
    const points: Set<number> = new Set();
    for (let at: number = 1; at < length; at += 1) if (random_draw() < 0.2) points.add(at);
    cuts.push([...points].sort((a: number, b: number): number => a - b));
  }
  return cuts;
}

/**
 * A sequence cut at the given points.
 *
 * @param length - Its length.
 * @param points - The inner cut points, ascending.
 * @param slice - Takes one piece.
 * @returns The pieces, in order.
 */
function pieces_cut<Piece>(length: number, points: ReadonlyArray<number>, slice: (from: number, to: number) => Piece): Piece[] {
  const bounds: number[] = [0, ...points, length];
  const pieces: Piece[] = [];
  for (let index: number = 0; index + 1 < bounds.length; index += 1) pieces.push(slice(bounds[index], bounds[index + 1]));
  return pieces;
}

/**
 * The cuts of a string a stream reader's tests feed it, at UTF-16 boundaries.
 *
 * @param text - The text.
 * @param seed - The seed for the random cuts.
 * @returns Each cut as its chunks; the first is the whole text in one chunk.
 *
 * @example
 * ```ts
 * textChunkings_list('ab', 1); // [['ab'], ['a', 'b'], ['a', 'b'], ...]
 * ```
 */
export function textChunkings_list(text: string, seed: number): string[][] {
  return cutPoints_list(text.length, seed).map((points: number[]): string[] => pieces_cut(text.length, points, (from: number, to: number): string => text.slice(from, to)));
}

/**
 * The cuts of a byte buffer a stream reader's tests feed it, at byte boundaries.
 *
 * @param bytes - The bytes.
 * @param seed - The seed for the random cuts.
 * @returns Each cut as its chunks; the first is the whole buffer in one chunk.
 *
 * @example
 * ```ts
 * byteChunkings_list(new TextEncoder().encode('é'), 1); // [[c3 a9], [c3, a9], ...]
 * ```
 */
export function byteChunkings_list(bytes: Uint8Array, seed: number): Uint8Array[][] {
  return cutPoints_list(bytes.length, seed).map((points: number[]): Uint8Array[] => pieces_cut(bytes.length, points, (from: number, to: number): Uint8Array => bytes.subarray(from, to)));
}
