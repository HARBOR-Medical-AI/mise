/**
 * @file The universe panel's face: what the owners it holds (its verbs,
 * its remembered layouts, REPLAY, a plugin lit) read of it, live, and do on
 * it. Each read is a getter over the panel's own field at the moment it is
 * read, never a copy; each act is the panel's own method.
 *
 * Key components:
 * - `UniverseFace`: what an owner may read and do.
 * - `UniversePanelHandlers`, `EnteredState`, `Arrangement`: what the panel is given, where it stands, how it is arranged.
 *
 * Typical usage:
 * ```ts
 * const replay: UniverseReplay = new UniverseReplay(face);
 * ```
 *
 * Dependencies: the panel builds its face (`UniversePanel`), the owners take it.
 *
 * @module
 */
import type { FeedDagModel, WatchState } from '@fnndsc/menu';

import { UniverseLayoutMemory } from './layoutMemory.js';
import { UniversePlugins } from './plugins.js';
import { UniverseReplay } from './replay.js';
import { LandedFeeds, type UniverseScale, type EnteredFeed, type UniverseSettings } from './space.js';
import { UniverseTitle } from './title.js';
import type { KeyStore } from '../../app/dormant.js';
import { ChrisSpace, type DrawMode, type PhysicsTerms, type SettleMode } from '../../scene/chrisSpace.js';
import { WaitProgress } from '../wait/progress.js';

/** How the whole space is arranged: round each shape's hub, or round the plugin stars. */
export type Arrangement = UniverseSettings['arrangement'];

/**
 * What the pane asks of its host.
 *
 * @example
 * ```ts
 * private readonly handlers: UniversePanelHandlers;
 * ```
 */
export interface UniversePanelHandlers {
  /** Runs a session command whose envelopes come back through `envelope_observe`. */
  command_run: (line: string) => void;
  /** Holds or releases the session's watch on a subject (a feed entered is watched, as RUNS watches it). */
  watch_set?: (subject: string, on: boolean) => void;
  /** The entered feed's facts, verbs and marks, as the RUNS pane takes them (see FeedFrame). */
  feed_entered?: (feedId: number) => void;
  feed_note?: (feedId: number) => void;
  feed_tag?: (feedId: number, worn: ReadonlyArray<string>) => void;
  feed_rename?: (feedId: number, title: string) => void;
  feed_untag?: (feedId: number, tag: string) => void;
  /** The kernel's graph of one feed (`feed diagram`), or null when it cannot be had. */
  feed_dag?: (feedId: number) => Promise<FeedDagModel | null>;
  /** The operator enters a node's data: the session's cwd moves there. */
  node_enter?: (vfsPath: string) => void;
  /** The fly-in: the camera into the node, its data browsable inside; Esc back out. */
  node_dive?: (vfsPath: string) => void;
  /** PROCESS on a node: a catalogue bound to its data. */
  node_process?: (node: { vfsPath: string; instanceId: number; label: string }) => void;
  /** OPEN: the feed in a RUNS pane of its own. */
  /** Opens a plugin's /bin entry, its one-node graph, in the files browser. */
  plugin_open?: (plugin: string) => void;
  feed_open?: (feedId: number) => void;
  /** A line for the console: what the pane is waiting for, or why it refused. */
  note?: (line: string) => void;
}

/**
 * One feed entered: what was asked for, and what came.
 *
 * @example
 * ```ts
 * private inside: EnteredState | null = null;
 * ```
 */
export interface EnteredState {
  feedId: number;
  title: string;
  entered: EnteredFeed;
  ids: Set<string>;
}

/**
 * What the universe panel's owners read of it and do on it.
 *
 * @example
 * ```ts
 * constructor(private readonly face: UniverseFace) {}
 * ```
 */
export interface UniverseFace {
  /** How molecules sit round their anchor. */
  readonly arrangement: Arrangement;
  /** The screen's arrangement_set. */
  readonly arrangement_set: (arrangement: Arrangement) => string;
  /** Whether `proc universe` has been asked and not yet answered. */
  readonly asking: boolean;
  /** Whether the space's captions are drawn. */
  readonly captions: boolean;
  /** The screen's captions_set. */
  readonly captions_set: (on: boolean) => string;
  /** The cluster in view, while one is: a shape and its spheres. */
  readonly cluster: { shape: string; ids: string[] } | null;
  /** The screen's cluster_enter. */
  readonly cluster_enter: (shape: string) => void;
  /** SHAPE draws a stage as one sphere with its count; CENSUS every job of it as a point. */
  readonly density: 'shape' | 'census';
  /** The screen's density_set. */
  readonly density_set: (density: 'shape' | 'census') => string;
  /** How the space is drawn: stars by default, lit spheres by choice. */
  readonly drawMode: DrawMode;
  /** The screen's draw_set. */
  readonly draw_set: (mode: DrawMode) => string;
  /** The feed whose graph is being asked for, while it is. */
  readonly entering: number | null;
  /** The screen's facts. */
  readonly facts: HTMLElement | null;
  /** The screen's facts_clear. */
  readonly facts_clear: () => void;
  /** The screen's handlers. */
  readonly handlers: UniversePanelHandlers;
  /** The feed entered, while one is. */
  readonly inside: EnteredState | null;
  /** The screen's landed. */
  readonly landed: LandedFeeds;
  /** The screen's liveState. */
  readonly liveState: WatchState | null;
  /** The screen's UniverseLayoutMemory. */
  readonly memory: UniverseLayoutMemory;
  /** The screen's node_flyTo. */
  readonly node_flyTo: (instanceID: number) => boolean;
  /** The settle's terms as the operator has them; gravity on by default here. */
  readonly physics: PhysicsTerms;
  /** Puts every term back as the universe wants them. */
  readonly physics_reset: () => string;
  /** The screen's physics_set. */
  readonly physics_set: (term: keyof PhysicsTerms, on: boolean) => string;
  /** The screen's UniversePlugins. */
  readonly plugins: UniversePlugins;
  /** The screen's UniverseReplay. */
  readonly replay: UniverseReplay;
  /** What sizes a sphere: its jobs (log) or nothing. */
  readonly scale: UniverseScale;
  /** The screen's scene. */
  readonly scene: ChrisSpace;
  /** Where this identity's frame choices are kept. */
  readonly settingsKey_get: () => string | null;
  /** Whether a space has arrived at all. */
  readonly shown: boolean;
  /** The screen's space_ascend. */
  readonly space_ascend: () => void;
  /** The screen's space_descend. */
  readonly space_descend: (feedId: number, clicked?: string) => void;
  /** The screen's space_paint. */
  readonly space_paint: (fit?: boolean, settle?: SettleMode) => void;
  /** The screen's state. */
  readonly state: HTMLElement | null;
  /** The screen's store. */
  readonly store: KeyStore | undefined;
  /** The screen's storeKey. */
  readonly storeKey: string | null;
  /** The screen's title. */
  readonly title: HTMLElement;
  /** The screen's UniverseTitle. */
  readonly titling: UniverseTitle;
  /** The screen's view. */
  readonly view: 'feeds' | 'shapes';
  /** Switches the top of the universe between every feed and the folded shapes. */
  readonly view_set: (view: 'feeds' | 'shapes') => void;
  /** The wait over the field: the session asked, or a settle in slices. */
  readonly wait: WaitProgress;
  /** The screen's warming. */
  readonly warming: string;
  /** Whether the index was whole when the space last arrived. */
  readonly whole: boolean;
}
