/**
 * @jest-environment jsdom
 */
/**
 * @file The files pane's owners act through the pane: a card pressed calls
 * the pane's activate with the pane as its receiver, a view replaced calls
 * its release the same way, and a table's RAW, a table with no columns, and
 * a JSON document's RAW go through the pane's own (overridable) content_show.
 */
import { beforeEach, describe, it, expect } from '@jest/globals';

globalThis.ResizeObserver = class {
  observe(): void { /* nothing is laid out here */ }
  unobserve(): void { /* nothing is laid out here */ }
  disconnect(): void { /* nothing is laid out here */ }
} as unknown as typeof ResizeObserver;

const { FilesPanel } = await import('../../src/features/files/panel.js');

/** A files pane's field, in a body, on the page. */
function field_make(): HTMLElement {
  const root: HTMLElement = document.createElement('section');
  root.className = 'pane pane-files';
  const state: HTMLElement = document.createElement('span');
  state.className = 'pane-state';
  const body: HTMLElement = document.createElement('div');
  body.className = 'files-body';
  const field: HTMLElement = document.createElement('div');
  body.append(field);
  root.append(state, body);
  document.body.append(root);
  return field;
}

beforeEach((): void => { document.body.replaceChildren(); });

/** A pane that counts the calls its content_show is given. */
class CountingPanel extends FilesPanel {
  public shown: Array<[string, string]> = [];

  public override content_show(...args: Parameters<FilesPanel['content_show']>): void {
    this.shown.push([args[0], args[1]]);
    super.content_show(...args);
  }
}

describe('the files pane is the receiver of what its owners call', () => {
  it('a card pressed calls activate on the pane', () => {
    const receivers: unknown[] = [];
    const panel = new FilesPanel(field_make(), function (this: unknown): void { receivers.push(this); });
    panel.view_set('cards');
    panel.envelope_observe({ status: 'ok', rendered: 'x\n', model: { kind: 'fs.listing', data: [{ path: '/a', items: [{ name: 'x', type: 'dir', size: 0, owner: 'ada', date: '2026-11-30' }], fresh: true }] } });
    const card: HTMLElement | null = document.querySelector<HTMLElement>('.files-card.files-activatable:not(.files-card-up)');
    expect(card).not.toBeNull();
    card?.click();
    expect(receivers.length).toBe(1);
    expect(receivers[0] === panel).toBe(true);
  });

  it('a table replacing a view calls that view\'s release on the pane', () => {
    const receivers: unknown[] = [];
    const panel = new FilesPanel(field_make(), (): void => undefined);
    panel.contentHtml_show('/bin/x', '<p>x</p>', { release: function (this: unknown): void { receivers.push(this); } });
    panel.contentTable_show('/a.csv', 'a,b\n1,2\n');
    expect(receivers.length).toBe(1);
    expect(receivers[0] === panel).toBe(true);
  });
});

describe('the files pane\'s own content_show is the one its owners reach', () => {
  it('a table\'s RAW goes through the pane', () => {
    const panel = new CountingPanel(field_make(), (): void => undefined);
    panel.contentTable_show('/a.csv', 'a,b\n1,2\n');
    document.querySelector<HTMLElement>('.csv-raw')?.click();
    expect(panel.shown).toEqual([['/a.csv', 'a,b\n1,2\n']]);
  });

  it('a table with no columns falls back to text through the pane', () => {
    const panel = new CountingPanel(field_make(), (): void => undefined);
    panel.contentTable_show('/empty.csv', '');
    expect(panel.shown).toEqual([['/empty.csv', '']]);
  });

  it('a JSON document\'s RAW goes through the pane', () => {
    const panel = new CountingPanel(field_make(), (): void => undefined);
    panel.content_show('/a.json', '{"a":1}');
    const raw: HTMLElement | undefined = [...document.querySelectorAll<HTMLElement>('.files-close-pill')].find((pill: HTMLElement): boolean => pill.textContent === 'RAW');
    raw?.click();
    expect(panel.shown).toEqual([['/a.json', '{"a":1}'], ['/a.json', '{"a":1}']]);
  });
});
