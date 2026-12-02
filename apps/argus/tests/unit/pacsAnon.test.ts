/**
 * @jest-environment jsdom
 */
/**
 * @file The PACS pane with ANON ON shows no patient wherever it shows its
 * line: the console's echo and its mirror, the launcher's tile, an export's
 * echo, a desktop replay's echo. What runs is the real line, `--anon` and
 * all, and a replay or an export is the answer on stage's own line, never a
 * line it cannot stand behind.
 *
 * Every identifier here is fake (`MRN-TEST-…`, `DOE^TEST`).
 *
 * @module
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from '@jest/globals';
import type { PacsQueryModel } from '@fnndsc/menu';
import { desktop_wire, type DesktopHooks } from '../../src/app/desktop.js';
import type { DormantRegistry, GroupSnapshot } from '../../src/app/dormant.js';
import type { LayoutManager } from '../../src/app/layout.js';
import { PanelRoster, type PaneInstance } from '../../src/app/panes.js';
import { ArgusTerminal, type ConsoleDelegate } from '../../src/console/terminal.js';
import { lineMasked_derive } from '../../src/features/pacs/anonLine.js';
import { PacsPanel } from '../../src/features/pacs/panel.js';

/** Everything fake a line here could leak. */
const REAL_ANY: RegExp = /MRN-TEST-|DOE/;

/** A made-up answer, already stood in for by the kernel. */
function model_make(queryId: number): PacsQueryModel {
  return {
    queryId, vfsPath: `/net/pacs/queries/q_qid:${queryId}`, pacsName: 'TESTPACS', expression: 'PatientID:a1b2c3d4',
    studies: [{ studyUID: '9.9', description: '‹withheld›', patientName: 'ASHDOWN^ALDEN', patientId: 'a1b2c3d4', date: '', modalities: 'MR', accession: '', series: [] }],
  };
}

describe('lineMasked_derive', () => {
  it('hides every value that could name a patient, and keeps the rest as typed', () => {
    expect(lineMasked_derive('pacs query PatientID:MRN-TEST-0001,MRN-TEST-0002,Modality:MR --anon'))
      .toBe('pacs query PatientID:‹hidden›,‹hidden›,Modality:MR --anon');
    expect(lineMasked_derive('pacs query PatientName:DOE^TEST --pacsserver PACSDCM,ORTHANC --anon --csv-to /home/chris/audit.csv'))
      .toBe('pacs query PatientName:‹hidden› --pacsserver PACSDCM,ORTHANC --anon --csv-to /home/chris/audit.csv');
    expect(lineMasked_derive('query --patients @/home/chris/MRN-TEST-0001.txt --title "audit MRN-TEST-0001" --anon'))
      .toBe('query --patients ‹hidden› --title ‹hidden› --anon');
    expect(lineMasked_derive('pacs query \'{"PatientID": "MRN-TEST-0001"}\' --anon')).toBe('pacs query ‹hidden› --anon');
    expect(lineMasked_derive('pacs query \'PatientID:MRN-TEST-0001 --anon')).not.toMatch(REAL_ANY);
  });

  it('leaves a line without --anon as it is', () => {
    expect(lineMasked_derive('pacs query PatientID:MRN-TEST-0001')).toBe('pacs query PatientID:MRN-TEST-0001');
  });
});

describe('the PACS pane with ANON ON', () => {
  let panel: PacsPanel;
  let runs: Array<{ line: string; shown?: string }>;
  let shows: Array<{ line: string; shown?: string }>;
  let notes: string[];

  /** Types a record number into the form, as the operator would. */
  const mrn_type = (value: string): void => {
    const field: HTMLInputElement = document.getElementById('pacs-f-mrn') as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event('input'));
  };

  beforeEach((): void => {
    const page: string = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf-8');
    document.documentElement.innerHTML = page.replace(/<script[\s\S]*?<\/script>/g, '');
    runs = [];
    shows = [];
    notes = [];
    const root: HTMLElement | null = document.getElementById('pacs-workspace');
    if (root === null) throw new Error('the page has no PACS workspace');
    panel = new PacsPanel(root, {
      command_run: (line: string, shown?: string): void => { runs.push({ line, shown }); },
      command_show: (line: string, shown?: string): void => { shows.push({ line, shown }); },
      pull_run: async () => [],
      note: (text: string): void => { notes.push(text); },
      workspace_close: (): void => undefined,
      image_open: (): void => undefined,
      dir_open: (): void => undefined,
      process_open: (): void => undefined,
      gather_add: (): void => undefined,
      gathered_is: (): boolean => false,
    } as unknown as ConstructorParameters<typeof PacsPanel>[1]);
    (document.getElementById('pacs-anon') as HTMLButtonElement).click();
    mrn_type('MRN-TEST-0001');
  });

  it('runs the real line and hands the console the masked one to echo', () => {
    (document.getElementById('pacs-run') as HTMLElement).click();
    const sent = runs.find((run) => run.line.startsWith('pacs query'));
    expect(sent?.line).toContain('MRN-TEST-0001');
    expect(sent?.line).toContain('--anon');
    expect(sent?.shown).toBe('pacs query PatientID:‹hidden› --anon');
  });

  it('binds replay and export to the answer it asked for, --anon kept, and the tile shows it masked', () => {
    (document.getElementById('pacs-run') as HTMLElement).click();
    panel.envelope_observe({ status: 'ok', rendered: '', model: { kind: 'pacs.query', data: model_make(7) } } as never);
    expect(panel.query_get()).toBe('pacs query PatientID:MRN-TEST-0001 --anon');
    expect(panel.queryShown_get()).toBe('pacs query PatientID:‹hidden› --anon');
    (document.getElementById('pacs-export') as HTMLElement).click();
    expect(shows).toEqual([{ line: 'pacs query PatientID:MRN-TEST-0001 --anon --csv-to', shown: 'pacs query PatientID:‹hidden› --anon --csv-to' }]);
  });

  it('refuses to replay or export an answer it did not ask for', () => {
    panel.envelope_observe({ status: 'ok', rendered: '', model: { kind: 'pacs.query', data: model_make(8) } } as never);
    expect(panel.query_get()).toBeNull();
    (document.getElementById('pacs-export') as HTMLElement).click();
    expect(shows).toEqual([]);
    expect(notes.join('\n')).toContain('export:');
    expect(panel.queryShown_get()).not.toMatch(REAL_ANY);
  });
});

