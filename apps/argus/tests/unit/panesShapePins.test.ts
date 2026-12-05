/**
 * @jest-environment jsdom
 */
/**
 * @file Branch and render pins for the files, launcher, PACS, roster, universe
 * and DAG panes: `DagModes`, `DagRoster.feedAsk_take`, `DagPanel`
 * (`dagView_lines`, `envelope_observe`, `feedDag_take`, `graph_show`,
 * `promptContext_observe`), `FileCards.thumb_build`, `FileContent.content_show`,
 * `delimited_parse`, `jsonPretty_build`, `FilesPanel`, `runLine_flagSet`,
 * `LauncherPanel.tile_build`, `line_isPlain`, `PacsPanel.results_render`,
 * `seriesPulled_mark`, `Level.rows_draw`, `listingTemplate_build`, `Listing`
 * (`constructor`, `shed_fit`), `UniverseLayoutMemory.sessionLayout_take`,
 * `UniversePanel` (`frame_wire`, `promptContext_observe`, `arrangement_set`),
 * `UniverseReplay.replay_start`, `UniverseTitle.title_paint` and
 * `UniverseVerbs.verb_replay`.
 *
 * @module
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, jest } from '@jest/globals';
import type {
  FeedDagModel,
  FeedListEntry,
  FsListingEntry,
  PacsQueryModel,
  PromptContext,
  WireEnvelope,
} from '@fnndsc/menu';

const sceneState = {
  strategy: 'ranked' as 'ranked' | 'molecule',
  projection: '3d' as '2d' | '3d',
  draw: 'spheres' as 'spheres' | 'stars',
  waveLoop: false,
  census: false,
  physics: { charge: true, link: true, collide: true, gravity: false },
  replayState: null as { playing: boolean; at: number; span: [number, number] } | null,
  positions: { 'feed:1:0': [1, 2, 3] as [number, number, number], other: [0, 0, 0] as [number, number, number] },
  selectionResult: true,
  calls: [] as Array<{ name: string; args: unknown[] }>,
};

function sceneCall_record(name: string, ...args: unknown[]): void {
  sceneState.calls.push({ name, args });
}

class FakeChrisSpace {
  constructor(_canvas: HTMLElement, private readonly hooks?: Record<string, (...args: unknown[]) => unknown>) {
    return new Proxy(this, {
      get: (target: FakeChrisSpace, prop: string | symbol): unknown => {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'hooks') return target.hooks;
        if (prop === 'strategy_get') return (): string => sceneState.strategy;
        if (prop === 'strategy_set') return (v: 'ranked' | 'molecule'): void => { sceneState.strategy = v; sceneCall_record(prop, v); };
        if (prop === 'projection_get') return (): string => sceneState.projection;
        if (prop === 'projection_set') return (v: '2d' | '3d'): void => { sceneState.projection = v; sceneCall_record(prop, v); };
        if (prop === 'draw_set') return (v: 'spheres' | 'stars'): void => { sceneState.draw = v; sceneCall_record(prop, v); };
        if (prop === 'waveLoop_get') return (): boolean => sceneState.waveLoop;
        if (prop === 'waveLoop_set') return (v: boolean): void => { sceneState.waveLoop = v; sceneCall_record(prop, v); };
        if (prop === 'census_get') return (): boolean => sceneState.census;
        if (prop === 'census_set') return (v: boolean): void => { sceneState.census = v; sceneCall_record(prop, v); };
        if (prop === 'physics_get') return (): typeof sceneState.physics => sceneState.physics;
        if (prop === 'physics_set') return (v: Partial<typeof sceneState.physics>): void => { sceneState.physics = { ...sceneState.physics, ...v }; sceneCall_record(prop, v); };
        if (prop === 'selection_set') return (id: string): boolean => { sceneCall_record(prop, id); return sceneState.selectionResult; };
        if (prop === 'replay_state') return (): typeof sceneState.replayState => sceneState.replayState;
        if (prop === 'replay_begin') return (arrivals: Map<string, number>, speed: number): void => {
          const vals = [...arrivals.values()];
          const min = vals.length > 0 ? Math.min(...vals) : 0;
          const max = vals.length > 0 ? Math.max(...vals) : 0;
          sceneState.replayState = { playing: true, at: min, span: [min, max] };
          sceneCall_record(prop, arrivals.size, speed);
        };
        if (prop === 'replay_pause') return (): void => { if (sceneState.replayState !== null) sceneState.replayState.playing = false; sceneCall_record(prop); };
        if (prop === 'replay_play') return (speed?: number): void => { if (sceneState.replayState !== null) sceneState.replayState.playing = true; sceneCall_record(prop, speed); };
        if (prop === 'replay_stop') return (): void => { sceneState.replayState = null; sceneCall_record(prop); };
        if (prop === 'replay_seek') return (at: number): void => { if (sceneState.replayState !== null) sceneState.replayState.at = at; sceneCall_record(prop, at); };
        if (prop === 'positions_get') return (): typeof sceneState.positions => sceneState.positions;
        if (prop === 'moving') return (): boolean => false;
        if (prop === 'holding_get') return (): boolean => false;
        return (...args: unknown[]): undefined => { sceneCall_record(prop, ...args); return undefined; };
      },
    });
  }
}

jest.unstable_mockModule('../../src/scene/chrisSpace.js', () => ({
  ChrisSpace: FakeChrisSpace,
  PHYSICS_DEFAULT: { charge: true, link: true, collide: true, gravity: false },
}));

const { DagModes } = await import('../../src/features/dag/modes.js');
const { DagPanel, dagView_lines } = await import('../../src/features/dag/panel.js');
const { DagRoster } = await import('../../src/features/dag/rosterLine.js');
const { FileCards } = await import('../../src/features/files/cards.js');
const { FileContent } = await import('../../src/features/files/content.js');
const { delimited_parse } = await import('../../src/features/files/csv.js');
const { jsonPretty_build } = await import('../../src/features/files/json.js');
const { FilesPanel } = await import('../../src/features/files/panel.js');
const { runLine_flagSet } = await import('../../src/features/files/runLine.js');
const { LauncherPanel } = await import('../../src/features/launcher/panel.js');
const { paneQuery_parse } = await import('../../src/features/pacs/paneQuery.js');
const { PacsPanel } = await import('../../src/features/pacs/panel.js');
const { seriesPulled_mark } = await import('../../src/features/pacs/series.js');
const { Level, listingTemplate_build } = await import('../../src/features/roster/level.js');
const { Listing } = await import('../../src/features/roster/listing.js');
const { UniverseLayoutMemory } = await import('../../src/features/universe/layoutMemory.js');
const { UniversePanel } = await import('../../src/features/universe/panel.js');
const { UniverseReplay } = await import('../../src/features/universe/replay.js');
const { UniverseTitle } = await import('../../src/features/universe/title.js');
const { UniverseVerbs } = await import('../../src/features/universe/verbs.js');

globalThis.ResizeObserver = class {
  constructor(public readonly cb?: ResizeObserverCallback) {}
  observe(): void { /* layout is simulated explicitly */ }
  unobserve(): void { /* layout is simulated explicitly */ }
  disconnect(): void { /* layout is simulated explicitly */ }
} as unknown as typeof ResizeObserver;

globalThis.IntersectionObserver = class {
  observe(): void { /* intersection is simulated explicitly */ }
  unobserve(): void { /* intersection is simulated explicitly */ }
  disconnect(): void { /* intersection is simulated explicitly */ }
  takeRecords(): IntersectionObserverEntry[] { return []; }
} as unknown as typeof IntersectionObserver;

