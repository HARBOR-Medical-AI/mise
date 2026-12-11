/**
 * @file A row is a folder when the session's backend says it holds other
 * items: a stratus limit or region opens and selects as a folder, drawn as one.
 */
import { describe, it, expect } from '@jest/globals';
import { actionKind_derive, entryLook_derive, entry_isFolder, type FsListingEntry } from '../../src/features/files/entries.js';

/** An entry of a backend kind the pane has no glyph for. */
function entry_make(type: string, container?: boolean): FsListingEntry {
  return { name: 'x', type: type as FsListingEntry['type'], size: 0, owner: 'cloud', date: '', ...(container === undefined ? {} : { container }) };
}

describe('a backend folder kind', () => {
  it('opens as a folder and is drawn as one when the engine marks it a container', () => {
    const limit: FsListingEntry = entry_make('limit', true);
    expect(entry_isFolder(limit)).toBe(true);
    expect(actionKind_derive(limit)).toBe('dir');
    expect(entryLook_derive(limit)).toBe('dir');
  });

  it('opens as nothing and is drawn as a file when it is not a container', () => {
    const secret: FsListingEntry = entry_make('secret', false);
    expect(entry_isFolder(secret)).toBe(false);
    expect(actionKind_derive(secret)).toBe(null);
    expect(entryLook_derive(secret)).toBe('file');
  });

  it('keeps a kind the pane draws itself: a job is a job, and a folder', () => {
    const job: FsListingEntry = entry_make('job', true);
    expect(entryLook_derive(job)).toBe('job');
    expect(actionKind_derive(job)).toBe('dir');
  });

  it('a plain dir is a folder without the mark', () => {
    expect(entry_isFolder(entry_make('dir'))).toBe(true);
  });
});
