/**
 * @file The answers a surface reads back from the engine's common lines, by
 * shape: a listing, a feed's access and tags, a run scheduled, a plugin
 * instance row, a game's end and a chime. Each schema names only the fields
 * a surface reads and keeps the rest; a reader of a list reads element by
 * element, so one malformed block or row is left out and named while the
 * rest are kept.
 *
 * Key components:
 * - fsListings_read: the blocks of an `fs.listing` model, each item read by shape.
 * - elements_read: any list, element by element, with what was left out.
 * - fsAclBlockSchema, fsXattrBlockSchema, runScheduledSchema, pluginInstanceRowSchema, gamesTrekSchema, gamesChimeSchema, gamesShowSchema: the shapes.
 *
 * Typical usage:
 * ```ts
 * const read: FsListingsRead = fsListings_read(envelope.model.data);
 * for (const block of read.blocks) draw(block.path, block.items);
 * ```
 *
 * Dependencies: zod.
 *
 * @module
 */
import { z } from 'zod';

/** The model kinds these answers carry. */
export const ANSWER_MODEL_KINDS = {
  fsListing: 'fs.listing',
  fsAcl: 'fs.acl',
  fsXattr: 'fs.xattr',
  runScheduled: 'run.scheduled',
  pipelineScheduled: 'pipeline.scheduled',
  pluginInstanceList: 'plugininstance.list',
  gamesTrek: 'games.trek',
  gamesChime: 'games.chime',
  gamesShow: 'games.show',
} as const;

/**
 * One listed entry as a surface reads it: its name and kind, anything else
 * the engine carries kept (`listingItemSchema` holds the whole of what `ls`
 * makes; a mount may list less).
 */
export const listedItemSchema = z.looseObject({
  name: z.string(),
  type: z.string(),
  status: z.string().optional(),
  title: z.string().optional(),
});

/** One listed entry as a surface reads it. */
export type ListedItem = z.infer<typeof listedItemSchema>;

/** One block of an `fs.listing` model: the folder listed, and its entries, each read on its own. */
const listingBlockSchema = z.looseObject({
  path: z.string(),
  items: z.array(z.unknown()),
  fresh: z.boolean().optional(),
  unread: z.string().optional(),
});

/**
 * One folder an `ls` listed, its readable entries.
 *
 * @example
 * ```ts
 * const block: ListedBlock = { path: '/scripts', items: [{ name: 'mine', type: 'dir' }] };
 * ```
 */
export interface ListedBlock {
  /** The folder listed. */
  readonly path: string;
  /** Its entries that read by shape. */
  readonly items: ReadonlyArray<ListedItem>;
  /** Whether it was read afresh rather than from the cache, when the listing says. */
  readonly fresh?: boolean;
  /** What of the folder could not be read (a page refused), when a partial read kept the rest. */
  readonly unread?: string;
  /** Its entries left out for not reading, as `#<n>: why`; absent when none was. */
  readonly skipped?: ReadonlyArray<string>;
}

/**
 * What reading a list left: the elements that read, and what was left out, by position.
 *
 * @example
 * ```ts
 * const read: ElementsRead<{ feedId: number }> = { kept: [{ feedId: 3 }], skipped: ['#2: Invalid input'] };
 * ```
 */
export interface ElementsRead<T> {
  /** The elements that read, in order. */
  readonly kept: ReadonlyArray<T>;
  /** The elements left out, as `#<position>: <why>` from one. */
  readonly skipped: ReadonlyArray<string>;
}

/**
 * Reads a list element by element: what reads is kept, what does not is left
 * out and named. Data that is no list reads as none, said once.
 *
 * @param data - The list, as it arrived.
 * @param schema - One element's shape.
 * @returns The elements kept and those left out.
 *
 * @example
 * ```ts
 * elements_read([{ feedId: 3 }, 'x'], runScheduledSchema).skipped; // ['#2: …']
 * ```
 */
export function elements_read<T>(data: unknown, schema: z.ZodType<T>): ElementsRead<T> {
  if (!Array.isArray(data)) return { kept: [], skipped: ['not a list'] };
  const kept: T[] = [];
  const skipped: string[] = [];
  data.forEach((one: unknown, index: number): void => {
    const read = schema.safeParse(one);
    if (read.success) kept.push(read.data);
    else skipped.push(`#${String(index + 1)}: ${read.error.issues[0]?.message ?? 'malformed'}`);
  });
  return { kept, skipped };
}

/**
 * What an `fs.listing` model read to.
 *
 * @example
 * ```ts
 * const read: FsListingsRead = fsListings_read(envelope.model.data);
 * ```
 */
export interface FsListingsRead {
  /** The folders listed, each with the entries that read. */
  readonly blocks: ReadonlyArray<ListedBlock>;
  /** What was left out: a block as `#<n>`, an entry as `<path>#<n>`. */
  readonly skipped: ReadonlyArray<string>;
}

/**
 * Reads an `fs.listing` model block by block and entry by entry: a malformed
 * block or entry is left out and named, every other one kept.
 *
 * @param data - The model's data.
 * @returns The blocks and what was left out.
 *
 * @example
 * ```ts
 * fsListings_read([{ path: '/a', items: [{ name: 'x', type: 'dir' }, { name: 3 }] }]).skipped; // ['/a#2: …']
 * ```
 */
export function fsListings_read(data: unknown): FsListingsRead {
  const blocks = elements_read(data, listingBlockSchema);
  const skipped: string[] = blocks.skipped.slice();
  const read: ListedBlock[] = blocks.kept.map((block): ListedBlock => {
    const items = elements_read(block.items, listedItemSchema);
    // One by one, never spread into a call: a listing of many malformed entries would overflow the call's arguments.
    for (const why of items.skipped) skipped.push(`${block.path}${why}`);
    return {
      path: block.path,
      items: items.kept,
      ...(block.fresh === undefined ? {} : { fresh: block.fresh }),
      ...(block.unread === undefined ? {} : { unread: block.unread }),
      ...(items.skipped.length === 0 ? {} : { skipped: items.skipped }),
    };
  });
  return { blocks: read, skipped };
}

/** One block of `getfacl`'s model: who holds a feed besides its owner, each part always said (a block missing one is unread, never nobody). */
export const fsAclBlockSchema = z.looseObject({
  usernames: z.array(z.string()),
  groups: z.array(z.string()),
  public: z.boolean(),
});

/** One block of `getfattr`'s model: the tags a feed wears. */
export const fsXattrBlockSchema = z.looseObject({
  tags: z.array(z.string()),
});

/** What `run.scheduled` and `pipeline.scheduled` say of where the work landed. */
export const runScheduledSchema = z.looseObject({
  feedId: z.number(),
});

/** One row of `plugininstance list`, as a surface reads it. */
export const pluginInstanceRowSchema = z.looseObject({
  pluginName: z.string(),
  pluginVersion: z.string(),
  owner: z.string().optional(),
});

/** How a trek game ended. */
export const gamesTrekSchema = z.looseObject({
  exit: z.number(),
});

/** A chime that rang. */
export const gamesChimeSchema = z.looseObject({
  text: z.string(),
});

/** A showpiece to play: its program, and `pane` true to play it in the GAMES pane. */
export const gamesShowSchema = z.looseObject({
  program: z.string(),
  pane: z.boolean().optional(),
});

/** A showpiece as a surface reads it. */
export type GamesShow = z.infer<typeof gamesShowSchema>;
