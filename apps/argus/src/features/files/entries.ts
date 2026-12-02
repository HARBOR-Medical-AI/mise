/**
 * @file What the files pane is drawn from: a listing's entries and rows, their glyphs and kinds, the actions a row
 * sends, what a preview reads and how much, a pipeline's glimpse, and the formats its cells say sizes and paths in.
 *
 * Key components:
 * - `FsListingEntry`, `FileRow`, `FileAction`: an entry, its row, what pressing it does.
 * - `PreviewProvider`, `GlimpseNode`: what a preview reads through.
 * - `TYPE_GLYPHS`, `actionKind_derive`, `executableVersion_parse`, `extension_isImage`: what a row is.
 * - `path_join`, `size_format`: how a cell says a path and a size.
 *
 * Typical usage:
 * ```ts
 * const kind: FileAction['kind'] = actionKind_derive(entry);
 * ```
 *
 * Dependencies: the DOM, the session's listing model.
 *
 * @module
 */
import { rankedLayout_compute, type RankedLayout } from '@fnndsc/orrery/layout';

/**
 * One entry of a directory listing, as the `fs.listing` payload carries it.
 *
 * @property name - The display name of the entry.
 * @property type - The entry kind within the ChRIS VFS/CFS namespace.
 * @property size - Size in bytes.
 * @property owner - Username of the owner.
 * @property date - Creation date (ISO string).
 */
/**
 * The version an executable's name carries (`pl-dcm2niix-v2.1.1` → `2.1.1`),
 * or empty when it carries none.
 *
 * @param name - The executable's name as `/bin` lists it.
 * @returns The version.
 *
 * @example
 * ```ts
 * cell: (row: FileRow): string => (row.updir ? '' : executableVersion_parse(row.entry.name)),
 * ```
 */
export function executableVersion_parse(name: string): string {
  return /-v(\d+(?:\.\d+)*)$/.exec(name)?.[1] ?? '';
}

export interface FsListingEntry {
  name: string;
  type: 'dir' | 'file' | 'link' | 'plugin' | 'pipeline' | 'vfs' | 'job';
  size: number;
  owner: string;
  date: string;
  /** Where a link points, when the listing knows. */
  target?: string;
}

/**
 * One listed directory: its path and its entries.
 *
 * @property path - The listed directory's path.
 * @property items - The directory's entries.
 *
 * @example
 * ```ts
 * return data as FsListing[];
 * ```
 */
export interface FsListing {
  path: string;
  items: FsListingEntry[];
  /** False when the session served this listing stale; a refresh follows on its own. */
  fresh?: boolean;
  /** What the read could not reach, when the rows are not the whole folder; absent for a whole listing. */
  unread?: string;
}

/**
 * One row of the listing: an entry, the full path it sits at, and whether
 * it is a lead row — the way home (`~`) or the way up (`..`).
 *
 * The façade keys rows by a string and renders a row from its traits, so
 * the path a browser entry sits at — which the entry itself does not carry,
 * since a name is listed under a directory — travels on the row. A lead row
 * stands outside the order and keeps its single click; `updir` marks both
 * lead rows, `home` tells the way home from the way up.
 *
 * @example
 * ```ts
 * private readonly listing: Listing<FileRow>;
 * ```
 */
export interface FileRow {
  entry: FsListingEntry;
  path: string;
  updir: boolean;
  home?: boolean;
}

/** The home glyph: the Nerd Font house, the `~` row's capsule. */
export const HOME_GLYPH: string = '\uF015';

/**
 * The console's icons for the entry kinds — the Nerd Font glyphs
 * `packages/chili/config/colors.yml` gives `ls` — so a folder in the
 * browser is the folder the console just printed. A job has no entry of
 * its own there and takes the file's, as the console does. Held equal to
 * the console's table by a unit test.
 */
/** Where the catalogue's entries live. */
export const BIN_PATH: string = '/bin';
/** The RECENT block's key: not a place, a lead over `/bin`'s own rows. */
export const RECENT_PATH: string = '/bin/recent';

export const TYPE_GLYPHS: Readonly<Record<FsListingEntry['type'], string>> = {
  dir: '\uF07C',
  file: '\uF15B',
  link: '\uF0C1',
  plugin: '\uF013',
  pipeline: '\uF013',
  vfs: '\uF0C8',
  job: '\uF15B',
};

/**
 * The console's colour for each entry kind, by chalk name, from the same
 * table (`fileTypes` in colors.yml); the stylesheet reads them as
 * `--console-<name>`. A job is the console's cyan, set in its code rather
 * than its table.
 */
