/**
 * @jest-environment jsdom
 */
/**
 * @file A layout that renders again lets go of the window listeners its old
 * dividers held: one pair per divider on stage, however often it renders.
 */
import { describe, it, expect } from '@jest/globals';
import { LayoutManager } from '../../src/app/layout.js';

describe('the layout\'s dividers', () => {
  it('hold one pair of window listeners each, however often the layout renders', () => {
    const live: Array<{ type: string; signal: AbortSignal | undefined }> = [];
    const add = window.addEventListener.bind(window);
    window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void => {
      if (type === 'mousemove' || type === 'mouseup') live.push({ type, signal: typeof options === 'object' ? options.signal : undefined });
      add(type, listener, options);
    }) as typeof window.addEventListener;
    try {
      const root: HTMLElement = document.createElement('div');
      const mounts: Map<string, HTMLElement> = new Map([['a', document.createElement('div')], ['b', document.createElement('div')]]);
      const layout: LayoutManager = new LayoutManager(root, mounts);
      const split = { dir: 'row' as const, ratio: 0.5, first: { pane: 'a' }, second: { pane: 'b' } };
      for (let render: number = 0; render < 4; render++) layout.tree_set(split);
      const standing = live.filter((one) => one.signal === undefined || !one.signal.aborted);
      expect(standing.map((one) => one.type).sort()).toEqual(['mousemove', 'mouseup']);
    } finally {
      window.addEventListener = add as typeof window.addEventListener;
    }
  });
});
