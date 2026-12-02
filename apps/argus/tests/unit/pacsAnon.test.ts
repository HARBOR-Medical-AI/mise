/**
 * @jest-environment jsdom
 */
/**
 * @file The PACS pane with ANON ON shows no patient wherever it shows its
 * line, and asks only what it can stand behind.
 *
 * The pane holds its question as structured state and writes every line it
 * sends from that state; a line typed into its field is read once with the
 * query's own options, or refused. Under ANON the echo, its mirror, the
 * launcher's tile and a replay's echo are one fixed line. It owns an answer
 * by the submission that asked for it, and an export asks for a new
 * destination. Every identifier here is fake (`MRN-TEST-…`, `DOE^TEST`).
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
import { PacsPanel } from '../../src/features/pacs/panel.js';
import { QUERY_LINE_HIDDEN, paneQuery_line, paneQuery_parse, type PaneQuery } from '../../src/features/pacs/paneQuery.js';

// A study's series are laid out in a level of their own, which watches its size; nothing is laid out here.
globalThis.ResizeObserver = class {
  observe(): void { /* nothing is laid out here */ }
  unobserve(): void { /* nothing is laid out here */ }
  disconnect(): void { /* nothing is laid out here */ }
} as unknown as typeof ResizeObserver;

/** Everything fake a line here could leak. */
const REAL_ANY: RegExp = /MRN-TEST-|DOE/;

/** A made-up answer, already stood in for by the kernel. */
function model_make(queryId: number, written?: string): PacsQueryModel {
  return {
    queryId, vfsPath: `/net/pacs/queries/q_qid:${queryId}`, pacsName: 'TESTPACS', expression: 'PatientID:a1b2c3d4',
    studies: [{ studyUID: '9.9', description: '‹withheld›', patientName: 'ASHDOWN^ALDEN', patientId: 'a1b2c3d4', date: '', modalities: 'MR', accession: '', series: [] }],
    ...(written === undefined ? {} : { written }),
  };
}

/** An answer, as an envelope. */
function answer_make(queryId: number, written?: string): WireEnvelope {
  return { status: 'ok', rendered: '', model: { kind: 'pacs.query', data: model_make(queryId, written) } } as WireEnvelope;
}

describe('the pane\'s question, read and written', () => {
  it('writes --anon straight after the verb and every value through the quoting writers', () => {
    const query: PaneQuery = { operands: ['PatientName:DOE TEST', '-odd'], options: new Map<string, true | string | null>([['title', 'hip audit'], ['anon', true], ['csv-to', null]]) };
    expect(paneQuery_line(query)).toBe("pacs query --anon --title='hip audit' --csv-to -- 'PatientName:DOE TEST' '-odd'");
  });

  it('reads a typed line with the query\'s own options, and gives back what it read', () => {
    const read: PaneQuery | null = paneQuery_parse("pacs query MRN-TEST-0001:x --title 'audit MRN-TEST-0002' --csv-to --anon");
    expect(read?.operands).toEqual(['MRN-TEST-0001:x']);
    expect(read?.options.get('title')).toBe('audit MRN-TEST-0002');
    expect(read?.options.get('csv-to')).toBeNull();
    expect(read?.options.get('anon')).toBe(true);
  });

  it('refuses a line it cannot read whole, and never lets a value option take an option', () => {
    for (const line of [
      'pacs query PatientID:MRN-TEST-0001; echo hi',
      'pacs query PatientID:MRN-TEST-0001 && ls',
      'pacs query PatientID:MRN-TEST-0001 | grep x',
      'pacs query "PatientID:$(cat MRN-TEST-0001)"',
      "pacs query 'PatientID:MRN-TEST-0001\nls'",
      "pacs query 'PatientID:MRN-TEST-0001",
      'pacs query PatientID:MRN-TEST-0001 --title --anon',
      'pacs query PatientID:MRN-TEST-0001 --anon=true',
      'pacs query PatientID:MRN-TEST-0001 --note MRN-TEST-0002',
      'pacs query PatientID:MRN-TEST-0001 -x',
      'ls PatientID:MRN-TEST-0001',
      'pacs query PatientID:MRN-TEST-0001 --title -x',
      'pacs query --title "--anon" PatientID:MRN-TEST-0001',
      `pacs query "it's $(echo MRN-TEST-0001) 'ok"`,
    ]) expect(paneQuery_parse(line)).toBeNull();
  });

  it('decodes a double-quoted word as the kernel does, and writes it so the kernel reads the same', () => {
    const read: PaneQuery | null = paneQuery_parse('pacs query "PatientID:TEST\\$12"');
    expect(read?.operands).toEqual(['PatientID:TEST$12']);
    expect(read === null ? '' : paneQuery_line(read)).toBe("pacs query 'PatientID:TEST$12'");
  });

  it('reads what double quotes hold as the kernel does: an operator in them is a character', () => {
    expect(paneQuery_parse('pacs query PatientID:x --title "CT & MR; | <ok>"')?.options.get('title')).toBe('CT & MR; | <ok>');
  });
});

