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
import type { PacsQueryModel, WireEnvelope } from '@fnndsc/menu';
import { desktop_wire, type DesktopHooks } from '../../src/app/desktop.js';
import type { DormantRegistry, GroupSnapshot } from '../../src/app/dormant.js';
import type { LayoutManager } from '../../src/app/layout.js';
import { PanelRoster, type PaneInstance } from '../../src/app/panes.js';
import { ArgusTerminal, type ConsoleDelegate } from '../../src/console/terminal.js';
import { lineMasked_derive } from '../../src/features/pacs/anonLine.js';
import { PacsPanel } from '../../src/features/pacs/panel.js';
import { switch_drop, switch_has, switch_place } from '../../src/features/pacs/queryLine.js';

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

  it('shows a private line it cannot read completely as one fixed line', () => {
    for (const line of [
      'pacs query PatientID:MRN-TEST-0001 --anon; echo MRN-TEST-0002',
      'pacs query PatientID:MRN-TEST-0001 --anon && cat MRN-TEST-0002',
      'pacs query PatientID:MRN-TEST-0001 --anon | grep DOE',
      'pacs query PatientID:MRN-TEST-0001 --anon --note=MRN-TEST-0002',
      'pacs query --anon --bogus MRN-TEST-0001',
      'query --MRN-TEST-0001 --anon',
      'query PatientID:MRN-TEST-0001 --anon=true',
    ]) expect(lineMasked_derive(line)).toBe('pacs query ‹anonymised›');
  });

  it('shows a modality only when it is a DICOM code', () => {
    expect(lineMasked_derive('pacs query Modality:MRN-TEST-0001,StudyDate:20240115 --anon')).toBe('pacs query Modality:‹hidden›,StudyDate:‹hidden› --anon');
    expect(lineMasked_derive('pacs query Modality:MR,ModalitiesInStudy:CT --anon')).toBe('pacs query Modality:MR,ModalitiesInStudy:CT --anon');
    // A segment without a key is never shown, whatever it continues.
    expect(lineMasked_derive('query Modality:MR,MRN-TEST-0001 --anon')).toBe('query Modality:MR,‹hidden› --anon');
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

  /** Presses QUERY and returns the line the pane sent. */
  const query_press = (): string => {
    (document.getElementById('pacs-run') as HTMLElement).click();
    return runs.find((run) => run.line.startsWith('pacs query'))?.line ?? '';
  };
  /** An answer, as an envelope. */
  const answer_make = (queryId: number): WireEnvelope => ({ status: 'ok', rendered: '', model: { kind: 'pacs.query', data: model_make(queryId) } } as WireEnvelope);
  /** The pane's own words in place of an answer. */
  const hidden_read = (): boolean => (document.getElementById('pacs-workspace')?.textContent ?? '').includes('ANSWER HIDDEN WHILE ANONYMISED');
  /** The command line, as edited by hand. */
  const command_type = (line: string): void => { (document.getElementById('pacs-command') as HTMLInputElement).value = line; };

  it('puts --anon in force as an option even when the line lost it, before any --', () => {
    command_type('pacs query PatientID:MRN-TEST-0001');
    expect(query_press()).toBe('pacs query PatientID:MRN-TEST-0001 --anon');
    runs = [];
    command_type('pacs query -- PatientID:MRN-TEST-0001 --anon');
    expect(query_press()).toBe('pacs query --anon -- PatientID:MRN-TEST-0001 --anon');
  });

  it('refuses a line it cannot put --anon into with certainty', () => {
    command_type('pacs query PatientID:MRN-TEST-0001; echo hi');
    expect(query_press()).toBe('');
    expect(notes.join('\n')).toContain('cannot be asked anonymised');
  });

  it('draws only its own answer; one from elsewhere is hidden, and stands behind no replay', () => {
    panel.envelope_observe(answer_make(5));
    expect(hidden_read()).toBe(true);
    expect(panel.query_get()).toBeNull();
    expect(panel.queryShown_get()).toBeNull();
    const line: string = query_press();
    panel.answer_take(line, [answer_make(6)]);
    expect(hidden_read()).toBe(false);
    expect(panel.query_get()).toBe(line);
  });

  it('is done awaiting its query whatever came back, so a failure leaves nothing to stand behind', () => {
    const line: string = query_press();
    panel.answer_take(line, [{ status: 'error', rendered: '', renderedErr: 'query: refused\n' } as WireEnvelope]);
    panel.envelope_observe(answer_make(5));
    expect(hidden_read()).toBe(true);
    expect(panel.query_get()).toBeNull();
  });

  it('binds replay and export to the answer it asked for, --anon kept, and the tile shows it masked', () => {
    const line: string = query_press();
    panel.answer_take(line, [answer_make(7)]);
    expect(panel.query_get()).toBe('pacs query PatientID:MRN-TEST-0001 --anon');
    expect(panel.queryShown_get()).toBe('pacs query PatientID:‹hidden› --anon');
    (document.getElementById('pacs-export') as HTMLElement).click();
    expect(shows).toEqual([{ line: 'pacs query PatientID:MRN-TEST-0001 --anon --csv-to', shown: 'pacs query PatientID:‹hidden› --anon --csv-to' }]);
  });

  it('with ANON off, refuses to replay or export an answer it did not ask for, even under a query id it once asked', () => {
    (document.getElementById('pacs-anon') as HTMLButtonElement).click();
    const line: string = query_press();
    panel.answer_take(line, [answer_make(8)]);
    expect(panel.query_get()).toBe(line);
    panel.envelope_observe(answer_make(8));
    expect(panel.query_get()).toBeNull();
    (document.getElementById('pacs-export') as HTMLElement).click();
    expect(shows).toEqual([]);
    expect(notes.join('\n')).toContain('export:');
  });

  it('drops --fresh from a replay only where it is the switch, never from inside a value', () => {
    command_type("pacs query 'StudyDescription:x --fresh' --fresh");
    const line: string = query_press();
    panel.answer_take(line, [answer_make(9)]);
    expect(panel.query_get()).toBe("pacs query 'StudyDescription:x --fresh' --anon");
  });
});

describe('the pane\'s line, read as words', () => {
  it('finds, drops and places a switch only where it is one', () => {
    expect(switch_has("pacs query 'StudyDescription:--fresh'", '--fresh')).toBe(false);
    expect(switch_has('pacs query -- --fresh', '--fresh')).toBe(false);
    expect(switch_has('pacs query Modality:MR --fresh', '--fresh')).toBe(true);
    expect(switch_drop("pacs query 'a --fresh b' --fresh -- --fresh", '--fresh')).toBe("pacs query 'a --fresh b' -- --fresh");
    expect(switch_place('pacs query -- Modality:MR', '--fresh')).toBe('pacs query --fresh -- Modality:MR');
    expect(switch_place("pacs query 'open", '--fresh')).toBeNull();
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