function dagDom_make(): {
  root: HTMLElement;
  canvas: HTMLElement;
  title: HTMLElement;
  facts: HTMLElement;
  empty: HTMLElement;
  strategyPill: HTMLElement;
  feedList: HTMLElement;
  stateSpan: HTMLElement;
  modeSpan: HTMLElement;
} {
  const root = document.createElement('section');
  root.className = 'pane pane-dag';
  root.innerHTML = `
    <header>
      <span class="pane-title">DAG</span>
      <span class="pane-mode"></span>
      <span class="pane-state"></span>
    </header>
    <div class="dag-body">
      <aside class="mode-frame">
        <button class="dag-back">BACK</button>
        <button class="dag-strategy" data-feed-verb="strategy">RANKED</button>
        <button class="dag-projection" data-feed-verb="projection">3D</button>
        <button class="dag-draw" data-feed-verb="draw">SPHERES</button>
        <button class="dag-pulse" data-feed-verb="pulse">PULSE OFF</button>
        <button class="dag-scale" data-feed-verb="metric">TIME</button>
        <button class="dag-census" data-feed-verb="census">SHAPE</button>
        <button class="dag-gravity" data-feed-verb="gravity">GRAVITY OFF</button>
        <button class="dag-hue" data-feed-verb="hue">STATUS</button>
        <button class="runs-jump">JUMP TO</button>
        <button class="runs-clearnew">CLEAR NEW</button>
        <span class="mode-fill"></span>
      </aside>
      <div class="dag-canvas"></div>
      <div class="dag-facts-holder"><div class="dag-facts"></div></div>
      <div class="dag-empty"></div>
      <div class="dag-feeds-host"><div class="dag-feeds"></div></div>
    </div>
  `;
  document.body.append(root);
  return {
    root,
    canvas: root.querySelector('.dag-canvas') as HTMLElement,
    title: root.querySelector('.pane-title') as HTMLElement,
    facts: root.querySelector('.dag-facts') as HTMLElement,
    empty: root.querySelector('.dag-empty') as HTMLElement,
    strategyPill: root.querySelector('.dag-strategy') as HTMLElement,
    feedList: root.querySelector('.dag-feeds') as HTMLElement,
    stateSpan: root.querySelector('.pane-state') as HTMLElement,
    modeSpan: root.querySelector('.pane-mode') as HTMLElement,
  };
}