describe('the PACS pane with ANON ON', () => {
  let panel: PacsPanel;
  let sent: Array<{ line: string; shown: string; settle: (envelopes: ReadonlyArray<WireEnvelope>) => void }>;
  let notes: string[];
  let runs: string[];
  let pulls: Array<{ line: string; shown: string }>;
  /** CUBE's list of servers, as the strip takes it. */
  const servers_load = (...identifiers: string[]): void => {
    panel.envelope_observe({ status: 'ok', rendered: '', model: { kind: 'pacs.servers', data: { servers: identifiers.map((identifier: string, index: number) => ({ id: index + 1, identifier, active: true })) } } } as WireEnvelope);
  };

  /** Types a record number into the form, as the operator would. */
  const mrn_type = (value: string): void => {
    const field: HTMLInputElement = document.getElementById('pacs-f-mrn') as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event('input'));
  };
  /** The command line, as edited by hand. */
  const command_type = (line: string): void => { (document.getElementById('pacs-command') as HTMLInputElement).value = line; };
  /** Presses QUERY. */
  const query_press = (): void => { (document.getElementById('pacs-run') as HTMLElement).click(); };
  /** Lets settled answers run. */
  const settle = async (): Promise<void> => { await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 0); }); };
  /** What stands in the pane's results. */
  const stage_read = (): string => document.getElementById('pacs-workspace')?.textContent ?? '';

  beforeEach((): void => {
    const page: string = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf-8');
    document.documentElement.innerHTML = page.replace(/<script[\s\S]*?<\/script>/g, '');
    sent = [];
    notes = [];
    runs = [];
    pulls = [];
    const root: HTMLElement | null = document.getElementById('pacs-workspace');
    if (root === null) throw new Error('the page has no PACS workspace');
    panel = new PacsPanel(root, {
      command_run: (line: string): void => { runs.push(line); },
      command_show: (): void => undefined,
      query_submit: (line: string, shown: string): Promise<ReadonlyArray<WireEnvelope>> => new Promise((resolve) => { sent.push({ line, shown, settle: resolve }); }),
      pull_run: async (line: string, shown: string): Promise<ReadonlyArray<WireEnvelope>> => { pulls.push({ line, shown }); return []; },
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
    servers_load('TESTPACS');
  });

  it('sends the line built from its state, --anon after the verb, and echoes only the fixed line', () => {
    query_press();
    expect(sent[0]?.line).toBe('pacs query --anon PatientID:MRN-TEST-0001');
    expect(sent[0]?.shown).toBe(QUERY_LINE_HIDDEN);
  });

  it('puts --anon in force on a typed line that lost it, and echoes the fixed line whatever the line holds', () => {
    command_type("pacs query MRN-TEST-0001:x --csv-to /home/chris/MRN-TEST-0002.csv --title 'DOE^TEST'");
    query_press();
    expect(sent[0]?.line.startsWith('pacs query --anon ')).toBe(true);
    expect(sent[0]?.shown).toBe(QUERY_LINE_HIDDEN);
  });

  it('refuses a typed line it cannot read whole, sending nothing', () => {
    // A field holds one line (it drops a newline itself); the parse refuses one besides.
    for (const line of ['pacs query PatientID:MRN-TEST-0001 --title --anon', 'pacs query "PatientID:$(cat x)"', 'pacs query PatientID:`cat x`']) {
      command_type(line);
      query_press();
    }
    expect(sent).toEqual([]);
    expect(notes.filter((note: string): boolean => note.includes('does not read'))).toHaveLength(3);
  });

  it('draws only the answer its own submission came back with; one from elsewhere is hidden', async () => {
    panel.envelope_observe(answer_make(5));
    expect(stage_read()).toContain('ANSWER HIDDEN WHILE ANONYMISED');
    query_press();
    sent[0]?.settle([answer_make(6)]);
    await settle();
    expect(stage_read()).not.toContain('ANSWER HIDDEN');
    expect(panel.query_get()).toBe('pacs query --anon PatientID:MRN-TEST-0001 --pacsserver=TESTPACS');
    expect(panel.queryShown_get()).toBe(QUERY_LINE_HIDDEN);
  });

  it('owns an answer by its submission: a superseded one is not drawn, and nothing back says so', async () => {
    query_press();
    query_press();
    sent[0]?.settle([answer_make(6)]);
    await settle();
    expect(panel.query_get()).toBeNull();
    sent[1]?.settle([{ status: 'error', rendered: '', renderedErr: 'query: refused\n' } as WireEnvelope]);
    await settle();
    expect(stage_read()).toContain('NO ANSWER');
    expect(stage_read()).not.toContain('QUERYING THE PACS');
  });

  it('exports the answer on stage to a destination asked anew, never the one it was asked with', async () => {
    command_type('pacs query PatientID:MRN-TEST-0001 --csv-to /home/chris/MRN-TEST-0002.csv --force');
    query_press();
    sent[0]?.settle([answer_make(7)]);
    await settle();
    (document.getElementById('pacs-export') as HTMLElement).click();
    expect(sent[1]?.line).toBe('pacs query --anon PatientID:MRN-TEST-0001 --pacsserver=TESTPACS --csv-to');
    expect(sent[1]?.shown).toBe(QUERY_LINE_HIDDEN);
    sent[1]?.settle([answer_make(7, '/home/chris/audit.csv')]);
    await settle();
    expect(document.getElementById('pacs-wrote')?.textContent).toBe('WROTE /home/chris/audit.csv');
  });

  it('asks a kept question again as its own, ANON taken on, so the answer is drawn', async () => {
    (document.getElementById('pacs-anon') as HTMLButtonElement).click();
    panel.query_replay('pacs query --anon PatientID:MRN-TEST-0001');
    expect(document.getElementById('pacs-anon')?.textContent).toBe('ANON ON');
    expect(sent[0]?.shown).toBe(QUERY_LINE_HIDDEN);
    sent[0]?.settle([answer_make(8)]);
    await settle();
    expect(panel.query_get()).toBe('pacs query --anon PatientID:MRN-TEST-0001 --pacsserver=TESTPACS');
  });

  it('with the pill off, shows the fixed line for an answer whose own question was anonymised', async () => {
    (document.getElementById('pacs-anon') as HTMLButtonElement).click();
    command_type('pacs query --anon PatientID:MRN-TEST-42');
    query_press();
    expect(sent[0]?.shown).toBe(QUERY_LINE_HIDDEN);
    sent[0]?.settle([answer_make(4)]);
    await settle();
    expect(panel.queryShown_get()).toBe(QUERY_LINE_HIDDEN);
  });

  it('says an export\'s end only for the answer still on stage, and a failed one visibly', async () => {
    query_press();
    sent[0]?.settle([answer_make(7)]);
    await settle();
    (document.getElementById('pacs-export') as HTMLElement).click();
    sent[1]?.settle([{ status: 'error', rendered: '', renderedErr: 'query: refused\n' } as WireEnvelope]);
    await settle();
    const wrote: HTMLElement = document.getElementById('pacs-wrote') as HTMLElement;
    expect(wrote.hidden).toBe(false);
    expect(wrote.textContent).toContain('EXPORT FAILED');
    (document.getElementById('pacs-export') as HTMLElement).click();
    query_press();
    sent[3]?.settle([answer_make(9)]);
    await settle();
    sent[2]?.settle([answer_make(7, '/home/chris/audit.csv')]);
    await settle();
    expect(wrote.textContent).not.toContain('/home/chris/audit.csv');
  });

  it('names a patient list only by an absolute path, which it keeps for an export', async () => {
    for (const list of ['@lists/ddh.txt', '@~/lists/ddh.txt', '@/home/chris/../MRN-TEST-0001.txt']) {
      command_type(`pacs query --patients ${list}`);
      query_press();
    }
    expect(sent).toEqual([]);
    expect(notes.filter((note: string): boolean => note.includes('absolute path'))).toHaveLength(3);
    command_type('pacs query --patients @/home/chris/lists/ddh.txt');
    query_press();
    sent[0]?.settle([answer_make(5)]);
    await settle();
    (document.getElementById('pacs-export') as HTMLElement).click();
    expect(sent[1]?.line).toBe("pacs query --anon --pacsserver=TESTPACS --patients='@/home/chris/lists/ddh.txt' --csv-to");
  });

  it('pins the server that answered only once CUBE\'s list names it; until then it neither exports nor keeps a replay', async () => {
    query_press();
    sent[0]?.settle([{ status: 'ok', rendered: '', model: { kind: 'pacs.query', data: { ...model_make(5), pacsName: 'OTHERPACS' } } } as WireEnvelope]);
    await settle();
    expect(panel.query_get()).toBeNull();
    (document.getElementById('pacs-export') as HTMLElement).click();
    expect(sent).toHaveLength(1);
    expect(notes.join('\n')).toContain('export: the server that answered');
    servers_load('TESTPACS', 'OTHERPACS');
    expect(panel.query_get()).toBe('pacs query --anon PatientID:MRN-TEST-0001 --pacsserver=OTHERPACS');
  });

  it('takes a receipt down when the answer changes, says only its last export\'s end, and an unconfirmed write as one', async () => {
    query_press();
    sent[0]?.settle([answer_make(7)]);
    await settle();
    const wrote: HTMLElement = document.getElementById('pacs-wrote') as HTMLElement;
    (document.getElementById('pacs-export') as HTMLElement).click();
    (document.getElementById('pacs-export') as HTMLElement).click();
    sent[1]?.settle([answer_make(7, '/home/chris/old.csv')]);
    await settle();
    expect(wrote.hidden).toBe(true);
    sent[2]?.settle([{ status: 'error', rendered: '', model: { kind: 'pacs.query', data: { ...model_make(7), writeUnconfirmed: '/home/chris/audit.csv' } } } as WireEnvelope]);
    await settle();
    expect(wrote.textContent).toBe('EXPORT UNCONFIRMED: LOOK AT /home/chris/audit.csv');
    query_press();
    sent[3]?.settle([answer_make(8)]);
    await settle();
    expect(wrote.hidden).toBe(true);
  });

  it('follows a pull by the real UID its row acts on, and names the series only by its stand-in', async () => {
    const real: string = '1.2.840.99999.1.987650001';
    const token: string = '‹uid deadbeef›';
    const qpath: string = '/net/pacs/queries/PatientID:MRN-TEST-0001_qid:6_chris';
    const study = { studyUID: '‹uid 11111111›', vfsPath: `${qpath}/Study_9.9_Brain`, description: '‹withheld›', patientName: 'ASHDOWN^ALDEN', patientId: 'a1b2c3d4', date: '', modalities: 'MR', accession: '',
      series: [{ seriesUID: token, description: '‹withheld›', modality: 'MR', vfsPath: `${qpath}/Study_9.9_Brain/Series_${real}_T1` }] };
    query_press();
    sent[0]?.settle([{ status: 'ok', rendered: '', model: { kind: 'pacs.query', data: { ...model_make(6), studies: [study] } } } as WireEnvelope]);
    await settle();
    // The row's own PULL, pressed as the operator would: the patient unfolded (its one study opens with it), the
    // series indicated, its verb taken from the frame. The row is keyed by the real UID it acts on.
    await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 80); });
    document.querySelector<HTMLElement>('.pacs-patient-row .listing-control')?.click();
    document.querySelector<HTMLElement>(`.listing-row.pacs-series[data-seriesuid="${real}"]`)?.click();
    [...document.querySelectorAll<HTMLElement>('#pacs-workspace .mode-frame .listing-action')].find((button: HTMLElement): boolean => /PULL/.test(button.textContent ?? ''))?.click();
    expect(pulls[0]?.shown).toBe('pull ‹anonymised series› &');
    expect(pulls[0]?.line).toContain(real);
    panel.progress_observe({ type: 'progress', operation: 'pull', kind: 'retrieve', id: 'p1', itemId: real, phase: 'watching', unit: 'files', status: 'error', reason: `CUBE refused ${qpath}` } as never);
    const said: string = notes.join('\n');
    expect(said).toContain(token);
    expect(said).not.toMatch(/MRN-TEST-|1\.2\.840\.99999/);
    panel.progress_observe({ type: 'progress', operation: 'pull', kind: 'retrieve', id: 'p2', itemId: real, phase: 'watching', unit: 'files', status: 'done', current: 5, total: 5, path: '/home/chris/SERVICES/PACS/x' } as never);
    expect((panel as unknown as { model: PacsQueryModel }).model.studies[0]?.series[0]?.pulled).toBe(true);
    expect(document.getElementById('pacs-workspace')?.textContent ?? '').not.toContain(real);
  });

  it('says ANON is in force when it asks a kept ordinary question under it', () => {
    panel.query_replay('pacs query PatientID:MRN-TEST-0001');
    expect(sent[0]?.line.startsWith('pacs query --anon ')).toBe(true);
    expect(notes.join('\n')).toContain('ANON in force');
  });

  it('with ANON off, does not let an answer from elsewhere inherit a question under a query id it once asked', async () => {
    (document.getElementById('pacs-anon') as HTMLButtonElement).click();
    query_press();
    sent[0]?.settle([answer_make(8)]);
    await settle();
    expect(panel.query_get()).toBe('pacs query PatientID:MRN-TEST-0001 --pacsserver=TESTPACS');
    panel.envelope_observe(answer_make(8));
    expect(panel.query_get()).toBeNull();
    (document.getElementById('pacs-export') as HTMLElement).click();
    expect(notes.join('\n')).toContain('export:');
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

  it('echoes and mirrors the shown line, queued or not, and runs the real one', () => {
    document.body.innerHTML = '';
    const submitted: string[] = [];
    const terminal: ArgusTerminal = console_make(submitted);
    const notes: string[] = [];
    const delegate: ConsoleDelegate = { note: (text: string): void => { notes.push(text); }, offer: (): void => undefined, focus: (): void => undefined, fit: (): void => undefined };
    terminal.delegate_set(delegate);
    const real: string = 'pacs query --anon PatientID:MRN-TEST-0001 --csv-to';
    terminal.prompt_draw();
    terminal.line_run(real, QUERY_LINE_HIDDEN);
    // A second line while the first runs waits in the queue, echoed as shown, and mirrored as shown when it starts.
    terminal.line_run(real, QUERY_LINE_HIDDEN);
    terminal.prompt_draw();
    expect(document.body.textContent).not.toMatch(REAL_ANY);
    expect(notes.join('')).not.toMatch(REAL_ANY);
    expect(notes.filter((note: string): boolean => note.includes(QUERY_LINE_HIDDEN))).toHaveLength(2);
    expect(submitted).toEqual([real, real]);
  });
});

