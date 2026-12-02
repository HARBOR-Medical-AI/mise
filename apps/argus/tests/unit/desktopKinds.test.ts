/**
 * @jest-environment jsdom
 *
 * @file Every kind of pane a desktop carries: a stage holding a PACS query,
 * a viewer at its view, a catalogue, a cohort, a graph, tags, an editor and
 * a drawer-born pane is carded as one action log; the runs domain with a
 * graph on stage is content; a card holding every kind replays through the
 * host's verbs, each with the place it was born with.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach } from '@jest/globals';
import { desktop_wire, type Desktop, type DesktopHooks } from '../../src/app/desktop.js';
import type { DormantRegistry, GroupSnapshot } from '../../src/app/dormant.js';
import type { LayoutManager, LayoutNode } from '../../src/app/layout.js';
import { PanelRoster, paneFactory_register, paneInstance_adopt, paneInstance_create, paneInstance_dispose, paneInstances_list, primary_register, type PaneInstance, type PaneKind, type PanelKinds } from '../../src/app/panes.js';
import type { ArgusTerminal } from '../../src/console/terminal.js';

/**
 * What the unsplit desktop did, as recorded beside this file.
 *
 * @param name - Which record.
 * @returns The record.
 */
function expected_read(name: string): unknown {
  return (JSON.parse(readFileSync(new URL('./desktopKinds.expected.json', import.meta.url), 'utf8')) as Record<string, unknown>)[name];
}

/** The stage the fake layout reports and records. */
interface Stage {
  shown: string[];
  preset: string;
  tree: LayoutNode | null;
  did: string[];
}

/**
 * A layout over a stage.
 *
 * @param stage - The stage.
 * @returns The layout.
 */
function layout_make(stage: Stage): LayoutManager {
  return {
    panes_shown: (): string[] => stage.shown,
    activePreset_get: (): string => stage.preset,
    tree_get: (): LayoutNode | null => stage.tree,
    tree_set: (tree: LayoutNode): void => { stage.did.push(`tree ${JSON.stringify(tree)}`); },
    focus_set: (id: string): boolean => { stage.did.push(`focus ${id}`); return true; },
    preset_apply: (preset: string): void => { stage.did.push(`preset ${preset}`); stage.preset = preset; },
    mount_remove: (id: string): void => { stage.did.push(`remove ${id}`); },
  } as unknown as LayoutManager;
}

/**
 * A pane of a kind, standing in the registry.
 *
 * @param kind - Its kind.
 * @returns The pane.
 */
function pane_make(kind: PaneKind): PaneInstance {
  paneFactory_register(kind, (id: string): PaneInstance => ({ id, kind, mount: document.createElement('div') }));
  return paneInstance_create(kind);
}

beforeEach((): void => {
  for (const instance of paneInstances_list()) paneInstance_dispose(instance.id);
  document.body.innerHTML = '';
});

/**
 * A desktop over a stage, its hooks recording what they are asked.
 *
 * @param stage - The stage.
 * @param catalogueId - The pane that is a catalogue, if any.
 * @returns The desktop, its panels, what it carded and what the terminal ran.
 */
