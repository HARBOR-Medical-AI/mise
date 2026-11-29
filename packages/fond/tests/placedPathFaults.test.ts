/**
 * @file The writer and folder maker under faults the filesystem gives only rarely: a name changed right after the
 * commit, a look that fails, a folder that does not prove after it is made.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as path from 'node:path';
import { Readable } from 'node:stream';

const actualFs: typeof import('node:fs') = jest.requireActual('node:fs');

/** One-shot faults, armed by a test. */
const mockFaults: { afterRename?: (target: string) => void; lstatFails?: (place: string) => boolean; lstatKeeps?: boolean; realpathLies?: (place: string) => boolean; realpathFails?: (place: string) => boolean } = {};

jest.mock('node:fs', () => {
  const real: typeof import('node:fs') = jest.requireActual('node:fs');
  const realpathSync = Object.assign((place: import('node:fs').PathLike): string => real.realpathSync(place), {
    native: (place: import('node:fs').PathLike): string => {
      if (mockFaults.realpathFails?.(String(place)) === true) throw Object.assign(new Error('EIO: i/o error, realpath'), { code: 'EIO' });
      const resolved: string = real.realpathSync.native(place);
      if (mockFaults.realpathLies?.(resolved) === true) {
        delete mockFaults.realpathLies;
        return `${resolved}-elsewhere`;
      }
      return resolved;
    },
  });
  return {
    ...real,
    realpathSync,
    renameSync: (from: import('node:fs').PathLike, to: import('node:fs').PathLike): void => {
      real.renameSync(from, to);
      const after: ((target: string) => void) | undefined = mockFaults.afterRename;
      delete mockFaults.afterRename;
      after?.(String(to));
    },
    lstatSync: (place: import('node:fs').PathLike): import('node:fs').Stats => {
      if (mockFaults.lstatFails?.(String(place)) === true) {
        if (mockFaults.lstatKeeps !== true) delete mockFaults.lstatFails;
        throw Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' });
      }
      return real.lstatSync(place);
    },
  };
});

import { operatorFolder_place, placedCapabilities_set, placedFile_write, placedFolder_make, placed_child, type PlacedPath, type Placing } from '../src/placedPath.js';
import { publication_isUnconfirmed } from '../src/publication.js';

// These faults are the pathname writer's (the fallback where folders cannot be held): its checks are by path.
placedCapabilities_set({ held: false });

/** The temporary folder each test works in. */
let top: string;
/** The operator's destination inside it. */
let dest: string;

beforeEach(() => {
  top = actualFs.mkdtempSync(path.join(process.env['TMPDIR'] ?? '/tmp', 'fond-faults-'));
  dest = path.join(top, 'dest');
  actualFs.mkdirSync(dest);
});

afterEach(() => {
  for (const key of Object.keys(mockFaults)) delete mockFaults[key as keyof typeof mockFaults];
  actualFs.rmSync(top, { recursive: true, force: true });
});

/** The token of a placing that must have succeeded. */
function placed_take(placing: Placing): PlacedPath {
  if (!placing.ok) throw new Error(placing.reason);
  return placing.placed;
}

/** A file's token under the destination. */
function file_place(name: string): PlacedPath {
  return placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), name));
}

describe('after the commit', () => {
  it('a name that holds another file right after the rename: unconfirmed, left as it is', async () => {
    mockFaults.afterRename = (target: string): void => {
      // Moved aside, not removed: a removed file's inode can be handed straight to the next one.
      actualFs.renameSync(target, path.join(top, 'mine-moved'));
      actualFs.writeFileSync(target, 'someone else');
    };
    const written: unknown = await placedFile_write(file_place('f'), Readable.from([Buffer.from('mine')]), { mode: 0o600 }).catch((error: unknown) => error);
    expect(publication_isUnconfirmed(written)).toBe(true);
    expect(String(written)).toContain('publication unconfirmed');
    expect(actualFs.readFileSync(path.join(dest, 'f'), 'utf8')).toBe('someone else');
  });
});

describe('a look that fails', () => {
  it('at the temporary file: refused, and its removal said as uncertain', async () => {
    const placed: PlacedPath = file_place('f');
    mockFaults.lstatFails = (place: string): boolean => path.basename(place).startsWith('.mise-part-');
    mockFaults.lstatKeeps = true;
    await expect(placedFile_write(placed, Readable.from([Buffer.from('x')]), { mode: 0o600 })).rejects.toThrow(/the file being written could not be looked at.*could not be removed with certainty/);
    expect(actualFs.existsSync(path.join(dest, 'f'))).toBe(false);
  });

  it('at the name: refused, nothing written', async () => {
    const target: string = path.join(dest, 'f');
    const placed: PlacedPath = file_place('f');
    mockFaults.lstatFails = (place: string): boolean => place === target;
    await expect(placedFile_write(placed, Readable.from([Buffer.from('x')]), { mode: 0o600 })).rejects.toThrow(`${JSON.stringify(target)} could not be looked at`);
    expect(actualFs.readdirSync(dest)).toEqual([]);
  });
});

describe('an operator folder that cannot be looked at', () => {
  it('is refused, with why', () => {
    mockFaults.realpathFails = (place: string): boolean => place === dest;
    const placing: Placing = operatorFolder_place(dest, false);
    expect(placing.ok ? '' : placing.reason).toContain('could not be looked at (EIO)');
  });
});

describe('a folder that does not prove after it is made', () => {
  it('is removed again, and the making refused', () => {
    const made: string = path.join(dest, 'new');
    const placed: PlacedPath = placed_take(placed_child(placed_take(operatorFolder_place(dest, false)), 'new'));
    mockFaults.realpathLies = (place: string): boolean => place === made;
    expect(() => { placedFolder_make(placed); }).toThrow();
    expect(actualFs.existsSync(made)).toBe(false);
  });
});
