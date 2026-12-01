/**
 * @file What the ChRIS session completes at the root.
 *
 * @module
 */
import { jest, describe, it, expect } from '@jest/globals';

const mockPlugins = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule('@fnndsc/salsa', () => ({ plugins_listAll: mockPlugins, pipelineManifest_get: jest.fn() }));
/** What /bin's kept listing holds, or null for none kept. */
let keptBin: { data: Array<{ name: string; type: string }> } | null = null;
const mockCacheSet = jest.fn();
jest.unstable_mockModule('@fnndsc/cumin', () => ({ listCache_get: () => ({ cache_get: () => keptBin, cache_set: mockCacheSet }) }));
jest.unstable_mockModule('../src/lib/vfs/vfs.js', () => ({
  vfs: { data_get: async () => ({ ok: true, value: [{ name: 'pl-dircopy-v2.1.1', type: 'plugin' }, { name: 'PHI_detection_id12', type: 'pipeline' }] }) },
}));
jest.unstable_mockModule('../src/builtins/res/plugin.info.js', () => ({ pluginInfo_build: jest.fn(), pluginSpecifier_parse: jest.fn() }));

const { chrisCompletion, plugins_getNames, binNames_list } = await import('../src/chris/completion.js');

describe('ChRIS root completion', () => {
  it('offers only names that list at the root: /bin (ChRIS) and /usr (the core), never a /pacs that is not there', () => {
    expect(chrisCompletion.rootWords).toEqual(['bin', 'usr']);
  });
});

describe('ChRIS command words', () => {
  it('reads /bin\'s kept listing when there is one', async () => {
    keptBin = { data: [{ name: 'pl-dircopy-v2.1.1', type: 'plugin' }] };
    expect(await plugins_getNames()).toEqual(['pl-dircopy-v2.1.1']);
    keptBin = null;
  });

  it('asks CUBE for the plugins otherwise, and never keeps them alone as /bin\'s listing', async () => {
    mockPlugins.mockResolvedValue({ tableData: [{ name: 'pl-dircopy', version: '2.1.1' }, { name: 'pl-bare', version: '' }] });
    expect(await plugins_getNames()).toEqual(['pl-dircopy-v2.1.1', 'pl-bare']);
    expect(mockCacheSet).not.toHaveBeenCalled();
    mockPlugins.mockRejectedValue(new Error('socket hang up'));
    expect(await plugins_getNames()).toEqual([]);
  });

  it('every /bin word: the plugins and the pipelines, once each', async () => {
    mockPlugins.mockResolvedValue({ tableData: [{ name: 'pl-dircopy', version: '2.1.1' }] });
    expect(await binNames_list()).toEqual(['pl-dircopy-v2.1.1', 'PHI_detection_id12']);
  });
});