describe('a desktop replay of a PACS answer', () => {
  it('asks the kept question again through the PACS pane, never the console', async () => {
    const lines: string[] = [];
    const replayed: string[] = [];
    const terminal = { line_run: (line: string): void => { lines.push(line); } } as unknown as ArgusTerminal;
    const kept: Map<string, GroupSnapshot> = new Map();
    const dormant = { add: (): void => undefined, get: (id: string): GroupSnapshot | undefined => kept.get(id), dismiss: (id: string): boolean => kept.delete(id) } as unknown as DormantRegistry;
    const layout = {
      panes_shown: (): string[] => [], activePreset_get: (): string => 'panes', tree_get: () => null, tree_set: (): void => undefined,
      focus_set: (): boolean => true, preset_apply: (): void => undefined, mount_remove: (): void => undefined,
    } as unknown as LayoutManager;
    const hooks: DesktopHooks = {
      image_open: async (): Promise<string> => 'image', dir_open: (): void => undefined, process_open: (): void => undefined,
      gather_open: (): string | null => null, feed_open: (): void => undefined, pillPane_spawn: (): string | null => null,
      pacsQuery_get: (): string | null => null, pacsQuery_replay: (line: string): void => { replayed.push(line); },
      catalogue_find: (): undefined => undefined, catalogueIds: (): string[] => [], stage_relight: (): void => undefined,
    };
    const desktop = desktop_wire({ layout, panels: new PanelRoster(), paneInstance_get: (): PaneInstance | undefined => undefined, dormant, terminal }, hooks);
    const query: string = 'pacs query --anon PatientID:MRN-TEST-0001';
    kept.set('card', { id: 'card', label: 'x', regard: { address: 'card', modelKind: 'argus.desktop' }, members: ['pacs'], actions: [{ op: 'domain', domain: 'pacs', query }], lastTouched: 0 } as unknown as GroupSnapshot);
    await desktop.restore('card');
    expect(replayed).toEqual([query]);
    expect(lines).toEqual([]);
  });
});
