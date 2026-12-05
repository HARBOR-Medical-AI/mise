/**
 * @file A desktop: the stage captured as a script of console lines that
 * reproduces it, and that script replayed. A domain switch captures the
 * outgoing stage as a PANES card; a card pressed replays its actions, each
 * open launched FROM the pane a prior action produced, and lays the
 * recorded tiling over the panes that came back.
 *
 * The host hands in its open verbs as hooks (an image, a directory, a
 * catalogue, a cohort, a graph, a drawer-pill pane); this module keeps the
 * births, the replay place the opens read, and the capture and the replay.
 *
 * Key components:
 * - desktop_wire: the desktop, wired to its host.
 *
 * Typical usage:
 * ```ts
 * const desktop: Desktop = desktop_wire(context, hooks);
 * ```
 *
 * Dependencies: the layout, the pane registry and the dormant cards; the
 * PACS pane, which asks a replayed query as its own.
 */
import type { DesktopAction, DesktopShape, GroupSnapshot } from './dormant.js';
import type { HostContext } from './hostContext.js';
import type { LayoutNode } from './layout.js';
import { pane_isPrimary, paneInstance_dispose, paneInstances_list, type PaneKind, type PanelKinds } from './panes.js';
import { place_derive } from './sides.js';
import type { GatherFeed, GatherSeries } from '../features/gather/panel.js';

/**
 * What PROCESS was pressed on, and where a run lands: a catalogue pane's binding.
 *
 * @example
 * ```ts
 * catalogue_find: (paneId: string): CatalogueBinding | undefined => catalogueBindings.get(paneId),
 * ```
 */
export interface CatalogueBinding {
  input: string;
  feed: number | null;
  node: number | null;
}

/**
 * The split a pane was born with: the pane it split FROM, the orientation, the side, and the drawer binding if a pill made it.
 *
 * @example
 * ```ts
 * public readonly births: Map<string, PaneBirth> = new Map();
 * ```
 */
export interface PaneBirth {
  parent: string;
  dir: 'row' | 'col';
  before: boolean;
  binding?: string;
}

/**
 * The split a replayed open must use: the captured orientation and side.
 *
 * @example
 * ```ts
 * replayPlace_get: (): ReplayPlace | null => desktop.replayPlace_get(),
 * ```
 */
export interface ReplayPlace {
  dir: 'row' | 'col';
  before: boolean;
}

/**
 * The host's open verbs, as a replay drives them.
 *
 * @example
 * ```ts
 * function primaryAction_build(context: DesktopContext, hooks: DesktopHooks, preset: string): PaneAction {
 * ```
 */
export interface DesktopHooks {
  image_open: (fromId: string | null, path: string, options: { force?: boolean }, onOpen?: (id: string) => void) => Promise<string>;
  /** Opens a file in an EDIT pane, the pane first; its id, or null when none could stand. */
  edit_open: (path: string) => string | null;
  dir_open: (folderPath: string) => void;
  process_open: (fromId: string, binding: CatalogueBinding) => void;
  gather_open: (entries: ReadonlyArray<GatherSeries>, host: string) => string | null;
  feed_open: (fromId: string, feedId: number) => void;
  pillPane_spawn: (parentId: string, binding: 'view' | 'fs' | 'empty', dir: 'row' | 'col', before: boolean) => string | null;
  /** The PACS query on stage, for a PACS domain's capture; null when none. */
  pacsQuery_get: () => string | null;
  /** Asks a kept PACS question again as the PACS pane's own, so its answer is drawn there. */
  pacsQuery_replay: (line: string) => void;
  /** A catalogue pane's binding, when the pane is one. */
  catalogue_find: (paneId: string) => CatalogueBinding | undefined;
  /** Every catalogue pane's id. */
  catalogueIds: () => string[];
  /** The PACS rows' verbs re-lit after the stage changed. */
  stage_relight: () => void;
}

/**
 * The desktop verbs a wired host has.
 *
 * @example
 * ```ts
 * desktop: (): Desktop => desktop,
 * ```
 */
export interface Desktop {
  /** Records how a pane was born, for the capture and the replay. */
  birth_record: (childId: string, parent: string, dir: 'row' | 'col', before: boolean, binding?: string) => void;
  /** The split a replayed open must use; null in normal use (the column-after default). */
  replayPlace_get: () => ReplayPlace | null;
  /** Whether a replay is in flight; capture is suppressed during it. */
  replaying: () => boolean;
  /** A strip of the whole stage, as a card's figure. */
  strip_capture: (stageIds: readonly string[]) => string | undefined;
  /** Captures the stage as a desktop card, when it holds content. */
  capture: () => void;
  /** Disposes split-born instances the tree no longer holds. */
  orphans_dispose: () => void;
  /** Enters a gutter domain: capture, preset, sweep. */
  domain_enter: (preset: string) => void;
  /** Brings a dormant group back onto the stage. */
  restore: (id: string) => Promise<void>;
}

/** The members a card badges, by the action that opened each. */
const MEMBER_OF: Readonly<Record<string, string>> = { image: 'viewer', view: 'viewer', dir: 'files', fs: 'files', tags: 'tags', empty: 'pane', domain: 'dag', catalogue: 'catalogue', graph: 'dag', gather: 'gather', edit: 'editor' };