describe('DAG modes, roster line, and panel branch pins', () => {
  it('pins DagModes.feedModes_recall, feedMode_apply and modes_render across all verbs and DOM states', () => {
    sceneState.calls.length = 0;
    sceneState.strategy = 'ranked';
    sceneState.projection = '3d';
    sceneState.draw = 'spheres';
    sceneState.waveLoop = false;
    sceneState.census = false;
    sceneState.physics = { charge: true, link: true, collide: true, gravity: false };

    let currentModes = {
      strategy: 'ranked' as 'ranked' | 'molecule',
      projection: '3d' as '2d' | '3d',
      draw: 'spheres' as 'spheres' | 'stars',
      pulse: false,
      metric: 'time' as 'time' | 'size',
      census: false,
      gravity: false,
      hue: 'status' as 'status' | 'compute',
    };
    const commands: string[] = [];
    const graphShown: Array<{ model: FeedDagModel; wave?: boolean }> = [];
    let refreshed = 0;
    const modeSpan = document.createElement('span');
    const canvas = document.createElement('div');
    canvas.style.display = 'block';
    const hueLegend = new Map<string, string>();
    let lastModel: FeedDagModel | null = null;
    let computeKnown = false;
    let shownFeedId: number | null = 42;

    const face = {
      arrivals: new Set<number>(),
      canvas,
      chooser_show: (): void => undefined,
      get computeKnown(): boolean { return computeKnown; },
      feedView: { recall: () => ({ ...currentModes }) },
      feed_activate: (): void => undefined,
      feed_enter: (): void => undefined,
      feed_refresh: (): void => { refreshed++; },
      graph_show: (model: FeedDagModel, wave?: boolean): void => { graphShown.push({ model, wave }); },
      handlers: { command_run: (cmd: string): void => { commands.push(cmd); } },
      hueLegend,
      get lastModel(): FeedDagModel | null { return lastModel; },
      lastRoster: [],
      listing: {} as never,
      get modeSpan(): HTMLElement | null { return modeSpan; },
      paneRoot: null,
      rosterLine: {} as never,
      scene: new FakeChrisSpace(canvas) as never,
      get shownFeedId(): number | null { return shownFeedId; },
      stateSpan: null,
    };

    const modes = new DagModes(face as never);
    // First recall: was === null -> sets all scene modes, returns false
    expect(modes.feedModes_recall()).toBe(false);
    expect(modeSpan.outerHTML).toBe('<span></span>');

    // Second recall with identical modes: nothing called on scene, returns false
    sceneState.calls.length = 0;
    expect(modes.feedModes_recall()).toBe(false);
    expect(sceneState.calls).toHaveLength(0);

    // Third recall where strategy, projection, pulse, census, gravity move, then metric/hue/draw move one by one
    currentModes = { ...currentModes, strategy: 'molecule', projection: '2d', pulse: true, census: true, gravity: true };
    expect(modes.feedModes_recall()).toBe(false);
    expect(modeSpan.textContent).toBe('MOLECULE · 2D · CENSUS · PULSE · GRAVITY');

    currentModes = { ...currentModes, metric: 'size' };
    expect(modes.feedModes_recall()).toBe(true);
    expect(modeSpan.textContent).toBe('MOLECULE · 2D · SIZE · CENSUS · PULSE · GRAVITY');

    currentModes = { ...currentModes, hue: 'compute' };
    expect(modes.feedModes_recall()).toBe(true);
    expect(modeSpan.querySelector('.pane-legend')?.textContent).toBe(' · COMPUTE (none reported)');

    currentModes = { ...currentModes, draw: 'stars' };
    expect(modes.feedModes_recall()).toBe(true);

    // feedMode_apply for every verb, first with lastModel === null, then with a model
    modes.feedMode_apply('strategy', { ...currentModes, strategy: 'ranked' });
    modes.feedMode_apply('projection', { ...currentModes, projection: '3d' });
    modes.feedMode_apply('draw', { ...currentModes, draw: 'spheres' });
    modes.feedMode_apply('pulse', { ...currentModes, pulse: false });
    modes.feedMode_apply('census', { ...currentModes, census: false });
    modes.feedMode_apply('gravity', { ...currentModes, gravity: false });
    modes.feedMode_apply('metric', { ...currentModes, metric: 'time' });
    expect(graphShown).toHaveLength(0);

    // Hue compute when computeKnown === false, shownFeedId !== null, canvas shown -> triggers proc refresh
    modes.feedMode_apply('hue', { ...currentModes, strategy: 'ranked', projection: '3d', pulse: false, census: false, gravity: false, metric: 'time', hue: 'compute' });
    expect(commands).toEqual(['proc refresh 42']);
    expect(refreshed).toBe(1);
    expect(modeSpan.querySelector('.pane-legend')?.textContent).toBe('COMPUTE (re-reading the feed\u2026)');

    // Now with lastModel present and hueLegend populated
    lastModel = { feedId: 42, feedName: 'Brain', nodes: [] };
    hueLegend.set('titan', 'rgb(1, 2, 3)');
    computeKnown = true;
    modes.rereading_end();
    modes.feedMode_apply('draw', { ...currentModes, draw: 'stars' });
    modes.feedMode_apply('metric', { ...currentModes, metric: 'size' });
    modes.feedMode_apply('hue', { ...currentModes, hue: 'compute' });
    expect(graphShown).toHaveLength(3);
    expect(modeSpan.querySelector('.legend-swatch')).not.toBeNull();

    // Hue status and canvas display none / shownFeedId null guards
    shownFeedId = null;
    computeKnown = false;
    modes.feedMode_apply('hue', { ...currentModes, hue: 'status' });
    canvas.style.display = 'none';
    shownFeedId = 42;
    modes.feedMode_apply('hue', { ...currentModes, hue: 'compute' });
    expect(commands).toHaveLength(1);

    // Null modeSpan guard
    const nullSpanFace = { ...face, get modeSpan(): null { return null; } };
    const nullModes = new DagModes(nullSpanFace as never);
    nullModes.modes_render();
  });

  it('pins DagRoster.feedAsk_take across empty asks, single/multi feed.list, and refused asks with connected/disconnected note', () => {
    const chosen: FeedListEntry[][] = [];
    const commands: string[] = [];
    const arrivals = new Set<number>();
    const face = {
      arrivals,
      chooser_show: (feeds: FeedListEntry[]): void => { chosen.push(feeds); },
      handlers: { command_run: (cmd: string): void => { commands.push(cmd); } },
      lastRoster: [{ id: 10, title: 'old', owner: 'u', createdAt: '2026-11-01', status: 'finishedSuccessfully', jobs: 1 }] as FeedListEntry[],
    };
    const roster = new DagRoster(face as never);

    // 1. feedAsks empty -> false
    expect(roster.feedAsk_take({ status: 'ok', rendered: '' } as WireEnvelope)).toBe(false);

    // Register ask for feed 77 via filterMiss_note
    const note = roster.filterMiss_note('feed_77');
    document.body.append(note);
    expect(commands).toEqual(['proc feeds 77']);

    // 2. feed.list with 0 or 2 entries -> false
    expect(roster.feedAsk_take({ status: 'ok', rendered: '', model: { kind: 'feed.list', data: { feeds: [] } } } as WireEnvelope)).toBe(false);
    // 3. feed.list with 1 entry whose id was not asked -> false
    const entry99: FeedListEntry = { id: 99, title: 'f99', owner: 'u', createdAt: '2026-11-01', status: 'finishedSuccessfully', jobs: 1 };
    expect(roster.feedAsk_take({ status: 'ok', rendered: '', model: { kind: 'feed.list', data: { feeds: [entry99] } } } as WireEnvelope)).toBe(false);

    // 4. feed.list with asked entry 77 -> true, joins roster, second time returns false
    const entry77: FeedListEntry = { id: 77, title: 'f77', owner: 'u', createdAt: '2026-11-01', status: 'finishedSuccessfully', jobs: 1 };
    expect(roster.feedAsk_take({ status: 'ok', rendered: '', model: { kind: 'feed.list', data: { feeds: [entry77] } } } as WireEnvelope)).toBe(true);
    expect(arrivals.has(77)).toBe(true);
    expect(chosen[0]?.map((f) => f.id)).toEqual([10, 77]);
    expect(roster.feedAsk_take({ status: 'ok', rendered: '', model: { kind: 'feed.list', data: { feeds: [entry77] } } } as WireEnvelope)).toBe(false);

    // 5. Error envelopes for a second asked feed 88
    const note88 = roster.filterMiss_note('88');
    document.body.append(note88);
    expect(roster.feedAsk_take({ status: 'ok', rendered: 'ok' } as WireEnvelope)).toBe(false);
    expect(roster.feedAsk_take({ status: 'error', rendered: 'err', model: { kind: 'other', data: {} } } as WireEnvelope)).toBe(false);
    expect(roster.feedAsk_take({ status: 'error', rendered: 'nothing named here', renderedErr: '' } as WireEnvelope)).toBe(false);
    expect(roster.feedAsk_take({ status: 'error', rendered: 'feed_999 not found', renderedErr: '' } as WireEnvelope)).toBe(false);
    expect(roster.feedAsk_take({ status: 'error', rendered: '', renderedErr: 'proc feeds: feed_88 was not found' } as WireEnvelope)).toBe(true);
    expect(note88.textContent).toBe('proc feeds: feed_88 was not found');
    // Second error for 88 is ignored because feedAsks.get(88) !== null
    expect(roster.feedAsk_take({ status: 'error', rendered: '', renderedErr: 'proc feeds: feed_88 again' } as WireEnvelope)).toBe(false);

    // Disconnected note branch
    const note89 = roster.filterMiss_note('89');
    note89.remove();
    expect(roster.feedAsk_take({ status: 'error', rendered: '', renderedErr: '' } as WireEnvelope)).toBe(false);
    expect(roster.feedAsk_take({ status: 'error', rendered: 'feed_89 refused' } as WireEnvelope)).toBe(true);
    note.remove();
    note88.remove();
  });

  it('pins DagPanel envelope_observe, feedDag_take, graph_show and promptContext_observe across all branches', () => {
    const dom = dagDom_make();
    const commands: string[] = [];
    let feedShownCalls = 0;
    const panel = new DagPanel(
      dom.canvas,
      dom.title,
      dom.facts,
      dom.empty,
      dom.strategyPill,
      dom.feedList,
      {
        command_run: (cmd: string): void => { commands.push(cmd); },
        node_enter: (): void => undefined,
        feed_shown: (): void => { feedShownCalls++; },
      },
    );

    // 1. Roster request and refusal -> sets rosterProgress, then promptContext_observe updates & completes warming
    panel.feedsChooser_request();
    panel.envelope_observe({ status: 'error', rendered: 'still warming (10/100, 10%)' } as WireEnvelope);
    expect(dom.feedList.querySelector('.feedlist-warming')?.textContent).toContain('INDEX WARMING');

    // Ask for feed 404 via rosterLine.filterMiss_note so envelope_observe hits L443 (rosterLine.feedAsk_take returns true)
    (panel as unknown as { rosterLine: InstanceType<typeof DagRoster> }).rosterLine.filterMiss_note('404');
    panel.envelope_observe({ status: 'error', rendered: 'feed_404 not found' } as WireEnvelope);

    panel.promptContext_observe({
      cwd: '/home/u',
      procWarmup: { loaded: 25, total: 100, sweeping: true, arrived: [] },
    } as unknown as PromptContext);
    expect(dom.feedList.querySelector('.feedlist-warming')?.textContent).toBe(
      'INDEX WARMING \u2014 25/100 (25%). The roster opens when the index is whole.',
    );

    panel.promptContext_observe({
      cwd: '/home/u',
      procWarmup: { loaded: 100, total: 100, sweeping: false, state: 'cached', arrived: [5] },
    } as unknown as PromptContext);
    expect(commands.at(-1)).toBe('proc feeds');

    // 2. Roster listing lands with a `new: true` feed
    const feedEntry: FeedListEntry = {
      id: 21,
      title: 'Run 21',
      owner: 'u',
      createdAt: '2026-11-01',
      status: 'running',
      jobs: 1,
      new: true,
    };
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.list', data: { feeds: [feedEntry] } },
    } as WireEnvelope);

    // 3. Pending feed request refusal (with empty rendered and renderedErr)
    panel.feed_enter(21);
    panel.envelope_observe({ status: 'error' } as WireEnvelope);
    expect(dom.empty.textContent).toContain('FEED 21: NOT AVAILABLE');

    // 4. feed.indexing envelope & promptContext walk progress (with and without failed)
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.indexing', data: { feedId: 21, loaded: 2, total: 10 } },
    } as WireEnvelope);
    panel.promptContext_observe({
      cwd: '/home/u',
      procWarmup: { feed: { id: 21, loaded: 5, total: 10 } },
    } as unknown as PromptContext);
    expect(dom.empty.textContent).toContain('5 / 10');
    panel.promptContext_observe({
      cwd: '/home/u',
      procWarmup: { feeds: [{ id: 21, loaded: 6, total: 10, failed: 'timeout' }] },
    } as unknown as PromptContext);
    expect(dom.empty.textContent).toContain('TIMEOUT');

    // 5. feed.dag invalid schema ignored, then valid feed.dag arrives (clears unseen mark, renders graph_show)
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.dag', data: { bad: true } },
    } as WireEnvelope);

    const model21: FeedDagModel = {
      feedId: 21,
      feedName: 'Run 21',
      nodes: [
        {
          id: 'n1',
          instanceId: 101,
          pluginName: 'pl-dircopy',
          pluginVersion: '1.0',
          title: 'root',
          label: 'root',
          status: 'finishedSuccessfully',
          parentId: null,
          parentIds: [],
          joinParentIds: [],
          vfsPath: '/proc/jobs/feed_21/pl-dircopy_101/data',
          computeResource: 'titan',
          outputBytes: 1024,
          durationSec: 500,
        } as unknown as FeedDagModel['nodes'][number],
      ],
    };
    (panel as unknown as { requestedFeedId: number | null }).requestedFeedId = 21;
    (panel as unknown as { modes: { metricMode: 'time' | 'size'; hueMode: 'status' | 'compute' } }).modes.hueMode = 'compute';
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.dag', data: model21 },
    } as WireEnvelope);
    expect(feedShownCalls).toBe(1);
    expect(commands).toContain('proc seen feed_21');

    // Unasked feed.list while canvas is shown -> ignored at L449
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.list', data: { feeds: [] } },
    } as WireEnvelope);

    // Select node n1 so factsShown is set, then re-send slightly different shape (extra node) so graph_show runs while factsShown is in factsPayloads (L733)
    const fakeScene = (panel as unknown as { scene: FakeChrisSpace }).scene;
    fakeScene['hooks']?.['select']?.({ id: 'n1', label: 'root', parentIds: [] });
    const model21WithN2: FeedDagModel = {
      feedId: 21,
      feedName: 'Run 21',
      nodes: [
        ...model21.nodes,
        {
          id: 'n2',
          instanceId: 102,
          pluginName: 'pl-other',
          pluginVersion: '1.0',
          title: 'step',
          label: 'step',
          status: 'started',
          parentId: 'n1',
          parentIds: ['n1'],
          joinParentIds: [],
          vfsPath: '/proc/jobs/feed_21/pl-other_102/data',
        } as unknown as FeedDagModel['nodes'][number],
      ],
    };
    (panel as unknown as { modes: { metricMode: 'time' | 'size'; hueMode: 'status' | 'compute' } }).modes.metricMode = 'size';
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.dag', data: model21WithN2 },
    } as WireEnvelope);
    // Re-send same shape model21WithN2 -> patches in place
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.dag', data: model21WithN2 },
    } as WireEnvelope);

    // Send model21 with different nodes (no compute, no metric data, n1 gone) -> graph_show clears factsShown
    const model21Changed: FeedDagModel = {
      feedId: 21,
      feedName: 'Run 21',
      nodes: [
        {
          id: 'n2',
          instanceId: 102,
          pluginName: 'pl-other',
          pluginVersion: '1.0',
          title: 'step',
          label: 'step',
          status: 'started',
          parentId: null,
          parentIds: [],
          joinParentIds: [],
          vfsPath: '/proc/jobs/feed_21/pl-other_102/data',
        } as unknown as FeedDagModel['nodes'][number],
      ],
    };
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.dag', data: model21Changed },
    } as WireEnvelope);

    // Different feed (feed 22) with jumpNode pending: first selectionResult false, then true with enterAfterJump true and false
    panel.target_jumpTo('feed_22');
    (panel as unknown as { jump: { jumpNode: number | null; enterAfterJump: boolean } }).jump.jumpNode = 202;
    (panel as unknown as { jump: { jumpNode: number | null; enterAfterJump: boolean } }).jump.enterAfterJump = true;
    sceneState.selectionResult = false;
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: {
        kind: 'feed.dag',
        data: {
          feedId: 22,
          feedName: 'Run 22',
          nodes: [{ id: '202', instanceId: 202, pluginName: 'pl-a', pluginVersion: '1', title: 't', label: 't', status: 'started', parentId: null, parentIds: [], joinParentIds: [], vfsPath: '/a' }],
        },
      },
    } as WireEnvelope);
    sceneState.selectionResult = true;
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: {
        kind: 'feed.dag',
        data: {
          feedId: 22,
          feedName: 'Run 22',
          nodes: [{ id: '202', instanceId: 202, pluginName: 'pl-a', pluginVersion: '1', title: 't', label: 't', status: 'started', parentId: null, parentIds: [], joinParentIds: [], vfsPath: '/a' }],
        },
      },
    } as WireEnvelope);
    (panel as unknown as { jump: { jumpNode: number | null; enterAfterJump: boolean } }).jump.jumpNode = 202;
    (panel as unknown as { jump: { jumpNode: number | null; enterAfterJump: boolean } }).jump.enterAfterJump = false;
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: {
        kind: 'feed.dag',
        data: {
          feedId: 22,
          feedName: 'Run 22',
          nodes: [{ id: '202', instanceId: 202, pluginName: 'pl-a', pluginVersion: '1', title: 't', label: 't', status: 'started', parentId: null, parentIds: [], joinParentIds: [], vfsPath: '/a' }],
        },
      },
    } as WireEnvelope);

    // Follow guard drop branch: hand-pick feed 30 while requestedFeedId is 22, then 22 arrives late
    (panel as unknown as { requestedFeedId: number | null }).requestedFeedId = 22;
    panel.feed_enter(30);
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.dag', data: { feedId: 22, feedName: 'Late 22', nodes: [] } },
    } as WireEnvelope);
    // Complete feed 30 arrival so pendingFeedId is null and graph is on stage
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'feed.dag', data: { feedId: 30, feedName: 'Run 30', nodes: [] } },
    } as WireEnvelope);

    // promptContext_observe cwd follow branches:
    // 1. Not moved
    panel.promptContext_observe({ cwd: '/home/u' } as PromptContext);
    // 2. Moved to non-feed cwd
    panel.promptContext_observe({ cwd: '/home/u/other' } as PromptContext);
    // 3. Moved to shownFeedId (30)
    panel.promptContext_observe({ cwd: '/proc/jobs/feed_30' } as PromptContext);
    // 4. Moved to pinnedFeedId when shownFeedId differs
    (panel as unknown as { shownFeedId: number | null; pinnedFeedId: number | null }).shownFeedId = 99;
    (panel as unknown as { shownFeedId: number | null; pinnedFeedId: number | null }).pinnedFeedId = 30;
    panel.promptContext_observe({ cwd: '/proc/jobs/feed_30/sub' } as PromptContext);
    // 5. Moved to a new feed 55 -> requests diagram
    panel.promptContext_observe({ cwd: '/proc/jobs/feed_55' } as PromptContext);
    expect(commands.at(-1)).toBe('feed diagram feed_55');
    // 6. Disconnected canvas guard
    dom.root.remove();
    panel.promptContext_observe({ cwd: '/proc/jobs/feed_56' } as PromptContext);

    expect(dagView_lines({ layout: 'ranked', projection: '3d', scale: 'time', hue: 'status', census: 'shape', place: 'feed_30' })).toContain('dag select feed_30');
    panel.dispose();
  });
});

