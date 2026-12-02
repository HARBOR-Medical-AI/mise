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
  const paneInstance_get: DesktopTrail['paneLookup'] = trail.paneLookup;
  if (stageIds.length === 0) return undefined;
  const rects: { id: string; left: number; top: number; width: number; height: number }[] = [];
  for (const id of stageIds) {
    const mount = paneInstance_get(id)?.mount;
    if (mount === undefined) continue;
    const box: DOMRect = mount.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) rects.push({ id, left: box.left, top: box.top, width: box.width, height: box.height });
  }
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
    const style: CSSStyleDeclaration = getComputedStyle(document.documentElement);
    const accent: string = style.getPropertyValue('--harvestgold').trim() || '#c9a15a';
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, STRIP_WIDTH_PX, canvasH);
    for (const rect of rects) {
      const tx: number = Math.round((rect.left - minLeft) * scale);
      const ty: number = Math.round((rect.top - minTop) * scale);
      const tw: number = Math.max(6, Math.round(rect.width * scale));
      const th: number = Math.max(6, Math.round(rect.height * scale));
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
  const { panels } = context;
  const kind: string | null = paneKind_read(trail, id);
  const birth: PaneBirth | undefined = trail.births.get(id);
  // The real split the pane was born with — a stacked or before-split pane
  // carries its own orientation and side, not the column-right default.
  const place = { dir: birth?.dir ?? 'col', side: place_derive(birth?.before ?? false) };
  if (pane_isPrimary(id)) return primaryAction_build(context, hooks, preset);
  if (birth?.binding === 'fs' || birth?.binding === 'view' || birth?.binding === 'empty') {
    // A drawer SPLIT-pill pane replays as its own birth, whatever it holds.
    return { action: { op: birth.binding, target, ...place } };
  }
  if (kind === 'image') return imageAction_build(context, id, target, place);
  const bound: CatalogueBinding | undefined = hooks.catalogue_find(id);
  if (bound !== undefined) {
    // A catalogue is a files pane by kind and a catalogue by its binding:
    // what PROCESS was pressed on, where a run lands, and the line RUN
    // would run, verbatim. Asked before the files branch, or it would be
    // logged as a browser at /bin.
    const line: string = panels.get('files', id)?.commandLine_get() ?? '';
    return {
      action: { op: 'catalogue', input: bound.input, target, ...place, ...(bound.feed !== null ? { feed: bound.feed } : {}), ...(bound.node !== null ? { node: bound.node } : {}), ...(line !== '' ? { line } : {}) },
      label: `PROCESS ${bound.input.split('/').filter(Boolean).pop() ?? bound.input}`,
    };
  }
  if (kind === 'files') {
    const path: string | null = panels.get('files', id)?.path_current() ?? null;
    if (typeof path !== 'string' || path.length === 0) return null;
    return { action: { op: 'dir', path, target, ...place } };
  }
  if (kind === 'gather') return gatherAction_build(context, id, target, place);
  if (kind === 'dag') {
    // A run's graph beside its catalogue: the feed it graphs.
    const graphed: number | null = panels.get('dag', id)?.feed_get() ?? null;
    if (graphed === null) return null;
    return { action: { op: 'graph', feed: graphed, target, ...place } };
  }
  if (kind === 'tags') return { action: { op: 'tags', target, ...place } };
  if (kind === 'edit') {
    // An editor comes back on its file, read again: unsaved text is the
    // operator's to save before leaving, never carried in a card.
    const path: string | null = panels.get('edit', id)?.path_get() ?? null;
    if (path === null) return null;
    return { action: { op: 'edit', path, target, ...place }, label: `EDIT ${path.split('/').pop() ?? path}` };
  }
  return null;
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
  // Panes on stage in creation order (the registry's insertion order): the
  // domain primary is earliest (action 0), content follows as opened. Each
  // action records the pane it split FROM, as that pane's index in this
  // action log — which is what replay resolves against its produced table.
  const stageIds: string[] = paneInstances_list().map((instance): string => instance.id).filter((id): boolean => shown.has(id));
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
    // The first viewer anchors the card and names it; another pane names
    // it only when nothing has yet.
    if (read.anchor !== undefined) {
      if (anchor === undefined) {
        anchor = read.anchor;
        if (read.label !== undefined) label = read.label;
      }
    } else if (read.label !== undefined && label === undefined) {
      label = read.label;
    }
  }
  const content = actions.filter((action): boolean => action.op !== 'domain' || action.feed !== undefined);
  if (content.length === 0) return;
  const thumbnail: string | undefined = stage_strip(trail, stageIds);
  // The tiling as it stands, leaves as action indices: a pane moved after
  // its birth stands where it was moved to, which its birth cannot say.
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
function action_replay(context: DesktopContext, hooks: DesktopHooks, trail: DesktopTrail, domainEnter: (preset: string) => void, action: DesktopAction, host: string | null): string | null {
  const { layout, panels } = context;
  const paneOf = (kind: string): string[] => paneInstances_list().filter((instance): boolean => layout.panes_shown().includes(instance.id) && paneKind_read(trail, instance.id) === kind).map((instance): string => instance.id);
  // The split this pane was born with — replayed opens read it so a
  // stacked or before-split pane returns where it was.
  const place: ReplayPlace = { dir: action.dir ?? 'col', before: action.side === 'before' };
  /** Runs an open with the replay place set, and names the pane new among a kind. */
  const placed = <T>(run: () => T): T => {
    trail.replayPlace = place;
    try { return run(); } finally { trail.replayPlace = null; }
  };
  const newOf = (kind: string, before: Set<string>): string | null => paneOf(kind).find((paneId): boolean => !before.has(paneId)) ?? null;
  if (action.op === 'domain') return domainAction_replay(context, hooks, domainEnter, action);
  if (host !== null) layout.focus_set(host);
  if (action.op === 'image' && action.path !== undefined) {
    let viewerId: string | null = null;
    const path: string = action.path;
    const done: Promise<string> = placed((): Promise<string> => hooks.image_open(null, path, {}, (openedId: string): void => { viewerId = openedId; }));
    // The saved view state lands when the series does — applied on the
    // viewer's own completion, never blocking the other panes.
    const view: readonly string[] | undefined = action.view;
    const vid: string | null = viewerId;
    if (view !== undefined && view.length > 0 && vid !== null) {
      void done.then((): void => { for (const line of view) { layout.focus_set(vid); context.terminal.line_run(line); } }).catch((): void => { /* the pane stands; its view state simply did not land */ });
    }
    return viewerId;
  }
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
  if (action.op === 'catalogue' && action.input !== undefined) {
    // The catalogue returns bound as it was, its line intact and RUN
    // ready — the listing, not the dive: what to run is a choice again.
    const catalogues = (): string[] => hooks.catalogueIds().filter((paneId: string): boolean => layout.panes_shown().includes(paneId));
    const before: Set<string> = new Set(catalogues());
    const input: string = action.input;
    placed((): void => hooks.process_open(host ?? 'files', { input, feed: action.feed ?? null, node: action.node ?? null }));
    const opened: string | null = catalogues().find((paneId): boolean => !before.has(paneId)) ?? null;
    if (opened !== null && action.line !== undefined) panels.get('files', opened)?.commandLine_set(action.line);
    return opened;
  }
  if (action.op === 'gather' && action.series !== undefined) {
    // The cohort returns as it was gathered, named if it was named: both
    // are kernel verbs (`gather add`, `gather name`), so a cohort the
    // session already holds is confirmed rather than doubled. Its feed is
    // not replayed: the kernel's cohort holds the feed it was rooted in,
    // and no surface writes one onto it.
    const series: GatherSeries[] = [...action.series];
    const opened: string | null = placed((): string | null => hooks.gather_open(series, host ?? 'pacs'));
    if (opened !== null && action.name !== undefined) void panels.get('gather', opened)?.name_set(action.name);
    return opened;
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
  if (action.op === 'fs' || action.op === 'view' || action.op === 'empty') {
    // A drawer-pill pane replays as its own birth: the pill's spawn, at
    // the same parent, orientation and side.
    if (host === null) return null;
    return hooks.pillPane_spawn(host, action.op, place.dir, place.before);
  }
  return null;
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