export const TYPE_COLOURS: Readonly<Record<FsListingEntry['type'], 'yellow' | 'white' | 'cyan' | 'green' | 'magenta'>> = {
  dir: 'yellow',
  file: 'white',
  link: 'cyan',
  plugin: 'green',
  pipeline: 'magenta',
  vfs: 'magenta',
  job: 'cyan',
};

/** How a listing is projected: rows on the grid, cards, or cards with previews. */
export type FilesView = 'list' | 'cards' | 'preview';

/** The projection cycle the mode-frame pill walks. */
export const VIEW_CYCLE: ReadonlyArray<FilesView> = ['list', 'cards', 'preview'];

/**
 * A record of a delimited file, as a listing row.
 *
 * @example
 * ```ts
 * const traits: Array<ListingTrait<CsvRow>> = table.caps.map((cap: string, column: number): ListingTrait<CsvRow> => ({
 * ```
 */
export interface CsvRow {
  index: number;
  cells: string[];
}

/**
 * The most records a table view paints.
 *
 * Bounded, and the bar says so when it bites: a table cut without a word
 * is a table the operator reads as complete.
 */
export const CSV_ROW_CAP: number = 5000;

/** Extensions the surface renders as images through the daemon's `/vfs` route. */
export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp']);

/** Extensions whose head reads as a text glimpse. */
export const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  'txt', 'md', 'adoc', 'rst', 'json', 'csv', 'tsv', 'log', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'xml', 'html',
  'py', 'sh', 'ts', 'js', 'mjs', 'r', 'c', 'h', 'cpp', 'java', 'go', 'rs', 'sql', 'tex', 'bib',
]);

/** The card's drawing area, in viewBox units. */
export const GLIMPSE_VIEW_W: number = 160;
export const GLIMPSE_VIEW_H: number = 100;

/** Margin inside the viewBox, so a node's disc is never clipped at an edge. */
export const GLIMPSE_PAD: number = 10;

/** Above this many nodes the discs shrink, or the drawing becomes a smudge. */
export const GLIMPSE_DENSE_NODES: number = 30;

/** The largest text file a preview will read the head of. */
export const PREVIEW_TEXT_MAX_BYTES: number = 256 * 1024;
/**
 * How much of a file a preview card holds.
 *
 * The card shows roughly the first eight lines; the rest is what the wheel
 * reaches. Enough to make scrolling worth the gesture, small enough that a
 * screen of cards is still one cheap read each.
 */
export const PREVIEW_HEAD_BYTES: number = 4000;
/** The largest image a preview will ask the browser to decode. */
export const PREVIEW_IMAGE_MAX_BYTES: number = 12 * 1024 * 1024;
/** Text heads remembered per panel before the cache is emptied. */
export const PREVIEW_CACHE_MAX: number = 400;

/**
 * Reports whether a path's extension names a browser-renderable image.
 *
 * @param filePath - The file path.
 * @returns True for image extensions.
 *
 * @example
 * ```ts
 * const isImage: boolean = extension_isImage(path) && item.size <= PREVIEW_IMAGE_MAX_BYTES;
 * ```
 */
export function extension_isImage(filePath: string): boolean {
  return IMAGE_EXTENSIONS.has(extension_parse(filePath));
}

/**
 * The lower-cased extension of a path, or '' when it has none.
 *
 * @example
 * ```ts
 * return IMAGE_EXTENSIONS.has(extension_parse(filePath));
 * ```
 */