describe('Files cards, content, csv, json, panel and runLine branch pins', () => {
  it('pins FileCards.thumb_build across DICOM series, plugins, pipelines, cached heads, images, and text heads', async () => {
    const container = document.createElement('div');
    let headReply = 'hello world\n';
    let headReject = false;
    const preview = {
      imageUrl: (p: string): string => `/img${p}`,
      download: (): void => undefined,
      textHead: async (): Promise<string> => {
        if (headReject) throw new Error('network');
        return headReply;
      },
      pipelineGlimpse: async (): Promise<null> => null,
    };
    const face = {
      action_send: (): void => undefined,
      container,
      contentRelease: null,
      contentRelease_run: (): void => undefined,
      content_show: (): void => undefined,
      contentShown: false,
      denied: new Set<string>(),
      diagram_declare: (): void => undefined,
      listing_restore: (): void => undefined,
      preview,
      viewMode: 'preview' as const,
    };
    const cards = new FileCards(face);
    const build = (path: string, item: Partial<FsListingEntry>): HTMLElement =>
      (cards as unknown as { thumb_build: (p: string, i: FsListingEntry) => HTMLElement }).thumb_build(path, {
        name: path.split('/').pop() ?? '',
        type: 'file',
        size: 100,
        owner: 'u',
        date: '2026-11-01',
        ...item,
      } as FsListingEntry);

    // 1. DICOM series folder with description and DICOM file without description
    const dcmSeries = build('/a/0001-T1_MPRAGE-abcdef0', { name: '0001-T1_MPRAGE-abcdef0', type: 'dir' });
    expect(dcmSeries.querySelector('.thumb-series-text')?.textContent).toBe('T1 MPRAGE');
    const dcmFile = build('/a/slice.dcm', { name: 'slice.dcm', type: 'file' });
    expect(dcmFile.querySelector('.thumb-series-mark')?.textContent).toBe('DCM');
    expect(dcmFile.querySelector('.thumb-series-text')).toBeNull();

    // 2. Directory (not file/plugin/pipeline) -> glyph
    const dirThumb = build('/a/sub', { name: 'sub', type: 'dir' });
    expect(dirThumb.textContent).not.toBe('');

    // 3. Plugin -> single-node SVG graph
    const pluginThumb = build('/bin/pl-dircopy', { name: 'pl-dircopy', type: 'plugin' });
    expect(pluginThumb.querySelector('svg')).not.toBeNull();

    // 4. Pipeline -> wired for pipeline glimpse
    const pipeThumb = build('/bin/pipe-a', { name: 'pipe-a', type: 'pipeline' });
    expect(pipeThumb.classList.contains('thumb-wait')).toBe(true);

    // 5. Unsupported large binary file -> glyph
    const binThumb = build('/a/archive.zip', { name: 'archive.zip', type: 'file', size: 500 });
    expect(binThumb.classList.contains('thumb-wait')).toBe(false);

    // 6. Image file -> load and error events on img, reading entry.name lazily when seen
    const imgEntry: FsListingEntry = { name: 'pic.png', type: 'file', size: 500, owner: 'ada', date: '2026-11-01' };
    const imgThumb = (cards as unknown as { thumb_build: (p: string, i: FsListingEntry) => HTMLElement }).thumb_build('/a/pic.png', imgEntry);
    imgEntry.name = 'renamed-pic.png';
    imgThumb.dispatchEvent(new CustomEvent('files:thumb-seen'));
    const img = imgThumb.querySelector('img') as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.alt).toBe('renamed-pic.png');
    img.dispatchEvent(new Event('load'));
    expect(imgThumb.classList.contains('thumb-wait')).toBe(false);
    img.dispatchEvent(new Event('error'));
    expect(imgThumb.querySelector('img')).toBeNull();

    // 7. Text file -> loads head, caches it, second call reads from headCache
    const txtThumb = build('/a/readme.txt', { name: 'readme.txt', type: 'file', size: 100 });
    txtThumb.dispatchEvent(new CustomEvent('files:thumb-seen'));
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(txtThumb.querySelector('pre')?.textContent).toBe('hello world\n');

    const cachedThumb = build('/a/readme.txt', { name: 'readme.txt', type: 'file', size: 100 });
    expect(cachedThumb.querySelector('pre')?.textContent).toBe('hello world\n');

    // 8. Empty / binary text head and cache eviction (>= 400 entries) + rejection
    const cacheMap = (cards as unknown as { headCache: Map<string, string> }).headCache;
    for (let i = 0; i < 405; i++) cacheMap.set(`/fill/${i}`, 'x');
    expect(cacheMap.size).toBeGreaterThanOrEqual(405);
    headReply = '   ';
    const emptyTxt = build('/a/blank', { name: 'blank', type: 'file', size: 10 });
    emptyTxt.dispatchEvent(new CustomEvent('files:thumb-seen'));
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(emptyTxt.querySelector('pre')).toBeNull();
    expect(cacheMap.size).toBe(1);

    headReject = true;
    const errTxt = build('/a/fail.md', { name: 'fail.md', type: 'file', size: 10 });
    errTxt.dispatchEvent(new CustomEvent('files:thumb-seen'));
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(errTxt.classList.contains('thumb-wait')).toBe(false);
    cards.observer_drop();
  });

  it('pins FileContent.content_show across JSON pretty/raw toggle, Markdown source/rendered toggle, and syntax colouring', async () => {
    const parent = document.createElement('div');
    const container = document.createElement('div');
    parent.append(container);
    document.body.append(parent);
    const shownCalls: Array<{ path: string; raw?: boolean; rendered?: boolean }> = [];
    let restored = 0;
    const face = {
      action_send: (): void => undefined,
      container,
      contentRelease: null,
      contentRelease_run: (): void => undefined,
      content_show: (path: string, _content: string, raw?: boolean, rendered?: boolean): void => {
        shownCalls.push({ path, raw, rendered });
      },
      contentShown: false,
      denied: new Set<string>(),
      diagram_declare: (): void => undefined,
      listing_restore: (): void => { restored++; },
      preview: null,
      viewMode: 'list' as const,
    };
    const content = new FileContent(face);

    // 1. JSON pretty & raw toggle + CLOSE pill
    content.content_show('/a/data.json', '{"a":1}', false, false);
    const buttons1 = [...container.querySelectorAll('header button')];
    expect(buttons1.map((b) => b.textContent)).toEqual(['RAW', 'CLOSE']);
    buttons1[0]?.click();
    buttons1[1]?.click();
    expect(shownCalls.at(-1)).toEqual({ path: '/a/data.json', raw: true, rendered: undefined });
    expect(restored).toBe(1);

    content.content_show('/a/data.json', '{"a":1}', true, false);
    expect(container.querySelector('header button')?.textContent).toBe('PRETTY');

    // 2. Markdown source & rendered toggle (connected and disconnected)
    content.content_show('/a/guide.md', '# Heading\n', false, false);
    const renderBtn = container.querySelector<HTMLButtonElement>('.files-render-pill');
    expect(renderBtn?.textContent).toBe('RENDERED');
    renderBtn?.click();
    expect(shownCalls.at(-1)).toEqual({ path: '/a/guide.md', raw: false, rendered: true });

    content.content_show('/a/guide.md', '# Heading\n', false, true);
    expect(container.querySelector<HTMLButtonElement>('.files-render-pill')?.textContent).toBe('SOURCE');
    await new Promise<void>((r) => setTimeout(r, 50));

    // Disconnected body before document_render resolves -> hits L270(if#0)
    content.content_show('/a/guide.md', '# Heading\n', false, true);
    container.replaceChildren();
    await new Promise<void>((r) => setTimeout(r, 50));

    // 3. Source syntax colouring with and without a .more-chip present
    content.content_show('/a/script.ts', 'const x = 1;\n', false, false);
    await new Promise<void>((r) => setTimeout(r, 50));
    content.content_show('/a/script.ts', 'const x = 1;\n', false, false);
    const pre = container.querySelector('pre.files-content');
    pre?.querySelector(':scope > .more-chip')?.remove();
    await new Promise<void>((r) => setTimeout(r, 50));
    parent.remove();
  });

  it('pins delimited_parse, jsonPretty_build, runLine_flagSet and FilesPanel constructor edge branches', () => {
    // delimited_parse: CR-only line ending and unclosed quote at EOF
    expect(delimited_parse('a,b\rc,d', ',')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(delimited_parse('"unterminated', ',')).toEqual([['unterminated']]);

    // jsonPretty_build: leading whitespace/text before first token and no trailing text
    const frag = jsonPretty_build('true');
    expect(frag?.textContent).toBe('true');

    // runLine_flagSet: replacing duplicate flags so the second occurrence hits `if (!placed)` false branch
    expect(runLine_flagSet('pl-a --flag old1 --flag old2', '--flag', 'new'))
      .toBe('pl-a --flag new');

    // FilesPanel: catalogue option, viewPill cycling,home/updir/denied row classes, indicated and selectionVerbs
    const root = document.createElement('section');
    root.className = 'pane pane-files';
    root.innerHTML = `
      <span class="pane-state"></span>
      <span class="pane-mode"></span>
      <div class="files-body">
        <aside class="mode-frame">
          <button class="files-view">LIST</button>
          <button class="files-filter">FILTER</button>
          <button class="files-select">SELECT</button>
          <span class="mode-fill"></span>
        </aside>
        <div class="files-mount"></div>
      </div>
    `;
    document.body.append(root);
    const mount = root.querySelector('.files-mount') as HTMLElement;
    const panel = new FilesPanel(mount, (): void => undefined, null, { catalogue: true });
    expect(mount.parentElement?.classList.contains('files-catalogue')).toBe(true);

    const indicated: string[] = [];
    panel.rowVerbs_declare(() => [{ label: 'OPEN', run: (): void => undefined }], (_entry, path) => { indicated.push(path); });
    panel.selectionVerbs_declare((rows) => [{ label: `ACT ${rows.length}`, run: (): void => undefined }]);

    // Cycle view pill 3 times (list -> cards -> preview -> list)
    const viewPill = root.querySelector<HTMLButtonElement>('.files-view');
    viewPill?.click();
    viewPill?.click();
    viewPill?.click();

    panel.home_set('/home/ada');
    const listingEnvelope = {
      status: 'ok',
      rendered: '',
      model: {
        kind: 'fs.listing',
        data: [{
          path: '/home/ada/sub',
          fresh: true,
          items: [
            { name: 'secret.txt', type: 'file', size: 10, owner: 'ada', date: '2026-11-01' },
            { name: 'open.txt', type: 'file', size: 20, owner: 'ada', date: '2026-11-01' },
          ],
        }],
      },
    } as WireEnvelope;
    panel.envelope_observe(listingEnvelope);
    panel.contentRefused_show('/home/ada/sub/secret.txt', 'denied');
    panel.listing_restore();
    const deniedRow = mount.querySelector('.files-denied');
    expect(deniedRow).not.toBeNull();
    expect(deniedRow?.outerHTML).toContain('files-row files-type-file files-denied');
    expect(deniedRow?.outerHTML).toContain('data-path="/home/ada/sub/secret.txt"');
    // Catalogue has no lead rows; a non-catalogue FilesPanel has both ~ and ..
    const browserMount = document.createElement('div');
    root.querySelector('.files-body')?.append(browserMount);
    const browserPanel = new FilesPanel(browserMount, (): void => undefined);
    browserPanel.home_set('/home/ada');
    browserPanel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: {
        kind: 'fs.listing',
        data: [{
          path: '/home/ada/sub',
          fresh: true,
          items: [{ name: 'open.txt', type: 'file', size: 20, owner: 'ada', date: '2026-11-01' }],
        }],
      },
    } as WireEnvelope);
    expect(browserMount.querySelector('.files-lead-home')).not.toBeNull();
    expect(browserMount.querySelector('.files-lead-up')).not.toBeNull();
    browserPanel.content_release();

    // Indicate a row and trigger selection mode
    (panel as unknown as { listing: InstanceType<typeof Listing> }).listing.row_indicate('/home/ada/sub/open.txt');
    expect(indicated).toEqual(['/home/ada/sub/open.txt']);
    root.querySelector<HTMLButtonElement>('.files-select')?.click();
    mount.querySelector<HTMLElement>('[data-key="/home/ada/sub/open.txt"]')?.click();
    panel.content_release();
    root.remove();
  });
});

