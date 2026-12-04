/**
 * @file The one writer of a program's own records, both faces against one
 * table: a record replaced whole or not at all, a temporary that is only
 * ever this writer's own, the mode exact whatever the umask, a long name
 * never refused for its temporary, and a commit whose folder sync fails
 * reported as unconfirmed rather than thrown.
 */
import fs, { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { recordFile_write, recordFile_writeAsync, type RecordWrite, type RecordWriteOptions } from '../src/recordFile';

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'fond-record-'));
});

afterEach(() => {
  jest.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

/** The writer's two faces, run the same. */
const FACES: Array<[string, (file: string, text: string, options?: RecordWriteOptions) => Promise<RecordWrite>]> = [
  ['sync', async (file: string, text: string, options?: RecordWriteOptions): Promise<RecordWrite> => recordFile_write(file, text, options)],
  ['async', recordFile_writeAsync],
];

/** The temporaries left in the folder. */
const temporaries = (): string[] => readdirSync(folder).filter((name: string): boolean => name.endsWith('.tmp'));

describe.each(FACES)('the %s writer', (_face: string, write: (file: string, text: string, options?: RecordWriteOptions) => Promise<RecordWrite>) => {
  it('replaces a record whole, 0600 by default, durably', async () => {
    const file: string = path.join(folder, 'state.json');
    writeFileSync(file, 'old', { mode: 0o644 });
    expect(await write(file, 'new')).toEqual({ durable: true });
    expect(readFileSync(file, 'utf-8')).toBe('new');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(temporaries()).toEqual([]);
  });

  it('sets an exact mode whatever the umask takes away', async () => {
    const file: string = path.join(folder, 'shared.json');
    const before: number = process.umask(0o077);
    try {
      await write(file, 'x', { mode: 0o640 });
    } finally {
      process.umask(before);
    }
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it('keeps a shared file\'s mode under the umask when it is not exact', async () => {
    const file: string = path.join(folder, 'berth-state.json');
    const before: number = process.umask(0o022);
    try {
      await write(file, '{}', { mode: 0o644, exact: false });
    } finally {
      process.umask(before);
    }
    expect(statSync(file).mode & 0o777).toBe(0o644);
  });

  it('leaves the old record and no temporary when the rename fails', async () => {
    const file: string = path.join(folder, 'state.json');
    writeFileSync(file, 'old');
    jest.spyOn(fs, 'renameSync').mockImplementation((): void => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); });
    jest.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('EIO'), { code: 'EIO' }));
    await expect(write(file, 'new')).rejects.toThrow('EIO');
    expect(readFileSync(file, 'utf-8')).toBe('old');
    expect(temporaries()).toEqual([]);
  });

  it('writes a record whose own name fits, however long: the temporary is short', async () => {
    const file: string = path.join(folder, `${'j'.repeat(245)}.json`);
    await write(file, 'x');
    expect(readFileSync(file, 'utf-8')).toBe('x');
  });

  it('says an unconfirmed commit when the folder will not sync, the record in place', async () => {
    const file: string = path.join(folder, 'state.json');
    const written: RecordWrite = await write(file, 'new', { folder_sync: (): void => { throw new Error('EIO'); } });
    expect(written).toEqual({ durable: false });
    expect(readFileSync(file, 'utf-8')).toBe('new');
  });

  it('makes its temporary in the folder the record\'s path spells, through a link and `..`, never a normalised one', async () => {
    const deep: string = path.join(folder, 'real', 'sub');
    fs.mkdirSync(deep, { recursive: true });
    symlinkSync(deep, path.join(folder, 'link'));
    // `link/..` is the link's own parent, `real`; a normalised spelling would be `folder` itself, another folder.
    const file: string = `${folder}/link/../state.json`;
    const renamed: string[] = [];
    const renameSync = fs.renameSync.bind(fs);
    const rename = fs.promises.rename.bind(fs.promises);
    jest.spyOn(fs, 'renameSync').mockImplementation((from: fs.PathLike, to: fs.PathLike): void => { renamed.push(String(from)); renameSync(from, to); });
    jest.spyOn(fs.promises, 'rename').mockImplementation(async (from: fs.PathLike, to: fs.PathLike): Promise<void> => { renamed.push(String(from)); await rename(from, to); });
    await write(file, 'x');
    expect(renamed.map((from: string): string => path.dirname(from))).toEqual([`${folder}/link/..`]);
    expect(readFileSync(path.join(folder, 'real', 'state.json'), 'utf-8')).toBe('x');
    expect(readdirSync(folder).sort()).toEqual(['link', 'real']);
  });

  it('never writes through, nor removes, a name standing where its temporary would go', async () => {
    const file: string = path.join(folder, 'state.json');
    const target: string = path.join(folder, 'elsewhere');
    writeFileSync(target, 'theirs');
    // Every temporary name this writer could draw is planted as a link: the exclusive open is refused, nothing removed.
    jest.spyOn(require('node:crypto'), 'randomBytes').mockReturnValue(Buffer.from('000000000000', 'hex'));
    symlinkSync(target, path.join(folder, '.000000000000.tmp'));
    await expect(write(file, 'mine')).rejects.toThrow(/EEXIST/);
    expect(readFileSync(target, 'utf-8')).toBe('theirs');
    expect(readdirSync(folder).sort()).toEqual(['.000000000000.tmp', 'elsewhere']);
  });
});

describe('the async writer\'s folder sync', () => {
  it('syncs the folder on promises, never with the loop held, and says an unconfirmed commit when it fails', async () => {
    const file: string = path.join(folder, 'state.json');
    const fsyncSync = jest.spyOn(fs, 'fsyncSync');
    const open = fs.promises.open.bind(fs.promises);
    jest.spyOn(fs.promises, 'open').mockImplementation(async (at: fs.PathLike, ...rest: unknown[]) => {
      if (String(at) === folder) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return open(at, ...(rest as [string, number]));
    });
    expect(await recordFile_writeAsync(file, 'new')).toEqual({ durable: false });
    expect(readFileSync(file, 'utf-8')).toBe('new');
    expect(fsyncSync).not.toHaveBeenCalled();
  });
});

describe('the sync writer\'s seam', () => {
  it('removes its own temporary when a write makes no progress, the old record kept', () => {
    const file: string = path.join(folder, 'state.json');
    writeFileSync(file, 'old');
    expect(() => recordFile_write(file, 'new', { bytes_write: (): number => 0 })).toThrow('no progress');
    expect(readFileSync(file, 'utf-8')).toBe('old');
    expect(temporaries()).toEqual([]);
  });
});