export function extension_parse(filePath: string): string {
  const name: string = filePath.split('/').pop() ?? '';
  const dot: number = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/**
 * Reports whether a text head reads as binary: a NUL, or a run of
 * replacement characters from decoding bytes that were never text.
 *
 * @param head - The decoded head of a file.
 * @returns True when the bytes were not text.
 *
 * @example
 * ```ts
 * if (head.trim() === '' || text_isBinary(head)) { glyph(); return; }
 * ```
 */
export function text_isBinary(head: string): boolean {
  if (head.includes(' ')) return true;
  const bad: number = (head.match(/\uFFFD/g) ?? []).length;
  return bad > 0 && bad / head.length > 0.02;
}

/**
 * What a preview needs from the surface: a URL that serves a file's bytes
 * natively, and a bounded read of a file's head. Both go through the
 * daemon's token-gated `/vfs` route, never the terminal stream.
 *
 * @property imageUrl - Builds the URL serving a path's bytes.
 * @property textHead - Reads at most `maxBytes` of a path, as text.
 *
 * @example
 * ```ts
 * private readonly preview: PreviewProvider | null;
 * ```
 */
export interface PreviewProvider {
  imageUrl: (path: string) => string;
  /** Brings a path's bytes down to the operator's disk, or says why not. */
  download: (path: string) => void;
  textHead: (path: string, maxBytes: number) => Promise<string>;
  /** A pipeline's authored graph, for a glimpse; null when it has none. */
  pipelineGlimpse: (path: string) => Promise<GlimpseNode[] | null>;
}

/**
 * One node of a graph as a glimpse needs it: identity and parents.
 *
 * @property id - The node id.
 * @property parentIds - Its parents in the graph.
 *
 * @example
 * ```ts
 * pipelineGlimpse: (path: string) => Promise<GlimpseNode[] | null>;
 * ```
 */
export interface GlimpseNode {
  id: string;
  parentIds: string[];
}

/** The most nodes a glimpse draws before it says the count instead. */
export const GLIMPSE_NODE_MAX: number = 80;

/**
 * A DOWNLOAD pill for a file view's header: the file on stage, brought
 * down to the operator's disk. Absent when the pane has no provider to
 * build the URL, as a pane under test may not.
 *
 * @param provider - The pane's provider, or null.
 * @param path - The file's path.
 * @returns The pill alone, or nothing when there is nothing to build it from.
 *
 * @example
 * ```ts
 * header.append(title, ...downloadPill_build(this.face.preview, path), ...pills, closePill);
 * ```
 */
export function downloadPill_build(provider: PreviewProvider | null, path: string): HTMLButtonElement[] {
  if (provider === null) return [];
  const pill: HTMLButtonElement = document.createElement('button');
  pill.className = 'files-close-pill files-download-pill';
  pill.textContent = 'DOWNLOAD';
  pill.title = 'save this file to your disk';
  pill.addEventListener('click', (): void => provider.download(path));
  return [pill];
}

/**
 * Draws a graph small: tiers by depth, parents above children, as an SVG
 * that scales to its card. Pure layout, no physics.
 *
 * Every /bin entry is a graph at this size, a plugin included — it is the
 * one-node case, and drawing it here is what stopped a plugin card being a
 * paragraph while a pipeline card was a picture.
 *
 * @param nodes - The graph's nodes.
 * @returns The SVG element.
 *
 * @example
 * ```ts
 * thumb.replaceChildren(graphSvg_build(nodes));
 * ```
 */
export function graphSvg_build(nodes: GlimpseNode[]): SVGSVGElement {
  const svgNs: string = 'http://www.w3.org/2000/svg';
  const svg: SVGSVGElement = document.createElementNS(svgNs, 'svg') as SVGSVGElement;
  svg.setAttribute('viewBox', `0 0 ${GLIMPSE_VIEW_W} ${GLIMPSE_VIEW_H}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  // The same placement the stage uses, drawn small. This card cannot hold a
  // WebGL context — a grid wants ninety of them and a browser grants about
  // a dozen — so it paints SVG, but it must not paint a DIFFERENT graph.
  const layout: RankedLayout = rankedLayout_compute(nodes);
  const spanX: number = Math.max(layout.width, 1);
  const spanY: number = Math.max(layout.tierCount - 1, 1);
  const position: Map<string, { x: number; y: number }> = new Map();
  for (const placement of layout.placements) {
    position.set(placement.id, {
      x: GLIMPSE_PAD + ((placement.x / spanX) * (GLIMPSE_VIEW_W - 2 * GLIMPSE_PAD)),
      y: GLIMPSE_PAD + ((placement.tier / spanY) * (GLIMPSE_VIEW_H - 2 * GLIMPSE_PAD)),
    });
  }

  for (const node of nodes) {
    const to = position.get(node.id);
    if (!to) continue;
    for (const parent of node.parentIds) {
      const from = position.get(parent);
      if (!from) continue;
      const line: SVGLineElement = document.createElementNS(svgNs, 'line') as SVGLineElement;
      line.setAttribute('x1', String(from.x)); line.setAttribute('y1', String(from.y));
      line.setAttribute('x2', String(to.x)); line.setAttribute('y2', String(to.y));
      line.setAttribute('stroke', 'currentColor'); line.setAttribute('stroke-width', '1'); line.setAttribute('opacity', '0.6');
      svg.appendChild(line);
    }
  }
  for (const [, at] of position) {
    const dot: SVGCircleElement = document.createElementNS(svgNs, 'circle') as SVGCircleElement;
    dot.setAttribute('cx', String(at.x)); dot.setAttribute('cy', String(at.y));
    dot.setAttribute('r', nodes.length > GLIMPSE_DENSE_NODES ? '2.2' : '4');
    dot.setAttribute('fill', 'currentColor');
    svg.appendChild(dot);
  }
  return svg;
}

/**
 * An operator gesture on a panel row, for the composer to lower into
 * session commands.
 *
 * @property kind - Whether a directory was entered or a file opened.
 * @property path - The full path of the activated entry.
 *
 * @example
 * ```ts
 * private readonly activate: (action: FileAction) => void;
 * ```
 */
export interface FileAction {
  kind: 'dir' | 'file' | 'plugin' | 'pipeline';
  path: string;
}

/**
 * The kind of activation an entry answers to, or null when it answers to
 * none (a /bin catalogue entry that is not itself navigable).
 *
 * Links navigate: in this VFS a link names a place (a node's `data`
 * pointing into the feed tree), so following it is a directory move — the
 * engine resolves the target. Only plain files are viewable content.
 * 'job' is /proc's directory kind for a plugin instance — navigable, and
 * inside a node's overlay it is the hop target.
 *
 * @param entry - The entry.
 * @returns The action kind, or null.
 *
 * @example
 * ```ts
 * activatable: (row: FileRow): boolean => row.updir || actionKind_derive(row.entry) !== null,
 * ```
 */
export function actionKind_derive(entry: FsListingEntry): FileAction['kind'] | null {
  if (entry.type === 'dir' || entry.type === 'vfs' || entry.type === 'link' || entry.type === 'job') return 'dir';
  if (entry.type === 'file') return 'file';
  if (entry.type === 'plugin' || entry.type === 'pipeline') return entry.type;
  return null;
}


/**
 * Structurally validates an `fs.listing` payload before rendering.
 *
 * The wire model slot is `{ kind, data: unknown }`; this check is the local
 * boundary between that unknown and the panel's typed rendering.
 *
 * @param data - The model payload.
 * @returns The typed listings, or null when the shape does not match.
 *
 * @example
 * ```ts
 * const listings: FsListing[] | null = listings_validate(envelope.model.data);
 * ```
 */
export function listings_validate(data: unknown): FsListing[] | null {
  if (!Array.isArray(data)) {
    return null;
  }
  for (const listing of data) {
    if (typeof listing !== 'object' || listing === null) {
      return null;
    }
    const candidate: { path?: unknown; items?: unknown } = listing as { path?: unknown; items?: unknown };
    if (typeof candidate.path !== 'string' || !Array.isArray(candidate.items)) {
      return null;
    }
  }
  return data as FsListing[];
}

/**
 * Joins a parent path and an entry name with exactly one separator.
 *
 * @param parentPath - The containing directory.
 * @param name - The entry name.
 * @returns The joined path.
 *
 * @example
 * ```ts
 * path: path_join(listing.path, entry.name),
 * ```
 */
export function path_join(parentPath: string, name: string): string {
  return parentPath.endsWith('/') ? `${parentPath}${name}` : `${parentPath}/${name}`;
}

/**
 * Resolves a path's parent directory.
 *
 * @param path - The path whose parent is wanted.
 * @returns The parent path; `/` is its own parent.
 *
 * @example
 * ```ts
 * const parent: string = parentPath_derive(path);
 * ```
 */
export function parentPath_derive(path: string): string {
  const trimmed: string = path.endsWith('/') ? path.slice(0, -1) : path;
  const cut: number = trimmed.lastIndexOf('/');
  return cut <= 0 ? '/' : trimmed.slice(0, cut);
}

/**
 * Formats a byte count for the grid, compactly.
 *
 * @param bytes - The size in bytes.
 * @returns The human form (e.g. `2.4K`, `13M`).
 *
 * @example
 * ```ts
 * cell: (feed: FeedListEntry): string => (feed.sizeBytes === undefined ? '—' : size_format(feed.sizeBytes)),
 * ```
 */
export function size_format(bytes: number): string {
  if (bytes < 1024) {
    return String(bytes);
  }
  const units: string[] = ['K', 'M', 'G', 'T'];
  let value: number = bytes;
  let unitIndex: number = -1;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value = value / 1024;
    unitIndex = unitIndex + 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)}${units[unitIndex]}`;
}