describe('the console, handed a line to show masked', () => {
  /** A console in a detached container, keeping what it submits. */
  function console_make(submitted: string[]): ArgusTerminal {
    const container: HTMLElement = document.createElement('div');
    document.body.appendChild(container);
    return new ArgusTerminal(
      container,
      async (line: string): Promise<void> => { submitted.push(line); },
      async (): Promise<{ completions: string[]; prefix: string }> => ({ completions: [], prefix: '' }),
    );
  }

  it('echoes and mirrors the masked line, queued or not, and runs the real one', () => {
    document.body.innerHTML = '';
    const submitted: string[] = [];
    const terminal: ArgusTerminal = console_make(submitted);
    const notes: string[] = [];
    const delegate: ConsoleDelegate = { note: (text: string): void => { notes.push(text); }, offer: (): void => undefined, focus: (): void => undefined, fit: (): void => undefined };
    terminal.delegate_set(delegate);
    const real: string = 'pacs query PatientID:MRN-TEST-0001 --anon --csv-to';
    terminal.prompt_draw();
    terminal.line_run(real, lineMasked_derive(real));
    // A second line while the first runs waits in the queue, echoed as shown, and mirrored as shown when it starts.
    terminal.line_run(real, lineMasked_derive(real));
    terminal.prompt_draw();
    expect(document.body.textContent).not.toMatch(REAL_ANY);
    expect(notes.join('')).not.toMatch(REAL_ANY);
    expect(notes.filter((note: string): boolean => note.includes('PatientID:‹hidden›'))).toHaveLength(2);
    expect(submitted).toEqual([real, real]);
  });
});

describe('a desktop replay of a PACS answer', () => {
  it('runs the answer\'s own line and echoes it masked', async () => {
    const runs: Array<{ line: string; shown?: string }> = [];
    const terminal = { line_run: (line: string, shown?: string): void => { runs.push({ line, shown }); } } as unknown as ArgusTerminal;
    const kept: Map<string, GroupSnapshot> = new Map();
    const dormant = { add: (): void => undefined, get: (id: string): GroupSnapshot | undefined => kept.get(id), dismiss: (id: string): boolean => kept.delete(id) } as unknown as DormantRegistry;
    const layout = {
      panes_shown: (): string[] => [], activePreset_get: (): string => 'panes', tree_get: () => null, tree_set: (): void => undefined,
      focus_set: (): boolean => true, preset_apply: (): void => undefined, mount_remove: (): void => undefined,
    } as unknown as LayoutManager;
    const hooks: DesktopHooks = {
      image_open: async (): Promise<string> => 'image', dir_open: (): void => undefined, process_open: (): void => undefined,
      gather_open: (): string | null => null, feed_open: (): void => undefined, pillPane_spawn: (): string | null => null,
      pacsQuery_get: (): string | null => null, catalogue_find: (): undefined => undefined, catalogueIds: (): string[] => [], stage_relight: (): void => undefined,
    };
    const desktop = desktop_wire({ layout, panels: new PanelRoster(), paneInstance_get: (): PaneInstance | undefined => undefined, dormant, terminal }, hooks);
    const query: string = 'pacs query PatientID:MRN-TEST-0001 --anon';
    kept.set('card', { id: 'card', label: 'x', regard: { address: 'card', modelKind: 'argus.desktop' }, members: ['pacs'], actions: [{ op: 'domain', domain: 'pacs', query }], lastTouched: 0 } as unknown as GroupSnapshot);
    await desktop.restore('card');
    expect(runs).toEqual([{ line: query, shown: 'pacs query PatientID:‹hidden› --anon' }]);
  });
});
