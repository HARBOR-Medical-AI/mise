/**
 * @jest-environment jsdom
 */
/**
 * @file The PACS pane as it draws, on synthetic records only: an answer of
 * two patients with their studies and series, the filter and the server
 * strip open, a pull's badges moving, a series and a study pressed, the
 * shown verbs, an export's receipt; then the same with ANON ON, where the
 * pane shows only stand-ins and keeps the real UID in its own memory.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { beforeEach, afterEach, describe, expect, it, jest } from '@jest/globals';
import type { PacsQueryModel, WireEnvelope } from '@fnndsc/menu';
import { PacsPanel } from '../../src/features/pacs/panel.js';

globalThis.ResizeObserver = class {
  observe(): void { /* nothing is laid out here */ }
  unobserve(): void { /* nothing is laid out here */ }
  disconnect(): void { /* nothing is laid out here */ }
} as unknown as typeof ResizeObserver;

/**
 * What the unsplit pane drew, as recorded beside this file.
 *
 * @param name - Which record.
 * @returns The record.
 */
function expected_read(name: string): unknown {
  return (JSON.parse(readFileSync(new URL('./pacsRender.expected.json', import.meta.url), 'utf8')) as Record<string, unknown>)[name];
}

/** Everything a synthetic record could leak under ANON. */
const REAL: RegExp = /MRN-TEST-|DOE\^|1\.2\.840\.99999/;

/**
 * A synthetic answer: two patients, three studies, five series, some pulled.
 *
 * @param queryId - The query's id.
 * @param anon - Whether the kernel stood in for the identifying values.
 * @returns The model.
 */
function model_make(queryId: number, anon: boolean): PacsQueryModel {
  const q: string = `/net/pacs/queries/q_qid:${queryId}`;
  const uid = (n: number): string => (anon ? `‹uid ${String(n).padStart(8, '0')}›` : `1.2.840.99999.${n}`);
  const series = (study: string, n: number, modality: string, pulled: boolean) => ({
    seriesUID: uid(n), description: anon ? '‹withheld›' : `SERIES ${n}`, modality, vfsPath: `${q}/${study}/Series_1.2.840.99999.${n}_S${n}`,
    ...(pulled ? { pulled: true, pulledPath: `/home/chris/SERVICES/PACS/s${n}` } : {}), files: n * 10,
  });
  const study = (n: number, patient: number, list: ReturnType<typeof series>[]) => ({
    studyUID: uid(100 + n), vfsPath: `${q}/Study_${n}_Brain`, description: anon ? '‹withheld›' : `STUDY ${n}`,
    patientName: anon ? `ASHDOWN^P${patient}` : `DOE^PATIENT${patient}`, patientId: anon ? `a1b2c3d${patient}` : `MRN-TEST-000${patient}`,
    date: '20240101', modalities: 'MR', accession: anon ? '' : `ACC${n}`, series: list,
  });
  return {
    queryId, vfsPath: q, pacsName: 'TESTPACS', expression: anon ? 'PatientID:a1b2c3d4' : 'PatientID:MRN-TEST-0001',
    studies: [
      study(1, 1, [series('Study_1_Brain', 1, 'MR', true), series('Study_1_Brain', 2, 'MR', false)]),
      study(2, 1, [series('Study_2_Brain', 3, 'CT', false)]),
      study(3, 2, [series('Study_3_Brain', 4, 'MR', false), series('Study_3_Brain', 5, 'SR', false)]),
    ],
  } as unknown as PacsQueryModel;
}