/** The width of a card's strip, in pixels. */
const STRIP_WIDTH_PX: number = 240;

/** What the desktop reaches of the host. */
type DesktopContext = Pick<HostContext, 'layout' | 'panels' | 'paneInstance_get' | 'dormant' | 'terminal'>;

/** One pane's action for a capture: the action and, when the pane names the card, its anchor and label. */
interface PaneAction {
  /** The action. */
  action: DesktopAction;
  /** The viewer path that keys the card. */
  anchor?: string;
  /** What names the card. */
  label?: string;
}

/** The split a pane was born with, as a captured action records it. */
type BornPlace = Required<Pick<DesktopAction, 'dir' | 'side'>>;

/** How the stage came to be: each pane's birth, and the replay in flight. */
class DesktopTrail {
  /**
   * Makes the trail over the pane registry's lookup, taken once when the desktop is wired.
   *
   * @param paneLookup - The pane registry's lookup, called on its own.
   */
  constructor(public readonly paneLookup: HostContext['paneInstance_get']) {}

  /** How each split-born pane was born. */
  public readonly births: Map<string, PaneBirth> = new Map();
  /** Whether a replay is in flight; capture is suppressed during it. */
  public replaying: boolean = false;
  /** The split a replayed open must use; null in normal use. */
  public replayPlace: ReplayPlace | null = null;

  /**
   * Records how a pane was born, for the capture and the replay.
   *
   * @param childId - The pane.
   * @param parent - The pane it split from.
   * @param dir - The split's orientation.
   * @param before - Whether it opened before its parent.
   * @param binding - The drawer binding it was born with.
   *
   * @example
   * ```ts
   * trail.birth_record('pane-2', 'files', 'col', false);
   * ```
   */
  public birth_record(childId: string, parent: string, dir: 'row' | 'col', before: boolean, binding?: string): void {
    this.births.set(childId, { parent, dir, before, ...(binding !== undefined ? { binding } : {}) });
  }
}

/**
 * A pane's kind, from the registry.
 *
 * @param trail - The registry's lookup, taken when the desktop was wired.
 * @param id - The pane.
 * @returns Its kind, or null.
 */
function paneKind_read(trail: DesktopTrail, id: string): PaneKind | null {
  const paneInstance_get: DesktopTrail['paneLookup'] = trail.paneLookup;
  return paneInstance_get(id)?.kind ?? null;
}

/**
 * A glyph standing in for a pane whose surface is not a raster (a listing, tags).
 *
 * @param trail - The registry's lookup, taken when the desktop was wired.
 * @param id - The pane.
 * @returns The glyph.
 */
function kindGlyph_derive(trail: DesktopTrail, id: string): string {
  if (id === 'pacs') return '⊞';
  if (id === 'dag') return '⋔';
  const kind: string | null = paneKind_read(trail, id);
  if (kind === 'image') return '▣';
  if (kind === 'tags') return '≣';
  if (kind === 'edit') return '✎';
  return '▤';
}

/** A measured pane rectangle on the stage. */
interface StagePaneRect {
  /** The pane id. */
  id: string;
  /** The left viewport coordinate. */
  left: number;
  /** The top viewport coordinate. */
  top: number;
  /** The width in pixels. */
  width: number;
  /** The height in pixels. */
  height: number;
}

/** The stage origin and scale factor for drawing the stage strip. */
interface StripOrigin {
  /** Minimum left coordinate across shown panes. */
  minLeft: number;
  /** Minimum top coordinate across shown panes. */
  minTop: number;
  /** Scale factor into the strip width. */
  scale: number;
}

/**
 * Draws one pane's tile (either a scaled canvas snapshot or a glyph tile) into the stage strip canvas.
 *
 * @param ctx - The 2D rendering context.
 * @param trail - The desktop trail.
 * @param rect - The pane rectangle.
 * @param origin - The stage origin and scale factor.
 * @param accent - The accent color for glyph tiles.
 */
