/**
 * @jest-environment jsdom
 */
/**
 * @file A listing the session read only in part shows as one on the files
 * pane: the state line says PARTIAL beside the STALE warning's mark, and
 * says per path what could not be read; a whole listing after it clears both.
 */
import { describe, it, expect } from '@jest/globals';

globalThis.ResizeObserver = class {
  observe(): void { /* nothing is laid out here */ }
  unobserve(): void { /* nothing is laid out here */ }
  disconnect(): void { /* nothing is laid out here */ }
} as unknown as typeof ResizeObserver;

const { FilesPanel } = await import('../../src/features/files/panel.js');

/** A files pane: its state line on the header, its field in the body. */
function pane_make(): { field: HTMLElement; state: HTMLElement } {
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
  return { field, state };
}

/** One row of a listing. */
function row_make(name: string): { name: string; type: 'file'; size: number; owner: string; date: string } {
  return { name, type: 'file', size: 1, owner: 'ada', date: '2026-11-30' };
}

describe('a listing read only in part', () => {
  it('ls /a /b with /b partial: PARTIAL on the state line, /b\'s reason said under its path; a whole listing clears it', () => {
    const { field, state } = pane_make();
    const panel = new FilesPanel(field, (): void => undefined);
    panel.envelope_observe({
      status: 'error',
      rendered: '/a:\nx\n\n/b:\ny\n',
      renderedErr: 'ls: /b: Cannot list page 2: CUBE answered 500\n',
      model: { kind: 'fs.listing', data: [
        { path: '/a', items: [row_make('x')], fresh: true },
        { path: '/b', items: [row_make('y')], fresh: true, unread: 'Cannot list page 2: CUBE answered 500' },
      ] },
    });
    expect(state.textContent).toContain('PARTIAL');
    expect(state.classList.contains('state-stale')).toBe(true);
    expect(state.title).toBe('/b: Cannot list page 2: CUBE answered 500');

    panel.envelope_observe({ status: 'ok', rendered: 'x\n', model: { kind: 'fs.listing', data: [{ path: '/a', items: [row_make('x')], fresh: true }] } });
    expect(state.textContent).not.toContain('PARTIAL');
    expect(state.classList.contains('state-stale')).toBe(false);
    expect(state.title).toBe('');
  });
});