describe('the PACS pane, drawn', () => {
  let panel: PacsPanel;
  let said: string[];
  let sent: Array<{ line: string; shown: string; settle: (envelopes: ReadonlyArray<WireEnvelope>) => void }>;
  const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 0); }); };
  const root = (): HTMLElement => document.getElementById('pacs-workspace') as HTMLElement;
  const click = (selector: string): void => { (root().querySelector(selector) as HTMLElement | null)?.click(); };
  const servers_load = (): void => {
    panel.envelope_observe({ status: 'ok', rendered: '', model: { kind: 'pacs.servers', data: { servers: [{ id: 1, identifier: 'TESTPACS', active: true }, { id: 2, identifier: 'OTHERPACS', active: false }] } } } as WireEnvelope);
  };

  beforeEach((): void => {
    jest.useFakeTimers({ now: new Date('2026-12-01T12:00:00Z'), doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const page: string = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf-8');
    document.documentElement.innerHTML = page.replace(/<script[\s\S]*?<\/script>/g, '');
    said = [];
    sent = [];
    panel = new PacsPanel(root(), {
      command_run: (line: string): void => { said.push(`run ${line}`); },
      command_show: (line: string): void => { said.push(`show ${line}`); },
      query_submit: (line: string, shown: string): Promise<ReadonlyArray<WireEnvelope>> => new Promise((resolve) => { sent.push({ line, shown, settle: resolve }); said.push(`submit ${line} | ${shown}`); }),
      pull_run: async (line: string, shown: string): Promise<ReadonlyArray<WireEnvelope>> => { said.push(`pull ${line} | ${shown}`); return []; },
      note: (text: string): void => { said.push(`note ${text}`); },
      workspace_close: (): void => { said.push('close'); },
      image_open: (folder: string): void => { said.push(`image ${folder}`); },
      dir_open: (folder: string): void => { said.push(`dir ${folder}`); },
      process_open: (folder: string): void => { said.push(`process ${folder}`); },
      gather_add: (entry: { seriesUID: string }): void => { said.push(`gather ${entry.seriesUID}`); },
      gathered_is: (uid: string): boolean => uid.endsWith('3'),
    } as unknown as ConstructorParameters<typeof PacsPanel>[1]);
  });

  afterEach((): void => { jest.useRealTimers(); });

  /**
   * Walks the pane through its states, keeping each one's markup.
   *
   * @param anon - Whether ANON is on.
   * @returns The markup of each state, and what the pane said and sent.
   */
  async function walk(anon: boolean): Promise<Record<string, unknown>> {
    const shots: Record<string, string> = {};
    const shot = (name: string): void => { shots[name] = root().outerHTML; };
    shot('built');
    servers_load();
    if (anon) click('#pacs-anon');
    const mrn: HTMLInputElement = document.getElementById('pacs-f-mrn') as HTMLInputElement;
    mrn.value = 'MRN-TEST-0001';
    mrn.dispatchEvent(new Event('input'));
    shot('typed');
    click('#pacs-run');
    shot('asking');
    sent[0]?.settle([{ status: 'ok', rendered: '', model: { kind: 'pacs.query', data: model_make(6, anon) } } as WireEnvelope]);
    await settle();
    shot('answered');
    // Each patient unfolded to its studies, each study to its series, as the fold controls do it.
    for (const level of ['.pacs-patient-row', '.pacs-study-row']) {
      for (const row of [...root().querySelectorAll<HTMLElement>(level)]) row.querySelector<HTMLElement>('.listing-control')?.click();
      await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 80); });
    }
    shot('unfolded');
    // A series' row indicated, and the PULL its frame offers pressed, as the operator would. A row is keyed by the
    // real UID it acts on, which the pane keeps under ANON too.
    const seriesRow = (n: number): HTMLElement | undefined => [...root().querySelectorAll<HTMLElement>('.listing-row.pacs-series')]
      .find((row: HTMLElement): boolean => row.dataset['seriesuid'] === `1.2.840.99999.${n}`);
    seriesRow(2)?.click();
    [...root().querySelectorAll<HTMLElement>('.mode-frame .listing-action')].find((button: HTMLElement): boolean => /PULL/.test(button.textContent ?? ''))?.click();
    const real: string = '1.2.840.99999.2';
    panel.progress_observe({ type: 'progress', operation: 'pull', kind: 'retrieve', id: 'p1', itemId: real, phase: 'watching', unit: 'files', status: 'running', current: 4, total: 20 } as never);
    shot('pulling');
    panel.progress_observe({ type: 'progress', operation: 'pull', kind: 'retrieve', id: 'p1', itemId: real, phase: 'watching', unit: 'files', status: 'done', current: 20, total: 20, path: '/home/chris/SERVICES/PACS/s2' } as never);
    panel.progress_observe({ type: 'progress', operation: 'pull', kind: 'retrieve', id: 'p2', itemId: '1.2.840.99999.4', phase: 'watching', unit: 'files', status: 'error', reason: 'CUBE refused /net/pacs/queries/q_qid:6/Study_3_Brain' } as never);
    shot('badges');
    // The fault's own capsule pulls the series again.
    seriesRow(4)?.querySelector<HTMLElement>('.pacs-badge .listing-action')?.click();
    shot('retried');
    // A series indicated, and the verbs its frame offers pressed, then a study's.
    for (const selector of ['.pacs-series-row', '.pacs-study-row']) {
      root().querySelector<HTMLElement>(selector)?.click();
      for (const button of [...root().querySelectorAll<HTMLElement>('.mode-frame button')].filter((b) => !b.hidden && !(b as HTMLButtonElement).disabled && /PULL|GATHER|IMAGE|DIR|PROCESS/.test(b.textContent ?? ''))) button.click();
    }
    shot('pressed');
    panel.filter_toggle(true);
    click('#pacs-server');
    shot('strip');
    if (anon) click('#pacs-reveal');
    shot('revealed');
    click('#pacs-export');
    sent[1]?.settle([{ status: 'ok', rendered: '', model: { kind: 'pacs.query', data: { ...model_make(6, anon), written: '/home/chris/audit.csv' } } } as WireEnvelope]);
    await settle();
    shot('exported');
    panel.stage_lit(new Map([['/home/chris/SERVICES/PACS/s1', { viewer: true, browser: false }]]));
    shot('lit');
    return { shots, said, sent: sent.map((one) => [one.line, one.shown]), query: panel.query_get(), shown: panel.queryShown_get() };
  }

  it('draws an answer and what is done to it, as before', async () => {
    expect(await walk(false)).toEqual(expected_read('plain'));
  });

  it('with ANON ON draws only stand-ins, and keeps the real UID only in its own memory', async () => {
    const walked = await walk(true);
    const shots = walked['shots'] as Record<string, string>;
    // What the pane shows (its text, not the addresses its rows carry for the verbs) holds no real value.
    for (const [name, html] of Object.entries(shots)) if (name !== 'built' && name !== 'typed') expect([name, REAL.test(html.replace(/<[^>]*>/g, ' '))]).toEqual([name, false]);
    expect(walked).toEqual(expected_read('anon'));
  });
});
