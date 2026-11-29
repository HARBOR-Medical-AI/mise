/**
 * @file What the filesystem verbs say, done and failed.
 */
import { describe, it, expect } from '@jest/globals';

import { cp_render, mkdir_render, mv_render, rm_render, touch_render } from '../src/vfs/fsViews.js';

describe('the filesystem views', () => {
  it('say a done and a failed verb', () => {
    expect(mkdir_render('/a', true)).toContain('Created directory: /a');
    expect(mkdir_render('/a', false)).toContain('Failed to create directory: /a');
    expect(touch_render('/f', true)).toContain('Created file: /f');
    expect(touch_render('/f', true, true)).toContain('Wrote file: /f');
    expect(touch_render('/f', false)).toContain('Failed to create file: /f');
    expect(touch_render('/f', false, true)).toContain('Failed to write file: /f');
    expect(cp_render('/a', '/b', true)).toContain('Copied /a to /b');
    expect(cp_render('/a', '/b', false)).toContain('Failed to copy /a to /b');
    expect(mv_render('/a', '/b', true)).toContain('Moved /a to /b');
    expect(mv_render('/a', '/b', false)).toContain('Failed to move /a to /b');
    expect(rm_render({ success: true, path: '/a', type: 'dir' })).toContain('Removed dir: /a');
    expect(rm_render({ success: true, path: '/a', type: null })).toContain('Removed item: /a');
    expect(rm_render({ success: false, path: '/a', type: 'file', error: 'busy' })).toContain('busy');
    expect(rm_render({ success: false, path: '/a', type: 'file' })).toContain('Failed to remove: /a');
  });
});
