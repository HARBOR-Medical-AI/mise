/**
 * @file The DAG panel's face: what the owners it holds (the roster's status
 * line, JUMP TO, the live watch, the view modes) read of it, live, and do
 * on it. Each read is a getter over the panel's own field at the moment it
 * is read, never a copy; each act is the panel's own method.
 *
 * Key components:
 * - `DagFace`: what an owner may read and do.
 * - `DagPanelHandlers`: what the panel needs from its host.
 *
 * Typical usage:
 * ```ts
 * const jump: DagJump = new DagJump(face);
 * ```
 *
 * Dependencies: the panel builds its face (`DagPanel`), the owners take it.
 *
 * @module
 */
import type { FeedDagModel, FeedListEntry } from '@fnndsc/menu';

import { DagRoster } from './rosterLine.js';
import { ChrisSpace } from '../../scene/chrisSpace.js';
import { FeedViewFrame } from '../feed/view.js';
import { Listing } from '../roster/listing.js';
import type { ListingAction } from '../roster/row.js';

/**
 * What the pane asks of its host.
 *
 * @example
 * ```ts
 * private readonly handlers: DagPanelHandlers;
 * ```
 */
export interface DagPanelHandlers {
  /** Runs a session command silently (instrument traffic, not transcript). */
  command_run: (line: string) => void;
  /** Lowers a node activation to a visible cd. */
  node_enter: (vfsPath: string) => void;
  /**
   * A dblclick dive arrived inside a node: the host overlays the rooted
   * browser. When absent, activation falls back to `node_enter`.
   */
  node_dive?: (vfsPath: string) => void;
  /** A node was selected: the pane indicates its data address (a regard write). */
  node_regard?: (vfsPath: string) => void;
  /**
   * PROCESS on a node: open the bound catalogue on the node's own data, so
   * the run appends to it. The surface decides where the pane lands; the
   * graph only says which node was asked about.
   */
  node_process?: (node: { vfsPath: string; instanceId: number; label: string }) => void;
  /** A feed was picked in the roster: the pane indicates the feed's address (a regard write). */
  feed_regard?: (procPath: string) => void;
  /**
   * What a roster row may be told to do. The panel knows what a feed IS;
   * only the surface knows what can be done about it, since every verb
   * lowers to a session command.
   */
  feed_verbs?: (feed: FeedListEntry) => ReadonlyArray<ListingAction<FeedListEntry>>;
  /**
   * A roster row was indicated, so the surface may read something out
   * beside its verbs (who a feed is shared with).
   */
  feed_indicated?: (feed: FeedListEntry) => void;
  /** A feed came into view: the layout should summon this pane. */
  feed_shown?: () => void;
  /** The × on a feed's tag: take it off. */
  feed_untag?: (feedId: number, tag: string) => void;
  /** A feed was entered: read its note and tags for the frame (feedMarks_show). */
  feed_entered?: (feedId: number) => void;
  /** NOTE on the frame: the feed's note, in the editor. */
  feed_note?: (feedId: number) => void;
  /** TAG on the frame: ask which tags to hang on the feed. */
  feed_tag?: (feedId: number, worn: ReadonlyArray<string>) => void;
  /** RENAME on the frame: ask for the feed's name. */
  feed_rename?: (feedId: number, title: string) => void;
  /**
   * The pane is the subscription: it holds a watch on the feed it shows
   * and releases it when it stops showing one.
   */
  watch_set?: (subject: string, on: boolean) => void;
}

/**
 * What the DAG panel's owners read of it and do on it.
 *
 * @example
 * ```ts
 * constructor(private readonly face: DagFace) {}
 * ```
 */
export interface DagFace {
  /** Feeds the daemon currently annunciates as roster arrivals. */
  readonly arrivals: Set<number>;
  /** The screen's canvas. */
  readonly canvas: HTMLElement;
  /** The screen's chooser_show. */
  readonly chooser_show: (feeds: FeedListEntry[]) => void;
  /** Whether any node on stage reports where it ran. */
  readonly computeKnown: boolean;
  /** The feed view's frame: its modes, the device's memory of them, the pills (features/feed/view.ts). */
  readonly feedView: FeedViewFrame;
  /** The screen's feed_activate. */
  readonly feed_activate: (entry: FeedListEntry) => void;
  /** Enters a feed by id: pins it and fetches its graph (the textual verb). */
  readonly feed_enter: (feedId: number) => void;
  /** The screen's feed_refresh. */
  readonly feed_refresh: () => void;
  /** Renders a model into the scene under the current metric mode. */
  readonly graph_show: (model: FeedDagModel, wave?: boolean) => void;
  /** The screen's handlers. */
  readonly handlers: DagPanelHandlers;
  /** The compute legend of the graph on stage: resource → hue. */
  readonly hueLegend: Map<string, string>;
  /** The last shown model, re-projected locally when the scale flips. */
  readonly lastModel: FeedDagModel | null;
  /** The roster last shown, re-rendered on any order change. */
  readonly lastRoster: FeedListEntry[];
  /** The roster, declared into the listing façade. */
  readonly listing: Listing<FeedListEntry>;
  /** The screen's modeSpan. */
  readonly modeSpan: HTMLElement | null;
  /** The pane's root, where its questions stand. */
  readonly paneRoot: HTMLElement | null;
  /** The screen's DagRoster. */
  readonly rosterLine: DagRoster;
  /** The screen's scene. */
  readonly scene: ChrisSpace;
  /** The screen's shownFeedId. */
  readonly shownFeedId: number | null;
  /** The title bar's state span (LIVE / SETTLED / STALE on a graph; the listing writes FILTERED n/m). */
  readonly stateSpan: HTMLElement | null;
}