describe('Launcher, PACS, and Roster branch pins', () => {
  it('pins LauncherPanel.tile_build across wide, figures with/without open & errored, rows with/without open, arrived & errored, and about', async () => {
    const mount = document.createElement('section');
    mount.innerHTML = `
      <button class="launcher-start"></button>
      <div class="launcher-body"><div class="launcher-grid"></div></div>
    `;
    document.body.append(mount);
    const events: string[] = [];
    const panel = new LauncherPanel(mount, {
      tiles: async () => [
        {
          key: 'runs',
          name: 'RUNS',
          hue: '--harvestgold',
          numeral: '1',
          wide: true,
          verb: 'OPEN RUNS',
          enter: (): void => { events.push('enter-runs'); },
          about: { text: 'Recent runs.', list: ['item 1', 'item 2'] },
          figures: [
            { text: '3 LIVE' },
            { text: '1 ERRORED', errored: true, open: (): void => { events.push('fig-open'); } },
          ],
          rows: [
            { text: 'feed_1', arrived: true, errored: true, open: (): void => { events.push('row-open'); } },
            { text: 'readonly row' },
          ],
        },
        {
          key: 'files',
          name: 'FILES',
          hue: '--butter',
          numeral: '2',
          verb: 'OPEN FILES',
          enter: (): void => { events.push('enter-files'); },
          figures: [],
          rows: [],
        },
      ],
      leave: (): void => { events.push('leave'); },
      startHere_get: (): boolean => true,
      startHere_set: (): void => undefined,
    });
    panel.render();
    await new Promise<void>((r) => setTimeout(r, 10));

    const tiles = [...mount.querySelectorAll<HTMLElement>('.launcher-tile')];
    expect(tiles).toHaveLength(2);
    expect(tiles[0]?.classList.contains('launcher-tile-wide')).toBe(true);
    expect(tiles[1]?.classList.contains('launcher-tile-wide')).toBe(false);

    // Click figure button -> stops propagation, calls leave & fig-open, does not call enter-runs
    tiles[0]?.querySelector<HTMLElement>('button.launcher-figure')?.click();
    expect(events).toEqual(['leave', 'fig-open']);

    // Click row button -> stops propagation, calls leave & row-open
    tiles[0]?.querySelector<HTMLElement>('button.launcher-row')?.click();
    expect(events).toEqual(['leave', 'fig-open', 'leave', 'row-open']);

    // Click readonly row span -> ignored by tile click handler because closest('.launcher-row') matches
    tiles[0]?.querySelector<HTMLElement>('span.launcher-row')?.click();
    expect(events).toEqual(['leave', 'fig-open', 'leave', 'row-open']);

    // Click tile header name -> triggers tile enter
    tiles[0]?.querySelector<HTMLElement>('.launcher-name')?.click();
    expect(events).toEqual(['leave', 'fig-open', 'leave', 'row-open', 'leave', 'enter-runs']);
    mount.remove();
  });

  it('pins paneQuery_parse (line_isPlain), seriesPulled_mark, and PacsPanel.results_render outranking badge states', () => {
    // line_isPlain via paneQuery_parse: single quotes, escaped chars, double quotes with/without expansion, shell grammar
    expect(paneQuery_parse("pacs query 'PatientID:123;456'")).not.toBeNull();
    expect(paneQuery_parse('pacs query "PatientID:123"')).not.toBeNull();
    expect(paneQuery_parse('pacs query "PatientID:123$a"')).toBeNull();
    expect(paneQuery_parse('pacs query PatientID:123\\ 456')).not.toBeNull();
    expect(paneQuery_parse('pacs query PatientID:123; ls')).toBeNull();

    // seriesPulled_mark across unpulled, already pulled with new folderPath, and non-matching seriesUID
    const model: PacsQueryModel = {
      queryId: 9,
      vfsPath: '/net/pacs/queries/q_qid:9',
      pacsName: 'PACS',
      expression: 'MRN:1',
      patients: [{ mrn: '1', name: 'DOE^J', birthDate: '', sex: '', outcome: 'found', studies: 1 }],
      studies: [{
        studyUID: '1.2.3',
        vfsPath: '/net/pacs/queries/q_qid:9/Study_1',
        description: 'Brain',
        patientName: 'DOE^J',
        patientId: '1',
        date: '20260101',
        modalities: 'MR',
        accession: 'A1',
        series: [
          { seriesUID: 's1', description: 'T1', modality: 'MR', vfsPath: '/net/pacs/queries/q_qid:9/Study_1/Series_s1_T1', files: 10, pulled: true, pulledFiles: 10 },
          { seriesUID: 's2', description: 'T2', modality: 'MR', vfsPath: '/net/pacs/queries/q_qid:9/Study_1/Series_s2_T2', files: 5, pulled: false },
        ],
      }],
    } as unknown as PacsQueryModel;

    expect(seriesPulled_mark(model, 's1', 10, '/home/u/s1')).toBe(true);
    expect(seriesPulled_mark(model, 's1', 10, '/home/u/s1')).toBe(false);
    expect(seriesPulled_mark(model, 's2', 5)).toBe(true);

    // PacsPanel.results_render: repeat of same query where answer_outranksBadge holds (with and without pulledFiles) and where held badge is kept
    const page: string = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf-8');
    const holder = document.createElement('div');
    holder.innerHTML = page.replace(/<script[\s\S]*?<\/script>/g, '');
    const root = holder.querySelector('#pacs-workspace') as HTMLElement;
    document.body.append(root);
    const pacs = new PacsPanel(root, {
      command_run: (): void => undefined,
      command_show: (): void => undefined,
      query_submit: async () => [],
      pull_run: async () => [],
      note: (): void => undefined,
      workspace_close: (): void => undefined,
      image_open: (): void => undefined,
      dir_open: (): void => undefined,
      process_open: (): void => undefined,
      gather_add: (): void => undefined,
      gathered_is: (): boolean => false,
    } as never);

    const internal = pacs as unknown as {
      badges: { badgeStates: Map<string, { status: string; total?: number }> };
      results_render: (m: PacsQueryModel, o: null) => void;
    };
    internal.results_render(model, null);
    // Set s1 badge to 'error' (so pulled: true in model outranks it) and s2 to 'running' (not outranked when s2 is not pulled)
    model.studies[0]!.series[1]!.pulled = false;
    internal.badges.badgeStates.set('s1', { status: 'error' });
    internal.badges.badgeStates.set('s2', { status: 'running' });
    internal.results_render(model, null);
    expect(internal.badges.badgeStates.get('s1')).toEqual({ status: 'done', total: 10 });

    // Also test answer_outranksBadge when pulledFiles is undefined
    delete model.studies[0]!.series[0]!.pulledFiles;
    internal.badges.badgeStates.set('s1', { status: 'error' });
    internal.results_render(model, null);
    expect(internal.badges.badgeStates.get('s1')).toEqual({ status: 'done' });
    root.remove();
  });

  it('pins Level.rows_draw, listingTemplate_build and Listing.shed_fit across column shedding and restoration', () => {
    const root = document.createElement('div');
    root.className = 'workspace-pane';
    root.innerHTML = `
      <span class="pane-state"></span>
      <button class="test-filter">FILTER</button>
      <button class="test-refresh">REFRESH</button>
      <button class="test-select">SELECT</button>
      <aside class="mode-frame"><button class="roster-columns">COLUMNS</button><span class="mode-fill"></span></aside>
      <div class="mount"></div>
    `;
    document.body.append(root);
    const mount = root.querySelector('.mount') as HTMLElement;
    let refreshed = 0;

    const listing = new Listing<{ id: string; a: string; b: string }>({
      mount,
      chrome: { root, prefix: 'test' },
      key: (r) => r.id,
      refresh: (): void => { refreshed++; },
      selection: { verbs: () => [] },
      traits: [
        { key: 'a', label: 'A', className: 'ca', width: '1fr', cell: (r) => r.a },
        { key: 'b', label: 'B', className: 'cb', width: '8em', shed: 1, cell: (r) => r.b },
      ],
    });
    listing.rows_set([{ key: 'main', rows: [{ id: '1', a: 'alpha', b: 'beta' }] }], { field: 'f1' });

    // Click refresh and select, and dispatch argus:roster sort with default dir
    root.querySelector<HTMLButtonElement>('.test-refresh')?.click();
    expect(refreshed).toBe(1);
    root.dispatchEvent(new CustomEvent('argus:roster', { detail: { op: 'sort', key: 'a' } }));

    // Simulate narrow clientWidth so shed_fit sheds column 'b', then wide clientWidth so it restores
    const caps = mount.querySelector<HTMLElement>('.roster-caps') as HTMLElement;
    let currentClientWidth = 100;
    let currentScrollWidth = 200;
    Object.defineProperty(caps, 'clientWidth', { get: () => currentClientWidth, configurable: true });
    Object.defineProperty(caps, 'scrollWidth', { get: () => currentScrollWidth, configurable: true });

    const callShed = (force?: boolean): void => {
      (listing as unknown as { shed_fit: (f?: boolean) => void }).shed_fit(force);
    };
    callShed();
    // Same width without force -> early exit hiding caps
    callShed(false);
    // Wide enough -> fits immediately without shedding
    currentClientWidth = 300;
    currentScrollWidth = 200;
    callShed(true);

    expect(listingTemplate_build([{ key: 'a', label: 'A', className: 'ca', width: '1fr', cell: () => '' }], undefined, new Map([['a', 120]])))
      .toBe('minmax(120px, 1fr)');
    expect(Level).toBeDefined();
    listing.hold_release();
    root.remove();
  });
});

