import { files_list } from '../../../src/commands/fs/ls';
import { ListingItem } from '../../../src/models/listing.js';
import * as salsa from '@fnndsc/salsa';
import * as cumin from '@fnndsc/cumin';

jest.mock('@fnndsc/salsa');
jest.mock('@fnndsc/cumin', () => {
  const actual = jest.requireActual('@fnndsc/cumin');
  return {
    ...actual,
    chrisContext: { current_get: jest.fn() },
    listParams_buildFromOptions: jest.fn(actual.listParams_buildFromOptions),
  };
});

describe('files_list', () => {
  beforeEach(() => {
    (salsa.logicalPath_resolve as jest.Mock).mockImplementation(async (p: string) => ({ ok: true, value: p }));
    jest.clearAllMocks();

    // Mock salsa.files_getGroup to return a structure that contains an 'asset' with 'resources_listAndFilterByOptions'
    (salsa.files_listAll as jest.Mock).mockImplementation(async (options: any, assetName: string, path: string) => {
      if (assetName === 'dirs') {
        return {
          tableData: [{ fname: 'dir1', path: '/path/to/dir1' }, { fname: 'dir2', path: '/path/to/dir2' }],
          selectedFields: ['fname', 'path']
        };
      } else if (assetName === 'files') {
        return {
          tableData: [{ fname: 'file1.txt', path: '/path/to/file1.txt' }, { fname: 'file2.txt', path: '/path/to/file2.txt' }],
          selectedFields: ['fname', 'path']
        };
      } else if (assetName === 'links') {
        return {
          tableData: [{ fname: 'link1', path: '/path/to/link1' }],
          selectedFields: ['fname', 'path']
        };
      }
      return { tableData: [], selectedFields: [] };
    });

    // Mock listParams_buildFromOptions directly since it's used in files_list implementation
    (cumin.listParams_buildFromOptions as jest.Mock).mockReturnValue({ limit: 100, offset: 0 });
  });

  it('should return a sorted list of ResourceItems for dirs, files, and links', async () => {
    const options = {};
    const pathStr = '/';
    const result = await files_list(options, pathStr);

    expect(salsa.files_listAll).toHaveBeenCalledWith(expect.any(Object), 'dirs', pathStr);
    expect(salsa.files_listAll).toHaveBeenCalledWith(expect.any(Object), 'files', pathStr);
    expect(salsa.files_listAll).toHaveBeenCalledWith(expect.any(Object), 'links', pathStr);
    expect(result).toHaveLength(5); // 2 dirs + 2 files + 1 link
          expect(result).toEqual([
            { name: 'dir1', type: 'dir', size: 0, owner: 'unknown', date: '', target: '/path/to/dir1' },
            { name: 'dir2', type: 'dir', size: 0, owner: 'unknown', date: '', target: '/path/to/dir2' },
            { name: 'file1.txt', type: 'file', size: 0, owner: 'unknown', date: '', target: '/path/to/file1.txt' },
            { name: 'file2.txt', type: 'file', size: 0, owner: 'unknown', date: '', target: '/path/to/file2.txt' },
            { name: 'link1', type: 'link', size: 0, owner: 'unknown', date: '', target: '/path/to/link1' }
          ]);  });

  it('should handle empty results gracefully', async () => {
    (salsa.files_listAll as jest.Mock).mockImplementation(async (options: any, assetName: string, path: string) => {
        // For this specific test, always return empty tableData
        return { tableData: [], selectedFields: [] };
    });

    const options = {};
    const pathStr = '/empty';
    const result = await files_list(options, pathStr);

    expect(result).toHaveLength(0);
  });

  it('should extract filename from path if fname is not present', async () => {
    (salsa.files_listAll as jest.Mock).mockImplementation(async (options: any, assetName: string, path: string) => {
        if (assetName === 'files') { // Only return for files asset type
          return {
            tableData: [{ path: '/some/deep/path/my_file.txt' }], // only path, no fname
            selectedFields: ['path']
          };
        }
        return { tableData: [], selectedFields: [] }; // Other asset types (dirs, links) return empty
    });

      const options = {};
      const pathStr = '/';
      const result = await files_list(options, pathStr);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({ name: 'my_file.txt', type: 'file', size: 0, owner: 'unknown', date: '', target: '/some/deep/path/my_file.txt' });
  });

  it('enriches feed_XXXX and pl-<name>_XXXX directory titles and absorbs lookup errors', async () => {
    (salsa.files_listAll as jest.Mock).mockImplementation(async (_options: unknown, assetName: string) => {
      if (assetName === 'dirs') {
        return {
          tableData: [
            { fname: 'feed_10', path: '/feed_10' },
            { fname: 'feed_11', path: '/feed_11' },
            { fname: 'feed_12', path: '/feed_12' },
            { fname: 'pl-dircopy_20', path: '/pl-dircopy_20' },
            { fname: 'pl-med2img_21', path: '/pl-med2img_21' },
            { fname: 'pl-fail_22', path: '/pl-fail_22' },
            { fname: 'pl-empty_23', path: '/pl-empty_23' },
          ],
          selectedFields: ['fname', 'path'],
        };
      }
      return { tableData: [], selectedFields: [] };
    });
    (salsa.feeds_list as jest.Mock).mockImplementation(async ({ id }: { id: number }) => {
      if (id === 10) return { tableData: [{ name: 'Brain MRI' }], selectedFields: ['name'] };
      if (id === 11) return { tableData: [{ name: 42 }], selectedFields: ['name'] };
      throw new Error('feed lookup error');
    });
    (salsa.pluginInstances_list as jest.Mock).mockImplementation(async ({ id }: { id: number }) => {
      if (id === 20) return { tableData: [{ plugin_name: 'pl-dircopy', plugin_version: '2.1.0' }], selectedFields: [] };
      if (id === 21) return { tableData: [{}], selectedFields: [] };
      if (id === 23) return { tableData: [], selectedFields: [] };
      throw new Error('plugin lookup error');
    });

    const result = await files_list({}, '/');
    const byName = new Map(result.map((r: ListingItem) => [r.name, r.title]));
    expect(byName.get('feed_10')).toBe('Brain MRI');
    expect(byName.get('feed_11')).toBeUndefined();
    expect(byName.get('feed_12')).toBeUndefined();
    expect(byName.get('pl-dircopy_20')).toBe('pl-dircopy v2.1.0');
    expect(byName.get('pl-med2img_21')).toBe('');
    expect(byName.get('pl-fail_22')).toBeUndefined();
    expect(byName.get('pl-empty_23')).toBeUndefined();
  });
});