function host_make(stage: Stage, catalogueId: string | null): { desktop: Desktop; panels: PanelRoster; added: GroupSnapshot[]; kept: Map<string, GroupSnapshot> } {
  const panels: PanelRoster = new PanelRoster();
  const added: GroupSnapshot[] = [];
  const kept: Map<string, GroupSnapshot> = new Map();
  const dormant = {
    add: (snapshot: GroupSnapshot): void => { added.push(snapshot); kept.set(snapshot.id, snapshot); },
    get: (id: string): GroupSnapshot | undefined => kept.get(id),
    dismiss: (id: string): boolean => kept.delete(id),
  } as unknown as DormantRegistry;
  const terminal = { line_run: (line: string): void => { stage.did.push(`line ${line}`); } } as unknown as ArgusTerminal;
  let desktop: Desktop;
  const place = (): string => JSON.stringify(desktop.replayPlace_get());
  const spawn = (kind: PaneKind): string => { const pane: PaneInstance = pane_make(kind); stage.shown = [...stage.shown, pane.id]; return pane.id; };
  const hooks: DesktopHooks = {
    image_open: async (from: string | null, path: string, _options: unknown, onOpen?: (id: string) => void): Promise<string> => { const id: string = spawn('image'); stage.did.push(`image ${from} ${path} ${place()}`); onOpen?.(id); return 'opened'; },
    edit_open: (path: string): string | null => { stage.did.push(`edit ${path} ${place()}`); return spawn('edit'); },
    dir_open: (path: string): void => { stage.did.push(`dir ${path} ${place()}`); spawn('files'); },
    process_open: (from: string, binding: unknown): void => { stage.did.push(`process ${from} ${JSON.stringify(binding)} ${place()}`); const id: string = spawn('files'); panels.set('files', id, { commandLine_set: (line: string): void => { stage.did.push(`commandLine ${line}`); } } as unknown as PanelKinds['files']); catalogues.push(id); },
    gather_open: (entries: ReadonlyArray<unknown>, host: string): string | null => { stage.did.push(`gather ${entries.length} ${host} ${place()}`); const id: string = spawn('gather'); panels.set('gather', id, { name_set: async (name: string): Promise<void> => { stage.did.push(`name ${name}`); } } as unknown as PanelKinds['gather']); return id; },
    feed_open: (from: string, feed: number): void => { stage.did.push(`feed ${from} ${feed} ${place()}`); spawn('dag'); },
    pillPane_spawn: (parent: string, binding: string, dir: string, before: boolean): string | null => { stage.did.push(`pill ${parent} ${binding} ${dir} ${before}`); return spawn('empty'); },
    pacsQuery_get: (): string | null => 'pacs query --mrn 0000',
    pacsQuery_replay: (line: string): void => { stage.did.push(`pacs ${line}`); },
    catalogue_find: (id: string) => (id === catalogueId ? { input: '/home/ada/in', feed: 4, node: 9 } : undefined),
    catalogueIds: (): string[] => catalogues,
    stage_relight: (): void => { stage.did.push('relight'); },
  };
  const catalogues: string[] = [];
  desktop = desktop_wire({
    layout: layout_make(stage), panels, paneInstance_get: (id: string): PaneInstance | undefined => paneInstances_list().find((one: PaneInstance): boolean => one.id === id), dormant, terminal,
  }, hooks);
  return { desktop, panels, added, kept };
}