describe('Universe layoutMemory, panel, replay, title and verbs branch pins', () => {
  it('pins UniverseLayoutMemory.sessionLayout_take across laying wait, null positions, recalled skip, quota throw and active seeding', () => {
    const commands: string[] = [];
    const painted: Array<{ fit: boolean; mode: string }> = [];
    const seeded: Array<Record<string, [number, number, number]>> = [];
    const stored = new Map<string, string>();
    let throwOnSet = false;
    let shown = true;
    let arrangement = 'galaxy' as const;

    const face = {
      get arrangement() { return arrangement; },
      cluster: null,
      entering: null,
      handlers: { command_run: (cmd: string): void => { commands.push(cmd); } },
      inside: null,
      scale: 'jobs' as const,
      scene: { positions_seed: (pos: Record<string, [number, number, number]>): void => { seeded.push(pos); } },
      get shown() { return shown; },
      space_paint: (fit: boolean, mode: string): void => { painted.push({ fit, mode }); },
      store: {
        getItem: (k: string): string | null => stored.get(k) ?? null,
        setItem: (k: string, v: string): void => {
          if (throwOnSet) throw new Error('quota');
          stored.set(k, v);
        },
      },
      storeKey: 'argus.universe.ada',
      view: 'feeds' as const,
      wait: { show: (): void => undefined, hide: (): void => undefined },
    };

    const memory = new UniverseLayoutMemory(face as never);
    jest.useFakeTimers();
    try {
      // 1. positions === null && laying !== null -> holds sessionWait
      memory.sessionLayout_take('galaxy', null, { nodes: 50, fraction: 0.4 });
      expect(memory.sessionPlaces.get('galaxy')).toBeNull();

      // 2. positions === null && laying === null after waiting -> ends wait and paints full; then again when shown === false
      memory.sessionLayout_take('galaxy', null, null);
      expect(painted).toEqual([{ fit: true, mode: 'full' }]);
      shown = false;
      memory.sessionLayout_take('galaxy', null, null);
      shown = true;

      // 3. Unknown layout name -> ignored; null storeKey -> positionsKey_derive returns null (L228)
      memory.sessionLayout_take('unknown-name', { a: [1, 2, 3] });
      face.storeKey = null as unknown as string;
      memory.sessionLayout_take('galaxy', { a: [1, 2, 3] });
      face.storeKey = 'argus.universe.ada';
      expect(seeded).toHaveLength(0);

      // 4. Throw on store.setItem -> returns early without seeding
      throwOnSet = true;
      memory.sessionLayout_take('galaxy', { a: [1, 2, 3] });
      expect(seeded).toHaveLength(0);

      // 5. Successful store & active layout on stage -> seeds and paints 'new'; also for non-active layout (spokes while on galaxy -> L239 false)
      throwOnSet = false;
      memory.sessionLayout_take('spokes', { a: [1, 2, 3] });
      expect(seeded).toHaveLength(0);
      memory.sessionLayout_take('galaxy', { a: [1, 2, 3] });
      expect(seeded).toHaveLength(1);
      expect(painted.at(-1)).toEqual({ fit: false, mode: 'new' });

      // 6. Second take when positions_recalled is already in store -> skips
      memory.sessionLayout_take('galaxy', { a: [4, 5, 6] });
      expect(seeded).toHaveLength(1);
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('pins UniverseReplay.replay_start, UniverseTitle.title_paint, UniverseVerbs.verb_replay and UniversePanel methods', () => {
    sceneState.replayState = null;
    const mount = {
      canvas: document.createElement('div'),
      frame: document.createElement('aside'),
      title: document.createElement('span'),
      state: document.createElement('span'),
      empty: document.createElement('div'),
      projectionPill: document.createElement('button'),
      refreshPill: document.createElement('button'),
      replayPill: document.createElement('button'),
      scalePill: document.createElement('button'),
      viewPill: document.createElement('button'),
      gravityPill: document.createElement('button'),
      densityPill: document.createElement('button'),
      drawPill: document.createElement('button'),
      captionsPill: document.createElement('button'),
      arrangementPill: document.createElement('button'),
      facts: document.createElement('div'),
      backPill: document.createElement('button'),
      openPill: document.createElement('button'),
    };
    const commands: string[] = [];
    const openedFeeds: number[] = [];
    const storeMap = new Map<string, string>();
    const panel = new UniversePanel(
      mount,
      {
        command_run: (cmd: string): void => { commands.push(cmd); },
        feed_open: (id: number): void => { openedFeeds.push(id); },
      },
      {
        getItem: (k: string): string | null => storeMap.get(k) ?? null,
        setItem: (k: string, v: string): void => { storeMap.set(k, v); },
      },
    );

    // 1. promptContext_observe: warming progress (and duplicate warming string), sweep completion, and whole re-ask on arrivals/feedsCount move
    panel.promptContext_observe({
      user: 'ada',
      uri: 'chris:// local',
      cwd: '/home/ada',
      procWarmup: { loaded: 10, total: 50, sweeping: true },
    } as unknown as PromptContext);
    panel.promptContext_observe({
      user: 'ada',
      uri: 'chris:// local',
      cwd: '/home/ada',
      procWarmup: { loaded: 10, total: 50, sweeping: true },
    } as unknown as PromptContext);
    expect(mount.title.textContent).toContain('INDEX WARMING 10/50 (20%)');

    // Empty feeds replay guard (L78 of replay.ts)
    expect(panel.control('replay', [])).toContain('does not say when its feeds were made');

    // Feed universe data so panel.shown becomes true
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: {
        kind: 'proc.universe',
        data: {
          whole: false,
          feeds: [
            { id: 1, title: 'F1', jobs: 2, status: 'finishedSuccessfully', createdAt: '2026-10-01T00:00:00Z', chain: ['pl-a'], groups: [{ plugin: 'pl-a', status: 'finishedSuccessfully', count: 2, parent: null }] },
          ],
        },
      },
    } as unknown as WireEnvelope);

    // Sweep finishes while shown && !whole -> triggers request()
    panel.promptContext_observe({
      user: 'ada',
      uri: 'chris://local',
      cwd: '/home/ada',
      procWarmup: { loaded: 50, total: 50, sweeping: false, state: 'cached' },
    } as unknown as PromptContext);
    expect(commands).toContain('proc universe');

    // Now mark whole: true via envelope, then trigger arrivals move in promptContext_observe
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: {
        kind: 'proc.universe',
        data: {
          whole: true,
          feeds: [
            { id: 1, title: 'F1', jobs: 2, status: 'finishedSuccessfully', createdAt: '2026-10-01T00:00:00Z', chain: ['pl-a'], groups: [{ plugin: 'pl-a', status: 'finishedSuccessfully', count: 2, parent: null }] },
          ],
        },
      },
    } as unknown as WireEnvelope);
    panel.promptContext_observe({
      user: 'ada',
      uri: 'chris://local',
      cwd: '/home/ada',
      procWarmup: { arrived: [2], landed: [{ id: 2, title: 'F2', jobs: 1, status: 'started', createdAt: '2026-10-02T00:00:00Z', chain: ['pl-a'], groups: [{ plugin: 'pl-a', status: 'started', count: 1, parent: null }] }] },
      procIndex: { feeds: 2 },
    } as unknown as PromptContext);
    panel.promptContext_observe({
      user: 'ada',
      uri: 'chris://local',
      cwd: '/home/ada',
      procIndex: { feeds: 3 },
    } as unknown as PromptContext);

    // 2. frame_wire pills: back, open, projection, refresh, replay (start/pause/play), scale, view, gravity, density, draw, captions, arrangement
    mount.backPill.click();
    mount.openPill.click();
    mount.projectionPill.click();
    mount.refreshPill.click();
    mount.replayPill.click(); // starts replay
    mount.replayPill.click(); // pauses replay
    mount.replayPill.click(); // plays replay
    expect(panel.control('replay', ['pause'])).toBe('replay paused');
    expect(panel.control('replay', ['at'])).toBe('universe replay at <YYYY-MM-DD>');
    expect(panel.control('replay', ['at', 'bad-date'])).toBe('universe replay at <YYYY-MM-DD>');
    expect(panel.control('replay', ['at', '2026-10-01'])).toContain('replay at 2026-10-01');
    expect(panel.control('replay', ['2'])).toBe('replaying at ×2');
    expect(panel.control('replay', ['0'])).toBe('universe replay [speed] | pause | stop | at <YYYY-MM-DD>');
    expect(panel.control('replay', ['stop'])).toBe('replay stopped; the space is whole');
    expect(panel.control('replay', ['stop'])).toBe('universe replay: none is running');
    expect(panel.control('replay', ['pause'])).toBe('universe replay: none is running');
    expect(panel.control('replay', ['at', '2026-10-01'])).toBe('universe replay: none is running (universe replay first)');

    mount.scalePill.click();
    mount.scalePill.click();
    mount.gravityPill.click();
    mount. captionsPill.click();
    mount.captionsPill.click();
    // Cycle all 6 arrangements via arrangementPill
    for (let i = 0; i < 6; i++) mount.arrangementPill.click();

    // Test replay guard branches (draw spheres, density census, view shapes, inside/cluster)
    mount.drawPill.click(); // stars -> spheres
    expect(panel.control('replay', [])).toBe('universe replay: it draws stars (universe draw stars)');
    mount.drawPill.click(); // spheres -> stars
    mount.densityPill.click(); // shape -> census
    expect(panel.control('replay', [])).toBe('universe replay: SHAPE density only (universe density shape)');
    mount.densityPill.click(); // census -> shape
    mount.viewPill.click(); // feeds -> shapes
    expect(panel.control('replay', [])).toBe('universe replay: the FEEDS view only (universe view feeds)');
    expect(panel.control('layout', ['constellations'])).toBe('universe layout constellations: the FEEDS view only (universe view feeds)');
    mount.viewPill.click(); // shapes -> feeds

    // 3. Title states: entering, inside (with liveState null, live, stale), cluster, asking && !shown
    const internal = panel as unknown as {
      entering: number | null;
      inside: { feedId: number; title: string; entered: { nodes: Array<{ id: string; label: string; parentIds: string[]; count?: number }> }; ids: Set<string> } | null;
      cluster: { shape: string; ids: string[] } | null;
      liveState: 'live' | 'settled' | 'stale' | null;
      asking: boolean;
      shown: boolean;
      titling: InstanceType<typeof UniverseTitle> & { noteTimer: ReturnType<typeof setTimeout> | null };
      replay: InstanceType<typeof UniverseReplay>;
      verbs: InstanceType<typeof UniverseVerbs>;
    };
    if (internal.titling.noteTimer !== null) {
      clearTimeout(internal.titling.noteTimer);
      internal.titling.noteTimer = null;
    }
    internal.entering = 999; // not in landed -> hits L54(cond-expr#1)
    internal.titling.title_paint();
    internal.entering = 1;
    internal.titling.title_paint();
    expect(mount.title.textContent).toContain('ENTERING FEED 1 · F1');

    internal.entering = null;
    internal.inside = { feedId: 1, title: 'F1', entered: { nodes: [{ id: 'n1', label: 'a', parentIds: [], count: 3 }, { id: 'n2', label: 'b', parentIds: [] }] }, ids: new Set(['n1']) };
    internal.liveState = null;
    internal.titling.title_paint();
    expect(mount.state.textContent).toBe('INSIDE');
    internal.liveState = 'stale';
    internal.titling.title_paint();
    expect(mount.state.textContent).toBe('INSIDE · STALE');
    expect(panel.control('replay', [])).toBe('universe replay: climb out first (universe back)');
    mount.openPill.click();
    expect(openedFeeds).toEqual([1]);
    mount.drawPill.click(); // inside !== null -> presses feedView draw

    internal.inside = null;
    internal.cluster = { shape: 'pl-nonexistent', ids: [] }; // 0 matching feeds -> '0 FEEDS' (L70 cond-expr#1)
    internal.titling.title_paint();
    internal.cluster = { shape: 'pl-a', ids: ['feed:1:0'] };
    internal.titling.title_paint();
    expect(mount.title.textContent).toContain('SHAPE pl-a');

    internal.cluster = null;
    sceneState.replayState = { playing: true, at: 1000, span: [1000, 2000] };
    internal.titling.title_paint(); // hits L86 (replay_state() !== null)
    sceneState.replayState = null;
    internal.asking = true;
    internal.shown = false;
    internal.titling.title_paint();
    expect(mount.title.textContent).toBe('UNIVERSE — ASKING THE SESSION …');

    panel.dispose();
    panel.promptContext_observe({ cwd: '/home/ada' } as PromptContext);
  });
});
