/**
 * @jest-environment jsdom
 */
/**
 * @file The one finder of a pane's template parts, and its words when a part is missing.
 */
import { describe, it, expect } from '@jest/globals';
import { pane_find } from '../../src/frame/dom.js';

describe('pane_find', () => {
  it('finds a part of the template', () => {
    const mount: HTMLElement = document.createElement('div');
    mount.innerHTML = '<div class="image-field"></div>';
    expect(pane_find(mount, '.image-field', 'image pane').className).toBe('image-field');
  });

  it('names the pane and the missing part, as each pane always said', () => {
    const mount: HTMLElement = document.createElement('div');
    // The four panes that kept their own finder (image, games, tags, empty) each name themselves.
    for (const pane of ['image pane', 'games pane', 'tags pane', 'empty pane']) {
      expect(() => pane_find(mount, '.part', pane)).toThrow(`${pane}: missing .part`);
    }
    expect(() => pane_find(mount, '.pane-title')).toThrow('pane template is missing .pane-title');
  });
});