describe('a desktop of every kind', () => {
  it('cards a PACS domain with a viewer, a catalogue, a cohort, a graph, tags, an editor and a drawer-born pane', () => {
    primary_register('pacs');
    paneInstance_adopt({ id: 'pacs', kind: 'pacs', mount: document.createElement('div') });
    const image: PaneInstance = pane_make('image');
    const catalogue: PaneInstance = pane_make('files');
    const gather: PaneInstance = pane_make('gather');
    const dag: PaneInstance = pane_make('dag');
    const tags: PaneInstance = pane_make('tags');
    const edit: PaneInstance = pane_make('edit');
    const born: PaneInstance = pane_make('empty');
    const files: PaneInstance = pane_make('files');
    const ids: string[] = ['pacs', image.id, catalogue.id, gather.id, dag.id, tags.id, edit.id, born.id, files.id];
    const tree: LayoutNode = ids.slice(1).reduce((node: LayoutNode, id: string, index: number): LayoutNode => ({ dir: index % 2 === 0 ? 'col' : 'row', ratio: 0.5, first: node, second: { pane: id } }), { pane: 'pacs' } as LayoutNode);
    const stage: Stage = { shown: ids, preset: 'pacs', tree, did: [] };
    const { desktop, panels, added } = host_make(stage, catalogue.id);
    panels.set('image', image.id, {
      state_get: () => ({ path: '/home/ada/s1', layout: 'mpr', colormap: 'hot', voi: { lower: 10, upper: 90 }, slice: 7, ghost: 0.5 }),
      series_get: () => ({ seriesDescription: 'T1', modality: 'MR' }),
    } as unknown as PanelKinds['image']);
    panels.set('files', catalogue.id, { commandLine_get: (): string => 'pl-dircopy --x 1' } as unknown as PanelKinds['files']);
    panels.set('gather', gather.id, { entries_get: () => [{ seriesUID: 'u1', vfsPath: '/a' }], name_get: (): string => 'cohort A', feed_get: () => ({ feedId: 12, rootInstanceId: 34, path: '/feed' }) } as unknown as PanelKinds['gather']);
    panels.set('dag', dag.id, { feed_get: (): number => 21 } as unknown as PanelKinds['dag']);
    panels.set('edit', edit.id, { path_get: (): string => '/home/ada/notes.txt' } as unknown as PanelKinds['edit']);
    panels.set('files', files.id, { path_current: (): string => '/home/ada' } as unknown as PanelKinds['files']);
    desktop.birth_record(image.id, 'pacs', 'col', false);
    desktop.birth_record(catalogue.id, image.id, 'row', true);
    desktop.birth_record(born.id, catalogue.id, 'col', true, 'view');
    desktop.birth_record(files.id, born.id, 'row', false, 'fs');
    desktop.capture();

    // The runs domain with a graph on stage is content on its own.
    primary_register('dag');
    const runs: Stage = { shown: ['dag'], preset: 'dag', tree: { pane: 'dag' }, did: [] };
    paneInstance_adopt({ id: 'dag', kind: 'dag', mount: document.createElement('div') });
    const second = host_make(runs, null);
    second.panels.set('dag', 'dag', { graph_isShown: (): boolean => true, feed_get: (): number => 77, view_lines: (): string[] => ['dag hue status'], feedTitle_get: (): string => 'the feed' } as unknown as PanelKinds['dag']);
    second.desktop.capture();
    // A bare primary of a kind the capture skips carries nothing.
    expect({ cards: [...added, ...second.added].map((card) => ({ ...card, lastTouched: 0 })), did: [...stage.did, ...runs.did] }).toEqual(expected_read('capture'));
  });

  it('replays a card of every kind, each from the pane its target produced, with its place', async () => {
    const stage: Stage = { shown: [], preset: 'panes', tree: null, did: [] };
    primary_register('pacs');
    paneInstance_adopt({ id: 'pacs', kind: 'pacs', mount: document.createElement('div') });
    stage.shown = ['pacs'];
    const { desktop, kept } = host_make(stage, null);
    kept.set('card', {
      id: 'card', label: 'x', regard: { address: 'card', modelKind: 'argus.desktop' }, members: [],
      actions: [
        { op: 'domain', domain: 'pacs', query: 'pacs query --mrn 0000' },
        { op: 'image', path: '/s1', target: 0, dir: 'row', side: 'before', view: ['image layout mpr'] },
        { op: 'catalogue', input: '/in', target: 1, dir: 'col', side: 'after', feed: 4, node: 9, line: 'pl-x' },
        { op: 'gather', series: [{ seriesUID: 'u', vfsPath: '/a' }], target: 2, name: 'C' },
        { op: 'graph', feed: 21, target: 3, dir: 'row', side: 'after' },
        { op: 'edit', path: '/n.txt', target: 4 },
        { op: 'view', target: 5, dir: 'col', side: 'before' },
        { op: 'dir', path: '/d', target: 6 },
        { op: 'tags', target: 7 },
        { op: 'fs', target: 99 },
      ],
      shape: { dir: 'col', ratio: 0.5, first: { leaf: 0 }, second: { dir: 'row', ratio: 0.25, first: { leaf: 9 }, second: { leaf: 1 } } },
      lastTouched: 0,
    } as GroupSnapshot);
    await desktop.restore('card');
    await Promise.resolve();
    await Promise.resolve();
    const minted: string[] = paneInstances_list().map((one: PaneInstance): string => one.id);
    const named = (text: string): string => minted.reduce((said: string, id: string, index: number): string => said.split(id).join(`#${index}`), text);
    expect({ did: stage.did.map(named), replaying: desktop.replaying(), place: desktop.replayPlace_get(), kept: kept.has('card') }).toEqual(expected_read('replay'));
  });
});

describe('a desktop wired over a receiver-sensitive pane lookup', () => {
  it('calls the lookup on its own, so a browser\'s card is saved', () => {
    const files: PaneInstance = pane_make('files');
    const stage: Stage = { shown: [files.id], preset: 'files', tree: { pane: files.id }, did: [] };
    const panels: PanelRoster = new PanelRoster();
    panels.set('files', files.id, { path_current: (): string => '/home/ada/data' } as unknown as PanelKinds['files']);
    const added: GroupSnapshot[] = [];
    const dormant = { add: (snapshot: GroupSnapshot): void => { added.push(snapshot); } } as unknown as DormantRegistry;
    // The registry's lookup, as a page's own function: called with any receiver but none, it refuses.
    const lookup = function (this: unknown, id: string): PaneInstance | undefined {
      if (this !== undefined) throw new TypeError('the lookup was called as a method');
      return paneInstances_list().find((one: PaneInstance): boolean => one.id === id);
    };
    const desktop: Desktop = desktop_wire({ layout: layout_make(stage), panels, paneInstance_get: lookup, dormant, terminal: {} as never }, {
      catalogue_find: (): undefined => undefined, pacsQuery_get: (): null => null, stage_relight: (): void => undefined,
    } as unknown as DesktopHooks);
    expect(desktop.strip_capture([files.id])).toBeUndefined();
    desktop.capture();
    expect(added.map((card: GroupSnapshot) => card.actions)).toEqual([[{ op: 'dir', path: '/home/ada/data', target: 0, dir: 'col', side: 'after' }]]);
  });
});
