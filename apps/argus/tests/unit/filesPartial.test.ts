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

describe('a files pane\'s preview cards', () => {
  it('each paint of the cards wakes them with an observer of its own: the one before is let go, and only the new cards are watched', () => {
    const made: Array<{ observed: Element[]; disconnected: boolean }> = [];
    const Real = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      private readonly note: { observed: Element[]; disconnected: boolean } = { observed: [], disconnected: false };
      constructor() { made.push(this.note); }
      observe(target: Element): void { this.note.observed.push(target); }
      unobserve(): void { /* nothing scrolls here */ }
      disconnect(): void { this.note.disconnected = true; }
      takeRecords(): IntersectionObserverEntry[] { return []; }
    } as unknown as typeof IntersectionObserver;
    try {
      const { field } = pane_make();
      const preview = { imageUrl: (path: string): string => `/vfs${path}`, download: (): void => undefined, textHead: async (): Promise<string> => '', pipelineGlimpse: async (): Promise<null> => null };
      const panel = new FilesPanel(field, (): void => undefined, preview);
      const listing = (name: string): unknown => ({ status: 'ok', rendered: '', model: { kind: 'fs.listing', data: [{ path: '/a', items: [row_make(name)], fresh: true }] } });
      panel.view_set('preview');
      panel.envelope_observe(listing('x.png') as never);
      expect(made.length).toBe(1);
      expect(made[0]?.observed.length).toBe(1);
      panel.envelope_observe(listing('y.png') as never);
      expect(made.length).toBe(2);
      expect(made[0]?.disconnected).toBe(true);
      expect(made[1]?.disconnected).toBe(false);
      expect(made[1]?.observed.length).toBe(1);
      expect(made[1]?.observed[0]).not.toBe(made[0]?.observed[0]);
    } finally {
      globalThis.IntersectionObserver = Real;
    }
  });
});
