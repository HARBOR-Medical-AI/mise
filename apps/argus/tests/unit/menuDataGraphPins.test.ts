/**
 * @file menu's DATA graph (`dataGraph_build`, as menu exports it) pinned by
 * what it builds: feeds hung from shared hubs, a feed joined to the one it
 * came from. Kept here so menu's own coverage measures what menu's tests
 * reach.
 */
import { describe, it, expect } from '@jest/globals';
import { dataGraph_build, type LandedFeed, type UniverseScale } from '@fnndsc/menu';

describe('the DATA graph', () => {
  it('hangs feeds from shared hubs and joins a feed to the one it came from', () => {
    const group = (plugin: string, parent: number | null, count: number = 1, errored: number = 0) => ({ plugin, count, errored, status: 'finishedSuccessfully', parent });
    const landed: LandedFeed[] = [
      { id: 3, title: 'c', jobs: 2, status: 'ok', chain: [], groups: [group('dircopy', null), group('fs', 0, 4, 1)], data: { format: 'dicom', modality: 'MR', seriesDescription: 'T1 axial', sourceFeed: 1 } },
      { id: 1, title: 'a', jobs: 1, status: 'ok', chain: [], groups: [group('dircopy', null)], data: { format: 'dicom', modality: 'MR', seriesDescription: 'T1 sagittal' } },
      { id: 2, title: 'b', jobs: 1, status: 'ok', chain: [], groups: [group('dircopy', null), group('ds', 0)], data: { format: 'nifti', sourceFeed: 2 } },
      { id: 4, title: 'd', jobs: 1, status: 'ok', chain: [], groups: [group('dircopy', null)], data: { format: 'dicom', modality: 'CT', sourceFeed: 99 } },
      { id: 5, title: 'e', jobs: 0, status: 'ok', chain: [], groups: [] },
      { id: 6, title: 'f', jobs: 1, status: 'ok', chain: [], groups: [group('fs', 0)], data: { format: 'dicom', modality: 'MR', seriesDescription: 'T1 axial', sourceFeed: 3 } },
    ];
    for (const scale of ['jobs', 'feeds'] as UniverseScale[]) {
      const { graph, hubs } = dataGraph_build(landed, scale);
      expect({ graph, hubs: [...hubs] }).toMatchSnapshot();
    }
  });
});