function stripTile_draw(
  ctx: CanvasRenderingContext2D,
  trail: DesktopTrail,
  rect: StagePaneRect,
  origin: StripOrigin,
  accent: string,
): void {
  const paneInstance_get: DesktopTrail['paneLookup'] = trail.paneLookup;
  const tx: number = Math.round((rect.left - origin.minLeft) * origin.scale);
  const ty: number = Math.round((rect.top - origin.minTop) * origin.scale);
  const tw: number = Math.max(6, Math.round(rect.width * origin.scale));
  const th: number = Math.max(6, Math.round(rect.height * origin.scale));
  const canvas = paneInstance_get(rect.id)?.mount.querySelector<HTMLCanvasElement>('canvas');
  if (canvas !== null && canvas !== undefined && canvas.width > 0) {
    const fit: number = Math.min(tw / canvas.width, th / canvas.height);
    const dw: number = Math.round(canvas.width * fit);
    const dh: number = Math.round(canvas.height * fit);
    ctx.fillStyle = '#000';
    ctx.fillRect(tx, ty, tw, th);
    ctx.drawImage(canvas, tx + Math.round((tw - dw) / 2), ty + Math.round((th - dh) / 2), dw, dh);
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(tx, ty, tw, th);
    ctx.fillStyle = accent;
    ctx.font = `${Math.max(9, Math.min(28, Math.round(Math.min(tw, th) * 0.5)))}px serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(kindGlyph_derive(trail, rect.id), tx + tw / 2, ty + th / 2 + 1);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1;
  ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, th - 1);
}

/**
 * Collects the positive-sized bounding rectangles of the shown panes.
 *
 * @param trail - The desktop trail.
 * @param stageIds - The shown pane ids.
 * @returns The measured pane rectangles.
 */
function stageRects_measure(trail: DesktopTrail, stageIds: readonly string[]): StagePaneRect[] {
  const paneInstance_get: DesktopTrail['paneLookup'] = trail.paneLookup;
  const rects: StagePaneRect[] = [];
  for (const id of stageIds) {
    const mount = paneInstance_get(id)?.mount;
    if (mount === undefined) continue;
    const box: DOMRect = mount.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) rects.push({ id, left: box.left, top: box.top, width: box.width, height: box.height });
  }
  return rects;
}

/**
 * A strip of the whole stage: each shown pane drawn as a tile at its real position and size, scaled into the figure —
 * a raster where a pane has a canvas, a glyph tile where it does not — so a desktop reads as the arrangement it is
 * (PACS | DIR | viewer), not as one lone viewer.
 *
 * @param trail - The registry's lookup, taken when the desktop was wired.
 * @param stageIds - The panes on stage.
 * @returns The strip as a PNG data URL, or undefined.
 */
function stage_strip(trail: DesktopTrail, stageIds: readonly string[]): string | undefined {
  const rects = stageRects_measure(trail, stageIds);
  if (rects.length === 0) return undefined;
  const minLeft: number = Math.min(...rects.map((rect): number => rect.left));
  const minTop: number = Math.min(...rects.map((rect): number => rect.top));
  const spanW: number = Math.max(...rects.map((rect): number => rect.left + rect.width)) - minLeft;
  const spanH: number = Math.max(...rects.map((rect): number => rect.top + rect.height)) - minTop;
  if (spanW <= 0 || spanH <= 0) return undefined;
  const scale: number = STRIP_WIDTH_PX / spanW;
  const canvasH: number = Math.max(40, Math.min(260, Math.round(spanH * scale)));
  try {
    const off: HTMLCanvasElement = document.createElement('canvas');
    off.width = STRIP_WIDTH_PX;
    off.height = canvasH;
    const ctx: CanvasRenderingContext2D | null = off.getContext('2d');
    if (ctx === null) return undefined;
    const accent: string = getComputedStyle(document.documentElement).getPropertyValue('--harvestgold').trim() || '#c9a15a';
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, STRIP_WIDTH_PX, canvasH);
    for (const rect of rects) stripTile_draw(ctx, trail, rect, { minLeft, minTop, scale }, accent);
    return off.toDataURL('image/png');
  } catch {
    return undefined;
  }
}

/**
 * A domain primary's action: its domain, the PACS query on stage, and the runs domain's graph with its view.
 *
 * @param context - The panels.
 * @param hooks - The PACS query.
 * @param preset - The stage's preset.
 * @returns The action, and the feed's title as its label.
 */
function primaryAction_build(context: DesktopContext, hooks: DesktopHooks, preset: string): PaneAction {
  const { panels } = context;
  const domain = (preset === 'dag' ? 'runs' : preset) as 'pacs' | 'files' | 'runs';
  const query: string | null = preset === 'pacs' ? hooks.pacsQuery_get() : null;
  // The runs domain with a graph on stage is content, as a PACS query
  // is: the feed, and the view the operator chose for it.
  const dagPanel = preset === 'dag' ? panels.get('dag', 'dag') : undefined;
  const feed: number | null = dagPanel !== undefined && dagPanel.graph_isShown() ? dagPanel.feed_get() : null;
  const dagView: string[] = feed !== null && dagPanel !== undefined ? dagPanel.view_lines() : [];
  const label: string | undefined = feed !== null ? dagPanel?.feedTitle_get() : undefined;
  return {
    action: { op: 'domain', domain, ...(query !== null ? { query } : {}), ...(feed !== null ? { feed } : {}), ...(dagView.length > 0 ? { view: dagView } : {}) },
    ...(label !== undefined ? { label } : {}),
  };
}

/**
 * A viewer's view as the lines that put it back: its layout, colormap, window, slice and ghost.
 *
 * @param state - The viewer's state.
 * @returns The lines.
 */
function imageView_lines(state: NonNullable<ReturnType<PanelKinds['image']['state_get']>>): string[] {
  const view: string[] = [];
  if (state.layout !== 'single') view.push(`image layout ${state.layout}`);
  if (state.colormap !== undefined && state.colormap !== 'gray') view.push(`image colormap ${state.colormap}`);
  if (state.voi !== undefined && state.voi !== null) view.push(`image wl ${state.voi.lower} ${state.voi.upper}`);
  if (state.slice > 1) view.push(`image slice ${state.slice}`);
  if (state.ghost !== undefined && state.ghost !== null && state.layout === 'slab') view.push(`image ghost ${state.ghost}`);
  return view;
}

/**
 * A viewer's action: its series at its layout, colormap, window, slice and ghost.
 *
 * @param context - The panels.
 * @param id - The pane.
 * @param target - The action it split from.
 * @param place - The split it was born with.
 * @returns The action, or null when nothing is on the field.
 */
function imageAction_build(context: DesktopContext, id: string, target: number, place: BornPlace): PaneAction | null {
  const { panels } = context;
  const panel = panels.get('image', id);
  const state = panel?.state_get() ?? null;
  if (panel === undefined || state === null || state.path === null) return null;
  const view: string[] = imageView_lines(state);
  const series = panel.series_get();
  const parts: string[] = [series?.seriesDescription ?? '', series?.modality ?? ''].filter((part): boolean => part !== '');
  return {
    action: { op: 'image', path: state.path, target, ...place, ...(view.length > 0 ? { view } : {}) },
    anchor: state.path,
    ...(parts.length > 0 ? { label: parts.join(' · ') } : {}),
  };
}

/**
 * A cohort's action: its series, its name, and the feed it was made into.
 *
 * @param context - The panels.
 * @param id - The pane.
 * @param target - The action it split from.
 * @param place - The split it was born with.
 * @returns The action, or null.
 */
function gatherAction_build(context: DesktopContext, id: string, target: number, place: BornPlace): PaneAction | null {
  const { panels } = context;
  // The cohort travels with the desktop: its series, and its name.
  const panel = panels.get('gather', id);
  if (panel === undefined) return null;
  const series: GatherSeries[] = [...panel.entries_get()];
  const name: string | null = panel.name_get();
  const made: GatherFeed | null = panel.feed_get();
  return {
    action: { op: 'gather', series, target, ...place, ...(name !== null ? { name } : {}), ...(made !== null ? { feed: made.feedId, root: { instance: made.rootInstanceId, path: made.path } } : {}) },
    label: name ?? `GATHER · ${series.length} series`,
  };
}

/**
 * Builds a `catalogue` or `dir` action for a files-kind pane.
 *
 * @param context - The desktop context.
 * @param bound - The catalogue binding for `id`, or undefined.
 * @param id - The pane id.
 * @param target - The parent action index.
 * @param place - The born split placement.
 * @returns The pane action, or null when the files pane has no path.
 */
function filesOrCatalogueAction_build(context: DesktopContext, bound: CatalogueBinding | undefined, id: string, target: number, place: BornPlace): PaneAction | null {
  const { panels } = context;
  if (bound !== undefined) {
    const line: string = panels.get('files', id)?.commandLine_get() ?? '';
    return {
      action: { op: 'catalogue', input: bound.input, target, ...place, ...(bound.feed !== null ? { feed: bound.feed } : {}), ...(bound.node !== null ? { node: bound.node } : {}), ...(line !== '' ? { line } : {}) },
      label: `PROCESS ${bound.input.split('/').filter(Boolean).pop() ?? bound.input}`,
    };
  }
  const path: string | null = panels.get('files', id)?.path_current() ?? null;
  if (typeof path !== 'string' || path.length === 0) return null;
  return { action: { op: 'dir', path, target, ...place } };
}

/**
 * Builds a `graph`, `tags`, or `edit` action for a secondary pane.
 *
 * @param context - The desktop context.
 * @param kind - The pane kind.
 * @param id - The pane id.
 * @param target - The parent action index.
 * @param place - The born split placement.
 * @returns The pane action, or null.
 */
function auxiliaryAction_build(context: DesktopContext, kind: string | null, id: string, target: number, place: BornPlace): PaneAction | null {
  const { panels } = context;
  if (kind === 'dag') {
    const graphed: number | null = panels.get('dag', id)?.feed_get() ?? null;
    return graphed === null ? null : { action: { op: 'graph', feed: graphed, target, ...place } };
  }
  if (kind === 'tags') return { action: { op: 'tags', target, ...place } };
  if (kind === 'edit') {
    const path: string | null = panels.get('edit', id)?.path_get() ?? null;
    return path === null ? null : { action: { op: 'edit', path, target, ...place }, label: `EDIT ${path.split('/').pop() ?? path}` };
  }
  return null;
}

/** Resolved born placement and optional drawer-pill binding for a pane. */
interface ResolvedBirthPlace {
  /** The born split placement. */
  place: BornPlace;
  /** The drawer-pill binding, or null. */
  pillBinding: 'fs' | 'view' | 'empty' | null;
}

/**
 * Resolves the born split placement and any drawer-pill binding (`fs`, `view`, `empty`) for a pane.
 *
 * @param trail - The desktop trail.
 * @param id - The pane id.
 * @returns The born placement and optional drawer-pill binding.
 */
function birthPlace_resolve(trail: DesktopTrail, id: string): ResolvedBirthPlace {
  const birth: PaneBirth | undefined = trail.births.get(id);
  const place: BornPlace = { dir: birth?.dir ?? 'col', side: place_derive(birth?.before ?? false) };
  const pillBinding = birth?.binding === 'fs' || birth?.binding === 'view' || birth?.binding === 'empty' ? birth.binding : null;
  return { place, pillBinding };
}

/**
 * One pane's action for the capture, or null when the pane is not content (a bare primary is the domain; a pane with
 * nothing to show is skipped).
 *
 * @param context - The panels and the pane registry.
 * @param hooks - The catalogue bindings and the PACS query.
 * @param trail - The births.
 * @param id - The pane.
 * @param preset - The stage's preset.
 * @param target - The action it split from.
 * @returns The action, or null.
 */
function paneAction_build(context: DesktopContext, hooks: DesktopHooks, trail: DesktopTrail, id: string, preset: string, target: number): PaneAction | null {
  if (pane_isPrimary(id)) return primaryAction_build(context, hooks, preset);
  const { place, pillBinding } = birthPlace_resolve(trail, id);
  if (pillBinding !== null) return { action: { op: pillBinding, target, ...place } };
  const kind: string | null = paneKind_read(trail, id);
  if (kind === 'image') return imageAction_build(context, id, target, place);
  const bound: CatalogueBinding | undefined = hooks.catalogue_find(id);
  if (bound !== undefined || kind === 'files') return filesOrCatalogueAction_build(context, bound, id, target, place);
  if (kind === 'gather') return gatherAction_build(context, id, target, place);
  return auxiliaryAction_build(context, kind, id, target, place);
}

/**
 * The tiling as it stands, leaves as action indices: a pane moved after its birth stands where it was moved to, which
 * its birth cannot say.
 *
 * @param node - The layout node.
 * @param actionIndexOf - Each captured pane's action index.
 * @returns The shape, or null when no leaf of it was captured.
 */
function stageShape_build(node: LayoutNode, actionIndexOf: Map<string, number>): DesktopShape | null {
  if ('pane' in node) {
    const index: number | undefined = actionIndexOf.get(node.pane);
    return index === undefined ? null : { leaf: index };
  }
  const first: DesktopShape | null = stageShape_build(node.first, actionIndexOf);
  const second: DesktopShape | null = stageShape_build(node.second, actionIndexOf);
  if (first === null) return second;
  if (second === null) return first;
  return { dir: node.dir, ratio: node.ratio, first, second };
}

/** What a card is known by. */
interface CardIdentity {
  /** Its key. */
  id: string;
  /** Its label. */
  cardLabel: string;
  /** What it regards. */
  regard: { address: string; modelKind: string };
}

/**
 * A card's key, label and regard: the first viewer's series when there is one, else the set of content it holds.
 *
 * @param preset - The stage's preset.
 * @param content - The content actions.
 * @param anchor - The first viewer's path.
 * @param label - What named the card, if anything did.
 * @returns The key, the label and the regard.
 */
function card_identify(preset: string, content: DesktopAction[], anchor: string | undefined, label: string | undefined): CardIdentity {
  let id: string;
  let cardLabel: string;
  let regard: { address: string; modelKind: string };
  if (anchor !== undefined) {
    id = anchor;
    cardLabel = label ?? (anchor.split('/').pop() ?? anchor);
    regard = { address: anchor, modelKind: 'dicom.series' };
  } else {
    const firstPath: string | undefined = content.map((action): string | undefined => action.path).find((path): boolean => path !== undefined);
    const signature: string = content.map((action): string => action.path
      ?? (action.input !== undefined ? `catalogue:${action.input}`
        : action.series !== undefined ? `gather:${action.series.map((one): string => one.seriesUID).join(',')}`
          : action.feed !== undefined ? `feed:${action.feed}` : action.op)).sort().join('|');
    const domainName: string = preset === 'dag' ? 'RUNS' : preset.toUpperCase();
    id = `${preset}:${signature}`;
    cardLabel = label !== undefined && label !== ''
      ? label
      : firstPath !== undefined ? (firstPath.split('/').pop() ?? firstPath) : `${domainName} · ${content.length + 1} panes`;
    regard = { address: id, modelKind: 'argus.desktop' };
  }
  return { id, cardLabel, regard };
}

/** Collected actions and metadata for the panes currently on stage. */
interface CollectedStageActions {
  /** The ordered desktop actions. */
  actions: DesktopAction[];
  /** Map from pane id to its index in `actions`. */
  actionIndexOf: Map<string, number>;
  /** The first viewer's series path, if any. */
  anchor: string | undefined;
  /** The card label, if any pane supplied one. */
  label: string | undefined;
}

/**
 * Collects the actions, index map, anchor, and label for the currently shown panes.
 *
 * @param context - The desktop context.
 * @param hooks - The desktop hooks.
 * @param trail - The desktop trail.
 * @param stageIds - The shown pane ids in creation order.
 * @param preset - The active preset name.
 * @returns The captured actions, action index map, anchor, and label.
 */
function stageActions_collect(
  context: DesktopContext,
  hooks: DesktopHooks,
  trail: DesktopTrail,
  stageIds: readonly string[],
  preset: string,
): CollectedStageActions {
  const actionIndexOf: Map<string, number> = new Map<string, number>();
  let anchor: string | undefined;
  let label: string | undefined;
  const actions: DesktopAction[] = [];
  for (const id of stageIds) {
    const target: number = actionIndexOf.get(trail.births.get(id)?.parent ?? '') ?? 0;
    const read = paneAction_build(context, hooks, trail, id, preset, target);
    if (read === null) continue;
    actionIndexOf.set(id, actions.length);
    actions.push(read.action);
    if (read.anchor !== undefined && anchor === undefined) {
      anchor = read.anchor;
      if (read.label !== undefined) label = read.label;
    } else if (read.anchor === undefined && read.label !== undefined && label === undefined) {
      label = read.label;
    }
  }
  return { actions, actionIndexOf, anchor, label };
}

/**
 * Captures the current stage as a DESKTOP: a script of console lines that reproduces it when replayed — the domain,
 * its content, and, by replay, the tiles as they were. Keyed by the on-stage viewer's series so returning to the same
 * arrangement updates its one card; a viewer-less desktop is keyed by the set of content it holds. A bare domain is
 * one gutter press away and is not carded; a domain with a feed on stage is content.
 *
 * @param context - The layout, the panels, the registry and the dormant set.
 * @param hooks - The catalogue bindings and the PACS query.
 * @param trail - The births, and whether a replay is in flight.
 */
function stage_capture(context: DesktopContext, hooks: DesktopHooks, trail: DesktopTrail): void {
  const { layout, dormant } = context;
  if (trail.replaying) return;
  const shown: Set<string> = new Set(layout.panes_shown());
  const preset: string = layout.activePreset_get();
  if (preset === 'panes' || preset === 'launcher') return;
  const stageIds: string[] = paneInstances_list().map((instance): string => instance.id).filter((id): boolean => shown.has(id));
  const { actions, actionIndexOf, anchor, label } = stageActions_collect(context, hooks, trail, stageIds, preset);
  const content = actions.filter((action): boolean => action.op !== 'domain' || action.feed !== undefined);
  if (content.length === 0) return;
  const thumbnail: string | undefined = stage_strip(trail, stageIds);
  const stageTree: LayoutNode | null = layout.tree_get();
  const shape: DesktopShape | null = stageTree === null ? null : stageShape_build(stageTree, actionIndexOf);
  const members: string[] = [...new Set(content.map((action): string => MEMBER_OF[action.op] ?? 'pane'))];
  const { id, cardLabel, regard } = card_identify(preset, content, anchor, label);
  dormant.add({
    id,
    label: cardLabel,
    regard,
    members,
    actions,
    ...(shape === null ? {} : { shape }),
    ...(thumbnail === undefined ? {} : { thumbnail }),
    lastTouched: Date.now(),
  });
}

/**
 * Disposes split-born instances the tree no longer holds; the primaries outlive any preset.
 *
 * @param context - The layout.
 * @param hooks - The relight.
 */
function stage_sweep(context: DesktopContext, hooks: DesktopHooks): void {
  const { layout } = context;
  const shown: Set<string> = new Set(layout.panes_shown());
  for (const instance of paneInstances_list()) {
    if (shown.has(instance.id)) continue;
    // The primaries are the domains' own panes and outlive any preset;
    // the launcher is one of them, and disposing it left the word that
    // opens it pointing at a pane that no longer existed (an empty stage).
    if (pane_isPrimary(instance.id)
      || instance.id === 'panes' || instance.id === 'launcher' || instance.id === 'universe') continue;
    paneInstance_dispose(instance.id);
    layout.mount_remove(instance.id);
  }
  hooks.stage_relight();
}

/**
 * Replays a domain action: the domain entered and swept before any content opens, the PACS question asked again as
 * the pane's own, and the runs domain's graph brought back with its view once it lands.
 *
 * @param context - The panels and the console.
 * @param hooks - The PACS question.
 * @param domainEnter - Enters a domain.
 * @param action - The action.
 * @returns The domain's primary.
 */
function domainAction_replay(context: DesktopContext, hooks: DesktopHooks, domainEnter: (preset: string) => void, action: DesktopAction): string {
  const { panels } = context;
  // The domain switch must FINISH before the content panes open, or its
  // orphan sweep would dispose the panes opened after it. domain_enter
  // is synchronous, so the preset is applied and swept before this pass
  // moves on. The query then fires async; no pane targets its results.
  const preset: string = action.domain === 'runs' ? 'dag' : action.domain === 'pacs' ? 'pacs' : 'files';
  domainEnter(preset);
  // Asked again as the PACS pane's own question, so its rows are drawn
  // there, ANON and all, and its echo is the pane's.
  if (action.query !== undefined) hooks.pacsQuery_replay(action.query);
  if (action.feed !== undefined) {
    // The graph comes back as the roster would bring it, then the view
    // the operator had chosen, once the graph has landed.
    const feed: number = action.feed;
    const view: readonly string[] = action.view ?? [];
    const dagPanel = panels.get('dag', 'dag');
    dagPanel?.feed_enter(feed);
    if (view.length > 0 && dagPanel !== undefined) {
      const landed = (tries: number): void => {
        if (dagPanel.graph_isShown() && dagPanel.feed_get() === feed) {
          for (const line of view) context.terminal.line_run(line);
          return;
        }
        if (tries > 0) window.setTimeout((): void => landed(tries - 1), 250);
      };
      landed(240);
    }
  }
  return preset;
}

/**
 * Replays one action.
 *
 * @param context - The layout, the panels and the console.
 * @param hooks - The host's opens.
 * @param trail - Where the replay place is set.
 * @param domainEnter - Enters a domain.
 * @param action - The action.
 * @param host - The pane it opens from.
 * @returns The pane it produced, or null.
 */
/**
 * Replays an `image` action: opens the viewer and schedules its saved view commands when the series loads.
 *
 * @param context - The desktop context.
 * @param hooks - The desktop hooks.
 * @param layout - The layout manager.
 * @param placed - Wrapper that sets the replay placement around an open.
 * @param action - The image action.
 * @returns The opened viewer pane id, or null.
 */
function imageAction_replay(
  context: DesktopContext,
  hooks: DesktopHooks,
  layout: DesktopContext['layout'],
  placed: <T>(run: () => T) => T,
  action: DesktopAction,
): string | null {
  if (action.path === undefined) return null;
  let viewerId: string | null = null;
  const path: string = action.path;
  const done: Promise<string> = placed((): Promise<string> => hooks.image_open(null, path, {}, (openedId: string): void => { viewerId = openedId; }));
  const view: readonly string[] | undefined = action.view;
  const vid: string | null = viewerId;
  if (view !== undefined && view.length > 0 && vid !== null) {
    void done.then((): void => { for (const line of view) { layout.focus_set(vid); context.terminal.line_run(line); } }).catch((): void => { /* the pane stands; its view state simply did not land */ });
  }
  return viewerId;
}

/**
 * Replays a `catalogue` or `gather` action.
 *
 * @param context - The desktop context.
 * @param hooks - The desktop hooks.
 * @param placed - Wrapper that sets the replay placement around an open.
 * @param action - The action to replay.
 * @param host - The parent pane id, or null.
 * @returns The opened pane id, or null.
 */
function catalogueOrGatherAction_replay(
  context: DesktopContext,
  hooks: DesktopHooks,
  placed: <T>(run: () => T) => T,
  action: DesktopAction,
  host: string | null,
): string | null {
  const { layout, panels } = context;
  if (action.op === 'catalogue' && action.input !== undefined) {
    const catalogues = (): string[] => hooks.catalogueIds().filter((paneId: string): boolean => layout.panes_shown().includes(paneId));
    const before: Set<string> = new Set(catalogues());
    const input: string = action.input;
    placed((): void => hooks.process_open(host ?? 'files', { input, feed: action.feed ?? null, node: action.node ?? null }));
    const opened: string | null = catalogues().find((paneId): boolean => !before.has(paneId)) ?? null;
    if (opened !== null && action.line !== undefined) panels.get('files', opened)?.commandLine_set(action.line);
    return opened;
  }
  if (action.op === 'gather' && action.series !== undefined) {
    const series: GatherSeries[] = [...action.series];
    const opened: string | null = placed((): string | null => hooks.gather_open(series, host ?? 'pacs'));
    if (opened !== null && action.name !== undefined) void panels.get('gather', opened)?.name_set(action.name);
    return opened;
  }
  return null;
}

/**
 * Replays a `dir`, `tags`, `graph`, or `edit` action and returns the newly opened pane id.
 *
 * @param context - The desktop context.
 * @param hooks - The desktop hooks.
 * @param placed - Wrapper that sets the replay placement around an open.
 * @param paneOf - Helper listing shown pane ids of a given kind.
 * @param action - The action to replay.
 * @param host - The parent pane id, or null.
 * @returns The opened pane id, or null.
 */
function secondaryAction_replay(
  context: DesktopContext,
  hooks: DesktopHooks,
  placed: <T>(run: () => T) => T,
  paneOf: (kind: string) => string[],
  action: DesktopAction,
  host: string | null,
): string | null {
  const newOf = (kind: string, before: Set<string>): string | null => paneOf(kind).find((paneId): boolean => !before.has(paneId)) ?? null;
  if (action.op === 'dir' && action.path !== undefined) {
    const before: Set<string> = new Set(paneOf('files'));
    const path: string = action.path;
    placed((): void => hooks.dir_open(path));
    return newOf('files', before);
  }
  if (action.op === 'tags') {
    const before: Set<string> = new Set(paneOf('tags'));
    placed((): void => context.terminal.line_run('image tags'));
    return newOf('tags', before);
  }
  if (action.op === 'graph' && action.feed !== undefined) {
    const before: Set<string> = new Set(paneOf('dag'));
    const feed: number = action.feed;
    placed((): void => hooks.feed_open(host ?? 'files', feed));
    return newOf('dag', before);
  }
  if (action.op === 'edit' && action.path !== undefined) {
    const path: string = action.path;
    return placed((): string | null => hooks.edit_open(path));
  }
  return null;
}

/**
 * Replays one action.
 *
 * @param context - The layout, the panels and the console.
 * @param hooks - The host's opens.
 * @param trail - Where the replay place is set.
 * @param domainEnter - Enters a domain.
 * @param action - The action.
 * @param host - The pane it opens from.
 * @returns The pane it produced, or null.
 */
function action_replay(context: DesktopContext, hooks: DesktopHooks, trail: DesktopTrail, domainEnter: (preset: string) => void, action: DesktopAction, host: string | null): string | null {
  const { layout } = context;
  const paneOf = (kind: string): string[] => paneInstances_list().filter((instance): boolean => layout.panes_shown().includes(instance.id) && paneKind_read(trail, instance.id) === kind).map((instance): string => instance.id);
  const place: ReplayPlace = { dir: action.dir ?? 'col', before: action.side === 'before' };
  const placed = <T>(run: () => T): T => {
    trail.replayPlace = place;
    try { return run(); } finally { trail.replayPlace = null; }
  };
  if (action.op === 'domain') return domainAction_replay(context, hooks, domainEnter, action);
  if (host !== null) layout.focus_set(host);
  if (action.op === 'image') return imageAction_replay(context, hooks, layout, placed, action);
  if (action.op === 'catalogue' || action.op === 'gather') return catalogueOrGatherAction_replay(context, hooks, placed, action, host);
  if ((action.op === 'fs' || action.op === 'view' || action.op === 'empty') && host !== null) {
    return hooks.pillPane_spawn(host, action.op, place.dir, place.before);
  }
  return secondaryAction_replay(context, hooks, placed, paneOf, action, host);
}

/**
 * A recorded shape laid over the panes that came back; a leaf whose action produced nothing is left out.
 *
 * @param node - The recorded shape.
 * @param produced - The pane each action produced.
 * @returns The tree, or null.
 */
function shapeTree_build(node: DesktopShape, produced: Array<string | null>): LayoutNode | null {
  if ('leaf' in node) {
    const pane: string | null = produced[node.leaf] ?? null;
    return pane === null ? null : { pane };
  }
  const first: LayoutNode | null = shapeTree_build(node.first, produced);
  const second: LayoutNode | null = shapeTree_build(node.second, produced);
  if (first === null) return second;
  if (second === null) return first;
  return { dir: node.dir, ratio: node.ratio, first, second };
}

/**
 * Brings a dormant group back onto the stage: leaves the PANES domain, replays the action log, each open from the pane
 * its target produced, then lays the recorded shape over the panes that came back. The group is taken out of the
 * dormant set; it re-snapshots when it next leaves.
 *
 * @param context - The layout and the dormant set.
 * @param hooks - The relight.
 * @param trail - Whether a replay is in flight.
 * @param replay - Replays one action.
 * @param id - The card.
 * @returns Once the actions are replayed.
 */
async function trail_restore(context: DesktopContext, hooks: DesktopHooks, trail: DesktopTrail, replay: (action: DesktopAction, host: string | null) => string | null, id: string): Promise<void> {
  const { layout, dormant } = context;
  const snapshot: GroupSnapshot | undefined = dormant.get(id);
  if (snapshot === undefined || snapshot.actions === undefined) return;
  dormant.dismiss(id);
  trail.replaying = true;
  try {
    const produced: Array<string | null> = [];
    for (const action of snapshot.actions) {
      const host: string | null = produced[action.target ?? 0] ?? null;
      produced.push(replay(action, host));
    }
    // The tiling returns as it stood: every frame is open now, so the
    // recorded shape is laid over them — a moved pane where it was moved
    // to, a block beside a block. A leaf whose action produced nothing
    // is left out of the shape.
    if (snapshot.shape !== undefined) {
      const tree: LayoutNode | null = shapeTree_build(snapshot.shape, produced);
      if (tree !== null && !('pane' in tree)) layout.tree_set(tree);
    }
  } finally {
    trail.replaying = false;
    hooks.stage_relight();
  }
}

/**
 * Wires the desktop to a host.
 *
 * @param context - The layout, the panels, the pane instances, the dormant groups and the terminal.
 * @param hooks - The host's open verbs.
 * @returns The desktop verbs.
 *
 * @example
 * ```ts
 * const desktop: Desktop = desktop_wire(context, {
 * ```
 */
export function desktop_wire(context: Pick<HostContext, 'layout' | 'panels' | 'paneInstance_get' | 'dormant' | 'terminal'>, hooks: DesktopHooks): Desktop {
  const { paneInstance_get } = context;
  const trail: DesktopTrail = new DesktopTrail(paneInstance_get);
  const orphans_dispose = (): void => { stage_sweep(context, hooks); };
  /**
   * Enters a gutter domain. The one chokepoint every domain switch routes
   * through: it captures the outgoing stage as a desktop BEFORE the preset
   * changes (so the context a switch would lose becomes a PANES card), then
   * applies the new preset and disposes what it left behind.
   */
  const domain_enter = (preset: string): void => {
    stage_capture(context, hooks, trail);
    context.layout.preset_apply(preset);
    orphans_dispose();
  };
  const replay = (action: DesktopAction, host: string | null): string | null => action_replay(context, hooks, trail, domain_enter, action, host);
  return {
    birth_record: (...args: Parameters<DesktopTrail['birth_record']>): void => { trail.birth_record(...args); },
    replayPlace_get: (): ReplayPlace | null => trail.replayPlace,
    replaying: (): boolean => trail.replaying,
    strip_capture: (stageIds: readonly string[]): string | undefined => stage_strip(trail, stageIds),
    capture: (): void => { stage_capture(context, hooks, trail); },
    orphans_dispose,
    domain_enter,
    restore: (id: string): Promise<void> => trail_restore(context, hooks, trail, replay, id),
  };
}
