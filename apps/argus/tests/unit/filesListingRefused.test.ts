/**
 * @jest-environment jsdom
 */
/**
 * @file A place that would not list says so in the field itself: a node's
 * overlay has no state line of its own, and its field already holds the
 * node's rows, so the bar alone was silence there. A permission refusal
 * reads ACCESS DENIED, anything else COULD NOT LIST; the session's words
 * are shown whole; CLOSE returns to the listing with the row marked.
 */
import { describe, it, expect } from '@jest/globals';

globalThis.ResizeObserver = class {
  observe(): void { /* nothing is laid out here */ }
  unobserve(): void { /* nothing is laid out here */ }
  disconnect(): void { /* nothing is laid out here */ }
} as unknown as typeof ResizeObserver;

const { FilesPanel } = await import('../../src/features/files/panel.js');

/** A node's overlay body: a field, and no state line anywhere near it. */
function overlay_make(): HTMLElement {
  const body: HTMLElement = document.createElement('div');
  body.className = 'node-overlay-body';
  const field: HTMLElement = document.createElement('div');
  body.append(field);
  document.body.append(body);
  return field;
}

const NODE: string = '/proc/jobs/feed_7/pl-pacs_query_10';
const REFUSAL: string = 'Cannot list /home/ada/feeds/feed_7/pl-dircopy_9/pl-pacs_query_10/data: Permission denied: feed_7 "study" is shared with you by ada, but CUBE refuses its folder (filebrowser 70); ada can share it again';

describe('a listing that did not come, inside a node', () => {
  it('shows ACCESS DENIED and the session\'s whole words in the field, and CLOSE returns with the row marked', () => {
    const field: HTMLElement = overlay_make();
    const panel = new FilesPanel(field, (): void => undefined);
    panel.envelope_observe({
      status: 'ok',
      rendered: '',
      model: { kind: 'fs.listing', data: [{ path: NODE, fresh: true, items: [{ name: 'data', type: 'link', size: 0, owner: '', date: '', target: '/home/ada/feeds/feed_7/pl-dircopy_9/pl-pacs_query_10/data' }] }] },
    });

    panel.listing_fail(REFUSAL, `${NODE}/data`);

    expect(field.querySelector('.files-refused-lede')?.textContent).toBe('ACCESS DENIED');
    expect(field.querySelector('.files-refused-said')?.textContent).toBe(REFUSAL);
    expect(field.querySelector('.files-content-refused')?.textContent).toContain(`${NODE}/data`);

    field.querySelector<HTMLButtonElement>('.files-close-pill')?.click();
    expect(field.querySelector('.files-refused')).toBeNull();
    expect(field.querySelector(`.files-denied[data-path="${NODE}/data"]`)).not.toBeNull();
  });

  it('reads COULD NOT LIST for anything but a refusal, and says when the session answered nothing', () => {
    const field: HTMLElement = overlay_make();
    const panel = new FilesPanel(field, (): void => undefined);
    panel.listing_fail('Cannot list /home/ada/x: CUBE answered 500', '/home/ada/x');
    expect(field.querySelector('.files-refused-lede')?.textContent).toBe('COULD NOT LIST');

    panel.listing_fail('', '/home/ada/y');
    expect(field.querySelector('.files-refused-said')?.textContent).toBe('the session answered no listing');
  });
});
